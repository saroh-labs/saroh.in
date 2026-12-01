/**
 * Back from Razorpay's window on a token checkout (billing map U7, switch
 * point 2): the order is asked about, and a payment it took is applied to
 * its bill by the same `applyBillCaptureInTx` the webhook and reconcile
 * use, so whichever lands first applies it and the rest change nothing.
 * Then `afterBillCaptured`, the token rules after a capture.
 *
 * Only the business's own charge is ever asked about: the organization
 * comes from the request's context; another's order id finds nothing.
 */
import { BadRequestException, ConflictException, Logger } from "@nestjs/common";
import { prisma } from "@saroh/database";
import { catalogPlanIdForKey } from "@saroh/pricing-catalog";

import type { OrganizationContext } from "../../../common/types/organization-context";
import type { CommissionQueue } from "../../commission/commission-queue";
import type { IstDay } from "../bill-dates";
import { addDays } from "../bill-dates";
import { raiseBillingActionInTx } from "../billing-actions";
import { billingAlerts } from "../billing-alert";
import { rupees } from "../double-charge";
import { periodBillSchema } from "../period-bill";
import type {
    BillingTokenCapability,
    FoundTokenCharge,
} from "../providers/billing-provider.port";
import type { SarohInvoicesService } from "../saroh-invoices.service";
import { holdXactLock } from "../xact-lock";
import type { CaptureOutcome } from "./bill-capture";
import { applyBillCaptureInTx, capturedFactsOf } from "./bill-capture";
import { mergeAfterAddonPaidInTx } from "./bill-to-pay";
import { billingCycleLock } from "./bills";
import { applyMandateCheckCaptureInTx } from "./token-check";
import type { TokenQuoteView } from "./token-checkout-rules";
import { day } from "./token-checkout-rules";
import { packsNext } from "./token-quote";
import { currentTokenInTx, markTokenForCancelInTx } from "./tokens";

export { applyMandateCheckCaptureInTx } from "./token-check";

const logger = new Logger("TokenConfirm");

/**
 * `POST …/billing/checkout/confirm`: where the business's checkout stands.
 *
 * - `completed`: it's on the plan now.
 * - `scheduled`: authorised (or paid ahead) and starting on `startAt`.
 * - `waiting`: the provider hasn't seen it paid or authorised yet — the
 *   page keeps checking for a short while, and never offers a second
 *   checkout meanwhile.
 * - `failed`: the provider says it was declined or ended; nothing changed.
 * - `none`: no checkout is waiting (it already went through, or none was
 *   started); the page reads the plan again.
 */
export interface ConfirmView {
    state: "completed" | "scheduled" | "waiting" | "failed" | "none";
    plan: { id: string; name: string } | null;
    startAt: string | null;
}

/** What Razorpay's handler hands back to the page; every field optional. */
export interface CheckoutReturn {
    razorpay_order_id?: string;
    razorpay_payment_id?: string;
    razorpay_signature?: string;
}

export interface TokenConfirmView extends ConfirmView {
    billId: string | null;
    /** Never "on" before `token.confirmed` (U9). */
    autopay: "SETTING_UP" | "UNCHANGED" | "OFF" | null;
    nextBill: { on: IstDay; totalPaise: number } | null;
    refunding: boolean;
    /** The one line the page says (COPY). */
    message: string | null;
    /**
     * The payment this visit takes next (U16 Y3, Y1): a yearly plan paid
     * with packs held and no add-on cycle running; the page offers it at
     * once (the add-ons PUT with the quantity held starts it).
     */
    next: { kind: "ADDONS"; quote: TokenQuoteView } | null;
}

export interface ConfirmDeps {
    tokens: BillingTokenCapability;
    invoices: SarohInvoicesService;
    commission?: CommissionQueue;
    /** Under the per-business limit on provider look-ups; past it, `waiting`. */
    allowed: boolean;
}

const nothing = (
    state: ConfirmView["state"],
    over: Partial<TokenConfirmView> = {},
): TokenConfirmView => ({
    state,
    plan: null,
    startAt: null,
    billId: null,
    autopay: null,
    nextBill: null,
    refunding: false,
    message: null,
    next: null,
    ...over,
});

