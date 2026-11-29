import type { Edition } from "@saroh/edition";
import { randomUUID } from "node:crypto";

import {
    BadRequestException,
    ConflictException,
    HttpException,
    HttpStatus,
    Inject,
    Injectable,
    Logger,
    NotFoundException,
    Optional,
    ServiceUnavailableException,
} from "@nestjs/common";
import type {
    BillingCheckout,
    Plan,
    PricingCoupon,
    Prisma,
} from "@saroh/database";
import { prisma } from "@saroh/database";
import type { BillingCycle, Catalog } from "@saroh/pricing-catalog";
import {
    autopayCharges,
    catalogMoney,
    catalogPlanIdForKey,
    taxPaise,
    withTaxPaise,
} from "@saroh/pricing-catalog";

import { prismaErrorCode } from "../../common/prisma-errors";
import type { OrganizationContext } from "../../common/types/organization-context";
import {
    AuditAction,
    AuditOutcome,
    AuditService,
} from "../audit/audit.service";
import { gstinProblem, stateCode, stateName } from "../invoices/gst-states";
import { settleFreeLimitInTx } from "../organizations/free-business";
import { assertWorkspaceWrite } from "../organizations/organization-lifecycle.gate";
import { allows, authorize } from "../organizations/organization-policy";
import {
    automaticCouponFor,
    findUsableCoupon,
    LAUNCH_OFFER_USED_ELSEWHERE,
} from "../pricing/coupons.service";
import { SharedRateLimiter } from "../rate-limits/shared-window";
import {
    clearAddonsInTx,
    holdMonthAddonChargesInTx,
    monthAddonLines,
} from "./addon-charges";
import type { EndingAddon, HeldAddon } from "./addons-ending";
import { addonsEndingWith } from "./addons-ending";
import { autopayTakes, planTaxOf } from "./autopay-currency";
import { BillingCustomers } from "./billing-customer";
import type {
    BillingDetail,
    BillingDetailsSent,
    BillingParty,
    CheckoutDetails,
} from "./billing-details";
import {
    addressComplete,
    billingEmail,
    billingName,
    checkoutDetails,
    missingBillingDetails,
    nonEmpty,
    readBillingParty,
} from "./billing-details";
import { enqueueBillingProfileSync } from "./billing-profile-sync";
import { BILLING_EMAIL_TAKEN } from "./billing-profiles.service";
import type { Term } from "./billing-term";
import {
    isOneTime,
    ONE_TIME_PAYMENT,
    TERM_CHECKOUT_SELECT,
    termCheckoutOf,
    termOf,
} from "./billing-term";
import {
    assertBillingMayStart,
    dropLiveCheckoutsInTx,
    renewsAtProvider,
} from "./business-closing";
import type { FirstMonthMove } from "./change-timing";
import { leavesWithCycle, paidUntil } from "./change-timing";
import { chargesStartInTx } from "./charges-start";
import type {
    ChangeKind,
    ChangeQuote,
    MandateCheck,
    PaymentKind,
} from "./checkout-quote";
import {
    billedByProvider,
    COUPON_KINDS,
    periodEnd,
    quoteChange,
    yearlyOfferRegular,
} from "./checkout-quote";
import {
    couponCheckoutExpiresAt,
    CouponNotTaken,
    couponOfferRefused,
    takeCouponPlaceInTx,
} from "./coupon-checkout";
import type { AddonChargeLine } from "./offers";
import {
    catalogueOfVersion,
    holdPayerOffersInTx,
    planFirstPaise,
    planTrialDays,
    TRIAL_USED_ELSEWHERE,
    trialTakenBy,
} from "./offers";
import { PlansService } from "./plans.service";
import { profileSwitchStateInTx, renewalProfileOf } from "./profile-switch";
import { enqueueProviderCancel } from "./provider-cancel.job";
import { CATALOGUE_BILLING_PROVIDER } from "./provider-plan-sync.service";
import type {
    BillingCustomer,
    BillingProvider,
    BillingProviderFactory,
    CheckoutHandoff,
} from "./providers/billing-provider.port";
import {
    BILLING_PROVIDER_FACTORY,
    BillingProviderError,
} from "./providers/billing-provider.port";
import { billingNotes } from "./providers/razorpay.provider";
import { assertSarohKeeps, assertSarohSells } from "./saroh-bills";

/**
 * The quote's word on who is billed: the billing profile (its id and legal
 * name; null when the business has none, and must be given one before a
 * paid checkout), what is missing, and a phone.
 */
function billingDetailsView(
    party: BillingParty,
): Pick<ChangePlanQuoteView, "registeredAddress" | "billingDetails"> {
    return {
        registeredAddress: addressComplete(party.profile),
        billingDetails: {
            profile: party.profile
                ? { id: party.profile.id, legalName: party.profile.legalName }
                : null,
            missing: missingBillingDetails(party),
            phone: Boolean(nonEmpty(party.profile?.phone)),
        },
    };
}

/** The notes that name no person: the profile's id and the business. */
const NON_PERSONAL_NOTES = ["billing_profile_id", "saroh_business"] as const;

function nonPersonalNotes(
    notes: Record<string, string>,
): Record<string, string> {
    const out: Record<string, string> = {};
    for (const key of NON_PERSONAL_NOTES) {
        if (notes[key]) out[key] = notes[key];
    }
    return out;
}

type Tx = Prisma.TransactionClient;

/** How long a checkout waits to be authorised before it lapses. */
export const CHECKOUT_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Coupon tries a minute (U16): per business, and per signed-in person
 * across their businesses. Never per address: the workspace calls from its
 * own servers, so an address would count every merchant together. Shared
 * across replicas in Redis (`SharedRateLimiter`): a speed bump against
 * guessing codes, not a guarantee.
 */
export const COUPON_TRIES_PER_ORG = 10;
export const COUPON_TRIES_PER_PERSON = 30;

/** A checkout refused for changing another owner's billing profile. */
export const PROFILE_NOT_YOURS =
    "This billing profile is another owner's, so only they can change it. Choose one of your own profiles in Plan & billing.";

/** `GET …/billing/change-plan`: what a change would be, and cost. */
export interface ChangePlanQuoteView {
    plan: { id: string; name: string; version: number };
    cycle: BillingCycle;
    kind: ChangeKind;
    /** The recurring charge per cycle, before GST, its GST and the total. */
    pricePaise: number;
    gstPaise: number;
    totalPaise: number;
    /** Taken when it's authorised: an upgrade's difference, else zero. */
    chargeNowPaise: number;
    chargeNowGstPaise: number;
    chargeNowTotalPaise: number;
    /** When the plan's own charges start; null: at authorisation. */
    startAt: string | null;
    /** When it is on the plan; null: once authorised. */
    effectiveAt: string | null;
    /** A trial's end, when its first charge is taken (U16); else null. */
    trialEndsAt: string | null;
    /**
     * A change made during the first month (DEC-159): `NOW` — a dearer
     * plan, which ends the month and starts today at its full price;
     * `AT_END` — it waits for the month to end. Null outside a first month.
     */
    firstMonth: FirstMonthMove | null;
    /**
     * The coupon (U16): its code, what it takes off each of the first
     * `charges` charges before GST, and that first charge after it. The
     * code is null for the plan's automatic coupon: nobody typed it, and
     * it isn't handed out (F12).
     */
    coupon: {
        code: string | null;
        discountPaise: number;
        charges: number;
    } | null;
    firstChargePaise: number;
    firstChargeGstPaise: number;
    firstChargeTotalPaise: number;
    /**
     * How it's paid (DEC-093): monthly autopay for `termCharges` charges,
     * then a one-tap renewal; or yearly's one payment.
     */
    payment: PaymentKind;
    termCharges: number;
    /** Exactly what is taken as it's authorised, GST included. */
    payNowTotalPaise: number;
    /**
     * Of `payNowTotalPaise`, before tax, the add-ons held, a whole month
     * each: a plan paid one month at a time pays them with its month
     * (stage 9, owner 8 Nov 2026). Zero otherwise.
     */
    addonsNowPaise: number;
    /** What setting up autopay takes now, named honestly (DEC-093). */
    mandateCheck: MandateCheck;
    /**
     * The regular yearly price before tax, struck beside `pricePaise` when
     * the year is charged at its plan's yearly offer (DEC-239); else null.
     */
    regularPricePaise: number | null;
    /**
     * The add-ons held today that end with this change (DEC-157), by the
     * rule the change itself ends them by (`addons-ending.ts`). Empty when
     * none does.
     */
    addonsEnding: EndingAddon[];
    /**
     * Whether the business's billing profile has its address whole (first
     * line, city, six-digit PIN). Without one the dialog asks for it:
     * Saroh's invoice prints it (CGST Rule 46(e)).
     */
    registeredAddress: boolean;
    /**
     * Why an offer the plan has isn't given (DEC-227): its free trial or
     * launch discount was had with another business by the same person or
     * GSTIN. Empty when nothing is withheld that way.
     */
    offerNotes: string[];
    /**
     * Who Saroh bills, before it charges or sets up autopay (17 Oct 2026,
     * `billing-details.ts`): the business's billing profile (DEC-167; null
     * when it has none, `missing` then `["profile"]` and a paid checkout
     * refused with `billing-profile` until one is chosen), what is still
     * missing on it — the dialog asks for each, and a paid checkout is
     * refused until they're given — and whether it has a phone (asked for,
     * optional, when not).
     */
    billingDetails: {
        profile: { id: string; legalName: string } | null;
        missing: BillingDetail[];
        phone: boolean;
    };
}

