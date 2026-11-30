/**
 * The daily reconcile on Saroh's own bills (billing map U9, switch point
 * 7) and the renewal sweep's look before it declares, against a real
 * Postgres through the fake billing provider: a capture whose webhook was
 * lost applied once, a lost capture on a voided bill refunded once, a lost
 * `token.cancelled` found by the token read, a pay-link payment applied
 * before payment due. Sample catalogue; integration project, and under
 * TEST_RLS=on. (Beside `billing-reconcile.db.spec.ts`, whose old-path
 * catalogue this file leaves alone.)
 */
import { Logger } from "@nestjs/common";
import type { Job } from "@saroh/database";
import { prisma } from "@saroh/database";

import { sampleIndiaCatalog } from "../../../../test/fixtures/bill-catalog";
import { installCatalogue } from "../../../../test/fixtures/token-bills";
import {
    chargesFlag,
    emailsOf,
    ist,
    liveToken,
    monthlyOnTokens,
    RENEWAL,
    renewalBills,
} from "../../../../test/fixtures/token-renewals";
import type { WebhookWorld } from "../../../../test/fixtures/token-webhooks";
import { webhookWorld } from "../../../../test/fixtures/token-webhooks";
import { BillingReconcileHandler } from "../billing-reconcile.job";
import { BILLING_REFUND_TYPE } from "../double-charge";
import { FakeBillingProviderFactory } from "../providers/fake.provider";

const VERSION = 933;
const T7 = ist("2030-07-09", 1);
const T2 = ist("2030-07-14");
let rows: Map<string, string>;
let w: WebhookWorld;
let reconcile: BillingReconcileHandler;

beforeAll(async () => {
    rows = await installCatalogue(VERSION, sampleIndiaCatalog());
});

beforeEach(() => {
    w = webhookWorld();
    reconcile = new BillingReconcileHandler(
        new FakeBillingProviderFactory(w.fake),
        w.invoices,
        w.charges,
    );
});

async function sweepAt(...times: Date[]) {
    for (const now of times) {
        w.setNow(now);
        await w.sweep.sweep(now);
    }
}

const billOf = (id: string) =>
    prisma.sarohBill.findUniqueOrThrow({ where: { id } });

/** The renewal frozen at T-7, charged and ordered at T-2. */
async function orderedRenewal() {
    const b = await monthlyOnTokens(rows.get("b:month")!);
    const token = await liveToken(w, b, 20_000);
    await chargesFlag(b.organizationId, true);
    await sweepAt(T7, T2);
    const [frozen] = await renewalBills(b.organizationId);
    await w.charges.prepare(frozen!.charges[0]!.id, T2);
    // Made at T-2 in the specs' 2030 (the lookback reads `createdAt`).
    const charge = await prisma.sarohCharge.update({
        where: { id: frozen!.charges[0]!.id },
        data: { createdAt: T2 },
    });
    return { b, token, bill: await billOf(frozen!.id), charge };
}

/** The reconcile's `saroh_reconcile` line from one run. */
async function reconciled(now: Date): Promise<string> {
    const log = jest.spyOn(Logger.prototype, "log");
    try {
        await reconcile.sweep(now);
        return (
            log.mock.calls
                .map((c) => String(c[0]))
                .find((l) => l.startsWith("saroh_reconcile ")) ?? ""
        );
    } finally {
        log.mockRestore();
    }
}