/** Confirm a token checkout. The caller has authorised `billing:manage` and asked `assertSarohKeeps`. */
export async function confirmTokenCheckout(
    ctx: OrganizationContext,
    returned: CheckoutReturn,
    now: Date,
    deps: ConfirmDeps,
): Promise<TokenConfirmView> {
    // 2. Which charge: the order returned, else the open checkout's.
    const charge = returned.razorpay_order_id
        ? await prisma.sarohCharge.findFirst({
              where: {
                  organizationId: ctx.organizationId,
                  providerOrderId: returned.razorpay_order_id,
              },
              include: { bill: { include: { plan: true } } },
          })
        : await prisma.sarohCharge.findFirst({
              where: {
                  organizationId: ctx.organizationId,
                  status: "ORDERED",
                  bill: { status: "OPEN", kind: { in: ["FIRST", "CHANGE"] } },
              },
              include: { bill: { include: { plan: true } } },
              orderBy: { createdAt: "desc" },
          });
    if (!charge?.providerOrderId) {
        // Set up autopay's ₹1 check (U16): a setup order with no bill.
        const check = await prisma.sarohMandate.findFirst({
            where: {
                organizationId: ctx.organizationId,
                setupBillId: null,
                ...(returned.razorpay_order_id
                    ? { setupOrderId: returned.razorpay_order_id }
                    : { status: "PENDING", setupOrderId: { not: null } }),
            },
            orderBy: { createdAt: "desc" },
        });
        return check?.setupOrderId
            ? confirmMandateCheck(ctx, check.setupOrderId, returned, deps)
            : nothing("none");
    }
    const { bill } = charge;
    const plan = {
        id: catalogPlanIdForKey(bill.plan.key) ?? bill.plan.key,
        name: bill.plan.name,
    };
    const base = { plan, billId: bill.id };

    // 3. A returned payment is checked before anything is asked or written.
    if (returned.razorpay_payment_id || returned.razorpay_signature) {
        const ok = await deps.tokens.verifyReturn({
            providerOrderId: charge.providerOrderId,
            providerPaymentId: returned.razorpay_payment_id ?? "",
            signature: returned.razorpay_signature ?? "",
        });
        if (!ok)
            throw new BadRequestException("We couldn't check that payment.");
    }

    // 4.
    if (!deps.allowed) return nothing("waiting", base);
    let found: FoundTokenCharge;
    try {
        found = await deps.tokens.findCharge({
            organizationId: ctx.organizationId,
            providerOrderId: charge.providerOrderId,
        });
    } catch (error) {
        logger.warn(
            `saroh_confirm_lookup_failed org=${ctx.organizationId} bill=${bill.id}: ${error instanceof Error ? error.name : "unknown"}`,
        );
        return nothing("waiting", base);
    }
    if (found.status === "FAILED") return nothing("failed", base);
    if (
        found.status !== "SUCCEEDED" ||
        !found.providerPaymentId ||
        typeof found.amountPaise !== "number"
    ) {
        return nothing("waiting", base);
    }
    if (
        returned.razorpay_payment_id &&
        returned.razorpay_payment_id !== found.providerPaymentId
    ) {
        throw new ConflictException(
            "That payment doesn't belong to this checkout.",
        );
    }

    // 5. The payment's facts first, outside the transaction, as the webhook brings them.
    const providerOrderId = charge.providerOrderId;
    const providerPaymentId = found.providerPaymentId;
    const amountPaise = found.amountPaise;
    let read: Awaited<ReturnType<typeof capturedFactsOf>>;
    try {
        read = await capturedFactsOf(
            deps.tokens,
            ctx.organizationId,
            providerPaymentId,
        );
    } catch (error) {
        logger.warn(
            `saroh_confirm_facts_failed org=${ctx.organizationId} bill=${bill.id}: ${error instanceof Error ? error.name : "unknown"}`,
        );
        return nothing("waiting", base);
    }
    const outcome: CaptureOutcome = await prisma.$transaction((tx) =>
        applyBillCaptureInTx(
            tx,
            {
                providerOrderId,
                providerPaymentId,
                amountPaise,
                currency: found.currency ?? bill.currency,
                capturedAt: now,
                paidAt: read.paidAt,
                method: read.method,
                via: "CONFIRM",
                facts: read.facts,
            },
            deps.invoices,
        ),
    );
    if (outcome.outcome === "APPLIED" && outcome.invoiceId) {
        await queueCommission(deps.commission, outcome.invoiceId);
    }
    if (
        outcome.outcome === "APPLIED" ||
        outcome.outcome === "ALREADY_APPLIED"
    ) {
        await afterBillCaptured(bill.id, now);
    }

    // 6.
    switch (outcome.outcome) {
        case "APPLIED":
        case "ALREADY_APPLIED":
            return completed(ctx, bill.id, base, now, charge.kind === "SETUP");
        case "MISMATCH":
            return nothing("waiting", base);
        case "REFUND_CLAIMED":
            return nothing("failed", {
                ...base,
                refunding: true,
                message:
                    "This checkout had closed before the payment arrived, so it will be refunded.",
            });
        default:
            return nothing("none");
    }
}