/** A checkout as the business sees it; never the provider's link. */
export interface CheckoutView {
    id: string;
    kind: string;
    status: string;
    plan: { id: string; name: string; version: number };
    cycle: string;
    pricePaise: number;
    chargeNowPaise: number;
    chargeNowGstPaise: number;
    /** A coupon's discount off each of the first `discountCharges` charges. */
    discountPaise: number;
    discountCharges: number;
    startAt: string | null;
    expiresAt: string;
    createdAt: string;
    /** Monthly autopay, or yearly's one payment (DEC-093). */
    payment: PaymentKind;
}

/** `POST …/billing/change-plan`. */
export type ChangePlanResult =
    | {
          kind: "TO_FREE";
          quote: ChangePlanQuoteView;
          /** When it is on the free plan. */
          effectiveAt: string;
      }
    | {
          kind: CheckoutKind;
          quote: ChangePlanQuoteView;
          checkout: CheckoutView;
          /**
           * The provider's page where the business authorises it. Given once,
           * here; Saroh doesn't keep it. Null when the provider makes none
           * (a yearly order is paid in the provider's window).
           */
          authorisationUrl: string | null;
          /**
           * What opens the provider's own checkout window over Saroh, with
           * the owner's details pre-filled (DEC-093); null when the
           * provider has none. Paying there comes back to the page, which
           * confirms it with the provider (`POST …/billing/checkout/confirm`).
           */
          handoff: CheckoutHandoff | null;
      };

/** The kinds of change that make a checkout. */
export type CheckoutKind = "NEW" | "UPGRADE" | "SCHEDULED" | "TRIAL" | "RENEW";

/** `GET …/billing/checkout`: the checkouts still in play. */
export interface CheckoutsView {
    /**
     * Waiting for the business to pay; `handoff` reopens the same payment
     * (never a second mandate) when the provider has a window.
     */
    open: (CheckoutView & { handoff: CheckoutHandoff | null }) | null;
    scheduled: CheckoutView | null;
    /**
     * What the plan it's on was approved for (DEC-093, DEC-161, #803), when
     * it has an end: when the autopay runs out (or the year paid ends), how
     * it's paid, whether the request to approve the next is open, and how
     * many monthly charges the autopay covers (1 for a year paid once).
     */
    term: {
        endsAt: string;
        payment: PaymentKind;
        renewOpen: boolean;
        charges: number;
    } | null;
}

const SUB_SELECT = {
    id: true,
    status: true,
    provider: true,
    providerSubscriptionId: true,
    collection: true,
    currentPeriodEnd: true,
    cancelAtPeriodEnd: true,
    pendingPlanId: true,
    pendingFrom: true,
    paymentDueUntil: true,
    plan: {
        select: {
            id: true,
            key: true,
            name: true,
            version: true,
            interval: true,
            priceCents: true,
        },
    },
} as const;

/**
 * Saroh's own checkout and plan changes (pricing catalogue U15, R9): a
 * business moves between the catalogue's plans from Settings › Plan, and
 * only through here — provider-managed subscriptions change only on this
 * path and on the provider's webhooks (`BillingWebhookService`).
 *
 * The client names a plan and a cycle and nothing else: the plan row comes
 * from the live version, and every amount from `quoteChange` on the server
 * (KTD-18). The site's `?plan=&cycle=` only preselects the same two.
 *
 * - **To a free plan**: no checkout. At the end of what is already paid, a
 *   period or a first month (the provider subscription is told to end with
 *   it), or at once when nothing is paid at the provider.
 * - **To a paid plan**: a checkout — a new provider subscription on the
 *   plan's provider plan, authorised by the business on the provider's page
 *   — completed by the webhook. An upgrade is on the new plan as soon as
 *   it's authorised, paying the difference for the rest of the period; a
 *   cheaper plan or the other cycle starts at the period's end. A new
 *   checkout replaces an open one.
 * - **During the first month** (DEC-159, `change-timing.ts`): a dearer plan
 *   starts today at its full price and ends the month; any other plan, and
 *   Free, wait for the month to end. Never a second first month.
 *
 * - **Offers** (U16): a paid plan's free trial where it would be NEW and
 *   the business never had one (TRIAL: on the plan once authorised, the
 *   first charge at the trial's end); a coupon on a checkout that starts a
 *   plan, checked as usable (`findUsableCoupon`), rate-limited, and carried
 *   on the checkout for the provider and the webhook (which redeems it with
 *   the first discounted charge). Yearly is the plan's yearly row, sold
 *   only while the catalogue offers yearly. With no code typed, the
 *   plan's automatic coupon (`findAutomaticCoupon`) on the same kinds, or
 *   the full price when the business can't use it.
 *
 * Nothing here enforces limits (U13); add-ons are `AddonsService`.
 */
@Injectable()
export class CheckoutService {
    private readonly logger = new Logger(CheckoutService.name);
    private readonly couponTriesByOrg = new SharedRateLimiter(
        "coupon-tries-business",
        COUPON_TRIES_PER_ORG,
        60_000,
    );
    private readonly couponTriesByPerson = new SharedRateLimiter(
        "coupon-tries-person",
        COUPON_TRIES_PER_PERSON,
        60_000,
    );

    constructor(
        private readonly plans: PlansService,
        @Inject(BILLING_PROVIDER_FACTORY)
        private readonly providers: BillingProviderFactory,
        @Optional() private readonly audit?: AuditService,
    ) {
        this.customers = new BillingCustomers(providers, this.logger);
    }

    /** The business's billing profile's customer at the provider (DEC-167). */
    private readonly customers: BillingCustomers;

    async quote(
        ctx: OrganizationContext,
        input: { plan: string; cycle: BillingCycle; coupon?: string | null },
        now: Date = new Date(),
    ): Promise<ChangePlanQuoteView> {
        authorize(ctx, "billing:read");
        await assertSarohKeeps(ctx, now);
        await this.limitCouponTries(ctx, input.coupon, now);
        const { target, quote, coupon, addonsEnding, monthAddons, offerNotes } =
            await this.resolve(
                ctx.organizationId,
                input,
                now,
                ctx.edition ?? "INDIA",
            );
        const party = await this.partyFor(ctx.organizationId, quote.kind);
        const details = billingDetailsView(party);
        return {
            ...this.quoteView(
                target,
                quote,
                coupon,
                addonsEnding,
                monthAddons,
                !input.coupon?.trim(),
            ),
            offerNotes,
            ...details,
            // A profile is its owner's (R2): only those who change what the
            // business pays are told which one bills it.
            billingDetails: allows(ctx, "billing:manage")
                ? details.billingDetails
                : { ...details.billingDetails, profile: null },
        };
    }

