/**
 * A Saroh bill's public pay link and Pay now (billing map U8, R35) against
 * a real Postgres through the fake billing provider: the link shows only
 * the business name, the amount and dates; a new email retires the link
 * before it; a closed bill's link has ended; the limiter refuses a burst;
 * only the bill's own order is confirmed; the token is never logged.
 * Sample catalogue only; integration project, and under TEST_RLS=on.
 */
import { Logger } from "@nestjs/common";
import { prisma } from "@saroh/database";

import {
    sampleGlobalCatalog,
    sampleIndiaCatalog,
} from "../../../../test/fixtures/bill-catalog";
import type { TokenBusiness } from "../../../../test/fixtures/token-bills";
import {
    installCatalogue,
    TEST_SELLER,
    tokenBusiness,
} from "../../../../test/fixtures/token-bills";
import type { RenewalWorld } from "../../../../test/fixtures/token-renewals";
import {
    ist,
    liveToken,
    monthlyOnTokens,
    RENEWAL,
    renewalBills,
    renewalWorld,
} from "../../../../test/fixtures/token-renewals";
import type { OrganizationContext } from "../../../common/types/organization-context";
import { issueRefusedInvoice } from "../issue-invoice";
import { fakeReturnSignature } from "../providers/fake-tokens";
import { FakeBillingProviderFactory } from "../providers/fake.provider";
import { SarohInvoicesService } from "../saroh-invoices.service";
import { tokenBillEmail } from "./bill-emails";
import { BillPayService } from "./bill-pay.service";
import { failPendingSetupInTx } from "./tokens";

const VERSION = 811;
const DAY = 24 * 60 * 60 * 1000;
let rows: Map<string, string>;
let globalRows: Map<string, string>;
let w: RenewalWorld;
let pay: BillPayService;

const open = { take: () => Promise.resolve(true) };

beforeAll(async () => {
    rows = await installCatalogue(VERSION, sampleIndiaCatalog());
    globalRows = await installCatalogue(812, sampleGlobalCatalog(), "GLOBAL");
});

beforeEach(() => {
    w = renewalWorld();
    pay = new BillPayService(
        new FakeBillingProviderFactory(w.fake),
        w.invoices,
        undefined,
        undefined,
        open,
        open,
    );
});

const ctxOf = (b: TokenBusiness): OrganizationContext => ({
    organizationId: b.organizationId,
    userId: b.ownerUserId,
    role: "OWNER",
    edition: "INDIA",
});

/** A business with its renewal frozen as a bill to pay (no token). */
async function billToPay() {
    const b = await monthlyOnTokens(rows.get("b:month")!);
    const now = ist("2030-07-09", 1);
    w.setNow(now);
    await w.sweep.sweep(now);
    const [bill] = await renewalBills(b.organizationId);
    return { b, bill: bill! };
}

/** The link a BILL_TO_PAY email carries, as the job mints it when sending. */
async function mintedLink(organizationId: string, billId: string, now: Date) {
    const words = await tokenBillEmail(
        { kind: "BILL_TO_PAY", organizationId, billId, moment: "OPENED" },
        now,
    ).compose();
    if (typeof words === "string") throw new Error(words);
    const token = /\/pay\/([A-Za-z0-9_-]{43})/.exec(words.html)?.[1];
    if (!token) throw new Error("no link in the email");
    return token;
}

