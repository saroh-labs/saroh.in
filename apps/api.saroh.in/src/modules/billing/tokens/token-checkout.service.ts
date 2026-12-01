/**
 * Checkout on Saroh's own bills (billing map U7): a new plan, an upgrade,
 * packs, a downgrade, a removal and a move to Free, for a business whose
 * next checkout is on tokens (`tokensForNewCheckout`). Every amount is
 * `periodBill`'s, frozen by `freezeBillInTx`; the client names a plan, a
 * cycle, a quantity and how it wants to pay, nothing else.
 *
 * A paid change is one bill collected once: by a new autopay setup when
 * the autopay step has to rise (R15), else paid once. The order is made
 * between transactions, never inside one; a mid-cycle change applies on
 * capture, whatever the new token does. Removals and downgrades write
 * pending fields and charge nothing (`token-moves.ts`).
 */
import {
    BadRequestException,
    ConflictException,
    Inject,
    Injectable,
    Logger,
    NotFoundException,
    Optional,
    ServiceUnavailableException,
} from "@nestjs/common";
import type { SarohBill, SarohCharge, SarohMandate } from "@saroh/database";
import { prisma } from "@saroh/database";
import { autopayStepsOf, catalogPlanIdForKey } from "@saroh/pricing-catalog";

import type { OrganizationContext } from "../../../common/types/organization-context";
import {
    AuditAction,
    AuditOutcome,
    AuditService,
} from "../../audit/audit.service";
import { CommissionQueue } from "../../commission/commission-queue";
import { assertWorkspaceWrite } from "../../organizations/organization-lifecycle.gate";
import { allows } from "../../organizations/organization-policy";
import type { WindowLimiter } from "../../rate-limits/shared-window";
import { istDayOf, istStartOf } from "../bill-dates";
import { BillingCustomers } from "../billing-customer";
import type { BillingDetailsSent } from "../billing-details";
import {
    checkoutDetails,
    nonEmpty,
    readBillingParty,
} from "../billing-details";
import { assertBillingMayStart } from "../business-closing";
import type { CheckoutsView } from "../checkout-party";
import {
    assertMayChangeProfile,
    billingCustomer,
    dropOpenCheckout,
    profileOfAnother,
    saveBillingProfile,
} from "../checkout-party";
import { addonProblem, catalogueOfVersion } from "../offers";
import { periodBillSchema } from "../period-bill";
import { PlansService } from "../plans.service";
import type {
    BillingProviderFactory,
    BillingTokenCapability,
    CheckoutHandoff,
} from "../providers/billing-provider.port";
import {
    BILLING_PROVIDER_FACTORY,
    BillingProviderError,
} from "../providers/billing-provider.port";
import { assertSarohSells } from "../saroh-bills";
import { SarohInvoicesService } from "../saroh-invoices.service";
import { applyFreeBillInTx } from "./bill-capture";
import { freezeBillInTx } from "./bills";
import { limitPaymentStarts, paymentStartLimiter } from "./payment-starts";
import type { AutopaySetUpView } from "./token-autopay";
import { setUpAutopay } from "./token-autopay";
import type {
    AutopayChoice,
    CheckoutCollection,
    TokenChangeKind,
    TokenChangeResult,
    TokenQuoteView,
} from "./token-checkout-rules";
import {
    chooseOneTimeCollection,
    COUPON_FIRST_ONLY,
    globalCardsOff,
    plainRefusal,
    priced,
    sameCollection,
    sameHoldings,
    START_FAILED,
} from "./token-checkout-rules";
import { afterBillCaptured, confirmTokenCheckout } from "./token-confirm";
import { enqueueTokenSettleInTx } from "./token-job-queue";
import {
    cancelPendingInTx,
    dropUnbilledAddonsInTx,
    scheduleChangeInTx,
    toFreeInTx,
} from "./token-moves";
import type { Resolved } from "./token-quote";
import {
    addonsResolved,
    billOf,
    heldOf,
    paidSub,
    quoteOf,
    readSub,
    resolveChange,
    typedCoupon,
} from "./token-quote";
import {
    currentTokenInTx,
    failPendingSetupInTx,
    TOKEN_PROVIDER,
} from "./tokens";

/** U16's chooser, beside U7's (the contract names this file). */
export { chooseOneTimeCollection } from "./token-checkout-rules";

// ── Service ────────────────────────────────────────────────────────────