    async current(
        ctx: OrganizationContext,
        now: Date = new Date(),
    ): Promise<CheckoutsView> {
        authorize(ctx, "billing:read");
        const [rows, subscription] = await Promise.all([
            prisma.billingCheckout.findMany({
                where: {
                    organizationId: ctx.organizationId,
                    status: { in: ["OPEN", "SCHEDULED"] },
                },
                include: { plan: true },
            }),
            prisma.subscription.findUnique({
                where: { organizationId: ctx.organizationId },
                select: SUB_SELECT,
            }),
        ]);
        const view = (status: string) => {
            const row = rows.find((r) => r.status === status);
            return row ? checkoutView(row, row.plan) : null;
        };
        const openRow = rows.find((r) => r.status === "OPEN");
        // The handoff carries the billing profile's contact details for
        // the provider's window: only for whoever can pay (billing:manage).
        const open = openRow
            ? {
                  ...checkoutView(openRow, openRow.plan),
                  handoff: allows(ctx, "billing:manage")
                      ? await this.handoff(
                            ctx,
                            openRow,
                            payNowOf(openRow, openRow.plan.currency) +
                                (await monthAddonsOnOrder(openRow)),
                            openRow.plan.currency,
                        )
                      : null,
              }
            : null;
        const term = await this.termOfSubscription(subscription, now);
        return {
            open,
            scheduled: view("SCHEDULED"),
            term: term
                ? {
                      endsAt: term.endsAt.toISOString(),
                      payment: term.payment,
                      renewOpen: term.renewOpen,
                      charges: term.charges,
                  }
                : null,
        };
    }

    /** The term of the plan the subscription is billed for (DEC-093). */
    private async termOfSubscription(
        sub: {
            status: string;
            provider: string | null;
            providerSubscriptionId: string | null;
            currentPeriodEnd: Date | null;
            plan: { priceCents: number };
        } | null,
        now: Date,
    ): Promise<Term | null> {
        if (
            !sub ||
            sub.status === "CANCELLED" ||
            !sub.provider ||
            !sub.providerSubscriptionId ||
            sub.plan.priceCents <= 0
        ) {
            return null;
        }
        const checkout = await prisma.billingCheckout.findUnique({
            where: {
                provider_providerSubscriptionId: {
                    provider: sub.provider,
                    providerSubscriptionId: sub.providerSubscriptionId,
                },
            },
            select: TERM_CHECKOUT_SELECT,
        });
        return termOf(sub, await termCheckoutOf(prisma, checkout), now);
    }

    /**
     * What the browser opens the provider's checkout window with: the
     * provider's public key, the subscription or order, and the billing
     * profile's email and phone, pre-filled. Null when the provider has no
     * window (its page link is used instead).
     */
    private async handoff(
        ctx: OrganizationContext,
        row: Pick<
            BillingCheckout,
            | "provider"
            | "providerSubscriptionId"
            | "providerPlanId"
            | "providerCustomerId"
            | "billingProfileId"
            | "billToGstin"
            | "billToEmail"
            | "billToPhone"
        >,
        amountPaise: number,
        currency: string,
    ): Promise<CheckoutHandoff | null> {
        let provider: BillingProvider;
        try {
            provider = this.providers.get(row.provider);
        } catch {
            // A provider no longer known: the page link, if any, is the way.
            return null;
        }
        const keyId = provider.publicKey?.() ?? null;
        if (!keyId) return null;
        const customer = await this.billingCustomer(ctx, row);
        const oneTime = isOneTime(row);
        // Another owner's profile (a co-owner paying for a business billed
        // to it): its email, phone, GSTIN and address stay its owner's
        // (R2), so the window is prefilled with none of them and the notes
        // name only the profile and the business.
        const theirs = await this.profileOfAnother(
            ctx,
            customer.billingProfileId ?? null,
        );
        return {
            provider: row.provider,
            keyId,
            subscriptionId: oneTime ? null : row.providerSubscriptionId,
            orderId: oneTime ? row.providerSubscriptionId : null,
            amountPaise: oneTime ? amountPaise : null,
            currency,
            // Only cards take a currency other than rupees (Razorpay): the
            // API says so, the browser never infers it (KTD4).
            cardOnly: currency !== "INR",
            prefill: {
                name: customer.name,
                email: theirs ? null : customer.email,
                contact: theirs ? null : customer.contact,
            },
            // Razorpay's window takes a customer with an order; a
            // subscription's customer is the one it authorises.
            customerId: oneTime ? (row.providerCustomerId ?? null) : null,
            notes: theirs
                ? nonPersonalNotes(billingNotes(customer))
                : billingNotes(customer),
        };
    }

    /** Whether the profile is someone else's than the caller's. */
    private async profileOfAnother(
        ctx: OrganizationContext,
        billingProfileId: string | null,
    ): Promise<boolean> {
        if (!billingProfileId) return false;
        const profile = await prisma.billingProfile.findUnique({
            where: { id: billingProfileId },
            select: { ownerUserId: true },
        });
        return Boolean(profile) && profile?.ownerUserId !== ctx.userId;
    }

    /**
     * Who Saroh bills (DEC-167): the checkout's billing profile (else the
     * business's) — its legal name (else the business's name), billing
     * email, phone, GSTIN and address — with the business and the profile
     * named for the provider's notes. What a checkout made before profiles
     * kept of an email, phone or GSTIN fills what there is no profile for.
     */
    private async billingCustomer(
        ctx: OrganizationContext,
        given: {
            billingProfileId?: string | null;
            billToGstin: string | null;
            billToEmail?: string | null;
            billToPhone?: string | null;
        },
    ): Promise<BillingCustomer> {
        const party = await readBillingParty(
            prisma,
            ctx.organizationId,
            given.billingProfileId,
        );
        const profile = party.profile;
        return {
            name: billingName(party) ?? "",
            businessName: party.orgName,
            email: billingEmail(party) ?? nonEmpty(given.billToEmail),
            contact: nonEmpty(profile?.phone) ?? nonEmpty(given.billToPhone),
            gstin: profile ? profile.gstin : given.billToGstin,
            address: profile?.addressLine1
                ? {
                      line1: profile.addressLine1,
                      line2: profile.addressLine2 ?? null,
                      city: profile.city ?? null,
                      state: stateName(profile.gstState),
                      postalCode: profile.postalCode ?? null,
                  }
                : null,
            organizationId: ctx.organizationId,
            businessSlug: party.orgSlug,
            billingProfileId: profile?.id ?? null,
        };
    }

    /** Change plan: to Free at once or at period end, else a checkout. */
    async changePlan(
        ctx: OrganizationContext,
        input: {
            plan: string;
            cycle: BillingCycle;
            billingState?: string | null;
            gstin?: string | null;
            coupon?: string | null;
            /** "This changes Saroh's invoices for N businesses.": seen. */
            confirmSharedProfile?: boolean | null;
        } & BillingDetailsSent,
        now: Date = new Date(),
    ): Promise<ChangePlanResult> {
        authorize(ctx, "billing:manage");
        await assertSarohKeeps(ctx, now);
        const billTo = checkoutBillTo(input);
        await this.limitCouponTries(ctx, input.coupon, now);
        const typed = Boolean(input.coupon?.trim());
        const resolved = await this.resolve(
            ctx.organizationId,
            input,
            now,
            ctx.edition ?? "INDIA",
        );
        const { target, quote, subscription, coupon } = resolved;
        const party = await this.partyFor(ctx.organizationId, quote.kind);
        const viewOf = (r: typeof resolved) =>
            this.quoteView(
                r.target,
                r.quote,
                r.coupon,
                r.addonsEnding,
                r.monthAddons,
                !typed,
            );
        const view = {
            ...viewOf(resolved),
            offerNotes: resolved.offerNotes,
            ...billingDetailsView(party),
        };
        if (quote.kind === "NONE") {
            throw new ConflictException(`You're already on ${target.name}.`);
        }
        // Leaving or paying less is upkeep; anything else is a purchase,
        // which Saroh must sell this business (stage 9, KTD3).
        if (
            quote.kind !== "TO_FREE" &&
            !(quote.kind === "SCHEDULED" && lowersCharge(subscription, target))
        ) {
            await assertSarohSells(ctx, now);
        }
        if (quote.kind === "TO_FREE") {
            const at = await this.toFree(ctx, target, now);
            await this.audit?.record({
                action: AuditAction.PlanChange,
                actorUserId: ctx.userId,
                organizationId: ctx.organizationId,
                targetType: "subscription",
                targetId: subscription?.id ?? ctx.organizationId,
                outcome: AuditOutcome.Success,
                metadata: {
                    from: subscription?.plan.name ?? null,
                    to: target.name,
                    at: at.toISOString(),
                },
                actorRoleKey: ctx.roleKey,
            });
            return {
                kind: "TO_FREE",
                quote: view,
                effectiveAt: at.toISOString(),
            };
        }
        // Its route stays open to a suspended business so it can pay less
        // (`lower-charges`); anything but a cheaper plan is a new charge,
        // which only an open business starts (17 Oct 2026).
        if (!(
            quote.kind === "SCHEDULED" && lowersCharge(subscription, target)
        )) {
            await assertWorkspaceWrite(ctx.organizationId, "new");
        }
        // Every other kind charges or sets up autopay: the business has a
        // billing profile (DEC-167) and who it bills is whole first (owner,
        // 17 Oct 2026), refused by field before anything is made at the
        // provider. What was missing and given here, and a GSTIN given, is
        // saved to the profile: never to Settings › Business, the
        // business's own seller identity.
        const details = checkoutDetails(party, input, {
            state: billTo.billToState,
            gstin: billTo.billToGstin,
        });
        const profileId = party.profile?.id;
        if (!profileId) throw new Error("checkoutDetails passed no profile");
        if (Object.keys(details.profile).length) {
            await this.assertMayChangeProfile(
                ctx,
                profileId,
                input.confirmSharedProfile === true,
            );
            await this.saveBillingProfile(ctx, profileId, details.profile);
        }
        // Whole now: nothing is missing any more.
        view.registeredAddress = true;
        view.billingDetails = {
            ...view.billingDetails,
            missing: [],
            phone: view.billingDetails.phone || Boolean(details.profile.phone),
        };
        const start = (r: typeof resolved) =>
            this.checkout(
                ctx,
                r.target,
                r.quote,
                { ...view, ...viewOf(r) },
                now,
                { ...billTo, billingProfileId: profileId },
                r.coupon,
                subscription
                    ? { id: subscription.id, lines: r.monthAddons }
                    : null,
            );
        try {
            return await start(resolved);
        } catch (error) {
            // The automatic coupon never blocks a plan (owner, 18 Nov 2026;
            // review F1): refused by the provider, or its last place gone
            // first, the checkout starts again at the full price. A typed
            // code says why instead ("Try without it").
            if (!(error instanceof CouponNotTaken) || typed || !coupon) {
                throw error;
            }
            if (error.why === "refused") {
                await couponOfferRefused(
                    this.logger,
                    coupon,
                    ctx.organizationId,
                    error.said,
                );
            }
            return start(
                await this.resolve(
                    ctx.organizationId,
                    input,
                    now,
                    ctx.edition ?? "INDIA",
                    false,
                ),
            );
        }
    }

