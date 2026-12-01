/**
 * Saroh's daily money check (billing map U14), run at the end of
 * `billing.reconcile` after its sweep: yesterday's counts as one line
 * (`saroh_money_daily`, an Asia/Kolkata day) and seven invariants across
 * every bill, each breach one Needs-action row (deduped, so a breach that
 * lasts is raised once). Counts and ids only; reads, and writes nothing but
 * those rows. Never throws for one invariant: a query that fails is logged
 * and the rest still run.
 *
 * 1. a `TOKENS` plan whose renewal has passed has a live bill for that cycle
 * 2. a captured payment on a Saroh order has an invoice, unless it was
 *    claimed as a double charge, raised as a mismatch, or is under an hour old
 * 3. an invoice written from a bill has a captured payment and the bill's total
 * 4. PAID ⇔ an invoice id (the CHECK holds it; read anyway)
 * 5. at most one current token per business
 * 6. no gap in an invoice series
 * 7. no OPEN pay-link bill past `dueAt` + 1 day without its lapse
 */
import { Logger } from "@nestjs/common";
import { prisma } from "@saroh/database";

import { addDays, istDayOf, istStartOf } from "../bill-dates";
import type { BillingActionCode } from "../billing-actions";
import { raiseBillingActionInTx } from "../billing-actions";
import { refundClaimKey } from "../double-charge";
import { TOKEN_PROVIDER } from "./tokens";