@Injectable()
export class TokenCheckoutService {
    private readonly logger = new Logger(TokenCheckoutService.name);
    private readonly customers: BillingCustomers;

    constructor(
        private readonly plans: PlansService,
        @Inject(BILLING_PROVIDER_FACTORY)
        private readonly providers: BillingProviderFactory,
        private readonly invoices: SarohInvoicesService,
        @Optional() private readonly audit?: AuditService,
        @Optional() private readonly commission?: CommissionQueue,
        /** A plan change or a pack that makes an order, per business (`payment-starts.ts`). */
        @Optional()
        private readonly startLimiter: WindowLimiter = paymentStartLimiter(),
    ) {
        this.customers = new BillingCustomers(providers, this.logger);
    }

    /** What a change would be and cost. Read-only; the caller authorised it. */
    async quote(
        ctx: OrganizationContext,
        input: {
            plan: string;
            cycle: "month" | "year";
            coupon?: string | null;
            autopay?: AutopayChoice | null;
            gstin?: string | null;
        },
        now: Date = new Date(),
    ): Promise<TokenQuoteView> {
        const r = await resolveChange(this.plans, ctx, input, now);
        return quoteOf(ctx, r, input, now);
    }

    /** The checkout bill waiting to be paid, as the old `current` read shows it. */
    async current(
        ctx: OrganizationContext,
        now: Date = new Date(),
    ): Promise<CheckoutsView> {
        const bill = await prisma.sarohBill.findFirst({
            where: {
                organizationId: ctx.organizationId,
                status: "OPEN",
                kind: { in: ["FIRST", "CHANGE"] },
                expiresAt: { gt: now },
            },
            include: {
                plan: true,
                charges: { where: { status: "ORDERED" } },
            },
        });
        const charge = bill?.charges[0];
        if (!bill || !charge?.providerOrderId) {
            return { open: null, scheduled: null, term: null };
        }
        const handoff = allows(ctx, "billing:manage")
            ? await this.windowFor(ctx, bill, charge)
            : null;
        const sub = await readSub(ctx.organizationId);
        return {
            open: {
                addons: packsBill(bill, sub),
                id: bill.id,
                kind: bill.kind === "FIRST" ? "NEW" : "UPGRADE",
                status: "OPEN",
                plan: {
                    id: catalogPlanIdForKey(bill.plan.key) ?? bill.plan.key,
                    name: bill.plan.name,
                    version: bill.plan.version,
                },
                cycle: bill.cycle,
                pricePaise: bill.subtotalPaise,
                chargeNowPaise: bill.taxablePaise,
                chargeNowGstPaise: bill.taxPaise,
                discountPaise: 0,
                discountCharges: 0,
                startAt: null,
                expiresAt: (bill.expiresAt ?? now).toISOString(),
                createdAt: bill.createdAt.toISOString(),
                payment: bill.collectBy === "SETUP" ? "AUTOPAY" : "ONE_TIME",
                handoff,
            },
            scheduled: null,
            term: null,
        };
    }

