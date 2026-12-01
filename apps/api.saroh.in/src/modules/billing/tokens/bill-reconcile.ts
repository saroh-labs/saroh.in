/**
 * Saroh's own bills reconciled with Razorpay (billing map U9, switch point
 * 7): a capture or token change whose webhook was lost is found and applied
 * once, before any bill-to-pay email or payment due depends on it.
 *
 * 1. Charges with an order, made in the last `RECONCILE_LOOKBACK_DAYS`,
 *    not settled by a capture: DEBITING or UNKNOWN through U8's
 *    `lookChargeOnce`; any other asked (`findCharge`) and a captured payment
 *    applied through `applyBillCaptureInTx` (U4 decides). A ₹1 check's
 *    setup order the same way, through the webhook's rule.
 * 2. Current tokens, and ones marked for cancel not yet confirmed, not
 *    heard of for a day: read and applied (`applyTokenEventInTx`), so a
 *    lost `token.cancelled` or `token.paused` is found within a day; a
 *    marked one with no cancel job gets one.
 *
 * Razorpay is asked between transactions; each bill or token in its own;
 * one that fails never stops the rest. Flags are never read.
 */
import { Logger } from "@nestjs/common";
import type { SarohCharge } from "@saroh/database";
import { prisma } from "@saroh/database";

import type { CommissionQueue } from "../../commission/commission-queue";
import type { BillingTokenCapability } from "../providers/billing-provider.port";
import type { SarohInvoicesService } from "../saroh-invoices.service";
import { applyBillCaptureInTx, capturedFactsOf } from "./bill-capture";
import type { LookOutcome } from "./renewal-charge.job";
import { applyMandateCheckCaptureInTx } from "./token-check";
import { afterBillCapturedOrRaise, queueCommission } from "./token-confirm";
import { applyTokenEventInTx } from "./token-events";
import {
    BILLING_TOKEN_CANCEL_TYPE,
    enqueueTokenCancelInTx,
    tokenJobQueued,
} from "./token-job-queue";
import { TOKEN_PROVIDER } from "./tokens";

const logger = new Logger("SarohBillReconcile");

const DAY_MS = 24 * 60 * 60 * 1000;
/** Charges made this recently are still asked about (the old reconcile's window). */
const LOOKBACK_DAYS = 40;
/** Charges and checks asked per run, inside the job lease. */
const MAX_CHARGES = 400;
/** Tokens read per run. */
const MAX_TOKENS = 200;

export interface ReconcileDeps {
    tokens: BillingTokenCapability;
    invoices: SarohInvoicesService;
    commission?: CommissionQueue;
    /** U8's LOOK body, not rescheduled. */
    look: (chargeId: string, now: Date) => Promise<LookOutcome>;
}

export interface BillReconcileReport {
    charges: number;
    applied: number;
    refunded: number;
    mismatched: number;
    tokens: number;
    changed: number;
}

const errorName = (e: unknown) => (e instanceof Error ? e.name : "unknown");

/** Step 1 and 2 over every business on tokens, then one summary line. */
export async function reconcileBills(
    now: Date,
    deps: ReconcileDeps,
): Promise<BillReconcileReport> {
    const report: BillReconcileReport = {
        charges: 0,
        applied: 0,
        refunded: 0,
        mismatched: 0,
        tokens: 0,
        changed: 0,
    };
    const since = new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS);
    // Charges still in flight first, all of them; then settled ones that could
    // still hide a capture, newest first and capped, so old rows never crowd out new.
    const inFlight = ["ORDERED", "DEBITING", "UNKNOWN"];
    const live = await prisma.sarohCharge.findMany({
        where: {
            providerOrderId: { not: null },
            createdAt: { gte: since },
            status: { in: inFlight },
        },
        orderBy: { createdAt: "desc" },
    });
    const settled = await prisma.sarohCharge.findMany({
        where: {
            providerOrderId: { not: null },
            createdAt: { gte: since },
            status: { notIn: inFlight },
            // A capture already applied (or refunded, or raised) is settled.
            NOT: { status: "CAPTURED", providerPaymentId: { not: null } },
        },
        orderBy: { createdAt: "desc" },
        take: MAX_CHARGES,
    });
    const charges = [...live, ...settled];
    for (const charge of charges) {
        await chargeOnce(charge, now, deps, report);
    }
    await checksOnce(since, deps, report);
    await tokensOnce(now, deps, report);
    logger.log(
        `saroh_reconcile charges=${report.charges} applied=${report.applied} refunded=${report.refunded} mismatched=${report.mismatched} tokens=${report.tokens} changed=${report.changed}`,
    );
    return report;
}

/** Step 1 for one bill's ORDERED, DEBITING or UNKNOWN charges (U8's sweep, before declaring). */
export async function reconcileBillOnce(
    billId: string,
    now: Date,
    deps: ReconcileDeps,
): Promise<BillReconcileReport> {
    const report: BillReconcileReport = {
        charges: 0,
        applied: 0,
        refunded: 0,
        mismatched: 0,
        tokens: 0,
        changed: 0,
    };
    const charges = await prisma.sarohCharge.findMany({
        where: {
            billId,
            providerOrderId: { not: null },
            status: { in: ["ORDERED", "DEBITING", "UNKNOWN"] },
        },
    });
    for (const charge of charges) {
        await chargeOnce(charge, now, deps, report);
    }
    return report;
}