    /**
     * Who a change is billed to: the business's billing profile, or —
     * for a change that starts at the renewal while the business is
     * moving to another profile then (U6) — that one, so one scheduled
     * checkout carries both (`profile-switch.ts`).
     */
    private async partyFor(
        organizationId: string,
        kind: ChangeKind,
    ): Promise<BillingParty> {
        const atRenewal = kind === "SCHEDULED" || kind === "RENEW";
        const moving = atRenewal
            ? renewalProfileOf(
                  await profileSwitchStateInTx(prisma, organizationId),
              )
            : null;
        return readBillingParty(prisma, organizationId, moving);
    }

    /**
     * Move a paid business to another of its owner's billing profiles at
     * its next renewal (DEC-167, R13, U6; `profile-switch.ts` decided it):
     * a SCHEDULED checkout for `plan` — the plan it is on, or the one it
     * is already moving to — starting at `startAt`, on the new profile's
     * customer. Authorised like any other checkout; the business stays on
     * its profile until the renewal applies it.
     */
    async startProfileSwitch(
        ctx: OrganizationContext,
        input: { billingProfileId: string; plan: Plan; startAt: Date },
        now: Date = new Date(),
    ): Promise<Extract<ChangePlanResult, { checkout: CheckoutView }>> {
        authorize(ctx, "billing:manage");
        await assertSarohKeeps(ctx, now);
        const { plan, startAt } = input;
        const party = await readBillingParty(
            prisma,
            ctx.organizationId,
            input.billingProfileId,
        );
        const missing = missingBillingDetails(party);
        if (missing.length) {
            throw new BadRequestException({
                message: `That billing profile needs its ${missing.join(", ")} before Saroh can bill it. Edit it, then choose it again.`,
                details: { field: "billingProfile", missing },
            });
        }
        const price = plan.priceCents;
        const oneTime =
            plan.interval === "year" || !autopayTakes(plan.currency);
        const catalog = await catalogueOfVersion(prisma, plan.version);
        const { tax } = catalogMoney(catalog);
        const total = withTaxPaise(tax, price);
        // The plan's next charge, as it is today, from the date: nothing
        // is taken now but autopay's refundable check.
        const quote: ChangeQuote = {
            kind: "SCHEDULED",
            pricePaise: price,
            gstPaise: taxPaise(tax, price),
            totalPaise: total,
            chargeNowPaise: 0,
            chargeNowGstPaise: 0,
            chargeNowTotalPaise: 0,
            startAt,
            effectiveAt: startAt,
            trialEndsAt: null,
            firstMonth: null,
            discountPaise: 0,
            discountCharges: 0,
            firstChargePaise: price,
            firstChargeGstPaise: taxPaise(tax, price),
            firstChargeTotalPaise: total,
            discountTotalPaise: 0,
            payment: oneTime ? "ONE_TIME" : "AUTOPAY",
            termCharges: oneTime ? 1 : autopayCharges(catalog),
            payNowTotalPaise: oneTime ? total : 0,
            mandateCheck: oneTime ? "NONE" : "REFUNDED",
        };
        const view = {
            ...this.quoteView(plan, quote),
            offerNotes: [],
            ...billingDetailsView(party),
        };
        const result = await this.checkout(ctx, plan, quote, view, now, {
            billToState: null,
            billToGstin: null,
            billingProfileId: input.billingProfileId,
        });
        if (result.kind === "TO_FREE")
            throw new Error("a switch is a checkout");
        return result;
    }

    /**
     * A checkout may change the billing profile it bills (anything it fills
     * in or replaces) only as Plan & billing's Edit would (owner, 18 Oct
     * 2026): the profile is its owner's, so no one else changes it here;
     * and one billing more than one business is changed only once the
     * owner has seen "This changes Saroh's invoices for N businesses." —
     * the same words as Edit's — and confirmed. Refused before anything is
     * written or asked of the provider.
     */
    private async assertMayChangeProfile(
        ctx: OrganizationContext,
        billingProfileId: string,
        confirmed: boolean,
    ): Promise<void> {
        const profile = await prisma.billingProfile.findUnique({
            where: { id: billingProfileId },
            select: {
                ownerUserId: true,
                _count: {
                    select: {
                        organizations: { where: { deletedRetainedAt: null } },
                    },
                },
            },
        });
        if (!profile) throw new Error("the checkout's profile is gone");
        if (profile.ownerUserId !== ctx.userId) {
            throw new ConflictException({
                message: PROFILE_NOT_YOURS,
                details: { field: "billingProfile", code: "profile-not-yours" },
            });
        }
        const businesses = profile._count.organizations;
        if (businesses > 1 && !confirmed) {
            throw new ConflictException({
                message: `This changes Saroh's invoices for ${businesses} businesses.`,
                details: {
                    field: "billingProfile",
                    code: "profile-shared",
                    businesses,
                },
            });
        }
    }

    /**
     * What a checkout filled in of the business's billing profile: what it
     * was missing, and a GSTIN given, once `assertMayChangeProfile` allows
     * it. Its customer at the provider is brought up to date by the sync
     * queued with it.
     */
    private async saveBillingProfile(
        ctx: OrganizationContext,
        billingProfileId: string,
        fields: CheckoutDetails["profile"],
    ): Promise<void> {
        try {
            await prisma.$transaction(async (tx) => {
                await tx.billingProfile.update({
                    where: { id: billingProfileId },
                    data: fields,
                });
                await enqueueBillingProfileSync(tx, billingProfileId);
            });
        } catch (error) {
            // The owner already bills another profile to that email.
            if (prismaErrorCode(error) === "P2002") {
                throw new ConflictException({
                    message: BILLING_EMAIL_TAKEN,
                    details: { field: "billingEmail" },
                });
            }
            throw error;
        }
        await this.audit?.record({
            action: AuditAction.ProfileUpdate,
            actorUserId: ctx.userId,
            actorRoleKey: ctx.roleKey,
            organizationId: ctx.organizationId,
            targetType: "billing_profile",
            targetId: billingProfileId,
            outcome: AuditOutcome.Success,
            metadata: {
                fields: Object.keys(fields),
                via: "checkout",
            },
        });
    }