    /**
     * Change plan on tokens. The caller has authorised `billing:manage`,
     * asked `assertSarohKeeps` and counted coupon tries.
     */
    async changePlan(
        ctx: OrganizationContext,
        input: {
            plan: string;
            cycle: "month" | "year";
            coupon?: string | null;
            autopay?: AutopayChoice | null;
            billingState?: string | null;
            gstin?: string | null;
            confirmSharedProfile?: boolean | null;
        } & BillingDetailsSent,
        billTo: { billToState: string | null; billToGstin: string | null },
        now: Date = new Date(),
    ): Promise<TokenChangeResult> {
        const r = await resolveChange(this.plans, ctx, input, now);
        const quote = await quoteOf(ctx, r, input, now);
        switch (r.kind) {
            case "NONE": {
                // The plan held, chosen again: a move waiting for the cycle end is called off
                // (Y4), a move to Free too (owner, 30 Nov). Autopay ended with Free stays off.
                if (r.sub?.pendingPlanId) {
                    await prisma.$transaction((tx) =>
                        cancelPendingInTx(tx, ctx.organizationId, now),
                    );
                    return {
                        kind: r.kind,
                        quote,
                        billId: null,
                        effectiveOn: null,
                        handoff: null,
                    };
                }
                throw new ConflictException(
                    `You're already on ${r.target.name}.`,
                );
            }
            case "TO_FREE": {
                const effectiveOn = await prisma.$transaction((tx) =>
                    toFreeInTx(tx, ctx.organizationId, r.target.id, now),
                );
                await this.audit?.record({
                    action: AuditAction.PlanChange,
                    actorUserId: ctx.userId,
                    organizationId: ctx.organizationId,
                    targetType: "subscription",
                    targetId: r.sub?.id ?? ctx.organizationId,
                    outcome: AuditOutcome.Success,
                    metadata: {
                        from: r.sub?.plan.name ?? null,
                        to: r.target.name,
                        at: effectiveOn,
                    },
                    actorRoleKey: ctx.roleKey,
                });
                return {
                    kind: r.kind,
                    quote,
                    billId: null,
                    effectiveOn,
                    handoff: null,
                };
            }
            case "SCHEDULED": {
                const effectiveOn = await prisma.$transaction((tx) =>
                    scheduleChangeInTx(
                        tx,
                        ctx.organizationId,
                        { planRowId: r.target.id },
                        now,
                    ),
                );
                return {
                    kind: r.kind,
                    quote,
                    billId: null,
                    effectiveOn,
                    handoff: null,
                };
            }
        }
        const coupon = await typedCoupon(
            ctx.organizationId,
            input.coupon,
            billOf(r).kind,
        );
        if (coupon.refused) {
            throw new BadRequestException({
                message: COUPON_FIRST_ONLY,
                details: { field: "coupon" },
            });
        }
        const profileId = await this.readyToCharge(ctx, input, billTo, now);
        // Quoted again once the details are saved: the freeze reads the same payer (review #6).
        const saved = await quoteOf(
            ctx,
            r,
            { coupon: input.coupon, autopay: input.autopay },
            now,
        );
        return this.start(ctx, r, saved, {
            couponCode: coupon.code,
            autopay: input.autopay ?? "UPI",
            billingProfileId: profileId,
            now,
        });
    }

    /**
     * Hold `quantity` of an add-on (switch point 3): more is a CHANGE bill
     * with the new holdings; fewer waits for the cycle start (R3); the
     * same is nothing. The caller has authorised `billing:manage`.
     */
    async setAddon(
        ctx: OrganizationContext,
        addonId: string,
        quantity: number,
        autopay: AutopayChoice | null | undefined,
        now: Date = new Date(),
    ): Promise<TokenChangeResult | null> {
        const sub = await readSub(ctx.organizationId);
        if (!paidSub(sub) || !sub) {
            throw new ConflictException("Add-ons come with a paid plan.");
        }
        const held = sub.addons.find((a) => a.addonId === addonId);
        const holding = held?.quantity ?? 0;
        // A yearly plan's packs with no add-on cycle running are unpaid (U16 Y3b): any
        // quantity is a FIRST add-on bill for what is then held, and none drops them now.
        const unbilled =
            sub.billingCycle === "year" &&
            (sub.addonPeriodEnd?.getTime() ?? 0) <= now.getTime();
        const addons = [
            ...heldOf(sub).filter((a) => a.addonId !== addonId),
            { addonId, quantity },
        ].filter((a) => a.quantity > 0);
        if (unbilled && addons.length === 0) {
            await prisma.$transaction((tx) =>
                dropUnbilledAddonsInTx(tx, ctx.organizationId),
            );
            return null;
        }
        // Fewer waits for the cycle start; the same again undoes a removal asked earlier.
        if (!unbilled && quantity <= holding) {
            if (
                quantity === holding &&
                (held?.pendingQuantity ?? null) === null
            ) {
                return null;
            }
            await prisma.$transaction((tx) =>
                scheduleChangeInTx(
                    tx,
                    ctx.organizationId,
                    { addonId, quantity },
                    now,
                ),
            );
            return null;
        }
        const planId = catalogPlanIdForKey(sub.plan.key);
        const catalog = await catalogueOfVersion(prisma, sub.plan.version);
        const addon = catalog?.addons.find((a) => a.id === addonId);
        if (!catalog || !planId || !addon) {
            throw new NotFoundException(
                `There's no add-on "${addonId}" on ${sub.plan.name}.`,
            );
        }
        const problem = addonProblem(catalog, planId, addon, quantity);
        if (problem) {
            throw new BadRequestException({
                message: problem,
                details: { field: "quantity" },
            });
        }
        const base = {
            target: { ...sub.plan, hidden: false },
            planId,
            row: sub.plan,
            catalog,
            sub,
        };
        // A yearly plan's packs are their own monthly stream (U16 A1, A2).
        const r: Resolved =
            sub.billingCycle === "year"
                ? addonsResolved(base, addons, now)
                : { ...base, addons, kind: "CHANGE" };
        const quote = await quoteOf(ctx, r, { autopay }, now);
        const profileId = await this.readyToCharge(
            ctx,
            {},
            { billToState: null, billToGstin: null },
            now,
        );
        return this.start(ctx, r, quote, {
            autopay: autopay ?? "UPI",
            billingProfileId: profileId,
            now,
        });
    }

