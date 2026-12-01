/**
 * Razorpay's events for Saroh's own bills and tokens (billing map U9),
 * through the billing webhook against a real Postgres: hand-written bodies
 * signed with the real HMAC, the fake billing provider (no Razorpay call).
 * Sample catalogue and dates (renewal 16 Jul 2030). Integration project,
 * and under TEST_RLS=on.
 */
import { Logger } from "@nestjs/common";
import { prisma } from "@saroh/database";

import { sampleIndiaCatalog } from "../../../../test/fixtures/bill-catalog";
import type { TokenBusiness } from "../../../../test/fixtures/token-bills";
import {
    installCatalogue,
    sampleBill,
    storeBill,
} from "../../../../test/fixtures/token-bills";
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
import {
    actionsOf,
    send,
    tokenJobs,
    webhookWorld,
} from "../../../../test/fixtures/token-webhooks";
import { istStartOf } from "../bill-dates";
import { BILLING_REFUND_TYPE } from "../double-charge";
import { paymentDueFrom } from "../payment-due";
import { billingCycleLock } from "./bills";
import {
    disputePayload,
    notificationPayload,
    orderPaidPayload,
    paymentPayload,
    tokenPayload,
} from "./fake-webhooks";

const VERSION = 931;
const T7 = ist("2030-07-09", 1);
const T5 = ist("2030-07-11", 1);
const T2 = ist("2030-07-14");
let rows: Map<string, string>;
let w: WebhookWorld;
let n = 0;

beforeAll(async () => {
    rows = await installCatalogue(VERSION, sampleIndiaCatalog());
});

beforeEach(() => {
    w = webhookWorld();
});

const billOf = (id: string) =>
    prisma.sarohBill.findUniqueOrThrow({ where: { id } });
const chargeOf = (id: string) =>
    prisma.sarohCharge.findUniqueOrThrow({ where: { id } });
const mandateOf = (id: string) =>
    prisma.sarohMandate.findUniqueOrThrow({ where: { id } });
const subOf = (b: TokenBusiness) =>
    prisma.subscription.findUniqueOrThrow({ where: { id: b.subscriptionId } });

async function sweepAt(...times: Date[]) {
    for (const now of times) {
        w.setNow(now);
        await w.sweep.sweep(now);
    }
}

/** A b business on a live token, its renewal frozen at T-7, charged and ordered at T-2. */
async function orderedRenewal(method: "UPI" | "CARD" = "UPI", max = 20_000) {
    const b = await monthlyOnTokens(rows.get("b:month")!);
    const token = await liveToken(w, b, max, { method });
    await chargesFlag(b.organizationId, true);
    await sweepAt(T7, T2);
    const [frozen] = await renewalBills(b.organizationId);
    await w.charges.prepare(frozen!.charges[0]!.id, T2);
    const bill = await billOf(frozen!.id);
    const charge = await chargeOf(frozen!.charges[0]!.id);
    expect(charge).toMatchObject({ status: "ORDERED" });
    return { b, token, bill, charge };
}

function captured(
    charge: { providerOrderId: string | null },
    bill: { id: string; totalPaise: number },
    over: Partial<Parameters<typeof paymentPayload>[0]> = {},
) {
    return {
        id: `pay_${bill.id}`,
        orderId: charge.providerOrderId!,
        amount: bill.totalPaise,
        notes: { saroh_bill: bill.id },
        ...over,
    };
}

/** A PENDING setup row the fake knows, for the business. */
async function pendingSetup(
    b: TokenBusiness,
    opts: { linked?: boolean; max?: number; setupBillId?: string } = {},
) {
    n += 1;
    const made = await w.fake.tokens.createSetup({
        organizationId: b.organizationId,
        purpose: { mandateId: `seed_u9_${n}_${b.organizationId}` },
        method: "UPI",
        providerCustomerId: "cust_fake",
        customerPhone: null,
        firstAmountPaise: 100,
        maxAmountPaise: opts.max ?? 40_000,
        startAt: RENEWAL,
        description: "test",
    });
    const tokenId = `token_u9_${n}_${Date.now()}`;
    const row = await prisma.sarohMandate.create({
        data: {
            organizationId: b.organizationId,
            billingProfileId: b.billingProfileId,
            provider: "RAZORPAY",
            providerCustomerId: "cust_fake",
            providerTokenId: opts.linked === false ? null : tokenId,
            setupOrderId: made.setupOrderId,
            setupBillId: opts.setupBillId ?? null,
            method: "UPI",
            maxAmountPaise: opts.max ?? 40_000,
            currency: "INR",
            frequency: "MONTHLY",
            startAt: RENEWAL,
            setupExpiresAt: new Date("2030-07-12T00:00:00Z"),
        },
    });
    return { row, tokenId, setupOrderId: made.setupOrderId };
}