    // ── Steps ───────────────────────────────────────────────────────────

    /** A coupon in the request counts against both limits (U16). */
    private async limitCouponTries(
        ctx: OrganizationContext,
        code: string | null | undefined,
        now: Date,
    ): Promise<void> {
        if (!code?.trim()) return;
        const at = now.getTime();
        const byOrg = await this.couponTriesByOrg.take(
            `org:${ctx.organizationId}`,
            at,
        );
        const byPerson = await this.couponTriesByPerson.take(
            `user:${ctx.userId}`,
            at,
        );
        if (!byOrg || !byPerson) {
            throw new HttpException(
                "Too many coupon tries. Wait a minute and try again.",
                HttpStatus.TOO_MANY_REQUESTS,
            );
        }
    }

    private async resolve(
        organizationId: string,
        input: { plan: string; cycle: BillingCycle; coupon?: string | null },
        now: Date,
        edition: Edition,
        /** False: no automatic coupon, the full price (F1's fallback). */
        automatic = true,
    ) {
        let target = await this.plans.resolveCatalogue(
            edition,
            input.plan,
            input.cycle,
            now,
        );
        // Free has no cycle to choose: its monthly row.
        if (target.priceCents === 0 && input.cycle !== "month") {
            target = await this.plans.resolveCatalogue(
                edition,
                input.plan,
                "month",
                now,
            );
        }
        if (!target.active) {
            throw new ConflictException(
                `${target.name} isn't offered any more.`,
            );
        }
        const subscription = await prisma.subscription.findUnique({
            where: { organizationId },
            select: SUB_SELECT,
        });
        // A hidden plan is sold only to a business already on it (U3).
        if (
            target.hidden &&
            !(
                subscription &&
                subscription.status !== "CANCELLED" &&
                subscription.plan.key === target.key
            )
        ) {
            throw new NotFoundException("This plan isn't available.");
        }
        const planId = catalogPlanIdForKey(target.key) ?? input.plan;
        // The live version's offers: the plan's trial, while the business
        // may still have one (U16).
        const catalog = await catalogueOfVersion(prisma, target.version);
        // A first-month offer rides on autopay: none for a plan paid one
        // month at a time (stage 9, KTD5b).
        const autopay = autopayTakes(target.currency);
        // Once per person (DEC-227): a trial had by a business sharing
        // this one's payer is said at checkout, not just left out.
        const trialBy =
            autopay && catalog
                ? await trialTakenBy(prisma, organizationId, now)
                : null;
        const trialDays =
            autopay && catalog && !trialBy
                ? planTrialDays(catalog, planId)
                : null;
        const offerNotes: string[] =
            trialBy === "other" &&
            catalog &&
            planTrialDays(catalog, planId) !== null
                ? [TRIAL_USED_ELSEWHERE]
                : [];
        // DEC-093's nominal first month, from the same version's offer.
        const trialFirstPaise =
            autopay && catalog ? planFirstPaise(catalog, planId) : 0;
        const term = await this.termOfSubscription(subscription, now);
        const termEndsAt = term?.endsAt ?? null;
        // A year chosen during the first month is a move up or not by what
        // its plan costs a month (DEC-159); a percent coupon on a year is a
        // percent of that too (its version's monthly price).
        const targetMonthlyPaise =
            target.interval !== "year"
                ? undefined
                : subscription?.status === "TRIALING"
                  ? (
                        await this.plans.resolveCatalogue(
                            edition,
                            input.plan,
                            "month",
                            now,
                        )
                    ).priceCents
                  : catalog?.plans.find((p) => p.id === planId)?.pricePaise;
        // A year at its plan's yearly offer: the offer is yearly's launch
        // price, so the automatic coupon never stacks on it (DEC-239).
        const regularPaise = yearlyOfferRegular(catalog, planId, target);
        const asked = {
            subscription,
            target,
            now,
            regularPaise,
            tax: catalogMoney(catalog).tax,
            trialDays,
            trialFirstPaise,
            termEndsAt,
            targetMonthlyPaise,
            // The target version's (DEC-161): what the new autopay is made for.
            autopayCharges: autopayCharges(catalog),
        };
        let coupon: PricingCoupon | null = null;
        const code = input.coupon?.trim();
        const couponAsk = {
            organizationId,
            edition,
            planId,
            planName: target.name,
            now,
        };
        if (code) {
            const plain = quoteChange(asked);
            if (!COUPON_KINDS.includes(plain.kind)) {
                throw new BadRequestException({
                    message:
                        "A coupon can be used when you start a paid plan, not on this change.",
                    details: { field: "coupon" },
                });
            }
            coupon = await findUsableCoupon({ ...couponAsk, code });
            if (coupon.automatic && regularPaise !== null) {
                throw new BadRequestException({
                    message:
                        "This offer is for paying monthly. Yearly already has its own offer price.",
                    details: { field: "coupon" },
                });
            }
        } else if (
            automatic &&
            regularPaise === null &&
            target.priceCents > 0 &&
            COUPON_KINDS.includes(quoteChange(asked).kind)
        ) {
            // No code typed: the plan's automatic coupon, when this business
            // may still use it; else the full price, silently (owner, 18 Nov
            // 2026). A typed code always wins over it.
            const auto = await automaticCouponFor(couponAsk);
            coupon = auto.coupon;
            if (auto.elsewhere) offerNotes.push(LAUNCH_OFFER_USED_ELSEWHERE);
        }
        let quote = quoteChange({ ...asked, coupon });
        const monthAddons = await this.monthAddons(
            subscription,
            quote,
            target,
            catalog,
            planId,
            now,
        );
        if (monthAddons.length > 0) {
            const sum = monthAddons.reduce(
                (t, l) => t + l.quantity * l.unitPaise,
                0,
            );
            quote = {
                ...quote,
                payNowTotalPaise:
                    quote.payNowTotalPaise +
                    withTaxPaise(catalogMoney(catalog).tax, sum),
            };
        }
        const addonsEnding = await this.addonsEnding(
            subscription,
            // Paying the month on with its add-ons keeps them, as a
            // renewal does: only the ones the plan isn't offered end.
            monthAddons.length > 0 ? "RENEW" : quote.kind,
            subscription?.status === "TRIALING" &&
                billedByProvider(subscription),
            catalog ? { catalog, planId, paid: target.priceCents > 0 } : null,
        );
        return {
            target,
            quote,
            subscription,
            coupon,
            addonsEnding,
            monthAddons,
            offerNotes,
        };
    }

    /**
     * The add-ons a month's order carries on a plan paid one month at a
     * time (stage 9, owner 8 Nov 2026): the month paid on (Pay now on a
     * month due, or the next month paid early) carries each add-on held
     * then, a whole month, no proration. A new plan, an upgrade's
     * difference or autopay carries none here.
     */
    private async monthAddons(
        sub: { id: string; status: string } | null,
        quote: ChangeQuote,
        target: Plan,
        catalog: Catalog | null,
        planId: string,
        now: Date,
    ): Promise<AddonChargeLine[]> {
        if (
            !sub ||
            sub.status === "CANCELLED" ||
            !catalog ||
            quote.payment !== "ONE_TIME" ||
            // A year paid once carries them on its renewal (review 19 Nov,
            // H-1) and on a move to it that starts at the period's end, from
            // a month or another year (02-plans P2); a new year starts with
            // none.
            (target.interval === "year"
                ? quote.kind !== "RENEW" && quote.kind !== "SCHEDULED"
                : autopayTakes(target.currency) ||
                  (quote.kind !== "NEW" && quote.kind !== "RENEW"))
        ) {
            return [];
        }
        const held: HeldAddon[] = await prisma.subscriptionAddon.findMany({
            where: { subscriptionId: sub.id },
            select: { addonId: true, quantity: true },
        });
        const start = quote.startAt ?? now;
        const cycle = target.interval === "year" ? "year" : "month";
        return monthAddonLines(
            catalog,
            planId,
            held,
            start,
            periodEnd(start, cycle),
            cycle,
        );
    }

