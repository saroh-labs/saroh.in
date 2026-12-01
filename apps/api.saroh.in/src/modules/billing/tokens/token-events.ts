/**
 * Razorpay's events for Saroh's own bills (billing map U9, switch point 6):
 * which charge, token or invoice an event is about, and what it moves.
 * Routing reads only, with no lock; then each effect takes the PLAN.md
 * lock order (`billing-cycle` → Subscription → bill → charge → mandate).
 * Money is applied once through `applyBillCaptureInTx` (the bill's status
 * and the invoice's charge key), never through the inbox alone.
 *
 * `SAROH_BILLING_TOKENS` and `SAROH_BILLING_TOKEN_CHARGES` are never read
 * here: events follow the rows, so turning a flag off never strands a
 * token or a capture.
 */
import { Logger } from "@nestjs/common";
import type { Prisma, SarohBill, SarohMandate } from "@saroh/database";

import { raiseBillingActionInTx } from "../billing-actions";
import { unmatchedEventInTx } from "../billing-unmatched";
import type {
    ParsedBillingEvent,
    TokenChange,
    TokenMethod,
} from "../providers/billing-provider.port";
import type { SarohInvoicesService } from "../saroh-invoices.service";
import { paymentOf } from "../saroh-invoices.service";
import type { CaptureOutcome } from "./bill-capture";
import { applyBillCaptureInTx } from "./bill-capture";
import { chargeInFlight } from "./bill-state";
import {
    rebillLostDisputeInTx,
    renewalAtOf,
    settleChargeFailureInTx,
    toPayLinkInTx,
} from "./bill-to-pay";
import type { ChooseCollection, CollectionChoice } from "./bills";
import { ChargeInFlight, refreezeOpenBillsInTx } from "./bills";
import {
    PREPARE_CUTOFF_MS,
    TOKEN_RAZORPAY_RETRIES,
} from "./renewal-charge.job";
import { renewalChooserInTx } from "./renewal-chooser";
import { applyMandateCheckCaptureInTx } from "./token-check";
import { enqueueTokenSettleInTx } from "./token-job-queue";
import { lockSubInTx } from "./token-moves";
import {
    abandonPayLinkSetupInTx,
    currentTokenInTx,
    markTokenForCancelInTx,
    noteTokenReadInTx,
    TOKEN_PROVIDER,
} from "./tokens";
import type { PayLinkReason } from "./values";

type Tx = Prisma.TransactionClient;

const logger = new Logger("SarohTokenEvents");

const MINUTE_MS = 60 * 1000;

export type TokenRoute =
    | { kind: "TOKEN"; mandateId: string | null; organizationId: string | null }
    | {
          kind: "BILL";
          chargeId: string;
          billId: string;
          organizationId: string;
      }
    | { kind: "CHECK"; mandateId: string; organizationId: string }
    | { kind: "INVOICE_PAYMENT"; billId: string; organizationId: string };

/** What an applied event leaves for after the commit. */
export interface BillEventResult {
    /** Nothing applied: left without `processedAt` (Needs action has it). */
    unapplied?: boolean;
    changed: boolean;
    /** A capture applied: commission for the invoice, then the token rules. */
    captured?: {
        billId: string;
        invoiceId?: string;
        outcome: CaptureOutcome["outcome"];
    };
}

const CAPTURE_TYPES = new Set(["payment.captured", "order.paid"]);
const OPEN_DISPUTE = new Set([
    "payment.dispute.created",
    "payment.dispute.under_review",
    "payment.dispute.action_required",
]);

/**
 * Which Saroh row an event is about, with no lock (first match): a token by
 * its id; a charge by its order, else a ₹1 check's setup order; a refund or
 * dispute by the token-path invoice its payment paid. Null: the old path.
 */