    /** Set up or replace autopay with nothing owed: the ₹1 check (U16, R27). */
    setUpAutopay(
        ctx: OrganizationContext,
        input: { method: "UPI" | "CARD" },
        now: Date = new Date(),
    ): Promise<AutopaySetUpView> {
        return setUpAutopay(ctx, input, now, {
            tokens: () => this.tokens(),
            customerId: (id) => this.customerId(id),
            keyId: this.providers.get(TOKEN_PROVIDER).publicKey?.() ?? null,
        });
    }

    // ── Steps ──────────────────────────────────────────────────────────
    private async readyToCharge(
        ctx: OrganizationContext,
        input: BillingDetailsSent & { confirmSharedProfile?: boolean | null },
        billTo: { billToState: string | null; billToGstin: string | null },
        now: Date,
    ): Promise<string> {
        await assertSarohSells(ctx, now);
        await assertWorkspaceWrite(ctx.organizationId, "new");
        await assertBillingMayStart(prisma, ctx.organizationId);
        const party = await readBillingParty(prisma, ctx.organizationId);
        const details = checkoutDetails(party, input, {
            state: billTo.billToState,
            gstin: billTo.billToGstin,
        });
        const profileId = party.profile?.id;
        if (!profileId) throw new Error("checkoutDetails passed no profile");
        if (Object.keys(details.profile).length) {
            await assertMayChangeProfile(
                ctx,
                profileId,
                input.confirmSharedProfile === true,
            );
            await saveBillingProfile(
                this.audit,
                ctx,
                profileId,
                details.profile,
            );
        }
        return profileId;
    }