describe("payments on Saroh bills (billing map U9)", () => {
    it("payment.captured for a renewal: the invoice is the frozen bill line for line, the cycle advances", async () => {
        const { b, bill, charge } = await orderedRenewal();
        const result = await send(
            w,
            "payment.captured",
            paymentPayload(captured(charge, bill)),
            { now: RENEWAL },
        );
        expect(result).toEqual({ status: "processed", changed: true });
        const paid = await billOf(bill.id);
        expect(paid.status).toBe("PAID");
        const invoice = await prisma.sarohInvoice.findUniqueOrThrow({
            where: { id: paid.invoiceId! },
            include: { lines: { orderBy: { position: "asc" } } },
        });
        const frozen = bill.bill as {
            lines: { kind: string; taxablePaise: number }[];
        };
        expect(invoice.lines.map((l) => [l.kind, l.taxablePaise])).toEqual(
            frozen.lines.map((l) => [l.kind, l.taxablePaise]),
        );
        expect(invoice.totalPaise).toBe(bill.totalPaise);
        expect(invoice.providerPaymentId).toBe(`pay_${bill.id}`);
        expect((await subOf(b)).currentPeriodEnd).toEqual(
            istStartOf("2030-08-16"),
        );
        expect(await chargeOf(charge.id)).toMatchObject({ status: "CAPTURED" });
    });

    it("the same event twice: one invoice, one inbox row", async () => {
        const { bill, charge } = await orderedRenewal();
        const payload = paymentPayload(captured(charge, bill));
        const eventId = `evt_dup_${bill.id}`;
        await send(w, "payment.captured", payload, { eventId, now: RENEWAL });
        expect(
            await send(w, "payment.captured", payload, {
                eventId,
                now: RENEWAL,
            }),
        ).toEqual({ status: "duplicate", changed: false });
        expect(
            await prisma.sarohInvoice.count({ where: { billId: bill.id } }),
        ).toBe(1);
        expect(
            await prisma.billingWebhookEvent.count({
                where: { providerEventId: eventId },
            }),
        ).toBe(1);
    });

    it("payment.captured then order.paid for one order: one invoice", async () => {
        const { bill, charge } = await orderedRenewal();
        const p = captured(charge, bill);
        await send(w, "payment.captured", paymentPayload(p), { now: RENEWAL });
        const second = await send(w, "order.paid", orderPaidPayload(p), {
            now: RENEWAL,
        });
        expect(second).toEqual({ status: "ignored", changed: false });
        expect(
            await prisma.sarohInvoice.count({ where: { billId: bill.id } }),
        ).toBe(1);
        // The token branch ran first: the old path never called it unmatched.
        expect(
            await prisma.billingAction.count({
                where: { code: "billing_webhook_unmatched" },
            }),
        ).toBe(0);
    });

    it("notes naming another business's bill: not applied, raised", async () => {
        const { b, bill, charge } = await orderedRenewal();
        const other = await orderedRenewal();
        const eventId = `evt_mismatch_${bill.id}`;
        const result = await send(
            w,
            "payment.captured",
            paymentPayload(
                captured(charge, bill, {
                    notes: { saroh_bill: other.bill.id },
                }),
            ),
            { eventId, now: RENEWAL },
        );
        expect(result.changed).toBe(false);
        expect((await billOf(bill.id)).status).toBe("OPEN");
        expect(await actionsOf(b.organizationId)).toContain(
            "saroh_bill_order_mismatch",
        );
        const inbox = await prisma.billingWebhookEvent.findFirstOrThrow({
            where: { providerEventId: eventId },
        });
        expect(inbox.processedAt).toBeNull();
        expect(inbox.organizationId).toBe(b.organizationId);
    });

    it("a capture on a bill voided by a change is refunded (BILL_REPLACED); on an expired bill, BILL_ENDED", async () => {
        for (const [status, voidReason, words] of [
            ["VOID", "CHANGE_OPENED", "BILL_REPLACED"],
            ["EXPIRED", null, "BILL_ENDED"],
        ] as const) {
            const { b, bill, charge } = await orderedRenewal();
            await prisma.sarohBill.update({
                where: { id: bill.id },
                data: { status, voidReason, voidedAt: T2 },
            });
            await send(
                w,
                "payment.captured",
                paymentPayload(captured(charge, bill)),
                {
                    now: RENEWAL,
                },
            );
            const job = await prisma.job.findFirstOrThrow({
                where: {
                    organizationId: b.organizationId,
                    type: BILLING_REFUND_TYPE,
                },
            });
            expect(job.payload).toMatchObject({
                providerPaymentId: `pay_${bill.id}`,
                customerReason: words,
            });
            expect(
                await prisma.sarohInvoice.count({ where: { billId: bill.id } }),
            ).toBe(0);
        }
    });

    it("payment.failed on a renewal debit: a bill to pay (FAILED), due from the renewal", async () => {
        const { bill, charge } = await orderedRenewal();
        await send(
            w,
            "payment.failed",
            paymentPayload(
                captured(charge, bill, {
                    status: "failed",
                    errorReason: "payment_failed",
                }),
            ),
            { now: T2 },
        );
        expect(await chargeOf(charge.id)).toMatchObject({
            status: "FAILED",
            failureReason: "payment_failed",
        });
        expect(await billOf(bill.id)).toMatchObject({
            status: "OPEN",
            collectBy: "PAY_LINK",
            payLinkReason: "FAILED",
            dueAt: paymentDueFrom(RENEWAL),
        });
    });

    it("payment.failed on a pay-link attempt: that attempt only; the bill stays open, no payment due", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        await chargesFlag(b.organizationId, true);
        await sweepAt(T7);
        const [bill] = await renewalBills(b.organizationId);
        expect(bill).toMatchObject({ collectBy: "PAY_LINK" });
        const charge = await prisma.sarohCharge.create({
            data: {
                organizationId: b.organizationId,
                billId: bill!.id,
                kind: "PAY_LINK",
                key: `sb_${bill!.id}_9`,
                attempt: 9,
                amountPaise: bill!.totalPaise,
                currency: "INR",
                status: "ORDERED",
                providerOrderId: `order_link_${bill!.id}`,
            },
        });
        await send(
            w,
            "payment.failed",
            paymentPayload(captured(charge, bill!, { status: "failed" })),
            { now: T5 },
        );
        expect((await chargeOf(charge.id)).status).toBe("FAILED");
        expect(await billOf(bill!.id)).toMatchObject({
            status: "OPEN",
            payBy: bill!.payBy,
            dueAt: bill!.dueAt,
        });
        expect((await subOf(b)).status).toBe("ACTIVE");
    });

    it("order.notification.failed: no debit, the bill to pay (NOTICE_FAILED), due from the renewal", async () => {
        const { b, bill, charge } = await orderedRenewal("UPI");
        await send(
            w,
            "order.notification.failed",
            notificationPayload(charge.providerOrderId!),
            {
                now: T2,
            },
        );
        expect(await chargeOf(charge.id)).toMatchObject({
            status: "ABANDONED",
            notificationStatus: "FAILED",
        });
        expect(await billOf(bill.id)).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "NOTICE_FAILED",
            dueAt: paymentDueFrom(RENEWAL),
        });
        expect(await emailsOf(b.organizationId)).toContain(
            "BILL_TO_PAY:OPENED",
        );
        await w.charges.debit(charge.id, RENEWAL);
        expect(w.fake.tokens.calls.filter((c) => c.op === "charge")).toEqual(
            [],
        );
    });

    it("order.notification.delivered: noted on the charge only", async () => {
        const { bill, charge } = await orderedRenewal("UPI");
        await send(
            w,
            "order.notification.delivered",
            notificationPayload(charge.providerOrderId!),
            {
                now: T2,
            },
        );
        expect(await chargeOf(charge.id)).toMatchObject({
            status: "ORDERED",
            notificationStatus: "DELIVERED",
        });
        expect((await billOf(bill.id)).collectBy).toBe("AUTOPAY");
    });

    it("the ₹1 check captured: refunded quietly, its payment kept, the token linked", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        const { row, setupOrderId } = await pendingSetup(b, { linked: false });
        await send(
            w,
            "payment.captured",
            paymentPayload({
                id: `pay_chk_${row.id}`,
                orderId: setupOrderId,
                amount: 100,
                tokenId: `token_chk_${row.id}`,
                notes: { saroh_mandate: row.id },
            }),
            { now: T7 },
        );
        expect(await mandateOf(row.id)).toMatchObject({
            setupCheckPaymentId: `pay_chk_${row.id}`,
            providerTokenId: `token_chk_${row.id}`,
            status: "PENDING",
        });
        const refund = await prisma.job.findFirstOrThrow({
            where: {
                organizationId: b.organizationId,
                type: BILLING_REFUND_TYPE,
            },
        });
        expect(refund.payload).toMatchObject({
            customerReason: "AUTOPAY_CHECK",
        });
        expect(await emailsOf(b.organizationId)).toEqual([]);
        expect((await tokenJobs(row.id)).map((j) => j.type)).toContain(
            "billing.token.expire",
        );
    });
});