    /**
     * The add-ons the business holds today that this change would end
     * (DEC-157), for the quote to name before it confirms. A cancelled
     * plan's count for nothing already, so none of them is named.
     */
    private async addonsEnding(
        sub: {
            id: string;
            status: string;
            plan: { key: string; version: number };
        } | null,
        kind: ChangeKind,
        /** A trial runs at the provider: another plan keeps its add-ons. */
        trialing: boolean,
        target: { catalog: Catalog; planId: string; paid: boolean } | null,
    ): Promise<EndingAddon[]> {
        if (!sub || sub.status === "CANCELLED" || kind === "NONE") return [];
        const held = await prisma.subscriptionAddon.findMany({
            where: { subscriptionId: sub.id },
            select: { addonId: true, quantity: true },
        });
        if (held.length === 0) return [];
        const planId = catalogPlanIdForKey(sub.plan.key);
        const catalog = planId
            ? await catalogueOfVersion(prisma, sub.plan.version)
            : null;
        return addonsEndingWith({
            kind,
            trialing,
            held,
            current: catalog && planId ? { catalog, planId } : null,
            target,
        });
    }

    private quoteView(
        target: Plan,
        quote: ChangeQuote,
        coupon: PricingCoupon | null = null,
        addonsEnding: EndingAddon[] = [],
        monthAddons: AddonChargeLine[] = [],
        /** No code was typed: the coupon is the automatic one. */
        automatic = false,
    ): Omit<
        ChangePlanQuoteView,
        "registeredAddress" | "billingDetails" | "offerNotes"
    > {
        return {
            plan: {
                id: catalogPlanIdForKey(target.key) ?? target.key,
                name: target.name,
                version: target.version,
            },
            cycle: target.interval === "year" ? "year" : "month",
            kind: quote.kind,
            pricePaise: quote.pricePaise,
            gstPaise: quote.gstPaise,
            totalPaise: quote.totalPaise,
            chargeNowPaise: quote.chargeNowPaise,
            chargeNowGstPaise: quote.chargeNowGstPaise,
            chargeNowTotalPaise: quote.chargeNowTotalPaise,
            startAt: quote.startAt?.toISOString() ?? null,
            effectiveAt: quote.effectiveAt?.toISOString() ?? null,
            trialEndsAt: quote.trialEndsAt?.toISOString() ?? null,
            firstMonth: quote.firstMonth,
            coupon:
                coupon && quote.discountCharges > 0
                    ? {
                          code: automatic ? null : coupon.code,
                          discountPaise: quote.discountPaise,
                          charges: quote.discountCharges,
                      }
                    : null,
            firstChargePaise: quote.firstChargePaise,
            firstChargeGstPaise: quote.firstChargeGstPaise,
            firstChargeTotalPaise: quote.firstChargeTotalPaise,
            payment: quote.payment,
            termCharges: quote.termCharges,
            payNowTotalPaise: quote.payNowTotalPaise,
            regularPricePaise: quote.regularPricePaise ?? null,
            addonsNowPaise: monthAddons.reduce(
                (t, l) => t + l.quantity * l.unitPaise,
                0,
            ),
            mandateCheck: quote.mandateCheck,
            addonsEnding,
        };
    }

    /**
     * To a free plan. Paid at the provider: a pending move at the end of
     * what is paid (the period, or the first month), and the provider
     * subscription told to end with it — a first month's at once, so its
     * full charge is never taken (`change-timing.ts`). Otherwise on it now.
     * Either way an open or scheduled checkout is given up.
     */
    private async toFree(
        ctx: OrganizationContext,
        target: Plan,
        now: Date,
    ): Promise<Date> {
        return prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT "id" FROM "Subscription" WHERE "organizationId" = ${ctx.organizationId} FOR UPDATE`;
            const sub = await tx.subscription.findUnique({
                where: { organizationId: ctx.organizationId },
                select: SUB_SELECT,
            });
            // A year already paid for and waiting to start (a renewal, or a
            // move from monthly to yearly): giving it up would keep the
            // business's money for a year it never gets. Refused, never
            // dropped (17 Oct 2026); it can be cancelled once it has
            // started, or refunded by hand.
            const paidYear = await tx.billingCheckout.findFirst({
                where: {
                    organizationId: ctx.organizationId,
                    status: "SCHEDULED",
                    providerPlanId: ONE_TIME_PAYMENT,
                },
                select: { startAt: true, plan: { select: { name: true } } },
            });
            if (paidYear) {
                // Saroh's own India billing, not a business's zone: India time on purpose.
                const starts = paidYear.startAt
                    ? ` on ${paidYear.startAt.toLocaleDateString("en-IN", {
                          day: "numeric",
                          month: "long",
                          year: "numeric",
                          timeZone: "Asia/Kolkata",
                      })}`
                    : "";
                throw new ConflictException({
                    message: `A year of ${paidYear.plan.name} is already paid for and starts${starts}. Moving to ${target.name} now would give that year up, so it can't be done here. Write to us if you'd like it refunded.`,
                    details: { reason: "paid-year-scheduled" },
                });
            }
            await this.dropLiveCheckouts(
                tx,
                ctx.organizationId,
                "changed-plan",
            );
            const live = sub && sub.status !== "CANCELLED" ? sub : null;
            // The date the quote gave, read again under the lock.
            const paidTo = paidUntil(live, now);
            if (!sub) {
                await tx.subscription.create({
                    data: {
                        organizationId: ctx.organizationId,
                        planId: target.id,
                        status: "ACTIVE",
                        billingCycle: "month",
                    },
                });
                // Never refused (DEC-227): over the one-Free rule, it pauses.
                await settleFreeLimitInTx(tx, ctx.organizationId);
                return now;
            }
            // A payment still due (DEC-210) has nothing paid ahead: Free now.
            if (
                live?.provider &&
                live.providerSubscriptionId &&
                paidTo &&
                !live.paymentDueUntil
            ) {
                await tx.subscription.update({
                    where: { id: sub.id },
                    data: {
                        pendingPlanId: target.id,
                        pendingFrom: paidTo,
                        cancelAtPeriodEnd: true,
                        // Chosen here, not a term run out (DEC-100).
                        freeChosenAt: now,
                    },
                });
                // A year paid once is an order: nothing more to stop.
                if (await renewsAtProvider(tx, live)) {
                    await enqueueProviderCancel(tx, {
                        organizationId: ctx.organizationId,
                        provider: live.provider,
                        providerSubscriptionId: live.providerSubscriptionId,
                        atCycleEnd: leavesWithCycle(
                            live,
                            await chargesStartInTx(tx, live),
                            now,
                        ),
                    });
                }
                return paidTo;
            }
            // Nothing paid ahead: on Free now. A provider subscription still
            // running (a past-due one) is ended at once.
            if (
                sub.provider &&
                sub.providerSubscriptionId &&
                live &&
                (await renewsAtProvider(tx, live))
            ) {
                await enqueueProviderCancel(tx, {
                    organizationId: ctx.organizationId,
                    provider: sub.provider,
                    providerSubscriptionId: sub.providerSubscriptionId,
                    atCycleEnd: false,
                });
            }
            await clearAddonsInTx(tx, sub.id);
            await tx.subscription.update({
                where: { id: sub.id },
                data: {
                    planId: target.id,
                    billingCycle: "month",
                    status: "ACTIVE",
                    paymentDueUntil: null,
                    provider: null,
                    providerSubscriptionId: null,
                    // The provider's customer is kept (17 Oct 2026).
                    currentPeriodEnd: null,
                    cancelAtPeriodEnd: false,
                    freeChosenAt: null,
                    pendingPlanId: null,
                    pendingFrom: null,
                    providerEventAt: null,
                },
            });
            await settleFreeLimitInTx(tx, ctx.organizationId);
            return now;
        });
    }

    /**
     * A paid plan: a new provider subscription on the plan's provider plan,
     * then the OPEN checkout that waits for its authorisation. A provider
     * subscription made for a checkout that couldn't be recorded is
     * cancelled again.
     */
    private async checkout(
        ctx: OrganizationContext,
        target: Plan,
        quote: ChangeQuote,
        view: ChangePlanQuoteView,
        now: Date,
        billTo: CheckoutBillTo = { billToState: null, billToGstin: null },
        coupon: PricingCoupon | null = null,
        /** The month's add-ons its order carries (`monthAddons`). */
        addons: { id: string; lines: AddonChargeLine[] } | null = null,
    ): Promise<ChangePlanResult> {
        // A closing or deleted business starts nothing that charges (#921);
        // asked again in the transaction that records the checkout.
        await assertBillingMayStart(prisma, ctx.organizationId);
        const kind = quote.kind as CheckoutKind;
        // A renewal is a scheduled change to the plan it's on (DEC-093).
        const stored = kind === "RENEW" ? "SCHEDULED" : kind;
        const oneTime = quote.payment === "ONE_TIME";
        const discounted = Boolean(coupon) && quote.discountCharges > 0;
        const providerPlan = await prisma.pricingProviderPlan.findUnique({
            where: {
                planId_provider: {
                    planId: target.id,
                    provider: CATALOGUE_BILLING_PROVIDER,
                },
            },
            select: { status: true, providerPlanId: true },
        });
        // Yearly rows get a provider plan only while yearly is offered.
        if (!providerPlan && view.cycle === "year") {
            throw new ConflictException(`${target.name} isn't offered yearly.`);
        }
        if (providerPlan?.status !== "SYNCED" || !providerPlan.providerPlanId) {
            throw new ConflictException(
                `${target.name} ${view.cycle === "year" ? "yearly" : "monthly"} can't be bought yet. Try again in a few minutes.`,
            );
        }