describe("reconcileBills (billing map U9)", () => {
    it("a capture whose webhook was lost is applied once", async () => {
        const { bill, charge } = await orderedRenewal();
        w.fake.tokens.pay(
            charge.providerOrderId!,
            `pay_lost_${bill.id}`,
            bill.totalPaise,
        );
        expect(await reconciled(RENEWAL)).toContain("applied=1");
        const paid = await billOf(bill.id);
        expect(paid.status).toBe("PAID");
        expect(await reconciled(RENEWAL)).toContain("applied=0");
        expect(
            await prisma.sarohInvoice.count({ where: { billId: bill.id } }),
        ).toBe(1);
    });

    it("charges in flight come first: 400 older settled orders never crowd out a lost capture (review 30 Nov)", async () => {
        const { bill, charge } = await orderedRenewal();
        const older = new Date(T2.getTime() - 24 * 60 * 60 * 1000);
        await prisma.sarohCharge.createMany({
            data: Array.from({ length: 401 }, (_, i) => ({
                organizationId: bill.organizationId,
                billId: bill.id,
                kind: "PAY_LINK",
                key: `sb_${bill.id}_${100 + i}`,
                attempt: 100 + i,
                amountPaise: bill.totalPaise,
                currency: "INR",
                status: "ABANDONED",
                providerOrderId: `order_old_${bill.id}_${i}`,
                createdAt: older,
            })),
        });
        w.fake.tokens.pay(
            charge.providerOrderId!,
            `pay_crowd_${bill.id}`,
            bill.totalPaise,
        );
        expect(await reconciled(RENEWAL)).toContain("applied=1");
        expect((await billOf(bill.id)).status).toBe("PAID");
    });

    it("a lost capture on a voided bill is refunded once", async () => {
        const { b, bill, charge } = await orderedRenewal();
        await prisma.sarohBill.update({
            where: { id: bill.id },
            data: { status: "VOID", voidReason: "CHANGE_OPENED", voidedAt: T2 },
        });
        w.fake.tokens.pay(
            charge.providerOrderId!,
            `pay_void_${bill.id}`,
            bill.totalPaise,
        );
        expect(await reconciled(RENEWAL)).toContain("refunded=1");
        await reconciled(RENEWAL);
        const refunds = await prisma.job.findMany({
            where: {
                organizationId: b.organizationId,
                type: BILLING_REFUND_TYPE,
            },
        });
        expect(refunds).toHaveLength(1);
        expect(refunds[0]!.payload).toMatchObject({
            customerReason: "BILL_REPLACED",
        });
    });

    it("a lost token.cancelled: the token read marks it CANCELLED; the next freeze is a bill to pay", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        const token = await liveToken(w, b, 20_000);
        await chargesFlag(b.organizationId, true);
        await w.fake.tokens.cancelToken({
            organizationId: b.organizationId,
            providerCustomerId: "cust_fake",
            providerTokenId: token.providerTokenId!,
        });
        expect(await reconciled(ist("2030-07-05"))).toContain("changed=1");
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token.id },
            }),
        ).toMatchObject({
            status: "CANCELLED",
            isCurrent: false,
            cancelReason: "PROVIDER",
        });
        await sweepAt(T7);
        const [bill] = await renewalBills(b.organizationId);
        expect(bill).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "AUTOPAY_OFF",
        });
    });

    it("the old summary line is unchanged and saroh_reconcile carries the counts", async () => {
        const log = jest.spyOn(Logger.prototype, "log");
        await reconcile.handle({ id: "job_u9" } as Job);
        const lines = log.mock.calls.map((c) => String(c[0]));
        log.mockRestore();
        expect(
            lines.some((l) =>
                /^billing\.reconcile: \d+ refs, \d+ payments, \d+ unmatched, \d+ amounts differ, \d+ not answered$/.test(
                    l,
                ),
            ),
        ).toBe(true);
        expect(
            lines.some((l) =>
                /^saroh_reconcile charges=\d+ applied=\d+ refunded=\d+ mismatched=\d+ tokens=\d+ changed=\d+$/.test(
                    l,
                ),
            ),
        ).toBe(true);
    });
});

describe("the renewal sweep looks before it declares (billing map U9)", () => {
    it("a pay-link payment made while its webhook was lost is applied; no RENEWAL_DAY email", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        await chargesFlag(b.organizationId, true);
        await sweepAt(T7);
        const [bill] = await renewalBills(b.organizationId);
        expect(bill).toMatchObject({ collectBy: "PAY_LINK" });
        const { providerOrderId } = await w.fake.tokens.createBillOrder({
            organizationId: b.organizationId,
            billId: bill!.id,
            attempt: 1,
            amountPaise: bill!.totalPaise,
            currency: "INR",
        });
        await prisma.sarohCharge.create({
            data: {
                organizationId: b.organizationId,
                billId: bill!.id,
                kind: "PAY_LINK",
                key: `sb_${bill!.id}_1`,
                attempt: 1,
                amountPaise: bill!.totalPaise,
                currency: "INR",
                status: "ORDERED",
                providerOrderId,
            },
        });
        w.fake.tokens.pay(
            providerOrderId,
            `pay_link_${bill!.id}`,
            bill!.totalPaise,
        );
        await sweepAt(new Date(RENEWAL.getTime() + 60 * 60 * 1000));
        expect((await billOf(bill!.id)).status).toBe("PAID");
        expect(await emailsOf(b.organizationId)).not.toContain(
            "BILL_TO_PAY:RENEWAL_DAY",
        );
    });
});