const logger = new Logger("SarohMoneyCheck");

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** Payments and invoices this recent are checked (the reconcile's window). */
const LOOKBACK_DAYS = 40;
/** The renewal sweep runs hourly: a renewal this late with no bill is a breach. */
const RENEWAL_GRACE_MS = 2 * HOUR_MS;

const dayColumn = (day: string) => new Date(`${day}T00:00:00.000Z`);

export interface MoneyCounts {
    due: number;
    billed: number;
    autopay_charged: number;
    link_paid: number;
    captured: number;
    invoiced: number;
    open: number;
    void: number;
    expired: number;
    refunded: number;
    lapsed: number;
    mismatched: number;
    collection_subscriptions: number;
}

export interface MoneyReport {
    /** The IST day counted ("YYYY-MM-DD"): yesterday. */
    day: string;
    counts: MoneyCounts;
    /** Needs-action rows written by this run (a breach already raised writes none). */
    raised: number;
    /** Invariants whose query failed this run. */
    failed: number;
}

interface Breach {
    code: BillingActionCode;
    organizationId: string | null;
    refs: Record<string, string | null>;
    note: string;
    dedupeKey: string;
}

/**
 * Paid `TOKENS` plans whose renewal is at or before `before` with no live
 * (OPEN or PAID) RENEWAL bill for that cycle. The money check asks with
 * `now − 2 h`; the Health row asks with `now + 2 days − 2 h` (the T-2 charge).
 * shortcut: the PLAN stream only; a yearly plan's packs cycle isn't read,
 * add it if a packs renewal is ever missed.
 */
export async function renewalsWithoutBill(
    before: Date,
): Promise<
    { subscriptionId: string; organizationId: string; cycleStart: string }[]
> {
    const subs = await prisma.subscription.findMany({
        where: {
            collection: "TOKENS",
            status: { in: ["ACTIVE", "PAST_DUE"] },
            cancelAtPeriodEnd: false,
            currentPeriodEnd: { not: null, lte: before },
            plan: { priceCents: { gt: 0 } },
            NOT: { pendingPlan: { priceCents: 0 } },
        },
        select: { id: true, organizationId: true, currentPeriodEnd: true },
    });
    const out: {
        subscriptionId: string;
        organizationId: string;
        cycleStart: string;
    }[] = [];
    for (const sub of subs) {
        if (!sub.currentPeriodEnd) continue;
        const cycleStart = istDayOf(sub.currentPeriodEnd);
        const live = await prisma.sarohBill.findFirst({
            where: {
                organizationId: sub.organizationId,
                stream: "PLAN",
                kind: "RENEWAL",
                status: { in: ["OPEN", "PAID"] },
                cycleStart: dayColumn(cycleStart),
            },
            select: { id: true },
        });
        if (!live) {
            out.push({
                subscriptionId: sub.id,
                organizationId: sub.organizationId,
                cycleStart,
            });
        }
    }
    return out;
}

/** Yesterday's counts, the seven invariants, one line; never throws. */
export async function runMoneyCheck(now: Date): Promise<MoneyReport> {
    const today = istDayOf(now);
    const day = addDays(today, -1);
    const inDay = { gte: istStartOf(day), lt: istStartOf(today) };
    const counts = await dailyCounts(day, inDay);

    let raised = 0;
    let failed = 0;
    const invariants: [string, () => Promise<Breach[]>][] = [
        ["renewal", () => renewalBreaches(now)],
        ["captured", () => capturedWithoutInvoice(now)],
        ["invoice", () => invoicesWithoutCapture(now)],
        ["paid", paidWithoutInvoice],
        ["tokens", twoCurrentTokens],
        ["series", () => seriesGaps()],
        ["lapse", () => lapsesMissed(now)],
    ];
    for (const [name, find] of invariants) {
        try {
            for (const breach of await find()) {
                if (await raiseBillingActionInTx(prisma, breach)) {
                    raised += 1;
                    logger.error(
                        `${breach.code} org=${breach.organizationId ?? "none"} key=${breach.dedupeKey}`,
                    );
                }
            }
        } catch (error) {
            failed += 1;
            logger.error(
                `saroh_money_check_failed invariant=${name}: ${error instanceof Error ? error.name : "unknown"}`,
            );
        }
    }
    const line = Object.entries(counts)
        .map(([k, v]) => `${k}=${v}`)
        .join(" ");
    logger.log(`saroh_money_daily day=${day} ${line}`);
    return { day, counts, raised, failed };
}

async function dailyCounts(
    day: string,
    inDay: { gte: Date; lt: Date },
): Promise<MoneyCounts> {
    const captured = { status: "CAPTURED", finalAt: inDay };
    const [
        due,
        billed,
        autopay_charged,
        link_paid,
        capturedAll,
        invoiced,
        open,
        voided,
        expired,
        refunded,
        lapsed,
        mismatched,
        collection_subscriptions,
    ] = await Promise.all([
        prisma.sarohBill.count({
            where: { kind: "RENEWAL", cycleStart: dayColumn(day) },
        }),
        prisma.sarohBill.count({ where: { createdAt: inDay } }),
        prisma.sarohCharge.count({
            where: { ...captured, kind: "RENEWAL_DEBIT" },
        }),
        prisma.sarohCharge.count({ where: { ...captured, kind: "PAY_LINK" } }),
        prisma.sarohCharge.count({ where: captured }),
        prisma.sarohInvoice.count({
            where: { billId: { not: null }, issuedAt: inDay },
        }),
        prisma.sarohBill.count({ where: { status: "OPEN" } }),
        prisma.sarohBill.count({ where: { voidedAt: inDay } }),
        prisma.sarohBill.count({
            where: { status: "EXPIRED", expiresAt: inDay },
        }),
        // A payment on a closed bill is claimed and refunded (DEC-164).
        prisma.adminAuditEvent.count({
            where: {
                createdAt: inDay,
                idempotencyKey: {
                    startsWith: refundClaimKey(TOKEN_PROVIDER, ""),
                },
            },
        }),
        prisma.sarohBill.count({ where: { lapsedAt: inDay } }),
        prisma.billingAction.count({
            where: { code: "saroh_bill_amount_mismatch", createdAt: inDay },
        }),
        prisma.subscription.count({ where: { collection: "SUBSCRIPTIONS" } }),
    ]);
    return {
        due,
        billed,
        autopay_charged,
        link_paid,
        captured: capturedAll,
        invoiced,
        open,
        void: voided,
        expired,
        refunded,
        lapsed,
        mismatched,
        collection_subscriptions,
    };
}

// 1.
async function renewalBreaches(now: Date): Promise<Breach[]> {
    const missing = await renewalsWithoutBill(
        new Date(now.getTime() - RENEWAL_GRACE_MS),
    );
    return missing.map((m) => ({
        code: "saroh_renewal_missing",
        organizationId: m.organizationId,
        refs: { subscription: m.subscriptionId, cycle: m.cycleStart },
        note: `Subscription ${m.subscriptionId} on autopay billing renewed on ${m.cycleStart} with no bill for that cycle. Check the renewal job's runs for this business.`,
        dedupeKey: `saroh_renewal_missing:sub:${m.subscriptionId}:${m.cycleStart}`,
    }));
}

// 2.
async function capturedWithoutInvoice(now: Date): Promise<Breach[]> {
    const charges = await prisma.sarohCharge.findMany({
        where: {
            status: "CAPTURED",
            providerPaymentId: { not: null },
            finalAt: {
                gte: new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS),
                lt: new Date(now.getTime() - HOUR_MS),
            },
        },
        select: {
            id: true,
            organizationId: true,
            billId: true,
            providerOrderId: true,
            providerPaymentId: true,
        },
    });
    const out: Breach[] = [];
    for (const c of charges) {
        const payment = c.providerPaymentId;
        if (!payment) continue;
        const [invoice, claimed, mismatch] = await Promise.all([
            prisma.sarohInvoice.findFirst({
                where: { providerPaymentId: payment },
                select: { id: true },
            }),
            prisma.adminAuditEvent.findUnique({
                where: {
                    idempotencyKey: refundClaimKey(TOKEN_PROVIDER, payment),
                },
                select: { id: true },
            }),
            prisma.billingAction.findUnique({
                where: {
                    dedupeKey: `saroh_bill_amount_mismatch:bill:${c.billId}:payment:${payment}`,
                },
                select: { id: true },
            }),
        ]);
        if (invoice || claimed || mismatch) continue;
        out.push({
            code: "saroh_captured_without_invoice",
            organizationId: c.organizationId,
            refs: {
                bill: c.billId,
                charge: c.id,
                order: c.providerOrderId,
                payment,
            },
            note: `Razorpay captured payment ${payment} on bill ${c.billId} over an hour ago and Saroh has no invoice for it. Use Check again on the business's Billing tab; if it is still missing, escalate. Never write an invoice by hand.`,
            dedupeKey: `saroh_captured_without_invoice:payment:${payment}`,
        });
    }
    return out;
}