describe("a Saroh bill's public pay link (billing map U8, R35)", () => {
    it("shows the business name, the cycle, the amount, its currency and dates, and nothing else", async () => {
        const { b, bill } = await billToPay();
        const token = await mintedLink(
            b.organizationId,
            bill.id,
            ist("2030-07-09", 2),
        );
        const view = await pay.publicView(token, "caller", ist("2030-07-10"));
        expect(view).toEqual({
            businessName: expect.stringMatching(/^Token Shop/),
            cycle: { from: "2030-07-16", to: "2030-08-15" },
            totalPaise: bill.totalPaise,
            currency: "INR",
            payBy: RENEWAL.toISOString(),
            dueAt: new Date(RENEWAL.getTime() + 7 * DAY).toISOString(),
            status: "OPEN",
        });
    });

    it("a second email's link retires the first", async () => {
        const { b, bill } = await billToPay();
        const first = await mintedLink(
            b.organizationId,
            bill.id,
            ist("2030-07-09", 2),
        );
        const second = await mintedLink(
            b.organizationId,
            bill.id,
            ist("2030-07-10", 2),
        );
        await expect(pay.publicView(first, "caller")).rejects.toMatchObject({
            status: 404,
        });
        await expect(
            pay.publicView(second, "caller", ist("2030-07-10")),
        ).resolves.toMatchObject({
            status: "OPEN",
        });
    });

    it("asked again after 30 minutes: a new order, the old one abandoned (review 30 Nov)", async () => {
        const { b, bill } = await billToPay();
        const token = await mintedLink(
            b.organizationId,
            bill.id,
            ist("2030-07-09", 2),
        );
        const now = ist("2030-07-12", 10);
        const first = await pay.publicOrder(token, "caller", now);
        const later = new Date(now.getTime() + 31 * 60 * 1000);
        const second = await pay.publicOrder(token, "caller", later);
        expect(second.orderId).not.toBe(first.orderId);
        expect(
            await prisma.sarohCharge.findUniqueOrThrow({
                where: { providerOrderId: first.orderId },
            }),
        ).toMatchObject({ status: "ABANDONED" });
        expect(
            await prisma.sarohCharge.findUniqueOrThrow({
                where: { providerOrderId: second.orderId },
            }),
        ).toMatchObject({ status: "ORDERED" });
    });

    it("pays: an order for the frozen total, then the confirm applies it; a paid bill's link has ended", async () => {
        const { b, bill } = await billToPay();
        const token = await mintedLink(
            b.organizationId,
            bill.id,
            ist("2030-07-09", 2),
        );
        const now = ist("2030-07-12", 10);
        const handoff = await pay.publicOrder(token, "caller", now);
        expect(handoff).toMatchObject({
            orderId: expect.any(String),
            amountPaise: bill.totalPaise,
            currency: "INR",
            businessName: expect.stringMatching(/^Token Shop/),
        });
        // Asked again within 30 minutes: the same order.
        expect((await pay.publicOrder(token, "caller", now)).orderId).toBe(
            handoff.orderId,
        );
        w.fake.tokens.pay(handoff.orderId, "pay_link1", bill.totalPaise);
        await expect(
            pay.publicConfirm(
                token,
                {
                    razorpay_order_id: handoff.orderId,
                    razorpay_payment_id: "pay_link1",
                    razorpay_signature: fakeReturnSignature(
                        handoff.orderId,
                        "pay_link1",
                    ),
                },
                "caller",
                now,
            ),
        ).resolves.toEqual({ status: "PAID" });
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: bill.id },
            }),
        ).toMatchObject({
            status: "PAID",
        });
        await expect(
            pay.publicView(token, "caller", now),
        ).resolves.toMatchObject({ status: "PAID" });
        await expect(
            pay.publicOrder(token, "caller", now),
        ).rejects.toMatchObject({ status: 410 });
    });

    it("a void or past-due bill's link says it has ended", async () => {
        const { b, bill } = await billToPay();
        const token = await mintedLink(
            b.organizationId,
            bill.id,
            ist("2030-07-09", 2),
        );
        const late = new Date(RENEWAL.getTime() + 8 * DAY);
        await expect(
            pay.publicView(token, "caller", late),
        ).resolves.toMatchObject({ status: "CLOSED" });
        await expect(
            pay.publicOrder(token, "caller", late),
        ).rejects.toMatchObject({ status: 410 });
        await prisma.sarohBill.update({
            where: { id: bill.id },
            data: {
                status: "VOID",
                voidedAt: ist("2030-07-09", 3),
                voidReason: "PLAN_ENDED",
            },
        });
        await expect(
            pay.publicView(token, "caller", ist("2030-07-10")),
        ).resolves.toMatchObject({
            status: "CLOSED",
        });
        // A week after it closed, the link names nothing: as an unknown one.
        await expect(
            pay.publicView(token, "caller", ist("2030-07-17")),
        ).rejects.toMatchObject({ status: 404 });
    });

    it("the limiter refuses a burst", async () => {
        const { b, bill } = await billToPay();
        const token = await mintedLink(
            b.organizationId,
            bill.id,
            ist("2030-07-09", 2),
        );
        let left = 2;
        const limited = new BillPayService(
            new FakeBillingProviderFactory(w.fake),
            w.invoices,
            undefined,
            undefined,
            { take: () => Promise.resolve(left-- > 0) },
            open,
        );
        await limited.publicView(token, "caller", ist("2030-07-10"));
        await limited.publicView(token, "caller", ist("2030-07-10"));
        await expect(limited.publicView(token, "caller")).rejects.toMatchObject(
            { status: 429 },
        );
    });

    it("a confirm with another bill's order is refused", async () => {
        const one = await billToPay();
        const two = await billToPay();
        const tokenOne = await mintedLink(
            one.b.organizationId,
            one.bill.id,
            ist("2030-07-09", 2),
        );
        const tokenTwo = await mintedLink(
            two.b.organizationId,
            two.bill.id,
            ist("2030-07-09", 2),
        );
        const now = ist("2030-07-12");
        const other = await pay.publicOrder(tokenTwo, "caller", now);
        w.fake.tokens.pay(other.orderId, "pay_other", two.bill.totalPaise);
        await expect(
            pay.publicConfirm(
                tokenOne,
                {
                    razorpay_order_id: other.orderId,
                    razorpay_payment_id: "pay_other",
                    razorpay_signature: fakeReturnSignature(
                        other.orderId,
                        "pay_other",
                    ),
                },
                "caller",
                now,
            ),
        ).rejects.toMatchObject({ status: 409 });
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: one.bill.id },
            }),
        ).toMatchObject({
            status: "OPEN",
        });
    });

    it("the token never appears in a log line", async () => {
        const lines: string[] = [];
        const spies = (["log", "warn", "error"] as const).map((level) =>
            jest
                .spyOn(Logger.prototype, level)
                .mockImplementation((m: unknown) => {
                    lines.push(String(m));
                }),
        );
        try {
            const { b, bill } = await billToPay();
            const token = await mintedLink(
                b.organizationId,
                bill.id,
                ist("2030-07-09", 2),
            );
            const now = ist("2030-07-12");
            await pay.publicView(token, "caller", now);
            const handoff = await pay.publicOrder(token, "caller", now);
            w.fake.tokens.pay(handoff.orderId, "pay_logged", bill.totalPaise);
            await pay.publicConfirm(
                token,
                {
                    razorpay_order_id: handoff.orderId,
                    razorpay_payment_id: "pay_logged",
                    razorpay_signature: fakeReturnSignature(
                        handoff.orderId,
                        "pay_logged",
                    ),
                },
                "caller",
                now,
            );
            expect(lines.length).toBeGreaterThan(0);
            expect(lines.filter((l) => l.includes(token))).toEqual([]);
        } finally {
            spies.forEach((s) => s.mockRestore());
        }
    });
});

