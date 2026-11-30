/**
 * Who a checkout bills and what the provider's window is given (billing
 * map U7, moved out of `checkout.service.ts`): shared by the old path's
 * `CheckoutService` and the token path's `TokenCheckoutService`. Module
 * functions; each takes what it needs (the provider factory, the audit
 * service) as an argument.
 */
import { ConflictException } from "@nestjs/common";
import type { BillingCheckout, Prisma } from "@saroh/database";
import { prisma } from "@saroh/database";

import { prismaErrorCode } from "../../common/prisma-errors";
import type { OrganizationContext } from "../../common/types/organization-context";
import type { AuditService } from "../audit/audit.service";
import { AuditAction, AuditOutcome } from "../audit/audit.service";
import { stateName } from "../invoices/gst-states";
import type {
    BillingDetail,
    BillingParty,
    CheckoutDetails,
} from "./billing-details";
import {
    addressComplete,
    billingEmail,
    billingName,
    missingBillingDetails,
    nonEmpty,
    readBillingParty,
} from "./billing-details";
import { enqueueBillingProfileSync } from "./billing-profile-sync";
import { BILLING_EMAIL_TAKEN } from "./billing-profiles.service";
import { isOneTime } from "./billing-term";
import type { ChangeKind, PaymentKind } from "./checkout-quote";
import { profileSwitchStateInTx, renewalProfileOf } from "./profile-switch";
import { enqueueProviderCancel } from "./provider-cancel.job";
import type {
    BillingCustomer,
    BillingProvider,
    BillingProviderFactory,
    CheckoutHandoff,
} from "./providers/billing-provider.port";
import { billingNotes } from "./providers/razorpay.provider";

type Tx = Prisma.TransactionClient;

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

/** `GET …/billing/checkout`: the checkouts still in play. */
export interface CheckoutsView {
    /**
     * Waiting for the business to pay; `handoff` reopens the same payment
     * (never a second mandate) when the provider has a window.
     */
    open:
        | (CheckoutView & {
              handoff: CheckoutHandoff | null;
              /** Packs for the plan it's on, not a move (Saroh's own bills). */
              addons?: boolean;
          })
        | null;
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

/**
 * The quote's word on who is billed: the billing profile (its id and legal
 * name; null when the business has none, and must be given one before a
 * paid checkout), what is missing, and a phone.
 */
export function billingDetailsView(party: BillingParty): {
    registeredAddress: boolean;
    billingDetails: {
        profile: { id: string; legalName: string } | null;
        missing: BillingDetail[];
        phone: boolean;
    };
} {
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

/** A checkout refused for changing another owner's billing profile. */
export const PROFILE_NOT_YOURS =
    "This billing profile is another owner's, so only they can change it. Choose one of your own profiles in Plan & billing.";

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

/**
 * What the browser opens the provider's checkout window with: the
 * provider's public key, the subscription or order, and the billing
 * profile's email and phone, pre-filled. Null when the provider has no
 * window (its page link is used instead).
 */
export async function handoff(
    providers: BillingProviderFactory,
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
        provider = providers.get(row.provider);
    } catch {
        // A provider no longer known: the page link, if any, is the way.
        return null;
    }
    const keyId = provider.publicKey?.() ?? null;
    if (!keyId) return null;
    const customer = await billingCustomer(ctx, row);
    const oneTime = isOneTime(row);
    // Another owner's profile (a co-owner paying for a business billed
    // to it): its email, phone, GSTIN and address stay its owner's
    // (R2), so the window is prefilled with none of them and the notes
    // name only the profile and the business.
    const theirs = await profileOfAnother(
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
export async function profileOfAnother(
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
export async function billingCustomer(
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

/**
 * Who a change is billed to: the business's billing profile, or —
 * for a change that starts at the renewal while the business is
 * moving to another profile then (U6) — that one, so one scheduled
 * checkout carries both (`profile-switch.ts`).
 */
export async function partyFor(
    organizationId: string,
    kind: ChangeKind,
): Promise<BillingParty> {
    const atRenewal = kind === "SCHEDULED" || kind === "RENEW";
    const moving = atRenewal
        ? renewalProfileOf(await profileSwitchStateInTx(prisma, organizationId))
        : null;
    return readBillingParty(prisma, organizationId, moving);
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
export async function assertMayChangeProfile(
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
export async function saveBillingProfile(
    audit: AuditService | undefined,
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
    await audit?.record({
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

/** An OPEN checkout is replaced by a new one. */
export async function dropOpenCheckout(tx: Tx, organizationId: string) {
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