export async function tokenRouteInTx(
    tx: Tx,
    providerName: string,
    event: ParsedBillingEvent,
): Promise<TokenRoute | null> {
    if (providerName !== TOKEN_PROVIDER) return null;
    if (event.token) {
        const m = await tx.sarohMandate.findFirst({
            where: {
                provider: TOKEN_PROVIDER,
                providerTokenId: event.token.providerTokenId,
            },
            select: { id: true, organizationId: true },
        });
        return {
            kind: "TOKEN",
            mandateId: m?.id ?? null,
            organizationId: m?.organizationId ?? null,
        };
    }
    if (event.providerOrderId) {
        const charge = await tx.sarohCharge.findUnique({
            where: { providerOrderId: event.providerOrderId },
            select: { id: true, billId: true, organizationId: true },
        });
        if (charge) {
            return {
                kind: "BILL",
                chargeId: charge.id,
                billId: charge.billId,
                organizationId: charge.organizationId,
            };
        }
        const check = await tx.sarohMandate.findFirst({
            where: {
                provider: TOKEN_PROVIDER,
                setupOrderId: event.providerOrderId,
                setupBillId: null,
            },
            select: { id: true, organizationId: true },
        });
        if (check) {
            return {
                kind: "CHECK",
                mandateId: check.id,
                organizationId: check.organizationId,
            };
        }
    }
    const paymentId =
        event.refund?.providerPaymentId ?? event.dispute?.providerPaymentId;
    if (paymentId) {
        const invoice = await tx.sarohInvoice.findFirst({
            where: {
                provider: providerName,
                providerPaymentId: paymentId,
                billId: { not: null },
            },
            select: { billId: true, organizationId: true },
        });
        if (invoice?.billId) {
            return {
                kind: "INVOICE_PAYMENT",
                billId: invoice.billId,
                organizationId: invoice.organizationId,
            };
        }
    }
    return null;
}

/** A charge's, a check's or an invoice payment's event, applied once. */
export async function applyBillEventInTx(
    tx: Tx,
    route: Exclude<TokenRoute, { kind: "TOKEN" }>,
    event: ParsedBillingEvent,
    now: Date,
    deps: { invoices: SarohInvoicesService },
): Promise<BillEventResult> {
    if (route.kind === "INVOICE_PAYMENT") {
        return invoicePaymentEventInTx(tx, route, event, now);
    }
    if (route.kind === "CHECK") return checkEventInTx(tx, route, event, now);

    const charge = await tx.sarohCharge.findUniqueOrThrow({
        where: { id: route.chargeId },
        include: {
            bill: { select: { organizationId: true } },
            mandate: { select: { method: true } },
        },
    });
    if (
        (event.sarohRef?.billId && event.sarohRef.billId !== route.billId) ||
        charge.bill.organizationId !== charge.organizationId
    ) {
        return mismatchInTx(tx, event, {
            organizationId: charge.organizationId,
            refs: {
                bill: route.billId,
                notesBill: event.sarohRef?.billId,
                order: event.providerOrderId,
                payment: event.providerPaymentId,
            },
            amountPaise: event.paymentAmountPaise ?? null,
        });
    }

    if (CAPTURE_TYPES.has(event.type)) {
        if (
            !event.providerPaymentId ||
            typeof event.paymentAmountPaise !== "number" ||
            !charge.providerOrderId
        ) {
            return { changed: false };
        }
        const outcome = await applyBillCaptureInTx(
            tx,
            {
                providerOrderId: charge.providerOrderId,
                providerPaymentId: event.providerPaymentId,
                amountPaise: event.paymentAmountPaise,
                currency: event.paymentCurrency ?? charge.currency,
                capturedAt: now,
                paidAt: event.paymentCreatedAt ?? null,
                method: event.paymentMethod ?? null,
                via: "WEBHOOK",
                facts: paymentOf(event),
            },
            deps.invoices,
        );
        // The mandate is locked last, after the capture's bill locks.
        if (
            charge.kind === "SETUP" &&
            charge.mandateId &&
            event.paymentTokenId
        ) {
            await linkSetupTokenInTx(
                tx,
                charge.mandateId,
                event.paymentTokenId,
                now,
            );
        }
        return {
            changed: outcome.outcome === "APPLIED",
            captured: {
                billId: route.billId,
                invoiceId: outcome.invoiceId,
                outcome: outcome.outcome,
            },
        };
    }

    if (event.type === "payment.failed") {
        const reason = event.paymentFailureReason ?? "payment_failed";
        if (charge.kind === "RENEWAL_DEBIT") {
            const bill = await tx.sarohBill.findUniqueOrThrow({
                where: { id: route.billId },
                select: { cycleStart: true },
            });
            const method = (charge.mandate?.method ??
                charge.method?.toUpperCase() ??
                "") as TokenMethod;
            // Razorpay retries it before the renewal instant: LOOK decides.
            if (TOKEN_RAZORPAY_RETRIES[method] && now < renewalAtOf(bill)) {
                return { changed: false };
            }
            return {
                changed: await settleChargeFailureInTx(
                    tx,
                    charge.id,
                    now,
                    reason,
                ),
            };
        }
        // A setup, one-time or pay-link attempt: that attempt only (owner rule i).
        await lockSubInTx(tx, route.organizationId);
        await tx.$queryRaw`SELECT "id" FROM "SarohBill" WHERE "id" = ${route.billId} FOR UPDATE`;
        const failed = await tx.sarohCharge.updateMany({
            where: { id: charge.id, status: { in: ["CREATED", "ORDERED"] } },
            data: { status: "FAILED", finalAt: now, failureReason: reason },
        });
        return { changed: failed.count > 0 };
    }

    if (event.notification && charge.kind === "RENEWAL_DEBIT") {
        await lockSubInTx(tx, route.organizationId);
        await tx.$queryRaw`SELECT "id" FROM "SarohBill" WHERE "id" = ${route.billId} FOR UPDATE`;
        await tx.sarohCharge.update({
            where: { id: charge.id },
            data: { notificationStatus: event.notification.status },
        });
        if (event.notification.status === "DELIVERED") return { changed: true };
        try {
            await toPayLinkInTx(tx, route.billId, "NOTICE_FAILED", now);
        } catch (error) {
            // Already debiting: LOOK settles what the bank did.
            if (!(error instanceof ChargeInFlight)) throw error;
        }
        return { changed: true };
    }
    // `payment.authorized` (orders are captured at once) and anything else.
    return { changed: false };
}