    /** A paid kind: freeze, the mandate for a setup, the order, the handoff. */
    private async start(
        ctx: OrganizationContext,
        r: Resolved,
        quote: TokenQuoteView,
        s: {
            couponCode?: string;
            autopay: AutopayChoice;
            billingProfileId: string;
            now: Date;
        },
    ): Promise<TokenChangeResult> {
        const { organizationId } = ctx;
        const { now } = s;
        await limitPaymentStarts(this.startLimiter, organizationId, now);
        const { kind, stream, cycle, addons } = billOf(r);
        const catalog = await catalogueOfVersion(prisma, r.row.version);
        const steps = catalog ? autopayStepsOf(catalog) : [];
        const party = await readBillingParty(prisma, organizationId);
        const hasPhone = Boolean(nonEmpty(party.profile?.phone));
        const couponId = s.couponCode
            ? ((
                  await prisma.pricingCoupon.findUnique({
                      where: { code: s.couponCode.toUpperCase() },
                      select: { id: true },
                  })
              )?.id ?? null)
            : null;

        // 1–2. An earlier checkout: the same one again, or one in the way.
        const open = await prisma.sarohBill.findFirst({
            where: {
                organizationId,
                status: "OPEN",
                kind: { in: ["FIRST", "CHANGE"] },
            },
            include: { charges: { include: { mandate: true } } },
            orderBy: { createdAt: "desc" },
        });
        const live = open?.charges.find(
            (c) => c.status === "ORDERED" || c.status === "CREATED",
        );
        if (open && live) {
            const { current } = await currentTokenInTx(prisma, organizationId);
            const same =
                open.kind === kind &&
                open.stream === stream &&
                open.planId === r.row.id &&
                (open.expiresAt?.getTime() ?? 0) > now.getTime() &&
                open.couponId === couponId &&
                sameHoldings(periodBillSchema.parse(open.bill), addons) &&
                sameCollection(open, live, {
                    kind,
                    autopay: s.autopay,
                    current,
                    hasPhone,
                    steps,
                });
            if (same) {
                return live.status === "ORDERED"
                    ? this.result(ctx, r.kind, quote, open, live)
                    : this.order(ctx, r.kind, quote, open, live, live.mandate);
            }
            await this.clearInTheWay(ctx, open, live, now);
        }

        // 3. Transaction A: the freeze, and the setup's token row.
        const customerId = await this.customerId(s.billingProfileId);
        let chosen: CheckoutCollection | null = null;
        const made = await prisma.$transaction(async (tx) => {
            await assertBillingMayStart(tx, organizationId);
            // An old-path checkout given up (its provider cancel job as today).
            await dropOpenCheckout(tx, organizationId);
            const { current } = await currentTokenInTx(tx, organizationId);
            const frozen = await freezeBillInTx(
                tx,
                {
                    organizationId,
                    kind,
                    stream,
                    target: { planId: r.planId, cycle, addons },
                    changeOn: istDayOf(now),
                    couponCode: s.couponCode,
                    now,
                },
                (pb) => {
                    chosen = priced(() =>
                        chooseOneTimeCollection({
                            bill: pb,
                            kind,
                            autopay: s.autopay,
                            current,
                            hasPhone,
                            steps,
                        }),
                    );
                    return { collectBy: chosen.collectBy };
                },
            );
            if (frozen.bill.totalPaise === 0) {
                await applyFreeBillInTx(tx, frozen.bill.id, now, this.invoices);
                return { bill: frozen.bill, charge: null, mandate: null };
            }
            const choice = chosen;
            if (!frozen.charge || !choice)
                throw new Error("a checkout bill has its charge");
            if (choice.collectBy !== "SETUP") {
                return {
                    bill: frozen.bill,
                    charge: frozen.charge,
                    mandate: null,
                };
            }
            if (!customerId || !choice.method || !choice.stepPaise) {
                throw new ServiceUnavailableException(START_FAILED);
            }
            const { pending } = await currentTokenInTx(tx, organizationId);
            if (pending) {
                const setup = pending.setupBillId
                    ? await tx.sarohBill.findUnique({
                          where: { id: pending.setupBillId },
                          select: { status: true },
                      })
                    : null;
                if (setup?.status !== "OPEN") {
                    await failPendingSetupInTx(
                        tx,
                        pending.id,
                        "setup_replaced",
                        now,
                    );
                }
            }
            const mandate = await tx.sarohMandate.create({
                data: {
                    organizationId,
                    billingProfileId: s.billingProfileId,
                    provider: TOKEN_PROVIDER,
                    providerCustomerId: customerId,
                    method: choice.method,
                    maxAmountPaise: choice.stepPaise,
                    currency: "INR",
                    frequency: "MONTHLY",
                    startAt: istStartOf(istDayOf(frozen.bill.cycleEnd)),
                    setupBillId: frozen.bill.id,
                    setupExpiresAt: new Date(now.getTime() + DAY_MS),
                },
            });
            await enqueueTokenSettleInTx(
                tx,
                mandate.id,
                mandate.setupExpiresAt,
            );
            const charge = await tx.sarohCharge.update({
                where: { id: frozen.charge.id },
                data: { mandateId: mandate.id },
            });
            return { bill: frozen.bill, charge, mandate };
        });
        if (!made.charge) {
            // A bill of 0, paid on freezing: what follows a capture follows it.
            await afterBillCaptured(made.bill.id, now);
            return {
                kind: r.kind,
                quote,
                billId: made.bill.id,
                effectiveOn: null,
                handoff: null,
            };
        }
        // 4–5.
        return this.order(
            ctx,
            r.kind,
            quote,
            made.bill,
            made.charge,
            made.mandate,
        );
    }

    /**
     * The open checkout given up before its payment window opened (the
     * pack checkout's Cancel): its charge abandoned, its setup with it, so
     * "Your plan" says nothing is waiting. One already paid is confirmed
     * instead, and one still going through is left (both refused). None
     * open is nothing (false). The caller has authorised `billing:manage`.
     */
    async abandon(
        ctx: OrganizationContext,
        now: Date = new Date(),
    ): Promise<boolean> {
        const open = await prisma.sarohBill.findFirst({
            where: {
                organizationId: ctx.organizationId,
                status: "OPEN",
                kind: { in: ["FIRST", "CHANGE"] },
            },
            include: { charges: { include: { mandate: true } } },
            orderBy: { createdAt: "desc" },
        });
        const live = open?.charges.find(
            (c) => c.status === "ORDERED" || c.status === "CREATED",
        );
        if (!open || !live) return false;
        await this.clearInTheWay(ctx, open, live, now);
        return true;
    }