        const id = randomUUID();
        const expiresAt = couponCheckoutExpiresAt(
            checkoutExpiresAt(stored, quote.startAt, now),
            discounted ? coupon : null,
            now,
        );
        const provider = this.providers.get(CATALOGUE_BILLING_PROVIDER);
        const customer = await this.billingCustomer(ctx, billTo);
        // Every checkout's order or subscription is linked to the customer
        // of the billing profile the business is billed to (DEC-167: made
        // by a job when the profile was, made now if it hasn't been), so
        // the provider's dashboard shows who it bills from the start, paid
        // or not. A refusal leaves the notes and the window's prefill to
        // say it; a provider that can't answer stops here, as a
        // subscription made without the customer would have the provider
        // make a second one of its own.
        let customerId: string | null;
        try {
            customerId = await this.customers.idFor(
                billTo.billingProfileId ?? null,
            );
        } catch (error) {
            this.logger.warn(
                `billing_checkout_customer_failed org=${ctx.organizationId}: ${error instanceof Error ? error.message : "unknown"}`,
            );
            throw new ServiceUnavailableException(
                "We couldn't start the payment. Try again in a minute.",
            );
        }
        let made: {
            providerSubscriptionId: string;
            providerCustomerId?: string;
            authorisationUrl?: string;
        };
        try {
            if (oneTime) {
                // Yearly is one payment for the year (DEC-093): an order for
                // exactly what the quote says is due now, coupon and all —
                // no mandate, no provider plan, no Offer.
                if (!provider.orders) {
                    throw new ConflictException(
                        `${target.name} yearly can't be bought yet.`,
                    );
                }
                const order = await provider.orders.createOrder({
                    amountPaise: quote.payNowTotalPaise,
                    currency: target.currency,
                    reference: id,
                    organizationId: ctx.organizationId,
                    planKey: target.key,
                    customer,
                });
                made = { providerSubscriptionId: order.providerOrderId };
            } else {
                made = await provider.createSubscription({
                    planKey: target.key,
                    planId: target.id,
                    priceCents: target.priceCents,
                    currency: target.currency,
                    interval: target.interval,
                    organizationId: ctx.organizationId,
                    providerPlanId: providerPlan.providerPlanId,
                    startAt: quote.startAt,
                    // The charges one autopay approval covers on the
                    // target's version (DEC-161, 12 today); the business
                    // is asked to approve the next one before it runs out.
                    totalCount: quote.termCharges,
                    upfront:
                        quote.chargeNowTotalPaise > 0
                            ? {
                                  name:
                                      kind === "TRIAL"
                                          ? `${target.name}: first month`
                                          : `${target.name}: the rest of this period`,
                                  amountPaise: quote.chargeNowTotalPaise,
                              }
                            : null,
                    discount:
                        discounted && coupon
                            ? {
                                  code: coupon.code,
                                  amountPaise: quote.discountTotalPaise,
                                  charges: quote.discountCharges,
                                  razorpayOfferId: coupon.razorpayOfferId,
                              }
                            : null,
                    reference: id,
                    customer,
                    providerCustomerId: customerId,
                    // Past the checkout's life it can't be approved: a
                    // checkout Saroh gave up on never charges later.
                    expireBy: expiresAt,
                });
            }
        } catch (error) {
            if (error instanceof HttpException) throw error;
            this.logger.warn(
                `billing_checkout_provider_failed org=${ctx.organizationId}: ${error instanceof Error ? error.message : "unknown"}`,
            );
            // A provider that can't take a coupon off refuses it (U16):
            // Razorpay, a coupon without its Razorpay Offer.
            if (
                discounted &&
                error instanceof BillingProviderError &&
                error.kind === "REFUSED"
            ) {
                throw new CouponNotTaken(
                    "refused",
                    "That coupon can't be used with payments right now. Try without it.",
                    error.said,
                );
            }
            if (error instanceof BillingProviderError) {
                throw new ServiceUnavailableException(
                    "We couldn't start the payment. Try again in a minute.",
                );
            }
            throw error;
        }

