/**
 * Saroh's daily money check (billing map U14) against a real Postgres:
 * each breach raises its Needs-action row once across two runs, a captured
 * payment with no invoice only after an hour, and a clean business raises
 * nothing while the day's counts are logged. Sample catalogue; integration
 * project, and under TEST_RLS=on. The check reads every bill, so each
 * assertion is scoped to this spec's businesses.
 */
import { Logger } from "@nestjs/common";
import { prisma } from "@saroh/database";

import { sampleIndiaCatalog } from "../../../../test/fixtures/bill-catalog";
import type { TokenBusiness } from "../../../../test/fixtures/token-bills";
import {
    installCatalogue,
    sampleBill,
    storeBill,
    TEST_SELLER,
} from "../../../../test/fixtures/token-bills";
import {
    monthlyOnTokens,
    RENEWAL,
} from "../../../../test/fixtures/token-renewals";
import { SarohInvoicesService } from "../saroh-invoices.service";
import { runMoneyCheck } from "./money-check";

const VERSION = 934;
const HOUR = 60 * 60 * 1000;
let rows: Map<string, string>;
let seq = 0;

beforeAll(async () => {
    rows = await installCatalogue(VERSION, sampleIndiaCatalog());
});

const plan = () => rows.get("b:month")!;
const actionsOf = (organizationId: string) =>
    prisma.billingAction.findMany({ where: { organizationId } });

/** A FIRST bill with one CAPTURED charge `finalAt`, optionally invoiced on that payment. */
async function capturedBill(
    b: TokenBusiness,
    finalAt: Date,
    invoiced: boolean,
) {
    seq += 1;
    const bill = await storeBill(b, plan(), sampleBill({ kind: "FIRST" }));
    const payment = `pay_money_${seq}_${bill.id}`;
    await prisma.sarohCharge.create({
        data: {
            organizationId: b.organizationId,
            billId: bill.id,
            kind: "ONE_TIME",
            key: `sb_${bill.id}_1`,
            attempt: 1,
            providerOrderId: `order_money_${seq}_${bill.id}`,
            providerPaymentId: payment,
            amountPaise: bill.totalPaise,
            currency: "INR",
            status: "CAPTURED",
            finalAt,
        },
    });
    if (invoiced) {
        const invoices = new SarohInvoicesService(TEST_SELLER);
        await prisma.$transaction((tx) =>
            invoices.invoiceFromBillInTx(tx, bill.id, {
                providerPaymentId: payment,
                paidAt: finalAt,
            }),
        );
    }
    return { bill, payment };
}

describe("runMoneyCheck (billing map U14)", () => {
    it("a renewal that passed with no bill is raised once across two runs", async () => {
        const b = await monthlyOnTokens(plan());
        const now = new Date(RENEWAL.getTime() + 3 * HOUR);
        await runMoneyCheck(now);
        await runMoneyCheck(now);
        const rows = await actionsOf(b.organizationId);
        expect(rows.map((r) => r.code)).toEqual(["saroh_renewal_missing"]);
        expect(rows[0]!.refs).toMatchObject({
            subscription: b.subscriptionId,
            cycle: "2030-07-16",
        });
    });

    it("a renewal inside the sweep's grace isn't raised", async () => {
        const b = await monthlyOnTokens(plan());
        await runMoneyCheck(new Date(RENEWAL.getTime() + HOUR));
        expect(await actionsOf(b.organizationId)).toEqual([]);
    });

    it("a captured payment with no invoice is raised only after an hour, once", async () => {
        const b = await monthlyOnTokens(plan(), {
            currentPeriodEnd: new Date("2030-08-16T00:00:00Z"),
        });
        const now = new Date("2030-07-20T10:00:00Z");
        const { payment } = await capturedBill(
            b,
            new Date(now.getTime() - 30 * 60 * 1000),
            false,
        );
        await runMoneyCheck(now);
        expect(await actionsOf(b.organizationId)).toEqual([]);

        const later = new Date(now.getTime() + HOUR);
        await runMoneyCheck(later);
        await runMoneyCheck(later);
        const rows = await actionsOf(b.organizationId);
        expect(rows.map((r) => r.code)).toEqual([
            "saroh_captured_without_invoice",
        ]);
        expect(rows[0]!.refs).toMatchObject({ payment });
    });

    // Two current tokens can't be seeded: the partial unique forbids them.
    it("an open pay-link bill a day past its due date is raised once", async () => {
        const b = await monthlyOnTokens(plan(), {
            currentPeriodEnd: new Date("2030-08-16T00:00:00Z"),
        });
        const now = new Date("2030-07-20T10:00:00Z");
        await storeBill(b, plan(), sampleBill({ kind: "RENEWAL" }), {
            collectBy: "PAY_LINK",
            payLinkReason: "AUTOPAY_OFF",
            dueAt: new Date(now.getTime() - 2 * 24 * HOUR),
            expiresAt: null,
        });
        await runMoneyCheck(now);
        await runMoneyCheck(now);
        const rows = await actionsOf(b.organizationId);
        expect(rows.map((r) => r.code)).toEqual(["saroh_renewal_missing"]);
        expect(rows[0]!.dedupeKey).toMatch(/^saroh_renewal_missing:bill:/);
    });

    it("an invoice series gap is raised once, and a second gap in it raises again", async () => {
        const series = "ZT/99-00";
        const gaps = () =>
            prisma.billingAction.findMany({
                where: {
                    code: "saroh_invoice_series_gap",
                    refs: { equals: { series } },
                },
                orderBy: { createdAt: "asc" },
            });
        await prisma.sarohInvoiceSequence.create({ data: { series, last: 1 } });
        const now = new Date("2030-07-20T10:00:00Z");
        await runMoneyCheck(now);
        await runMoneyCheck(new Date(now.getTime() + 24 * HOUR));
        const first = await gaps();
        expect(first).toHaveLength(1);
        await prisma.billingAction.update({
            where: { id: first[0]!.id },
            data: { resolvedAt: now, resolution: "recorded" },
        });

        await prisma.sarohInvoiceSequence.update({
            where: { series },
            data: { last: 2 },
        });
        await runMoneyCheck(new Date(now.getTime() + 48 * HOUR));
        await runMoneyCheck(new Date(now.getTime() + 72 * HOUR));
        expect(await gaps()).toHaveLength(2);
    });

    it("a clean business raises nothing, and the day's counts are logged", async () => {
        const b = await monthlyOnTokens(plan(), {
            currentPeriodEnd: new Date("2030-08-16T00:00:00Z"),
        });
        const now = new Date("2030-07-21T10:00:00Z");
        await capturedBill(b, new Date("2030-07-20T06:00:00Z"), true);
        const log = jest.spyOn(Logger.prototype, "log");
        try {
            const report = await runMoneyCheck(now);
            expect(report.day).toBe("2030-07-20");
            expect(report.counts.captured).toBeGreaterThanOrEqual(1);
            expect(report.counts.invoiced).toBeGreaterThanOrEqual(1);
            const line = log.mock.calls
                .map((c) => String(c[0]))
                .find((l) => l.startsWith("saroh_money_daily "));
            expect(line).toMatch(
                /^saroh_money_daily day=2030-07-20 due=\d+ billed=\d+ autopay_charged=\d+ link_paid=\d+ captured=\d+ invoiced=\d+ open=\d+ void=\d+ expired=\d+ refunded=\d+ lapsed=\d+ mismatched=\d+ collection_subscriptions=\d+$/,
            );
        } finally {
            log.mockRestore();
        }
        expect(await actionsOf(b.organizationId)).toEqual([]);
    });
});