describe("token events (billing map U9)", () => {
    it("token.confirmed for a new token: the old one let go (REPLACED) and queued for cancel, the new current; a replay changes nothing", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        const old = await liveToken(w, b, 20_000);
        const { row, tokenId } = await pendingSetup(b);
        await send(
            w,
            "token.confirmed",
            tokenPayload({ id: tokenId, maxAmount: 40_000 }),
            {
                now: T7,
            },
        );
        expect(await mandateOf(old.id)).toMatchObject({
            isCurrent: false,
            cancelReason: "REPLACED",
            status: "ACTIVE",
        });
        expect(await mandateOf(row.id)).toMatchObject({
            status: "ACTIVE",
            isCurrent: true,
            maxAmountPaise: 40_000,
        });
        expect((await tokenJobs(old.id)).map((j) => j.type)).toEqual([
            "billing.token.cancel",
        ]);
        await send(w, "token.confirmed", tokenPayload({ id: tokenId }), {
            now: T5,
        });
        expect(await mandateOf(row.id)).toMatchObject({
            status: "ACTIVE",
            isCurrent: true,
            providerEventAt: T5,
        });
        expect(await tokenJobs(old.id)).toHaveLength(1);
    });

    it("token.rejected after its setup was paid: the new one FAILED, the old one current and kept; a bill above it freezes ABOVE_TOKEN", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        await chargesFlag(b.organizationId, true);
        const old = await liveToken(w, b, 1_000);
        const { row, tokenId } = await pendingSetup(b);
        await send(
            w,
            "token.rejected",
            tokenPayload({ id: tokenId, status: "rejected" }),
            {
                now: ist("2030-07-08"),
            },
        );
        expect(await mandateOf(row.id)).toMatchObject({ status: "FAILED" });
        expect(await mandateOf(old.id)).toMatchObject({
            isCurrent: true,
            cancelRequestedAt: null,
        });
        await sweepAt(T7);
        const [bill] = await renewalBills(b.organizationId);
        expect(bill).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "ABOVE_TOKEN",
        });
    });

    it.each(["paused", "cancelled"])(
        "token.%s: autopay off; the open autopay renewal before T-2 becomes a bill to pay",
        async (what) => {
            const b = await monthlyOnTokens(rows.get("b:month")!);
            await chargesFlag(b.organizationId, true);
            const token = await liveToken(w, b, 20_000);
            await sweepAt(T7);
            const [bill] = await renewalBills(b.organizationId);
            expect(bill).toMatchObject({ collectBy: "AUTOPAY" });
            await send(
                w,
                `token.${what}`,
                tokenPayload({ id: token.providerTokenId!, status: what }),
                { now: T5 },
            );
            expect(await mandateOf(token.id)).toMatchObject(
                what === "paused"
                    ? { status: "PAUSED", isCurrent: true }
                    : {
                          status: "CANCELLED",
                          isCurrent: false,
                          cancelReason: "PROVIDER",
                      },
            );
            expect(await billOf(bill!.id)).toMatchObject({
                collectBy: "PAY_LINK",
                payLinkReason: "AUTOPAY_OFF",
            });
        },
    );

    it("token.paused then resumed: the bill to pay goes back to autopay", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        await chargesFlag(b.organizationId, true);
        const token = await liveToken(w, b, 20_000);
        await sweepAt(T7);
        const [bill] = await renewalBills(b.organizationId);
        const id = token.providerTokenId!;
        await send(w, "token.paused", tokenPayload({ id, status: "paused" }), {
            now: T5,
        });
        expect(await billOf(bill!.id)).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "AUTOPAY_OFF",
        });
        await send(w, "token.confirmed", tokenPayload({ id }), {
            now: T5,
            createdAt: new Date(T5.getTime() + 60_000),
        });
        expect(await mandateOf(token.id)).toMatchObject({ status: "ACTIVE" });
        const [after] = await renewalBills(b.organizationId);
        expect(after).toMatchObject({ collectBy: "AUTOPAY" });
    });

    it("a stale token.confirmed after token.cancelled is ignored", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        const token = await liveToken(w, b, 20_000);
        const log = jest.spyOn(Logger.prototype, "log");
        await send(
            w,
            "token.cancelled",
            tokenPayload({ id: token.providerTokenId!, status: "cancelled" }),
            {
                now: T5,
                createdAt: T5,
            },
        );
        await send(
            w,
            "token.confirmed",
            tokenPayload({ id: token.providerTokenId! }),
            {
                now: T5,
                createdAt: T7,
            },
        );
        expect((await mandateOf(token.id)).status).toBe("CANCELLED");
        expect(
            log.mock.calls.some((c) =>
                String(c[0]).startsWith(
                    `saroh_token_event_stale type=confirmed token=${token.id}`,
                ),
            ),
        ).toBe(true);
        log.mockRestore();
    });

    it.each([
        ["5 days before renewal", T5, "AUTOPAY"],
        ["1 day before renewal", ist("2030-07-15"), "PAY_LINK"],
    ])(
        "token.confirmed with an AUTOPAY_OFF bill to pay %s: %s",
        async (_, now, collectBy) => {
            const b = await monthlyOnTokens(rows.get("b:month")!);
            await chargesFlag(b.organizationId, true);
            await sweepAt(T7);
            const [before] = await renewalBills(b.organizationId);
            expect(before).toMatchObject({
                collectBy: "PAY_LINK",
                payLinkReason: "AUTOPAY_OFF",
            });
            const { tokenId } = await pendingSetup(b);
            await send(
                w,
                "token.confirmed",
                tokenPayload({ id: tokenId, maxAmount: 40_000 }),
                {
                    now,
                },
            );
            const open = await prisma.sarohBill.findFirstOrThrow({
                where: {
                    organizationId: b.organizationId,
                    kind: "RENEWAL",
                    status: "OPEN",
                },
            });
            expect(open.collectBy).toBe(collectBy);
        },
    );

    it("token.confirmed before the capture links it: kept as unknown, then the settle read confirms it", async () => {
        const row = rows.get("b:month")!;
        const b = await monthlyOnTokens(row, {
            currentPeriodEnd: null,
            collection: null,
        });
        const bill = await storeBill(b, row, sampleBill({ kind: "FIRST" }), {
            collectBy: "SETUP",
            // Still open when paid at T7: a checkout paid after it ran out is refunded.
            expiresAt: new Date(T7.getTime() + 60 * 60 * 1000),
        });
        const { row: m, setupOrderId } = await pendingSetup(b, {
            linked: false,
            setupBillId: bill.id,
        });
        const setup = w.fake.tokens.merchant.authorise(setupOrderId);
        const tokenId = setup.providerMandateId!;
        await prisma.sarohCharge.create({
            data: {
                organizationId: b.organizationId,
                billId: bill.id,
                mandateId: m.id,
                kind: "SETUP",
                key: `sb_${bill.id}_1`,
                attempt: 1,
                amountPaise: bill.totalPaise,
                currency: "INR",
                status: "ORDERED",
                providerOrderId: setupOrderId,
            },
        });
        const first = await send(
            w,
            "token.confirmed",
            tokenPayload({ id: tokenId }),
            {
                now: T7,
            },
        );
        expect(first).toEqual({ status: "ignored", changed: false });
        expect((await mandateOf(m.id)).status).toBe("PENDING");

        await send(
            w,
            "payment.captured",
            paymentPayload({
                id: `pay_setup_${bill.id}`,
                orderId: setupOrderId,
                amount: bill.totalPaise,
                tokenId,
                notes: { saroh_bill: bill.id },
            }),
            { now: T7 },
        );
        expect((await billOf(bill.id)).status).toBe("PAID");
        expect((await mandateOf(m.id)).providerTokenId).toBe(tokenId);
        expect((await tokenJobs(m.id)).map((j) => j.type)).toContain(
            "billing.token.expire",
        );
        await w.settle.settle(m.id, T5);
        expect(await mandateOf(m.id)).toMatchObject({
            status: "ACTIVE",
            isCurrent: true,
        });
    });
});