describe("Pay now, signed in (billing map U8)", () => {
    it("another business's bill is a 404", async () => {
        const one = await billToPay();
        const two = await billToPay();
        await expect(
            pay.payBill(ctxOf(one.b), two.bill.id, {}, ist("2030-07-12")),
        ).rejects.toMatchObject({ status: 404 });
    });

    it("refused on an autopay bill, while a charge is in flight, and after dueAt; Pay now never moves dueAt", async () => {
        const { b, bill } = await billToPay();
        await expect(
            pay.payBill(
                ctxOf(b),
                bill.id,
                {},
                new Date(RENEWAL.getTime() + 8 * DAY),
            ),
        ).rejects.toMatchObject({
            status: 409,
            response: { details: { reason: "past-due-date" } },
        });

        const handoff = await pay.payBill(
            ctxOf(b),
            bill.id,
            {},
            ist("2030-07-12"),
        );
        expect(handoff.amountPaise).toBe(bill.totalPaise);
        await prisma.sarohCharge.updateMany({
            where: { billId: bill.id, providerOrderId: handoff.orderId },
            data: { status: "UNKNOWN" },
        });
        await expect(
            pay.payBill(ctxOf(b), bill.id, {}, ist("2030-07-13")),
        ).rejects.toMatchObject({
            status: 409,
            response: { details: { reason: "renewal-in-flight" } },
        });
        expect(
            (
                await prisma.sarohBill.findUniqueOrThrow({
                    where: { id: bill.id },
                })
            ).dueAt,
        ).toEqual(bill.dueAt);

        await prisma.sarohBill.update({
            where: { id: bill.id },
            data: {
                collectBy: "AUTOPAY",
                payLinkReason: null,
                payBy: null,
                dueAt: null,
            },
        });
        await prisma.sarohCharge.updateMany({
            where: { billId: bill.id },
            data: { status: "ABANDONED" },
        });
        await expect(
            pay.payBill(ctxOf(b), bill.id, {}, ist("2030-07-12")),
        ).rejects.toMatchObject({
            status: 409,
            response: { details: { reason: "autopay-pays" } },
        });
    });
});