/** The ₹1 check's payment (U16, DEC-064): refunded, no email, the token linked. */
async function checkEventInTx(
    tx: Tx,
    route: Extract<TokenRoute, { kind: "CHECK" }>,
    event: ParsedBillingEvent,
    now: Date,
): Promise<BillEventResult> {
    if (
        event.sarohRef?.mandateId &&
        event.sarohRef.mandateId !== route.mandateId
    ) {
        return mismatchInTx(tx, event, {
            organizationId: route.organizationId,
            refs: {
                mandate: route.mandateId,
                notesMandate: event.sarohRef.mandateId,
                order: event.providerOrderId,
                payment: event.providerPaymentId,
            },
            amountPaise: event.paymentAmountPaise ?? null,
        });
    }
    if (
        !CAPTURE_TYPES.has(event.type) ||
        !event.providerOrderId ||
        !event.providerPaymentId ||
        typeof event.paymentAmountPaise !== "number"
    ) {
        return { changed: false };
    }
    await applyMandateCheckCaptureInTx(tx, {
        providerOrderId: event.providerOrderId,
        providerPaymentId: event.providerPaymentId,
        amountPaise: event.paymentAmountPaise,
        currency: event.paymentCurrency ?? "INR",
    });
    if (event.paymentTokenId) {
        await linkSetupTokenInTx(
            tx,
            route.mandateId,
            event.paymentTokenId,
            now,
        );
    }
    return { changed: true };
}