/**
 * The ₹1 check's confirm (U16): checked as a bill's return is, then the
 * payment claimed for its refund. Autopay is never "on" here: the token
 * flips on `token.confirmed` (U9).
 */
async function confirmMandateCheck(
    ctx: OrganizationContext,
    setupOrderId: string,
    returned: CheckoutReturn,
    deps: ConfirmDeps,
): Promise<TokenConfirmView> {
    if (returned.razorpay_payment_id || returned.razorpay_signature) {
        const ok = await deps.tokens.verifyReturn({
            providerOrderId: setupOrderId,
            providerPaymentId: returned.razorpay_payment_id ?? "",
            signature: returned.razorpay_signature ?? "",
        });
        if (!ok)
            throw new BadRequestException("We couldn't check that payment.");
    }
    if (!deps.allowed) return nothing("waiting");
    let found: FoundTokenCharge;
    try {
        found = await deps.tokens.findCharge({
            organizationId: ctx.organizationId,
            providerOrderId: setupOrderId,
        });
    } catch {
        return nothing("waiting");
    }
    if (found.status === "FAILED") return nothing("failed");
    if (
        found.status !== "SUCCEEDED" ||
        !found.providerPaymentId ||
        typeof found.amountPaise !== "number"
    ) {
        return nothing("waiting");
    }
    if (
        returned.razorpay_payment_id &&
        returned.razorpay_payment_id !== found.providerPaymentId
    ) {
        throw new ConflictException(
            "That payment doesn't belong to this checkout.",
        );
    }
    const payment = {
        providerOrderId: setupOrderId,
        providerPaymentId: found.providerPaymentId,
        amountPaise: found.amountPaise,
        currency: found.currency ?? "INR",
    };
    await prisma.$transaction((tx) =>
        applyMandateCheckCaptureInTx(tx, payment),
    );
    return nothing("completed", {
        autopay: "SETTING_UP",
        refunding: true,
        message:
            "Autopay is being set up. It's on once your bank or UPI app confirms it.",
    });
}

/** A paid checkout's answer: how autopay stands and the next bill. */
async function completed(
    ctx: OrganizationContext,
    billId: string,
    base: { plan: { id: string; name: string }; billId: string },
    now: Date,
    /** Paid with a setup's first payment (a checkout's, or Pay and set up autopay). */
    setup = false,
): Promise<TokenConfirmView> {
    const { organizationId } = ctx;
    const bill = await prisma.sarohBill.findUniqueOrThrow({
        where: { id: billId },
    });
    const pb = periodBillSchema.parse(bill.bill);
    const { current } = await currentTokenInTx(prisma, organizationId);
    const autopay =
        setup || bill.collectBy === "SETUP"
            ? "SETTING_UP"
            : pb.autopay.reason !== "ABOVE_TOP_STEP" && current
              ? "UNCHANGED"
              : "OFF";
    const nextBill =
        pb.next.renewalTotalPaise !== null
            ? { on: pb.period.cycleEnd, totalPaise: pb.next.renewalTotalPaise }
            : null;
    const yearly = pb.stream === "PLAN" && pb.cycle === "year";
    return nothing("completed", {
        ...base,
        autopay,
        nextBill,
        message:
            autopay === "SETTING_UP"
                ? `You're on ${base.plan.name}. Autopay is being set up; we'll show it here once your bank or UPI app confirms it.`
                : yearly
                  ? `Done. Paid to ${day(addDays(pb.period.cycleEnd, -1))}.`
                  : `Done. Next bill ${rupees(nextBill?.totalPaise ?? 0)} on ${day(pb.period.cycleEnd)}${autopay === "UNCHANGED" ? " by autopay" : ""}.`,
        next: yearly ? await packsNext(ctx, now) : null,
    });
}

/** Commission's line for a payment, queued after its transaction commits. Never throws. */
export async function queueCommission(
    commission: CommissionQueue | undefined,
    invoiceId: string,
): Promise<void> {
    if (!commission) return;
    try {
        const invoice = await prisma.sarohInvoice.findUnique({
            where: { id: invoiceId },
            select: { id: true, organizationId: true, issuedAt: true },
        });
        if (invoice) await commission.queueLine(invoice);
    } catch (error) {
        // The hourly commission sweep writes what was missed.
        logger.error(
            `commission_enqueue_failed invoice=${invoiceId}: ${error instanceof Error ? error.name : "unknown"}`,
        );
    }
}