describe("Pay and set up autopay in one step (billing map U8 PayBillDto)", () => {
    it("a SETUP whose first payment is the bill, retried, replaced by plain Pay, and let go when the setup fails", async () => {
        const { b, bill } = await billToPay();
        const at = ist("2030-07-12");
        await expect(
            pay.payBill(
                ctxOf(b),
                bill.id,
                { setUpAutopay: true, method: "CARD" },
                at,
            ),
        ).rejects.toMatchObject({
            status: 409,
            response: { details: { reason: "CARD_NEEDS_PHONE" } },
        });

        const setup = await pay.payBill(
            ctxOf(b),
            bill.id,
            { setUpAutopay: true, method: "UPI" },
            at,
        );
        expect(setup).toMatchObject({
            amountPaise: bill.totalPaise,
            recurring: true,
            customerId: expect.any(String),
        });
        const charge = await prisma.sarohCharge.findUniqueOrThrow({
            where: { providerOrderId: setup.orderId },
            include: { mandate: true },
        });
        expect(charge).toMatchObject({ kind: "SETUP", status: "ORDERED" });
        expect(charge.mandate).toMatchObject({
            status: "PENDING",
            setupBillId: bill.id,
            setupOrderId: setup.orderId,
        });
        expect(charge.mandate!.maxAmountPaise).toBeGreaterThanOrEqual(
            bill.totalPaise,
        );
        // The payer may come back to it: the same order, and the bill not held.
        await expect(
            pay.payBill(
                ctxOf(b),
                bill.id,
                { setUpAutopay: true, method: "UPI" },
                at,
            ),
        ).resolves.toMatchObject({ orderId: setup.orderId });

        // Plain Pay instead: the setup is let go.
        const plain = await pay.payBill(ctxOf(b), bill.id, {}, at);
        expect(plain.recurring).toBeUndefined();
        expect(plain.orderId).not.toBe(setup.orderId);
        expect(
            await prisma.sarohCharge.findUniqueOrThrow({
                where: { id: charge.id },
                include: { mandate: true },
            }),
        ).toMatchObject({
            status: "ABANDONED",
            mandate: { status: "FAILED", failureReason: "setup_replaced" },
        });

        // A setup that expires (TokenSettleHandler): its charge is abandoned.
        const again = await pay.payBill(
            ctxOf(b),
            bill.id,
            { setUpAutopay: true, method: "UPI" },
            at,
        );
        const second = await prisma.sarohCharge.findUniqueOrThrow({
            where: { providerOrderId: again.orderId },
        });
        await prisma.$transaction((tx) =>
            failPendingSetupInTx(tx, second.mandateId!, "setup_expired", at),
        );
        expect(
            await prisma.sarohCharge.findUniqueOrThrow({
                where: { id: second.id },
            }),
        ).toMatchObject({ status: "ABANDONED" });
        await expect(
            pay.payBill(ctxOf(b), bill.id, {}, at),
        ).resolves.toMatchObject({ amountPaise: bill.totalPaise });
    });

    it("the payer's own open setup doesn't hold Turn off autopay (F2)", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        // A token below the bill: the renewal is a bill to pay, autopay still on.
        await liveToken(w, b, 5_000);
        const now = ist("2030-07-09", 1);
        w.setNow(now);
        await w.sweep.sweep(now);
        const [bill] = await renewalBills(b.organizationId);
        expect(bill).toMatchObject({ collectBy: "PAY_LINK" });
        const at = ist("2030-07-12");
        const setup = await pay.payBill(
            ctxOf(b),
            bill!.id,
            { setUpAutopay: true, method: "UPI" },
            at,
        );
        expect(
            await prisma.sarohCharge.findUniqueOrThrow({
                where: { providerOrderId: setup.orderId },
            }),
        ).toMatchObject({ kind: "SETUP", status: "ORDERED" });

        await expect(pay.turnOffAutopay(ctxOf(b), at)).resolves.toEqual({
            ok: true,
        });
        expect(
            await prisma.sarohMandate.count({
                where: {
                    organizationId: b.organizationId,
                    cancelReason: "CUSTOMER",
                },
            }),
        ).toBe(1);
    });
});