    /** An earlier checkout's charge that isn't this request's, let go (or found paid). */
    private async clearInTheWay(
        ctx: OrganizationContext,
        bill: SarohBill,
        charge: SarohCharge & { mandate: SarohMandate | null },
        now: Date,
    ): Promise<void> {
        if (charge.status === "ORDERED" && charge.providerOrderId) {
            let found;
            try {
                found = await this.tokens().findCharge({
                    organizationId: ctx.organizationId,
                    providerOrderId: charge.providerOrderId,
                });
            } catch (error) {
                if (error instanceof BillingProviderError) {
                    throw new ServiceUnavailableException(START_FAILED);
                }
                throw error;
            }
            if (found.status === "SUCCEEDED") {
                await confirmTokenCheckout(
                    ctx,
                    { razorpay_order_id: charge.providerOrderId },
                    now,
                    {
                        tokens: this.tokens(),
                        invoices: this.invoices,
                        commission: this.commission,
                        allowed: true,
                    },
                );
                throw new ConflictException({
                    message: "That payment already went through.",
                    details: { reason: "already-paid", billId: bill.id },
                });
            }
            if (found.status === "PENDING") {
                throw new ConflictException({
                    message:
                        "A payment for your last checkout is still going through. Try again in a minute.",
                    details: { reason: "payment-pending" },
                });
            }
        }
        // Never paid (or no order was made): abandoned, its setup with it.
        await prisma.$transaction(async (tx) => {
            await tx.sarohCharge.updateMany({
                where: {
                    id: charge.id,
                    status: { in: ["CREATED", "ORDERED"] },
                },
                data: { status: "ABANDONED", finalAt: now },
            });
            if (charge.mandateId) {
                await failPendingSetupInTx(
                    tx,
                    charge.mandateId,
                    "setup_replaced",
                    now,
                );
            }
        });
    }

    /** Steps 4–5: the order (no transaction), then the charge ORDERED. */
    private async order(
        ctx: OrganizationContext,
        kind: TokenChangeKind,
        quote: TokenQuoteView,
        bill: SarohBill,
        charge: SarohCharge,
        mandate: SarohMandate | null,
    ): Promise<TokenChangeResult> {
        const tokens = this.tokens();
        let orderId: string;
        try {
            if (charge.kind === "SETUP" && mandate) {
                const plan = await prisma.plan.findUnique({
                    where: { id: bill.planId },
                    select: { name: true },
                });
                const party = await readBillingParty(
                    prisma,
                    ctx.organizationId,
                    bill.billingProfileId,
                );
                orderId = (
                    await tokens.createSetup({
                        organizationId: ctx.organizationId,
                        purpose: { billId: bill.id, attempt: charge.attempt },
                        method: mandate.method as "UPI" | "CARD",
                        providerCustomerId: mandate.providerCustomerId ?? "",
                        customerPhone: nonEmpty(party.profile?.phone),
                        firstAmountPaise: bill.totalPaise,
                        maxAmountPaise: mandate.maxAmountPaise,
                        startAt: mandate.startAt,
                        description: `Saroh ${plan?.name ?? ""} plan`.replace(
                            "  ",
                            " ",
                        ),
                    })
                ).setupOrderId;
            } else {
                orderId = (
                    await tokens.createBillOrder({
                        organizationId: ctx.organizationId,
                        billId: bill.id,
                        attempt: charge.attempt,
                        amountPaise: bill.totalPaise,
                        currency: bill.currency,
                    })
                ).providerOrderId;
            }
        } catch (error) {
            if (!(error instanceof BillingProviderError)) throw error;
            this.logger.warn(
                `saroh_checkout_order_failed org=${ctx.organizationId} bill=${bill.id} kind=${error.kind}`,
            );
            if (error.kind === "UNKNOWN") {
                // The charge stays CREATED: the next try asks by the same receipt.
                throw new ServiceUnavailableException(START_FAILED);
            }
            const now = new Date();
            await prisma.$transaction(async (tx) => {
                await tx.sarohCharge.updateMany({
                    where: { id: charge.id, status: "CREATED" },
                    data: {
                        status: "FAILED",
                        failureReason: "provider_refused",
                        finalAt: now,
                    },
                });
                if (mandate)
                    await failPendingSetupInTx(
                        tx,
                        mandate.id,
                        "setup_refused",
                        now,
                    );
            });
            // Dollars are taken by international cards only: off in Razorpay's test mode.
            if (bill.currency !== "INR") throw globalCardsOff();
            throw new ConflictException({
                message: plainRefusal(error.message) ?? START_FAILED,
                details: { reason: "provider-refused" },
            });
        }
        const ordered = await prisma.$transaction(async (tx) => {
            await tx.sarohCharge.updateMany({
                where: { id: charge.id, status: "CREATED" },
                data: { status: "ORDERED", providerOrderId: orderId },
            });
            if (mandate) {
                await tx.sarohMandate.update({
                    where: { id: mandate.id },
                    data: { setupOrderId: orderId },
                });
            }
            return tx.sarohCharge.findUniqueOrThrow({
                where: { id: charge.id },
            });
        });
        return this.result(ctx, kind, quote, bill, ordered);
    }