/** A refund or dispute on a token-path invoice's payment. */
async function invoicePaymentEventInTx(
    tx: Tx,
    route: Extract<TokenRoute, { kind: "INVOICE_PAYMENT" }>,
    event: ParsedBillingEvent,
    now: Date,
): Promise<BillEventResult> {
    // Kept as a BillingRefund as today; a dispute open is `billing_dispute_open`.
    await unmatchedEventInTx(tx, logger, TOKEN_PROVIDER, event);
    const dispute = event.dispute;
    if (event.type !== "payment.dispute.lost" || !dispute) {
        return {
            changed: OPEN_DISPUTE.has(event.type) || Boolean(event.refund),
        };
    }
    const bill = await tx.sarohBill.findUniqueOrThrow({
        where: { id: route.billId },
        select: {
            totalPaise: true,
            sarohInvoice: { select: { providerAmountPaise: true } },
        },
    });
    const captured = bill.sarohInvoice?.providerAmountPaise ?? bill.totalPaise;
    if (dispute.amountPaise === null || dispute.amountPaise >= captured) {
        // R31: the same bill again, to pay now; payment due from now.
        await rebillLostDisputeInTx(tx, route.billId, now);
        return { changed: true };
    }
    // Owner rule h: a partly lost dispute is an operator's call.
    const where = "Razorpay";
    await raiseBillingActionInTx(tx, {
        organizationId: route.organizationId,
        code: "saroh_dispute_lost_partial",
        refs: {
            bill: route.billId,
            payment: dispute.providerPaymentId,
            dispute: dispute.providerDisputeId,
        },
        note: `${where} says dispute ${dispute.providerDisputeId} on payment ${dispute.providerPaymentId} (bill ${route.billId}) was lost for ${(dispute.amountPaise / 100).toFixed(2)}, less than the bill's ${(captured / 100).toFixed(2)}. Saroh didn't bill it again. Decide with the owner: an admin charge for the difference, or nothing.`,
        dedupeKey: `saroh_dispute_lost_partial:dispute:${dispute.providerDisputeId}`,
    });
    logger.warn(
        `saroh_dispute_lost_partial org=${route.organizationId} bill=${route.billId} dispute=${dispute.providerDisputeId}`,
    );
    return { changed: true };
}

/** Notes that name another bill or business: nothing applied (U9 cross-check). */
async function mismatchInTx(
    tx: Tx,
    event: ParsedBillingEvent,
    input: {
        organizationId: string;
        refs: Record<string, string | null | undefined>;
        amountPaise: number | null;
    },
): Promise<BillEventResult> {
    const ids = Object.entries(input.refs)
        .filter(([, v]) => v)
        .map(([k, v]) => `${k}=${v}`)
        .join(" ");
    logger.error(
        `saroh_bill_order_mismatch org=${input.organizationId} ${ids}`,
    );
    await raiseBillingActionInTx(tx, {
        organizationId: input.organizationId,
        code: "saroh_bill_order_mismatch",
        refs: input.refs,
        note: `A payment's notes point at a different bill or business than its order (${ids}${input.amountPaise !== null ? `, ${(input.amountPaise / 100).toFixed(2)}` : ""}). It was not applied.`,
        dedupeKey: `saroh_bill_order_mismatch:payment:${event.providerPaymentId ?? event.providerEventId}`,
    });
    return { changed: false, unapplied: true };
}

/**
 * A setup's payment names the token it made: kept once on the mandate (a
 * different id already there is an ERROR, nothing written), and a settle
 * read queued a minute on, so a `token.confirmed` that came before the
 * link is settled. Idempotent. Returns whether it linked now.
 */
export async function linkSetupTokenInTx(
    tx: Tx,
    mandateId: string,
    providerTokenId: string,
    now: Date,
): Promise<boolean> {
    const row = await tx.sarohMandate.findUnique({ where: { id: mandateId } });
    if (!row || row.providerTokenId === providerTokenId) return false;
    const taken = await tx.sarohMandate.findFirst({
        where: {
            provider: row.provider,
            providerTokenId,
            id: { not: mandateId },
        },
        select: { id: true },
    });
    if (row.providerTokenId || taken) {
        logger.error(
            `saroh_token_link_conflict mandate=${mandateId} other=${taken?.id ?? "none"}`,
        );
        return false;
    }
    const linked = await tx.sarohMandate.updateMany({
        where: { id: mandateId, providerTokenId: null },
        data: { providerTokenId },
    });
    if (linked.count === 0) return false;
    if (row.status === "PENDING") {
        await enqueueTokenSettleInTx(
            tx,
            mandateId,
            new Date(now.getTime() + MINUTE_MS),
        );
    }
    return true;
}