/**
 * The token rules after a bill's capture was applied (APPLIED or
 * ALREADY_APPLIED), in its own transaction; idempotent. It never makes a
 * token current and never cancels at Razorpay itself.
 *
 * 1. A FIRST or CHANGE bill above the top step (R37, owner rule a): the
 *    current token is marked `ABOVE_TOP_STEP`.
 * 2. Monthly → yearly (U16 Y3, owner rule d): the monthly plan's token
 *    is marked `PLAN_ENDED`; a yearly plan has no autopay.
 * 3. A yearly plan's packs bill paid while the year-end merged bill is
 *    open (U8): that bill is re-frozen with the packs' credit, or, its
 *    charge already in flight, an operator is asked to credit them.
 * 4. Otherwise nothing: a setup's token flips on `token.confirmed` (U9);
 *    a one-time bill within the step leaves the current token renewing.
 */
/**
 * `afterBillCaptured` for a path that won't run it again (webhook, LOOK,
 * reconcile): never throws; a failure is one Needs-action row and one
 * alert per bill, so a second bill failing is never hidden by the first.
 */
export async function afterBillCapturedOrRaise(
    billId: string,
    now: Date,
): Promise<void> {
    try {
        await afterBillCaptured(billId, now);
    } catch (error) {
        logger.error(
            `saroh_after_capture_failed bill=${billId}: ${error instanceof Error ? error.name : "unknown"}`,
        );
        try {
            const bill = await prisma.sarohBill.findUnique({
                where: { id: billId },
                select: { organizationId: true },
            });
            await raiseBillingActionInTx(prisma, {
                organizationId: bill?.organizationId ?? null,
                code: "saroh_after_capture_failed",
                refs: { bill: billId },
                note: `Bill ${billId} was paid, but the step after its capture (the autopay rules) failed and won't run again by itself. Check the business's autopay and packs on its Billing tab.`,
                dedupeKey: `saroh_after_capture_failed:bill:${billId}`,
            });
        } catch (raiseError) {
            logger.error(
                `saroh_after_capture_raise_failed bill=${billId}: ${raiseError instanceof Error ? raiseError.name : "unknown"}`,
            );
        }
        await billingAlerts().send(
            {
                code: "saroh_after_capture_failed",
                key: `saroh_after_capture_failed:${billId}`,
                subject: "Saroh billing: a payment's follow-up step failed",
                lines: [
                    `Bill ${billId} was paid, but the step after its capture (the autopay rules) failed and won't run again by itself.`,
                    "It is in Billing › Needs action. Check the business's autopay on its Billing tab, and the API's log line saroh_after_capture_failed.",
                ],
                path: "/billing",
            },
            now,
        );
    }
}

export async function afterBillCaptured(
    billId: string,
    now: Date,
): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const first = await tx.sarohBill.findUnique({
            where: { id: billId },
            select: { organizationId: true },
        });
        if (!first) return;
        const { organizationId } = first;
        await holdXactLock(tx, billingCycleLock(organizationId));
        await tx.$queryRaw`SELECT "id" FROM "Subscription" WHERE "organizationId" = ${organizationId} FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "SarohMandate" WHERE "organizationId" = ${organizationId} ORDER BY "id" FOR UPDATE`;
        const bill = await tx.sarohBill.findUniqueOrThrow({
            where: { id: billId },
        });
        if (bill.status !== "PAID") return;
        const pb = periodBillSchema.parse(bill.bill);
        const { current } = await currentTokenInTx(tx, organizationId);
        if (
            (bill.kind === "FIRST" || bill.kind === "CHANGE") &&
            pb.autopay.reason === "ABOVE_TOP_STEP" &&
            current
        ) {
            await markTokenForCancelInTx(tx, current.id, "ABOVE_TOP_STEP", now);
        }
        if (
            bill.kind === "CHANGE" &&
            bill.stream === "PLAN" &&
            bill.cycle === "year" &&
            bill.creditedBillId &&
            current
        ) {
            const credited = await tx.sarohBill.findUnique({
                where: { id: bill.creditedBillId },
                select: { cycle: true },
            });
            if (credited?.cycle === "month") {
                await markTokenForCancelInTx(tx, current.id, "PLAN_ENDED", now);
            }
        }
        await mergeAfterAddonPaidInTx(tx, bill, now);
    });
}