// 3.
async function invoicesWithoutCapture(now: Date): Promise<Breach[]> {
    const invoices = await prisma.sarohInvoice.findMany({
        where: {
            billId: { not: null },
            issuedAt: { gte: new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS) },
        },
        select: {
            id: true,
            organizationId: true,
            number: true,
            totalPaise: true,
            providerPaymentId: true,
            bill: {
                select: {
                    id: true,
                    totalPaise: true,
                    charges: {
                        where: { status: "CAPTURED" },
                        select: { providerPaymentId: true },
                    },
                },
            },
        },
    });
    const out: Breach[] = [];
    for (const inv of invoices) {
        const bill = inv.bill;
        if (!bill) continue;
        if (inv.totalPaise !== bill.totalPaise) {
            out.push({
                code: "saroh_invoice_amount_mismatch",
                organizationId: inv.organizationId,
                refs: { invoice: inv.id, bill: bill.id },
                note: `Invoice ${inv.number} doesn't equal the total of bill ${bill.id} it was written from. Escalate; the invoice number stands.`,
                dedupeKey: `saroh_invoice_amount_mismatch:invoice:${inv.id}`,
            });
            continue;
        }
        // A bill whose total is 0 is paid with no payment.
        if (bill.totalPaise === 0) continue;
        const paid = bill.charges.some(
            (c) =>
                c.providerPaymentId !== null &&
                c.providerPaymentId === inv.providerPaymentId,
        );
        if (paid) continue;
        out.push({
            code: "saroh_invoice_without_capture",
            organizationId: inv.organizationId,
            refs: { invoice: inv.id, bill: bill.id },
            note: `Invoice ${inv.number} was written from bill ${bill.id}, which has no captured payment for it. A bug: escalate. The invoice number stands; a credit note cancels it.`,
            dedupeKey: `saroh_invoice_without_capture:invoice:${inv.id}`,
        });
    }
    return out;
}