        const cycle: BillingCycle =
            target.interval === "year" ? "year" : "month";
        const data: Prisma.BillingCheckoutUncheckedCreateInput = {
            id,
            organizationId: ctx.organizationId,
            planId: target.id,
            cycle,
            kind: stored,
            status: "OPEN",
            provider: CATALOGUE_BILLING_PROVIDER,
            providerSubscriptionId: made.providerSubscriptionId,
            providerPlanId: oneTime
                ? ONE_TIME_PAYMENT
                : providerPlan.providerPlanId,
            // The billing profile's customer (DEC-167), else what the
            // provider made.
            providerCustomerId: customerId ?? made.providerCustomerId ?? null,
            billingProfileId: billTo.billingProfileId ?? null,
            pricePaise: target.priceCents,
            chargeNowPaise: quote.chargeNowPaise,
            chargeNowGstPaise: quote.chargeNowGstPaise,
            couponId: discounted ? (coupon?.id ?? null) : null,
            discountPaise: discounted ? quote.discountPaise : 0,
            discountCharges: discounted ? quote.discountCharges : 0,
            startAt: stored === "NEW" ? null : quote.startAt,
            expiresAt,
            createdByUserId: ctx.userId,
            billToState: billTo.billToState,
            billToGstin: billTo.billToGstin,
        };
        let row: BillingCheckout;
        try {
            row = await prisma.$transaction(async (tx) => {
                await assertBillingMayStart(tx, ctx.organizationId);
                // Offers once per person, under the payer's locks (N3).
                if (stored === "TRIAL" || (discounted && coupon)) {
                    await holdPayerOffersInTx(
                        tx,
                        ctx.organizationId,
                        stored === "TRIAL",
                        now,
                    );
                }
                if (discounted && coupon) {
                    await takeCouponPlaceInTx(
                        tx,
                        coupon,
                        ctx.organizationId,
                        now,
                    );
                }
                await this.dropOpenCheckout(tx, ctx.organizationId);
                // The profile's customer brought up to date with what it
                // has now, details given here included.
                if (billTo.billingProfileId) {
                    await enqueueBillingProfileSync(
                        tx,
                        billTo.billingProfileId,
                    );
                }
                if (oneTime && addons) {
                    await holdMonthAddonChargesInTx(tx, {
                        organizationId: ctx.organizationId,
                        subscriptionId: addons.id,
                        provider: CATALOGUE_BILLING_PROVIDER,
                        providerOrderId: made.providerSubscriptionId,
                        lines: addons.lines,
                    });
                }
                return tx.billingCheckout.create({ data });
            });
        } catch (error) {
            // Not recorded: the provider subscription made for it must go
            // (an unpaid order simply lapses at the provider).
            await prisma.$transaction((tx) =>
                enqueueProviderCancel(tx, {
                    organizationId: ctx.organizationId,
                    provider: CATALOGUE_BILLING_PROVIDER,
                    providerSubscriptionId: made.providerSubscriptionId,
                    atCycleEnd: false,
                }),
            );
            if (prismaErrorCode(error) === "P2002") {
                throw new ConflictException(
                    "Another plan change started at the same moment. Reload and try again.",
                );
            }
            throw error;
        }
        return {
            kind,
            quote: view,
            checkout: checkoutView(row, target),
            authorisationUrl: made.authorisationUrl ?? null,
            handoff: await this.handoff(
                ctx,
                row,
                quote.payNowTotalPaise,
                target.currency,
            ),
        };
    }

    /**
     * A one-off charge that is no plan (a messaging top-up, #1241): an order
     * on Saroh's billing provider, made as a yearly plan's is — linked to
     * the billing profile's customer, refused until who is billed is whole
     * (owner, 17 Oct 2026) — with what the browser's window needs. Owner
     * only. `amountPaise` is GST included; `reference` is the caller's id.
     */
    async startOneOff(
        ctx: OrganizationContext,
        input: {
            amountPaise: number;
            reference: string;
            itemKey: string;
            /** The charge's currency; absent: rupees. */
            currency?: string;
        },
    ): Promise<{
        provider: string;
        providerOrderId: string;
        handoff: CheckoutHandoff | null;
    }> {
        authorize(ctx, "billing:manage");
        await assertSarohSells(ctx, new Date());
        await assertWorkspaceWrite(ctx.organizationId, "new");
        await assertBillingMayStart(prisma, ctx.organizationId);
        const party = await readBillingParty(prisma, ctx.organizationId);
        checkoutDetails(party, {}, { state: null, gstin: null });
        const billingProfileId = party.profile?.id ?? null;
        const provider = this.providers.get(CATALOGUE_BILLING_PROVIDER);
        if (!provider.orders) {
            throw new ConflictException("This can't be bought yet.");
        }
        const billTo = { billToGstin: null, billingProfileId };
        let customerId: string | null;
        let providerOrderId: string;
        try {
            customerId = await this.customers.idFor(billingProfileId);
            ({ providerOrderId } = await provider.orders.createOrder({
                amountPaise: input.amountPaise,
                currency: input.currency ?? "INR",
                reference: input.reference,
                organizationId: ctx.organizationId,
                planKey: input.itemKey,
                customer: await this.billingCustomer(ctx, billTo),
            }));
        } catch (error) {
            if (error instanceof HttpException) throw error;
            this.logger.warn(
                `billing_one_off_provider_failed org=${ctx.organizationId}: ${error instanceof Error ? error.message : "unknown"}`,
            );
            throw new ServiceUnavailableException(
                "We couldn't start the payment. Try again in a minute.",
            );
        }
        const handoff = await this.handoff(
            ctx,
            {
                provider: CATALOGUE_BILLING_PROVIDER,
                providerSubscriptionId: providerOrderId,
                providerPlanId: ONE_TIME_PAYMENT,
                providerCustomerId: customerId,
                billingProfileId,
                billToGstin: null,
                billToEmail: null,
                billToPhone: null,
            },
            input.amountPaise,
            input.currency ?? "INR",
        );
        return {
            provider: CATALOGUE_BILLING_PROVIDER,
            providerOrderId,
            handoff,
        };
    }

    /** An OPEN checkout is replaced by a new one. */
    private async dropOpenCheckout(tx: Tx, organizationId: string) {
        const open = await tx.billingCheckout.findMany({
            where: { organizationId, status: "OPEN" },
        });
        for (const c of open) {
            await tx.billingCheckout.update({
                where: { id: c.id },
                data: { status: "CANCELLED", endedReason: "replaced" },
            });
            // A month's order given up: its add-on lines go with it.
            await tx.subscriptionAddonCharge.updateMany({
                where: {
                    provider: c.provider,
                    providerSubscriptionId: c.providerSubscriptionId,
                    status: "SENT",
                },
                data: { status: "DROPPED" },
            });
            await enqueueProviderCancel(tx, {
                organizationId,
                provider: c.provider,
                providerSubscriptionId: c.providerSubscriptionId,
                atCycleEnd: false,
            });
        }
    }

    /** Every OPEN or SCHEDULED checkout given up, its provider side too. */
    private async dropLiveCheckouts(
        tx: Tx,
        organizationId: string,
        reason: string,
    ) {
        await dropLiveCheckoutsInTx(tx, organizationId, reason);
    }
}

/**
 * A scheduled change that lowers what the business pays: a plan that costs
 * less a month than the one it is on (the same plan on the other cycle, or
 * a renewal, is not).
 */
function lowersCharge(
    subscription: { plan: { priceCents: number; interval: string } } | null,
    target: { priceCents: number; interval: string },
): boolean {
    if (!subscription) return false;
    const monthly = (p: { priceCents: number; interval: string }) =>
        p.interval === "year" ? p.priceCents / 12 : p.priceCents;
    return monthly(target) < monthly(subscription.plan);
}

/**
 * When a checkout lapses: a day after it was made, and never after the date
 * an upgrade or a scheduled change starts (17 Oct 2026). Its quote — the
 * difference for what is left of the period, the date the old autopay is
 * told to stop — is only true until then; approved later, the old plan has
 * renewed and the business would pay twice for one period. A new plan (and
 * a first month, which starts a month ahead) keeps the day.
 */
export function checkoutExpiresAt(
    kind: string,
    startAt: Date | null,
    now: Date,
): Date {
    const day = new Date(now.getTime() + CHECKOUT_TTL_MS);
    if (kind === "NEW" || !startAt) return day;
    return startAt.getTime() < day.getTime() ? startAt : day;
}

/**
 * What a checkout records of who it bills: the state and GSTIN given at
 * checkout (U17; saved to the profile too), and the billing profile it is
 * made on (DEC-167).
 */
export interface CheckoutBillTo {
    billToState: string | null;
    billToGstin: string | null;
    billingProfileId?: string | null;
}

/**
 * The state and GSTIN given at checkout, checked before anything is made at
 * the provider: a state must be a GST state, and a GSTIN must check out and,
 * with a state, be registered there. A GSTIN alone gives its own state.
 */
export function checkoutBillTo(input: {
    billingState?: string | null;
    gstin?: string | null;
}): CheckoutBillTo {
    const typedState = nonEmpty(input.billingState);
    const state = typedState ? stateCode(typedState) : null;
    if (typedState && !state) {
        throw new BadRequestException(
            "Choose the state your business is registered in.",
        );
    }
    const gstin = nonEmpty(input.gstin)?.toUpperCase() ?? null;
    if (gstin) {
        const problem = gstinProblem(gstin, state);
        if (problem) throw new BadRequestException(problem);
    }
    return {
        billToState: state ?? (gstin ? gstin.slice(0, 2) : null),
        billToGstin: gstin,
    };
}

export function checkoutView(row: BillingCheckout, plan: Plan): CheckoutView {
    return {
        id: row.id,
        kind: row.kind,
        status: row.status,
        plan: {
            id: catalogPlanIdForKey(plan.key) ?? plan.key,
            name: plan.name,
            version: plan.version,
        },
        cycle: row.cycle,
        pricePaise: row.pricePaise,
        chargeNowPaise: row.chargeNowPaise,
        chargeNowGstPaise: row.chargeNowGstPaise,
        discountPaise: row.discountPaise,
        discountCharges: row.discountCharges,
        startAt: row.startAt?.toISOString() ?? null,
        expiresAt: row.expiresAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
        payment: isOneTime(row) ? "ONE_TIME" : "AUTOPAY",
    };
}

/**
 * What a checkout takes as it's paid, GST included, from what it kept: a
 * year paid once is its first charge (an upgrade, its difference); an
 * autopay checkout its first charge (NEW) or its upfront amount.
 */
/**
 * What a month's order carries for add-ons (`holdMonthAddonChargesInTx`),
 * tax included; zero for every other checkout.
 */
async function monthAddonsOnOrder(
    row: Pick<BillingCheckout, "provider" | "providerSubscriptionId"> & {
        plan: { currency: string };
    },
): Promise<number> {
    const rows = await prisma.subscriptionAddonCharge.findMany({
        where: {
            provider: row.provider,
            providerSubscriptionId: row.providerSubscriptionId,
            status: "SENT",
        },
        select: { quantity: true, unitPaise: true },
    });
    const sum = rows.reduce((t, r) => t + r.quantity * r.unitPaise, 0);
    return withTaxPaise(planTaxOf(row.plan.currency), sum);
}

export function payNowOf(
    row: BillingCheckout,
    currency: string | null = "INR",
): number {
    const first = withTaxPaise(
        planTaxOf(currency),
        row.pricePaise - (row.discountCharges > 0 ? row.discountPaise : 0),
    );
    const upfront = row.chargeNowPaise + row.chargeNowGstPaise;
    if (isOneTime(row)) return row.kind === "UPGRADE" ? upfront : first;
    return row.kind === "NEW" ? first : row.chargeNowPaise > 0 ? upfront : 0;
}