    private async result(
        ctx: OrganizationContext,
        kind: TokenChangeKind,
        quote: TokenQuoteView,
        bill: SarohBill,
        charge: SarohCharge,
    ): Promise<TokenChangeResult> {
        return {
            kind,
            quote,
            billId: bill.id,
            effectiveOn: null,
            handoff: await this.windowFor(ctx, bill, charge),
        };
    }

    /** What opens Razorpay's window on this bill's order. Never `billingNotes()`. */
    private async windowFor(
        ctx: OrganizationContext,
        bill: Pick<
            SarohBill,
            "id" | "totalPaise" | "currency" | "billingProfileId"
        >,
        charge: Pick<SarohCharge, "kind" | "providerOrderId" | "mandateId">,
    ): Promise<CheckoutHandoff | null> {
        const keyId = this.providers.get(TOKEN_PROVIDER).publicKey?.() ?? null;
        if (!keyId || !charge.providerOrderId) return null;
        const customer = await billingCustomer(ctx, {
            billingProfileId: bill.billingProfileId,
            billToGstin: null,
        });
        const theirs = await profileOfAnother(
            ctx,
            customer.billingProfileId ?? null,
        );
        const mandate = charge.mandateId
            ? await prisma.sarohMandate.findUnique({
                  where: { id: charge.mandateId },
                  select: { providerCustomerId: true },
              })
            : null;
        return {
            provider: TOKEN_PROVIDER,
            keyId,
            subscriptionId: null,
            orderId: charge.providerOrderId,
            amountPaise: bill.totalPaise,
            currency: bill.currency,
            cardOnly: bill.currency !== "INR",
            prefill: {
                name: customer.name,
                email: theirs ? null : customer.email,
                contact: theirs ? null : customer.contact,
            },
            customerId:
                mandate?.providerCustomerId ??
                (await this.customerId(bill.billingProfileId).catch(
                    () => null,
                )),
            recurring: charge.kind === "SETUP",
            notes: { saroh_bill: bill.id },
        };
    }

    private async customerId(
        billingProfileId: string | null,
    ): Promise<string | null> {
        try {
            return await this.customers.idFor(billingProfileId);
        } catch (error) {
            this.logger.warn(
                `saroh_checkout_customer_failed profile=${billingProfileId ?? "none"}: ${error instanceof Error ? error.name : "unknown"}`,
            );
            throw new ServiceUnavailableException(START_FAILED);
        }
    }

    private tokens(): BillingTokenCapability {
        const tokens = this.providers.get(TOKEN_PROVIDER).tokens;
        if (!tokens) throw new ServiceUnavailableException(START_FAILED);
        return tokens;
    }
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** A bill for packs on the plan it's on: a yearly plan's ADDONS stream, or a CHANGE that keeps plan and cycle. */
export function packsBill(
    bill: Pick<SarohBill, "stream" | "kind" | "planId" | "cycle">,
    sub: { planId: string; billingCycle: string } | null,
): boolean {
    if (bill.stream === "ADDONS") return true;
    return (
        bill.kind === "CHANGE" &&
        sub !== null &&
        bill.planId === sub.planId &&
        bill.cycle === sub.billingCycle
    );
}