describe("disputes on a token-path invoice (billing map U9)", () => {
    async function paidRenewal() {
        const made = await orderedRenewal();
        await send(
            w,
            "payment.captured",
            paymentPayload(captured(made.charge, made.bill)),
            {
                now: RENEWAL,
            },
        );
        return made;
    }

    it("created: the plan continues, billing_dispute_open; won: nothing new", async () => {
        const { b, bill } = await paidRenewal();
        await send(
            w,
            "payment.dispute.created",
            disputePayload({
                id: `disp_${bill.id}`,
                paymentId: `pay_${bill.id}`,
                status: "open",
            }),
        );
        expect(await actionsOf(b.organizationId)).toContain(
            "billing_dispute_open",
        );
        expect((await subOf(b)).status).toBe("ACTIVE");
        const before = await prisma.sarohBill.count({
            where: { organizationId: b.organizationId },
        });
        await send(
            w,
            "payment.dispute.won",
            disputePayload({
                id: `disp_${bill.id}`,
                paymentId: `pay_${bill.id}`,
                status: "won",
            }),
        );
        expect(
            await prisma.sarohBill.count({
                where: { organizationId: b.organizationId },
            }),
        ).toBe(before);
    });

    it("lost in full: the bill again (REBILL) and payment due", async () => {
        const { b, bill } = await paidRenewal();
        await send(
            w,
            "payment.dispute.lost",
            disputePayload({
                id: `disp_${bill.id}`,
                paymentId: `pay_${bill.id}`,
                amount: bill.totalPaise,
                status: "lost",
            }),
            { now: ist("2030-07-20") },
        );
        const rebill = await prisma.sarohBill.findFirstOrThrow({
            where: { organizationId: b.organizationId, kind: "REBILL" },
        });
        expect(rebill).toMatchObject({
            status: "OPEN",
            payLinkReason: "DISPUTE_LOST",
            totalPaise: bill.totalPaise,
        });
        expect((await subOf(b)).status).toBe("PAST_DUE");
    });

    it("a REBILL takes no waiting adjustment, and paying it never moves the paid-to date back", async () => {
        const { b, bill } = await paidRenewal();
        const adjustment = await prisma.sarohBillAdjustment.create({
            data: {
                organizationId: b.organizationId,
                direction: "CREDIT",
                amountPaise: 500,
                currency: "INR",
                reason: "sample",
                createdByUserId: b.ownerUserId,
                auditEventId: "audit_sample",
            },
        });
        // The next cycle was paid since: paid to 16 Sep.
        await prisma.subscription.update({
            where: { id: b.subscriptionId },
            data: { currentPeriodEnd: istStartOf("2030-09-16") },
        });
        await send(
            w,
            "payment.dispute.lost",
            disputePayload({
                id: `disp_${bill.id}`,
                paymentId: `pay_${bill.id}`,
                status: "lost",
            }),
            { now: ist("2030-08-20") },
        );
        const rebill = await prisma.sarohBill.findFirstOrThrow({
            where: { organizationId: b.organizationId, kind: "REBILL" },
        });
        expect(rebill.totalPaise).toBe(bill.totalPaise);
        expect(
            await prisma.sarohBillAdjustment.findUniqueOrThrow({
                where: { id: adjustment.id },
            }),
        ).toMatchObject({ billId: null, consumedAt: null });
        const order = `order_rebill_${rebill.id}`;
        await prisma.sarohCharge.create({
            data: {
                organizationId: b.organizationId,
                billId: rebill.id,
                kind: "PAY_LINK",
                key: `sb_${rebill.id}_1`,
                attempt: 1,
                amountPaise: rebill.totalPaise,
                currency: "INR",
                status: "ORDERED",
                providerOrderId: order,
            },
        });
        await send(
            w,
            "payment.captured",
            paymentPayload({
                id: `pay_${rebill.id}`,
                orderId: order,
                amount: rebill.totalPaise,
            }),
            { now: ist("2030-08-21") },
        );
        expect((await billOf(rebill.id)).status).toBe("PAID");
        expect((await subOf(b)).currentPeriodEnd).toEqual(
            istStartOf("2030-09-16"),
        );
    });

    it("lost in part: raised, no REBILL", async () => {
        const { b, bill } = await paidRenewal();
        await send(
            w,
            "payment.dispute.lost",
            disputePayload({
                id: `disp_${bill.id}`,
                paymentId: `pay_${bill.id}`,
                amount: 100,
                status: "lost",
            }),
        );
        expect(await actionsOf(b.organizationId)).toContain(
            "saroh_dispute_lost_partial",
        );
        expect(
            await prisma.sarohBill.count({
                where: { organizationId: b.organizationId, kind: "REBILL" },
            }),
        ).toBe(0);
    });
});