describe("a Global bill paid by link, confirm first (review 30 Nov)", () => {
    /** A Global business's renewal by link, ordered and paid in dollars. */
    async function paidGlobal(international: boolean) {
        const b = await tokenBusiness({
            planRowId: globalRows.get("c:month")!,
            edition: "GLOBAL",
            sub: {
                collection: "TOKENS",
                provider: "RAZORPAY",
                status: "ACTIVE",
                anchorDay: 16,
                currentPeriodEnd: RENEWAL,
            },
        });
        const opened = ist("2030-07-09", 1);
        w.setNow(opened);
        await w.sweep.sweep(opened);
        const [bill] = await renewalBills(b.organizationId);
        const token = await mintedLink(b.organizationId, bill!.id, opened);
        const now = ist("2030-07-12", 10);
        const handoff = await pay.publicOrder(token, "caller", now);
        const paymentId = `pay_global_${international}_${bill!.id.slice(-8)}`;
        w.fake.tokens.pay(
            handoff.orderId,
            paymentId,
            bill!.totalPaise,
            "SUCCEEDED",
            "USD",
        );
        w.fake.tokens.setPaymentFacts(paymentId, {
            currency: "USD",
            international,
            method: "card",
        });
        const said = await pay.publicConfirm(
            token,
            {
                razorpay_order_id: handoff.orderId,
                razorpay_payment_id: paymentId,
                razorpay_signature: fakeReturnSignature(
                    handoff.orderId,
                    paymentId,
                ),
            },
            "caller",
            now,
        );
        return { b, bill: bill!, said };
    }

    it("a card issued in India: refused like a mismatch, nothing advanced, the row raised", async () => {
        const { b, bill, said } = await paidGlobal(false);
        expect(said).toEqual({ status: "WAITING" });
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: bill.id },
            }),
        ).toMatchObject({ status: "OPEN", invoiceId: null });
        expect(
            await prisma.subscription.findUniqueOrThrow({
                where: { organizationId: b.organizationId },
            }),
        ).toMatchObject({ currentPeriodEnd: RENEWAL });
        expect(
            await prisma.billingAction.count({
                where: {
                    organizationId: b.organizationId,
                    code: "billing_export_domestic_card",
                },
            }),
        ).toBe(1);
        expect(
            w.fake.tokens.calls.filter((c) => c.op === "paymentFacts"),
        ).toHaveLength(1);
    });

    it("export settings unset: held open with no invoice; issued from the row once set (1 Dec 2026)", async () => {
        const seller = {
            ...TEST_SELLER,
            exportPrefix: null as string | null,
            exportNote: null as string | null,
        };
        const invoices = new SarohInvoicesService(seller);
        const factory = new FakeBillingProviderFactory(w.fake);
        pay = new BillPayService(
            factory,
            invoices,
            undefined,
            undefined,
            open,
            open,
        );
        const { b, bill, said } = await paidGlobal(true);
        expect(said).toEqual({ status: "WAITING" });
        const [row] = await prisma.billingAction.findMany({
            where: {
                organizationId: b.organizationId,
                code: "saroh_export_invoice_unset",
            },
        });
        expect(row?.refs).toMatchObject({ chargeKey: `bill:${bill.id}` });

        Object.assign(seller, {
            exportPrefix: "TSG",
            exportNote: "Supply under LUT (test)",
        });
        const resolved: boolean[] = [];
        const issued = await issueRefusedInvoice(
            { providers: factory, invoices },
            {
                organizationId: b.organizationId,
                refs: row!.refs as Record<string, string>,
                now: ist("2030-07-13", 10),
            },
            (_tx, invoice) => {
                resolved.push(invoice.already);
                return Promise.resolve();
            },
        );
        expect(issued).toMatchObject({
            already: false,
            number: expect.stringMatching(/^TSG\//),
        });
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: bill.id },
            }),
        ).toMatchObject({ status: "PAID", invoiceId: issued.invoiceId });
        expect(
            await prisma.sarohInvoice.findUniqueOrThrow({
                where: { id: issued.invoiceId },
            }),
        ).toMatchObject({
            taxType: "EXPORT",
            exportNote: "Supply under LUT (test)",
        });
        // Again: the same invoice, nothing written.
        const again = await issueRefusedInvoice(
            { providers: factory, invoices },
            {
                organizationId: b.organizationId,
                refs: row!.refs as Record<string, string>,
                now: ist("2030-07-13", 11),
            },
            (_tx, invoice) => {
                resolved.push(invoice.already);
                return Promise.resolve();
            },
        );
        expect(again.invoiceId).toBe(issued.invoiceId);
        expect(resolved).toEqual([false, true]);
    });

    it("a card issued abroad: paid and invoiced", async () => {
        const { bill, said } = await paidGlobal(true);
        expect(said).toEqual({ status: "PAID" });
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: bill.id },
            }),
        ).toMatchObject({ status: "PAID" });
    });
});