/** One charge: LOOK when in flight, else asked and any capture applied. Never throws. */
async function chargeOnce(
    charge: SarohCharge,
    now: Date,
    deps: ReconcileDeps,
    report: BillReconcileReport,
): Promise<void> {
    report.charges += 1;
    try {
        if (charge.status === "DEBITING" || charge.status === "UNKNOWN") {
            if ((await deps.look(charge.id, now)) === "CAPTURED") {
                report.applied += 1;
            }
            return;
        }
        const providerOrderId = charge.providerOrderId;
        if (!providerOrderId) return;
        const found = await deps.tokens.findCharge({
            organizationId: charge.organizationId,
            providerOrderId,
        });
        const paymentId = found.providerPaymentId;
        const amountPaise = found.amountPaise;
        if (
            found.status !== "SUCCEEDED" ||
            !paymentId ||
            typeof amountPaise !== "number"
        ) {
            return;
        }
        // The payment's facts, outside the transaction, as the webhook brings them.
        const read = await capturedFactsOf(
            deps.tokens,
            charge.organizationId,
            paymentId,
        );
        const applied = await prisma.$transaction((tx) =>
            applyBillCaptureInTx(
                tx,
                {
                    providerOrderId,
                    providerPaymentId: paymentId,
                    amountPaise,
                    currency: found.currency ?? charge.currency,
                    capturedAt: now,
                    paidAt: read.paidAt,
                    method: read.method ?? charge.method,
                    via: "RECONCILE",
                    facts: read.facts,
                },
                deps.invoices,
            ),
        );
        if (applied.outcome === "APPLIED") report.applied += 1;
        if (applied.outcome === "REFUND_CLAIMED") report.refunded += 1;
        if (applied.outcome === "MISMATCH") report.mismatched += 1;
        if (applied.outcome === "APPLIED" && applied.invoiceId) {
            await queueCommission(deps.commission, applied.invoiceId);
        }
        if (
            applied.outcome === "APPLIED" ||
            applied.outcome === "ALREADY_APPLIED"
        ) {
            await afterBillCapturedOrRaise(charge.billId, now);
        }
    } catch (error) {
        logger.warn(
            `saroh_reconcile_charge_failed charge=${charge.id}: ${errorName(error)}`,
        );
    }
}

/** ₹1 checks whose capture was never heard of: refunded as the webhook would. */
async function checksOnce(
    since: Date,
    deps: ReconcileDeps,
    report: BillReconcileReport,
): Promise<void> {
    const checks = await prisma.sarohMandate.findMany({
        where: {
            provider: TOKEN_PROVIDER,
            setupBillId: null,
            setupOrderId: { not: null },
            setupCheckPaymentId: null,
            createdAt: { gte: since },
        },
        orderBy: { createdAt: "desc" },
        take: MAX_CHARGES,
    });
    for (const m of checks) {
        const setupOrderId = m.setupOrderId;
        if (!setupOrderId) continue;
        try {
            const found = await deps.tokens.findCharge({
                organizationId: m.organizationId,
                providerOrderId: setupOrderId,
            });
            const paymentId = found.providerPaymentId;
            const amountPaise = found.amountPaise;
            if (
                found.status !== "SUCCEEDED" ||
                !paymentId ||
                typeof amountPaise !== "number"
            ) {
                continue;
            }
            await prisma.$transaction((tx) =>
                applyMandateCheckCaptureInTx(tx, {
                    providerOrderId: setupOrderId,
                    providerPaymentId: paymentId,
                    amountPaise,
                    currency: found.currency ?? "INR",
                }),
            );
            report.refunded += 1;
        } catch (error) {
            logger.warn(
                `saroh_reconcile_check_failed mandate=${m.id}: ${errorName(error)}`,
            );
        }
    }
}

/** Step 2: tokens not heard of for a day, read and applied. */
async function tokensOnce(
    now: Date,
    deps: ReconcileDeps,
    report: BillReconcileReport,
): Promise<void> {
    const dayAgo = new Date(now.getTime() - DAY_MS);
    const tokens = await prisma.sarohMandate.findMany({
        where: {
            provider: TOKEN_PROVIDER,
            OR: [
                { isCurrent: true },
                { cancelRequestedAt: { not: null }, cancelConfirmedAt: null },
            ],
            AND: [
                {
                    OR: [
                        { providerEventAt: null },
                        { providerEventAt: { lt: dayAgo } },
                    ],
                },
            ],
        },
        orderBy: { providerEventAt: { sort: "asc", nulls: "first" } },
        take: MAX_TOKENS,
    });
    for (const m of tokens) {
        report.tokens += 1;
        try {
            if (m.cancelRequestedAt && !m.cancelledAt) {
                await prisma.$transaction(async (tx) => {
                    if (
                        !(await tokenJobQueued(
                            tx,
                            BILLING_TOKEN_CANCEL_TYPE,
                            m.id,
                        ))
                    ) {
                        await enqueueTokenCancelInTx(tx, m.id);
                    }
                });
            }
            if (!m.providerTokenId || !m.providerCustomerId) continue;
            const read = await deps.tokens.getToken({
                organizationId: m.organizationId,
                providerCustomerId: m.providerCustomerId,
                providerTokenId: m.providerTokenId,
                setupOrderId: m.setupOrderId,
            });
            const changed = await prisma.$transaction((tx) =>
                applyTokenEventInTx(tx, m.id, read, now, now),
            );
            const after = await prisma.sarohMandate.findUnique({
                where: { id: m.id },
                select: { status: true },
            });
            if (changed && after?.status !== m.status) report.changed += 1;
        } catch (error) {
            logger.warn(
                `saroh_reconcile_token_failed token=${m.id}: ${errorName(error)}`,
            );
        }
    }
}