describe("log lines carry ids only (billing map U9)", () => {
    it("no VPA, Razorpay token id or amount in any line", async () => {
        const { b, bill, charge } = await orderedRenewal();
        const { tokenId } = await pendingSetup(b);
        const spies = (["log", "warn", "error"] as const).map((m) =>
            jest.spyOn(Logger.prototype, m),
        );
        await send(
            w,
            "token.confirmed",
            tokenPayload({
                id: tokenId,
                vpa: { username: "privatepayer", handle: "okbank" },
            }),
            { now: T5 },
        );
        await send(
            w,
            "payment.captured",
            paymentPayload(captured(charge, bill)),
            {
                now: RENEWAL,
            },
        );
        const lines = spies.flatMap((s) =>
            s.mock.calls.map((c) => String(c[0])),
        );
        spies.forEach((s) => s.mockRestore());
        expect(lines.some((l) => l.startsWith("saroh_token_event"))).toBe(true);
        for (const line of lines) {
            expect(line).not.toContain(tokenId);
            expect(line).not.toContain("privatepayer");
            expect(line).not.toContain(String(bill.totalPaise));
        }
    });
});

describe("money applied once at the same moment (billing map U9)", () => {
    it("two webhooks for one bill at once: one invoice", async () => {
        const { bill, charge } = await orderedRenewal();
        const p = captured(charge, bill);
        const results = await Promise.allSettled([
            send(w, "payment.captured", paymentPayload(p), { now: RENEWAL }),
            send(w, "order.paid", orderPaidPayload(p), { now: RENEWAL }),
        ]);
        expect(results.map((r) => r.status)).toEqual([
            "fulfilled",
            "fulfilled",
        ]);
        expect(
            await prisma.sarohInvoice.count({ where: { billId: bill.id } }),
        ).toBe(1);
    });

    it("a webhook and a LOOK at once: one invoice", async () => {
        const { bill, charge } = await orderedRenewal();
        await prisma.sarohCharge.update({
            where: { id: charge.id },
            data: { status: "DEBITING" },
        });
        w.fake.tokens.pay(
            charge.providerOrderId!,
            `pay_${bill.id}`,
            bill.totalPaise,
        );
        await Promise.allSettled([
            send(
                w,
                "payment.captured",
                paymentPayload(captured(charge, bill)),
                {
                    now: RENEWAL,
                },
            ),
            w.charges.lookChargeOnce(charge.id, RENEWAL),
        ]);
        expect(
            await prisma.sarohInvoice.count({ where: { billId: bill.id } }),
        ).toBe(1);
        expect((await billOf(bill.id)).status).toBe("PAID");
    });
});