// 4.
async function paidWithoutInvoice(): Promise<Breach[]> {
    const bills = await prisma.sarohBill.findMany({
        where: {
            OR: [
                { status: "PAID", invoiceId: null },
                { status: { not: "PAID" }, invoiceId: { not: null } },
            ],
        },
        select: { id: true, organizationId: true, status: true },
    });
    return bills.map((b) => ({
        code: "saroh_invoice_without_capture",
        organizationId: b.organizationId,
        refs: { bill: b.id },
        note: `Bill ${b.id} is ${b.status.toLowerCase()} but ${b.status === "PAID" ? "has no invoice" : "has an invoice"}. A bug: escalate.`,
        dedupeKey: `saroh_invoice_without_capture:bill:${b.id}`,
    }));
}

// 5.
async function twoCurrentTokens(): Promise<Breach[]> {
    const groups = await prisma.sarohMandate.groupBy({
        by: ["organizationId"],
        where: { isCurrent: true },
        _count: { _all: true },
    });
    return groups
        .filter((g) => g._count._all > 1)
        .map((g) => ({
            code: "saroh_two_current_tokens",
            organizationId: g.organizationId,
            refs: { organization: g.organizationId },
            note: `Business ${g.organizationId} has ${g._count._all} autopay tokens marked current. Escalate before its next renewal.`,
            dedupeKey: `saroh_two_current_tokens:org:${g.organizationId}`,
        }));
}

// 6.
async function seriesGaps(): Promise<Breach[]> {
    const [sequences, counts] = await Promise.all([
        prisma.sarohInvoiceSequence.findMany({
            select: { series: true, last: true },
        }),
        prisma.sarohInvoice.groupBy({ by: ["series"], _count: { _all: true } }),
    ]);
    const written = new Map(counts.map((c) => [c.series, c._count._all]));
    return sequences
        .filter((s) => (written.get(s.series) ?? 0) !== s.last)
        .map((s) => ({
            code: "saroh_invoice_series_gap",
            organizationId: null,
            refs: { series: s.series },
            note: `Invoice series ${s.series} has given out ${s.last} numbers but ${written.get(s.series) ?? 0} invoices carry them. Find the missing number and ask the CA how to record it.`,
            // Once per gap, not per day: a gap never closes, so the key carries how many
            // numbers are missing, and a later gap in the same series raises again.
            dedupeKey: `saroh_invoice_series_gap:prefix:${s.series}:missing:${s.last - (written.get(s.series) ?? 0)}`,
        }));
}

// 7.
async function lapsesMissed(now: Date): Promise<Breach[]> {
    const bills = await prisma.sarohBill.findMany({
        where: {
            status: "OPEN",
            collectBy: "PAY_LINK",
            dueAt: { lt: new Date(now.getTime() - DAY_MS) },
        },
        select: { id: true, organizationId: true, subscriptionId: true },
    });
    return bills.map((b) => ({
        code: "saroh_renewal_missing",
        organizationId: b.organizationId,
        refs: { bill: b.id, subscription: b.subscriptionId },
        note: `Bill ${b.id} is still open more than a day after its due date, so its lapse to Free never ran. Check the renewal job's runs for this business.`,
        dedupeKey: `saroh_renewal_missing:bill:${b.id}`,
    }));
}