const EVENT_WORD: Record<TokenChange["status"], string> = {
    ACTIVE: "confirmed",
    PAUSED: "paused",
    CANCELLED: "cancelled",
    FAILED: "rejected",
    PENDING: "pending",
};

/**
 * A token's change (its event, or a Razorpay read by the settle job or
 * reconcile), applied when newer than the last one applied. CANCELLED and
 * FAILED are terminal. Locks `billing-cycle` → Subscription → OPEN bills →
 * the business's mandates by id. Returns whether anything moved.
 */
export async function applyTokenEventInTx(
    tx: Tx,
    mandateId: string,
    change: TokenChange,
    eventAt: Date,
    now: Date,
): Promise<boolean> {
    const first = await tx.sarohMandate.findUnique({
        where: { id: mandateId },
        select: { organizationId: true },
    });
    if (!first) return false;
    const org = first.organizationId;
    await lockSubInTx(tx, org);
    await tx.$queryRaw`SELECT "id" FROM "SarohBill" WHERE "organizationId" = ${org} AND "status" = 'OPEN' ORDER BY "id" FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "SarohMandate" WHERE "organizationId" = ${org} ORDER BY "id" FOR UPDATE`;
    const row = await tx.sarohMandate.findUniqueOrThrow({
        where: { id: mandateId },
    });
    const word = EVENT_WORD[change.status];
    if (
        row.status === "CANCELLED" ||
        row.status === "FAILED" ||
        (row.providerEventAt && eventAt <= row.providerEventAt)
    ) {
        logger.log(`saroh_token_event_stale type=${word} token=${mandateId}`);
        return false;
    }

    let moved = false;
    if (row.status === "PENDING") {
        moved = await settlePendingInTx(tx, row, change, eventAt, now);
    } else if (change.status === "ACTIVE" && row.status === "ACTIVE") {
        // A replay: nothing but the time.
        await tx.sarohMandate.update({
            where: { id: mandateId },
            data: { providerEventAt: eventAt },
        });
    } else if (change.status !== "PENDING" && change.status !== "FAILED") {
        // ACTIVE ↔ PAUSED, or CANCELLED (terminal, no longer current).
        moved = await noteTokenReadInTx(
            tx,
            mandateId,
            { ...change, setupPayment: null },
            eventAt,
        );
        if (
            moved &&
            row.isCurrent &&
            (change.status === "PAUSED" || change.status === "CANCELLED")
        ) {
            await autopayOffBillsInTx(tx, org, now);
        }
        // Resumed: renewal bills moved to a link while it was paused go back to autopay.
        if (
            moved &&
            row.isCurrent &&
            row.status === "PAUSED" &&
            change.status === "ACTIVE"
        ) {
            await refreezeForNewTokenInTx(tx, org, now);
        }
    }
    logger.log(`saroh_token_event type=${word} token=${mandateId} org=${org}`);
    return moved;
}