describe("the token branch under a held lock (billing map U9)", () => {
    it("a billing-cycle lock held past the wait: 503 and no inbox row", async () => {
        const { b, bill, charge } = await orderedRenewal();
        const before = process.env.PLAN_METER_LOCK_WAIT_MS;
        process.env.PLAN_METER_LOCK_WAIT_MS = "300";
        const eventId = `evt_locked_${bill.id}`;
        let release!: () => void;
        const held = new Promise<void>((r) => (release = r));
        let onLocked!: () => void;
        const locked = new Promise<void>((r) => (onLocked = r));
        const holding = prisma.$transaction(
            async (tx) => {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${billingCycleLock(b.organizationId)}))`;
                onLocked();
                await held;
            },
            { timeout: 20_000 },
        );
        try {
            // The lock is held once the holder says so; it failing fails here.
            await Promise.race([locked, holding]);
            await expect(
                send(
                    w,
                    "payment.captured",
                    paymentPayload(captured(charge, bill)),
                    {
                        eventId,
                        now: RENEWAL,
                    },
                ),
            ).rejects.toMatchObject({ status: 503 });
        } finally {
            release();
            await holding;
            process.env.PLAN_METER_LOCK_WAIT_MS = before;
        }
        expect(
            await prisma.billingWebhookEvent.count({
                where: { providerEventId: eventId },
            }),
        ).toBe(0);
    });
});