/** A setup's token decided: confirmed (made current), rejected, or cancelled. */
async function settlePendingInTx(
    tx: Tx,
    row: SarohMandate,
    change: TokenChange,
    eventAt: Date,
    now: Date,
): Promise<boolean> {
    const org = row.organizationId;
    if (change.status === "FAILED" || change.status === "CANCELLED") {
        // The old token stays current, untouched.
        await tx.sarohMandate.update({
            where: { id: row.id },
            data: {
                providerEventAt: eventAt,
                ...(change.status === "FAILED"
                    ? {
                          status: "FAILED",
                          failedAt: eventAt,
                          failureReason:
                              change.failureReason ?? "token_rejected",
                      }
                    : {
                          status: "CANCELLED",
                          cancelledAt: eventAt,
                          cancelConfirmedAt: eventAt,
                          cancelReason: "PROVIDER",
                      }),
            },
        });
        await abandonPayLinkSetupInTx(tx, row.id, now);
        return true;
    }
    if (change.status !== "ACTIVE") {
        await tx.sarohMandate.update({
            where: { id: row.id },
            data: { providerEventAt: eventAt },
        });
        return false;
    }
    // The old token lets go first, then this one is current
    // (`SarohMandate_one_current`). Cancelled at Razorpay only now (KTD).
    const { current } = await currentTokenInTx(tx, org);
    if (current && current.id !== row.id) {
        await markTokenForCancelInTx(tx, current.id, "REPLACED", now);
        await tx.sarohMandate.updateMany({
            where: { id: current.id, isCurrent: true },
            data: { isCurrent: false },
        });
    }
    await tx.sarohMandate.update({
        where: { id: row.id },
        data: {
            status: "ACTIVE",
            isCurrent: true,
            activatedAt: eventAt,
            providerEventAt: eventAt,
            ...(change.providerTokenId && !row.providerTokenId
                ? { providerTokenId: change.providerTokenId }
                : {}),
            ...(change.maxAmountPaise
                ? { maxAmountPaise: change.maxAmountPaise }
                : {}),
            ...(change.expiresAt ? { expiresAt: change.expiresAt } : {}),
            ...(change.displayHint ? { displayHint: change.displayHint } : {}),
        },
    });
    await refreezeForNewTokenInTx(tx, org, now);
    return true;
}

/** Bills to pay only because autopay was off or too low, far enough ahead. */
function collectableByNewToken(
    b: Pick<SarohBill, "kind" | "collectBy" | "payLinkReason" | "cycleStart">,
    hasCharge: boolean,
    now: Date,
): boolean {
    return (
        b.kind === "RENEWAL" &&
        b.collectBy === "PAY_LINK" &&
        (b.payLinkReason === "AUTOPAY_OFF" ||
            b.payLinkReason === "ABOVE_TOKEN") &&
        !hasCharge &&
        renewalAtOf(b).getTime() - now.getTime() > PREPARE_CUTOFF_MS
    );
}

/**
 * After `token.confirmed`: an OPEN bill to pay that autopay can now take is
 * frozen again as AUTOPAY. Others keep how they were collected.
 */
async function refreezeForNewTokenInTx(
    tx: Tx,
    org: string,
    now: Date,
): Promise<void> {
    const open = await tx.sarohBill.findMany({
        where: { organizationId: org, status: "OPEN", kind: "RENEWAL" },
        include: { charges: true },
    });
    const takes = (b: (typeof open)[number]) =>
        collectableByNewToken(b, b.charges.length > 0, now);
    if (!open.some(takes)) return;
    const choose: ChooseCollection = await renewalChooserInTx(tx, org, now);
    await refreezeOpenBillsInTx(tx, org, now, (pb) => {
        const old = open.find(
            (b) =>
                b.stream === pb.stream &&
                b.cycleStart.toISOString().slice(0, 10) ===
                    pb.period.cycleStart,
        );
        if (!old || takes(old)) return choose(pb);
        const kept: CollectionChoice = {
            collectBy: old.collectBy as CollectionChoice["collectBy"],
            payLinkReason: old.payLinkReason as PayLinkReason | null,
            payBy: old.payBy,
            dueAt: old.dueAt,
            mandateId: old.charges.find((c) => c.mandateId)?.mandateId ?? null,
            deferCharge:
                old.collectBy === "AUTOPAY" &&
                !old.charges.some((c) => c.mandateId),
        };
        return kept;
    });
}

/** The current token paused or cancelled: an autopay renewal not yet charged becomes a bill to pay. */
async function autopayOffBillsInTx(tx: Tx, org: string, now: Date) {
    const open = await tx.sarohBill.findMany({
        where: {
            organizationId: org,
            status: "OPEN",
            kind: "RENEWAL",
            collectBy: "AUTOPAY",
        },
        include: { charges: true },
    });
    for (const b of open) {
        if (b.charges.some(chargeInFlight)) continue;
        await toPayLinkInTx(tx, b.id, "AUTOPAY_OFF", now);
    }
}
