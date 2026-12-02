/**
 * A captured payment applied to its Saroh bill against a real Postgres
 * (billing map U4): the subscription moved onto tokens and the bill's
 * cycle, the offer and coupon stamped once, the invoice exactly the frozen
 * bill; the same payment twice, a payment for a dead bill, a wrong amount,
 * a renewal, a free bill, a yearly plan with packs, and the year-end
 * merge's dropped credit. Sample catalogue only. Integration project
 * (TEST_DATABASE_URL); run under TEST_RLS=on too.
 */
import { prisma } from "@saroh/database";

import type { TokenBusiness } from "../../../../test/fixtures/token-bills";
import {
    installCatalogue,
    payBillDirectly,
    sampleBill,
    storeBill,
    TEST_SELLER,
    tokenBusiness,
} from "../../../../test/fixtures/token-bills";
import { renewalWorld } from "../../../../test/fixtures/token-renewals";
import { chargeInFlightInTx } from "../../admin/admin-bill-adjustments";
import { istStartOf } from "../bill-dates";
import { BILLING_REFUND_TYPE } from "../double-charge";
import { DoubleChargeRefundHandler } from "../double-charge-refund.job";
import { SarohInvoicesService } from "../saroh-invoices.service";
import type { CapturedPayment } from "./bill-capture";
import { applyBillCaptureInTx, applyFreeBillInTx } from "./bill-capture";
import type { BillInputsRequest } from "./bill-inputs";
import { lapseDueBillInTx } from "./bill-to-pay";
import type { ChooseCollection, FreezeResult } from "./bills";
import { expireBillInTx, freezeBillInTx, reopenOnTimeInTx } from "./bills";

const NOW = new Date("2030-06-16T06:00:00Z");
const OFFER = { offerId: "sample-launch", endsOn: "2030-08-01" };
const invoices = new SarohInvoicesService(TEST_SELLER);
let rows: Map<string, string>;
let n = 0;

beforeAll(async () => {
    rows = await installCatalogue(301);
});

const oneTime: ChooseCollection = () => ({ collectBy: "ONE_TIME" });
const payLink: ChooseCollection = () => ({
    collectBy: "PAY_LINK",
    payLinkReason: "AUTOPAY_OFF",
    payBy: istStartOf("2030-07-01"),
    dueAt: istStartOf("2030-07-08"),
});

const freeze = (
    request: Omit<BillInputsRequest, "now">,
    choose: ChooseCollection = oneTime,
    now = NOW,
) =>
    prisma.$transaction((tx) =>
        freezeBillInTx(tx, { now, ...request }, choose),
    );

/** The provider made an order for the bill's charge (U6's step). */
async function ordered(frozen: FreezeResult): Promise<string> {
    let charge = frozen.charge;
    if (!charge) {
        charge = await prisma.sarohCharge.create({
            data: {
                organizationId: frozen.bill.organizationId,
                billId: frozen.bill.id,
                kind: "PAY_LINK",
                key: `sb_${frozen.bill.id}_1`,
                attempt: 1,
                amountPaise: frozen.bill.totalPaise,
                currency: frozen.bill.currency,
            },
        });
    }
    const providerOrderId = `order_u4_${++n}_${Date.now()}`;
    await prisma.sarohCharge.update({
        where: { id: charge.id },
        data: { providerOrderId, status: "ORDERED" },
    });
    return providerOrderId;
}

const pay = (providerOrderId: string, over: Partial<CapturedPayment> = {}) =>
    prisma.$transaction((tx) =>
        applyBillCaptureInTx(
            tx,
            {
                providerOrderId,
                providerPaymentId: `pay_${providerOrderId}`,
                amountPaise: 0,
                currency: "INR",
                capturedAt: NOW,
                method: "upi",
                via: "CONFIRM",
                ...over,
            },
            invoices,
        ),
    );

const total = async (billId: string) =>
    (await prisma.sarohBill.findUniqueOrThrow({ where: { id: billId } }))
        .totalPaise;

/** A monthly `b` business in the offer, its June bill (1 Jun–1 Jul, basis 8,325) paid. */
async function juneInOffer(): Promise<TokenBusiness> {
    const row = rows.get("b:month")!;
    const b = await tokenBusiness({
        planRowId: row,
        sub: {
            collection: "TOKENS",
            provider: "RAZORPAY",
            anchorDay: 1,
            currentPeriodEnd: istStartOf("2030-07-01"),
            offerId: OFFER.offerId,
            offerEndsAt: new Date(`${OFFER.endsOn}T00:00:00.000Z`),
            offerStampedAt: new Date("2030-06-01T06:00:00Z"),
        },
    });
    const june = await storeBill(
        b,
        row,
        sampleBill({ kind: "FIRST", offer: OFFER, catalogueVersion: 301 }),
    );
    await payBillDirectly(june.id, new Date("2030-06-01T06:00:00Z"));
    return b;
}

describe("applyBillCaptureInTx (billing map U4)", () => {
    it("a first bill paid: tokens, the plan and packs, the cycle, the offer stamped once, the invoice as frozen", async () => {
        const b = await tokenBusiness({ planRowId: rows.get("a:month")! });
        const frozen = await freeze({
            organizationId: b.organizationId,
            kind: "FIRST",
            stream: "PLAN",
            target: {
                planId: "b",
                cycle: "month",
                addons: [{ addonId: "more-things", quantity: 1 }],
            },
        });
        expect(frozen.bill.holdsOfferId).toBe("sample-launch");
        const order = await ordered(frozen);
        const outcome = await pay(order, {
            amountPaise: frozen.bill.totalPaise,
        });
        expect(outcome).toMatchObject({
            outcome: "APPLIED",
            billId: frozen.bill.id,
        });
        const sub = await prisma.subscription.findUniqueOrThrow({
            where: { id: b.subscriptionId },
            include: { addons: true },
        });
        expect(sub).toMatchObject({
            collection: "TOKENS",
            provider: "RAZORPAY",
            providerSubscriptionId: null,
            status: "ACTIVE",
            planId: rows.get("b:month"),
            billingCycle: "month",
            anchorDay: 16,
            currentPeriodEnd: istStartOf("2030-07-16"),
            offerId: "sample-launch",
            offerEndsAt: new Date("2030-11-16T00:00:00.000Z"),
        });
        expect(sub.addons.map((a) => [a.addonId, a.quantity])).toEqual([
            ["more-things", 1],
        ]);
        const invoice = await prisma.sarohInvoice.findUniqueOrThrow({
            where: { id: outcome.invoiceId! },
            include: { lines: { orderBy: { position: "asc" } } },
        });
        expect(invoice.totalPaise).toBe(frozen.bill.totalPaise);
        expect(invoice.source).toBe("NEW");
        expect(invoice.lines.map((l) => [l.kind, l.taxablePaise])).toEqual(
            frozen.periodBill.lines.map((l) => [l.kind, l.taxablePaise]),
        );
        expect(
            await prisma.sarohCharge.findUniqueOrThrow({
                where: { id: frozen.charge!.id },
            }),
        ).toMatchObject({ status: "CAPTURED", method: "upi" });
    });

    it("AE2's change paid: its credit line on the invoice; the same payment again changes nothing", async () => {
        const b = await juneInOffer();
        const frozen = await freeze({
            organizationId: b.organizationId,
            kind: "CHANGE",
            stream: "PLAN",
            target: {
                planId: "b",
                cycle: "month",
                addons: [{ addonId: "more-things", quantity: 1 }],
            },
        });
        expect(frozen.bill.totalPaise).toBe(7_832);
        const order = await ordered(frozen);
        const first = await pay(order, { amountPaise: 7_832 });
        const invoice = await prisma.sarohInvoice.findUniqueOrThrow({
            where: { id: first.invoiceId! },
            include: { lines: { orderBy: { position: "asc" } } },
        });
        expect(
            invoice.lines.map(
                ({
                    id: _i,
                    invoiceId: _v,
                    organizationId: _o,
                    position: _p,
                    ...l
                }) => l,
            ),
        ).toEqual(frozen.periodBill.lines.map(({ ref: _r, ...l }) => l));
        expect(invoice.lines[2]).toMatchObject({
            kind: "CREDIT",
            taxablePaise: -4_163,
            taxPaise: -750,
        });
        // The offer was stamped before; it stays as it was.
        expect(
            await prisma.subscription.findUniqueOrThrow({
                where: { id: b.subscriptionId },
            }),
        ).toMatchObject({
            offerEndsAt: new Date("2030-08-01T00:00:00.000Z"),
        });

        for (const via of ["WEBHOOK", "RECONCILE"] as const) {
            expect(await pay(order, { amountPaise: 7_832, via })).toEqual({
                outcome: "ALREADY_APPLIED",
                billId: frozen.bill.id,
                invoiceId: first.invoiceId,
            });
        }
        expect(
            await prisma.sarohInvoice.count({
                where: { billId: frozen.bill.id },
            }),
        ).toBe(1);
    });

    it("a payment for a voided bill is refunded, with no invoice", async () => {
        const b = await juneInOffer();
        const frozen = await freeze(
            {
                organizationId: b.organizationId,
                kind: "RENEWAL",
                stream: "PLAN",
            },
            payLink,
        );
        const order = await ordered(frozen);
        await prisma.sarohBill.update({
            where: { id: frozen.bill.id },
            data: { status: "VOID", voidedAt: NOW, voidReason: "REFROZEN" },
        });
        expect(
            await pay(order, { amountPaise: frozen.bill.totalPaise }),
        ).toEqual({
            outcome: "REFUND_CLAIMED",
            billId: frozen.bill.id,
        });
        expect(
            await prisma.job.count({ where: { type: BILLING_REFUND_TYPE } }),
        ).toBe(1);
        expect(
            await prisma.sarohInvoice.count({
                where: { billId: frozen.bill.id },
            }),
        ).toBe(0);
    });

    it("a payment of another amount is raised; the bill stays open with no invoice", async () => {
        const b = await juneInOffer();
        const frozen = await freeze(
            {
                organizationId: b.organizationId,
                kind: "RENEWAL",
                stream: "PLAN",
            },
            payLink,
        );
        const order = await ordered(frozen);
        expect(await pay(order, { amountPaise: 1 })).toEqual({
            outcome: "MISMATCH",
            billId: frozen.bill.id,
        });
        expect(
            await prisma.billingAction.count({
                where: { code: "saroh_bill_amount_mismatch" },
            }),
        ).toBe(1);
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: frozen.bill.id },
            }),
        ).toMatchObject({ status: "OPEN", invoiceId: null });
    });

    it("an invoice that would be refused moves nothing: the bill stays open, never lapses, the plan unmoved (review 30 Nov)", async () => {
        const b = await juneInOffer();
        const frozen = await freeze(
            {
                organizationId: b.organizationId,
                kind: "RENEWAL",
                stream: "PLAN",
            },
            payLink,
        );
        const order = await ordered(frozen);
        const facts = {
            currency: "USD",
            international: true,
            baseAmount: null,
            baseCurrency: null,
        };
        expect(
            await pay(order, {
                amountPaise: await total(frozen.bill.id),
                via: "WEBHOOK",
                facts,
            }),
        ).toEqual({ outcome: "MISMATCH", billId: frozen.bill.id });
        expect(
            await prisma.subscription.findUniqueOrThrow({
                where: { id: b.subscriptionId },
            }),
        ).toMatchObject({ currentPeriodEnd: istStartOf("2030-07-01") });
        expect(
            await prisma.billingAction.count({
                where: {
                    organizationId: b.organizationId,
                    code: "billing_payment_currency_mismatch",
                },
            }),
        ).toBe(1);
        // Past its due date it never lapses: money was taken.
        expect(
            await prisma.$transaction((tx) =>
                lapseDueBillInTx(tx, frozen.bill.id, istStartOf("2030-07-20")),
            ),
        ).toBe(false);
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: frozen.bill.id },
            }),
        ).toMatchObject({ status: "OPEN", invoiceId: null });
    });

    it("applied by confirm first, the webhook's facts still raise the refusal (review 30 Nov)", async () => {
        const b = await juneInOffer();
        const frozen = await freeze(
            {
                organizationId: b.organizationId,
                kind: "RENEWAL",
                stream: "PLAN",
            },
            payLink,
        );
        const order = await ordered(frozen);
        const amountPaise = await total(frozen.bill.id);
        expect((await pay(order, { amountPaise })).outcome).toBe("APPLIED");
        expect(
            (
                await pay(order, {
                    amountPaise,
                    via: "WEBHOOK",
                    facts: {
                        currency: "USD",
                        international: true,
                        baseAmount: null,
                        baseCurrency: null,
                    },
                })
            ).outcome,
        ).toBe("ALREADY_APPLIED");
        expect(
            await prisma.billingAction.count({
                where: {
                    organizationId: b.organizationId,
                    code: "billing_payment_currency_mismatch",
                },
            }),
        ).toBe(1);
    });

    it("a profile's state moved between freeze and capture: invoiced as frozen, raised", async () => {
        const b = await juneInOffer();
        const frozen = await freeze(
            {
                organizationId: b.organizationId,
                kind: "RENEWAL",
                stream: "PLAN",
            },
            payLink,
        );
        await prisma.billingProfile.update({
            where: { id: b.billingProfileId },
            data: { gstState: "27" },
        });
        const outcome = await pay(await ordered(frozen), {
            amountPaise: frozen.bill.totalPaise,
        });
        expect(
            await prisma.sarohInvoice.findUniqueOrThrow({
                where: { id: outcome.invoiceId! },
            }),
        ).toMatchObject({ placeOfSupply: frozen.bill.placeOfSupply });
        expect(
            await prisma.billingAction.count({
                where: { code: "saroh_bill_supply_changed" },
            }),
        ).toBe(1);
    });

    it("a renewal paid leaves the plan and quantities for its cycle start", async () => {
        const b = await juneInOffer();
        await prisma.subscriptionAddon.create({
            data: {
                organizationId: b.organizationId,
                subscriptionId: b.subscriptionId,
                addonId: "more-things",
                quantity: 2,
                pendingQuantity: 1,
            },
        });
        await prisma.subscription.update({
            where: { id: b.subscriptionId },
            data: {
                pendingPlanId: rows.get("c:month")!,
                pendingFrom: istStartOf("2030-07-01"),
            },
        });
        const frozen = await freeze(
            {
                organizationId: b.organizationId,
                kind: "RENEWAL",
                stream: "PLAN",
            },
            payLink,
        );
        expect(frozen.bill.planId).toBe(rows.get("c:month"));
        await pay(await ordered(frozen), {
            amountPaise: frozen.bill.totalPaise,
        });
        const sub = await prisma.subscription.findUniqueOrThrow({
            where: { id: b.subscriptionId },
            include: { addons: true },
        });
        expect(sub).toMatchObject({
            planId: rows.get("b:month"),
            pendingPlanId: rows.get("c:month"),
            currentPeriodEnd: istStartOf("2030-08-01"),
        });
        expect(sub.addons[0]).toMatchObject({
            quantity: 2,
            pendingQuantity: 1,
        });
    });

    it("a free bill is paid with a total-0 invoice and no payment id", async () => {
        const b = await juneInOffer();
        await prisma.sarohBillAdjustment.create({
            data: {
                organizationId: b.organizationId,
                direction: "CREDIT",
                amountPaise: 8_325,
                currency: "INR",
                reason: "A month on us",
                createdByUserId: b.ownerUserId,
                auditEventId: "audit-u4-free",
            },
        });
        const frozen = await freeze(
            {
                organizationId: b.organizationId,
                kind: "RENEWAL",
                stream: "PLAN",
            },
            payLink,
        );
        expect(frozen.bill.totalPaise).toBe(0);
        expect(frozen.charge).toBeNull();
        const id = await prisma.$transaction((tx) =>
            applyFreeBillInTx(tx, frozen.bill.id, NOW, invoices),
        );
        expect(
            await prisma.sarohInvoice.findUniqueOrThrow({ where: { id: id! } }),
        ).toMatchObject({ totalPaise: 0, providerPaymentId: null });
        expect(
            await prisma.sarohBillAdjustment.findFirstOrThrow({
                where: { organizationId: b.organizationId },
            }),
        ).toMatchObject({ billId: frozen.bill.id, consumedAt: NOW });
        await expect(
            prisma.$transaction((tx) =>
                applyFreeBillInTx(tx, frozen.bill.id, NOW, invoices),
            ),
        ).resolves.toBe(id);
    });

    it("refuses a bill with something to pay as free", async () => {
        const b = await juneInOffer();
        const frozen = await freeze(
            {
                organizationId: b.organizationId,
                kind: "RENEWAL",
                stream: "PLAN",
            },
            payLink,
        );
        await expect(
            prisma.$transaction((tx) =>
                applyFreeBillInTx(tx, frozen.bill.id, NOW, invoices),
            ),
        ).rejects.toThrow(/isn't free/);
    });

    it("monthly → yearly paid with a pack held: the pack stays for its own cycle", async () => {
        const b = await juneInOffer();
        await prisma.subscriptionAddon.create({
            data: {
                organizationId: b.organizationId,
                subscriptionId: b.subscriptionId,
                addonId: "more-things",
                quantity: 1,
            },
        });
        const frozen = await freeze({
            organizationId: b.organizationId,
            kind: "CHANGE",
            stream: "PLAN",
            target: { planId: "b", cycle: "year", addons: [] },
        });
        expect(frozen.periodBill.autopay.reason).toBe("YEARLY");
        await pay(await ordered(frozen), {
            amountPaise: frozen.bill.totalPaise,
        });
        const sub = await prisma.subscription.findUniqueOrThrow({
            where: { id: b.subscriptionId },
            include: { addons: true },
        });
        expect(sub).toMatchObject({
            planId: rows.get("b:year"),
            billingCycle: "year",
            anchorDay: 16,
            currentPeriodEnd: istStartOf("2031-06-16"),
            addonAnchorDay: null,
            addonPeriodEnd: null,
        });
        expect(sub.addons.map((a) => a.quantity)).toEqual([1]);
    });

    it("a coupon that lost to the offer this cycle is stamped with nothing taken off", async () => {
        const b = await tokenBusiness({ planRowId: rows.get("a:month")! });
        const coupon = await prisma.pricingCoupon.create({
            data: {
                code: `U4TEN${Date.now()}`,
                discountPaise: 0,
                percentOff: 10,
                months: 3,
                planIds: ["b"],
                maxRedemptions: 5,
            },
        });
        const frozen = await freeze({
            organizationId: b.organizationId,
            kind: "FIRST",
            stream: "PLAN",
            target: { planId: "b", cycle: "month", addons: [] },
            couponCode: coupon.code,
        });
        expect(frozen.periodBill.applied).toMatchObject({
            offer: true,
            coupon: false,
        });
        await pay(await ordered(frozen), {
            amountPaise: frozen.bill.totalPaise,
        });
        expect(
            await prisma.pricingCouponRedemption.findFirstOrThrow({
                where: { couponId: coupon.id },
            }),
        ).toMatchObject({
            organizationId: b.organizationId,
            discountPaise: 0,
            endsAt: new Date("2030-09-16T00:00:00.000Z"),
        });
    });

    it("the year-end merge with its credit dropped: no credit line, nothing credited, raised once", async () => {
        const yearRow = rows.get("b:year")!;
        const b = await tokenBusiness({
            planRowId: yearRow,
            sub: {
                collection: "TOKENS",
                billingCycle: "year",
                anchorDay: 1,
                currentPeriodEnd: istStartOf("2031-04-01"),
                pendingPlanId: rows.get("b:month")!,
                pendingFrom: istStartOf("2031-04-01"),
                addonAnchorDay: 15,
                addonPeriodEnd: istStartOf("2031-04-15"),
            },
        });
        await prisma.subscriptionAddon.create({
            data: {
                organizationId: b.organizationId,
                subscriptionId: b.subscriptionId,
                addonId: "more-things",
                quantity: 1,
            },
        });
        const addons = await storeBill(
            b,
            yearRow,
            sampleBill({
                stream: "ADDONS",
                kind: "RENEWAL",
                cycle: "year",
                catalogueVersion: 301,
                cycleStart: "2031-03-15",
                addons: [{ addonId: "more-things", quantity: 1 }],
            }),
        );
        await payBillDirectly(addons.id);
        await prisma.billingProfile.update({
            where: { id: b.billingProfileId },
            data: { gstState: "27" },
        });
        const frozen = await freeze(
            {
                organizationId: b.organizationId,
                kind: "RENEWAL",
                stream: "PLAN",
            },
            payLink,
            new Date("2031-03-25T06:00:00Z"),
        );
        expect(frozen.bill.creditedBillId).toBeNull();
        expect(frozen.periodBill.lines.map((l) => l.kind)).toEqual([
            "CHARGE",
            "CHARGE",
        ]);
        expect(
            await prisma.billingAction.count({
                where: {
                    dedupeKey: `saroh_bill_supply_changed:bill:${frozen.bill.id}`,
                },
            }),
        ).toBe(1);
        expect(await total(frozen.bill.id)).toBe(
            frozen.periodBill.totals.totalPaise,
        );
    });
});

describe("a capture after the bill was paid or its checkout ran out (review 1 Dec)", () => {
    const firstBill = async () => {
        const b = await tokenBusiness({ planRowId: rows.get("a:month")! });
        const frozen = await freeze({
            organizationId: b.organizationId,
            kind: "FIRST",
            stream: "PLAN",
            target: { planId: "b", cycle: "month", addons: [] },
        });
        return { b, frozen, order: await ordered(frozen) };
    };
    const refundsFor = (organizationId: string) =>
        prisma.job.findMany({
            where: { type: BILLING_REFUND_TYPE, organizationId },
        });

    it("a second payment on a paid bill: only it is refunded, however often the first comes again", async () => {
        const { b, frozen, order } = await firstBill();
        const amountPaise = frozen.bill.totalPaise;
        const p1 = { providerPaymentId: `p1_${order}`, amountPaise };
        const p2 = { providerPaymentId: `p2_${order}`, amountPaise };
        expect((await pay(order, p1)).outcome).toBe("APPLIED");
        expect((await pay(order, { ...p2, via: "WEBHOOK" })).outcome).toBe(
            "REFUND_CLAIMED",
        );
        // order.paid / payment.captured for P1, redelivered.
        expect((await pay(order, { ...p1, via: "WEBHOOK" })).outcome).toBe(
            "ALREADY_APPLIED",
        );
        const jobs = await refundsFor(b.organizationId);
        expect(
            jobs.map(
                (j) =>
                    (j.payload as { providerPaymentId: string })
                        .providerPaymentId,
            ),
        ).toEqual([p2.providerPaymentId]);
        expect(
            await prisma.sarohCharge.findUniqueOrThrow({
                where: { id: frozen.charge!.id },
            }),
        ).toMatchObject({
            status: "CAPTURED",
            providerPaymentId: p1.providerPaymentId,
        });

        // The refund job, handed the paying payment anyway, never refunds it.
        const refundPayment = jest.fn();
        const handler = new DoubleChargeRefundHandler({
            get: () => ({ refunds: { refundPayment } }),
        } as never);
        await handler.handle({
            ...jobs[0]!,
            payload: { ...(jobs[0]!.payload as object), ...p1 },
        });
        expect(refundPayment).not.toHaveBeenCalled();
        expect(
            await prisma.billingAction.count({
                where: {
                    organizationId: b.organizationId,
                    code: "billing_double_charge_refund_given_up",
                },
            }),
        ).toBe(1);
    });

    it("a checkout on no collection yet, paid after it ran out: ended and refunded, no offer stamped; the sweep ends one never paid", async () => {
        const late = await firstBill();
        expect(late.frozen.bill.holdsOfferId).toBe("sample-launch");
        const sub = await prisma.subscription.findUniqueOrThrow({
            where: { id: late.b.subscriptionId },
        });
        expect(sub.collection).toBeNull();
        const after = new Date(late.frozen.bill.expiresAt!.getTime() + 1);
        expect(
            await pay(late.order, {
                amountPaise: late.frozen.bill.totalPaise,
                capturedAt: after,
                paidAt: after,
            }),
        ).toEqual({ outcome: "REFUND_CLAIMED", billId: late.frozen.bill.id });
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: late.frozen.bill.id },
            }),
        ).toMatchObject({ status: "EXPIRED", invoiceId: null });
        expect(
            await prisma.subscription.findUniqueOrThrow({
                where: { id: late.b.subscriptionId },
            }),
        ).toMatchObject({ offerId: null, collection: null });
        expect(await refundsFor(late.b.organizationId)).toHaveLength(1);

        const left = await firstBill();
        const w = renewalWorld();
        await w.sweep.expireCheckouts(
            new Date(left.frozen.bill.expiresAt!.getTime() + 1),
            { organizationId: left.b.organizationId },
        );
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: left.frozen.bill.id },
            }),
        ).toMatchObject({ status: "EXPIRED" });
    });

    // F1 (review 1 Dec): judged by when the payer paid (Razorpay's created_at), never by when Saroh got to it.
    const expectApplied = async (
        late: Awaited<ReturnType<typeof firstBill>>,
    ) => {
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: late.frozen.bill.id },
            }),
        ).toMatchObject({ status: "PAID" });
        expect(
            await prisma.subscription.findUniqueOrThrow({
                where: { id: late.b.subscriptionId },
            }),
        ).toMatchObject({
            offerId: "sample-launch",
            planId: late.frozen.bill.planId,
        });
        expect(await refundsFor(late.b.organizationId)).toHaveLength(0);
    };
    const minute = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);

    it("paid two minutes before it ran out, processed five after: applied with the offer, no refund", async () => {
        const late = await firstBill();
        const ends = late.frozen.bill.expiresAt!;
        expect(
            await pay(late.order, {
                amountPaise: late.frozen.bill.totalPaise,
                paidAt: minute(ends, -2),
                capturedAt: minute(ends, 5),
                via: "RECONCILE",
            }),
        ).toMatchObject({ outcome: "APPLIED" });
        await expectApplied(late);
    });

    it("no provider time for the payment: never ended at capture, applied as before", async () => {
        const late = await firstBill();
        expect(
            await pay(late.order, {
                amountPaise: late.frozen.bill.totalPaise,
                capturedAt: minute(late.frozen.bill.expiresAt!, 5),
                paidAt: null,
            }),
        ).toMatchObject({ outcome: "APPLIED" });
        await expectApplied(late);
    });

    it("the sweep ended it, then an on-time payment arrives: opened again and applied, its credit claimed back", async () => {
        const b = await tokenBusiness({ planRowId: rows.get("a:month")! });
        const credit = await prisma.sarohBillAdjustment.create({
            data: {
                organizationId: b.organizationId,
                direction: "CREDIT",
                amountPaise: 100,
                currency: "INR",
                reason: "test",
                createdByUserId: b.ownerUserId,
                auditEventId: "audit-f1-credit",
            },
        });
        const frozen = await freeze({
            organizationId: b.organizationId,
            kind: "FIRST",
            stream: "PLAN",
            target: { planId: "b", cycle: "month", addons: [] },
        });
        const late = { b, frozen, order: await ordered(frozen) };
        expect(
            (
                await prisma.sarohBillAdjustment.findUniqueOrThrow({
                    where: { id: credit.id },
                })
            ).billId,
        ).toBe(frozen.bill.id);
        const ends = late.frozen.bill.expiresAt!;
        await renewalWorld().sweep.expireCheckouts(minute(ends, 1), {
            organizationId: late.b.organizationId,
        });
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: late.frozen.bill.id },
            }),
        ).toMatchObject({ status: "EXPIRED" });
        expect(
            await pay(late.order, {
                amountPaise: late.frozen.bill.totalPaise,
                paidAt: minute(ends, -1),
                capturedAt: minute(ends, 30),
                via: "WEBHOOK",
            }),
        ).toMatchObject({ outcome: "APPLIED" });
        await expectApplied(late);
        expect(
            await prisma.sarohBillAdjustment.findUniqueOrThrow({
                where: { id: credit.id },
            }),
        ).toMatchObject({
            billId: frozen.bill.id,
            consumedAt: expect.any(Date),
        });
    });

    it("the sweep ended it and a newer checkout was opened since: an on-time payment is refunded, the newer one stands", async () => {
        const late = await firstBill();
        const ends = late.frozen.bill.expiresAt!;
        await renewalWorld().sweep.expireCheckouts(minute(ends, 1), {
            organizationId: late.b.organizationId,
        });
        const again = await freeze(
            {
                organizationId: late.b.organizationId,
                kind: "FIRST",
                stream: "PLAN",
                target: { planId: "b", cycle: "month", addons: [] },
            },
            oneTime,
            minute(ends, 2),
        );
        expect(
            await pay(late.order, {
                amountPaise: late.frozen.bill.totalPaise,
                paidAt: minute(ends, -1),
                capturedAt: minute(ends, 30),
            }),
        ).toMatchObject({ outcome: "REFUND_CLAIMED" });
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: late.frozen.bill.id },
            }),
        ).toMatchObject({ status: "EXPIRED" });
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: again.bill.id },
            }),
        ).toMatchObject({ status: "OPEN" });
        expect(await refundsFor(late.b.organizationId)).toHaveLength(1);
    });

    // Pentest P2 (1 Dec): Z6's checkout runs out, Z7 (same GSTIN, another owner) takes the offer,
    // then Z6's on-time payment arrives. One offer per payer: Z6's is ended and refunded.
    it.each([
        ["left open (the sweep hasn't run)", false],
        ["ended by the sweep", true],
    ])(
        "the offer taken by a same-GSTIN business after a checkout ran out, %s: the on-time payment is refunded, one offer stamped",
        async (_, swept) => {
            const gstin = `29AAAAA${String(Date.now()).slice(-4)}A1ZY`;
            const z6 = await tokenBusiness({
                planRowId: rows.get("a:month")!,
                gstin,
            });
            const z7 = await tokenBusiness({
                planRowId: rows.get("a:month")!,
                gstin,
            });
            const target = { planId: "b", cycle: "month" as const, addons: [] };
            const z6Bill = await freeze({
                organizationId: z6.organizationId,
                kind: "FIRST",
                stream: "PLAN",
                target,
            });
            expect(z6Bill.bill.holdsOfferId).toBe("sample-launch");
            const z6Order = await ordered(z6Bill);
            const ends = z6Bill.bill.expiresAt!;
            if (swept) {
                await renewalWorld().sweep.expireCheckouts(minute(ends, 1), {
                    organizationId: z6.organizationId,
                });
            }
            const z7Bill = await freeze(
                {
                    organizationId: z7.organizationId,
                    kind: "FIRST",
                    stream: "PLAN",
                    target,
                },
                oneTime,
                minute(ends, 2),
            );
            expect(z7Bill.bill.holdsOfferId).toBe("sample-launch");
            expect(
                await pay(await ordered(z7Bill), {
                    amountPaise: z7Bill.bill.totalPaise,
                    paidAt: minute(ends, 3),
                    capturedAt: minute(ends, 3),
                }),
            ).toMatchObject({ outcome: "APPLIED" });

            expect(
                await pay(z6Order, {
                    amountPaise: z6Bill.bill.totalPaise,
                    paidAt: minute(ends, -1),
                    capturedAt: minute(ends, 10),
                    via: "WEBHOOK",
                }),
            ).toMatchObject({ outcome: "REFUND_CLAIMED" });
            expect(
                await prisma.sarohBill.findUniqueOrThrow({
                    where: { id: z6Bill.bill.id },
                }),
            ).toMatchObject({ status: "EXPIRED", invoiceId: null });
            const stamped = await prisma.subscription.findMany({
                where: {
                    id: { in: [z6.subscriptionId, z7.subscriptionId] },
                    offerId: { not: null },
                },
                select: { id: true },
            });
            expect(stamped).toEqual([{ id: z7.subscriptionId }]);
            expect(await refundsFor(z6.organizationId)).toHaveLength(1);
        },
    );

    // Security review (1 Dec): a re-buy priced from the business's own stamp takes no new offer,
    // so a sibling's paid plan never ends it.
    it.each([
        ["left open (the sweep hasn't run)", false],
        ["ended by the sweep", true],
    ])(
        "a re-buy on the business's own offer stamp, a same-GSTIN business on a paid plan, %s: the on-time payment is applied",
        async (_, swept) => {
            const gstin = `29AAAAB${String(Date.now()).slice(-4)}A1ZY`;
            const own = await tokenBusiness({
                planRowId: rows.get("a:month")!,
                gstin,
                sub: {
                    offerId: OFFER.offerId,
                    offerEndsAt: new Date(`${OFFER.endsOn}T00:00:00.000Z`),
                    offerStampedAt: new Date("2030-06-01T06:00:00Z"),
                },
            });
            await tokenBusiness({ planRowId: rows.get("b:month")!, gstin });
            const frozen = await freeze({
                organizationId: own.organizationId,
                kind: "FIRST",
                stream: "PLAN",
                target: { planId: "b", cycle: "month", addons: [] },
            });
            expect(frozen.bill.holdsOfferId).toBeNull();
            expect(frozen.periodBill.applied.offer).toBeTruthy();
            const order = await ordered(frozen);
            const ends = frozen.bill.expiresAt!;
            if (swept) {
                await renewalWorld().sweep.expireCheckouts(minute(ends, 1), {
                    organizationId: own.organizationId,
                });
            }
            expect(
                await pay(order, {
                    amountPaise: frozen.bill.totalPaise,
                    paidAt: minute(ends, -1),
                    capturedAt: minute(ends, 10),
                    via: "WEBHOOK",
                }),
            ).toMatchObject({ outcome: "APPLIED" });
            expect(await refundsFor(own.organizationId)).toHaveLength(0);
        },
    );

    it("an expired checkout lets its SETUP charge and setup go, so nothing is held 'being collected'", async () => {
        const { b, frozen } = await firstBill();
        const mandate = await prisma.sarohMandate.create({
            data: {
                organizationId: b.organizationId,
                provider: "RAZORPAY",
                method: "UPI",
                maxAmountPaise: 100_000,
                currency: "INR",
                frequency: "MONTHLY",
                startAt: NOW,
                setupExpiresAt: NOW,
            },
        });
        await prisma.sarohCharge.update({
            where: { id: frozen.charge!.id },
            data: { kind: "SETUP", mandateId: mandate.id },
        });
        expect(
            await prisma.$transaction((tx) =>
                chargeInFlightInTx(tx, b.organizationId),
            ),
        ).toBe(true);
        const after = new Date(frozen.bill.expiresAt!.getTime() + 1);
        expect(
            await prisma.$transaction((tx) =>
                expireBillInTx(tx, frozen.bill.id, after),
            ),
        ).toBe(true);
        expect(
            await prisma.sarohCharge.findUniqueOrThrow({
                where: { id: frozen.charge!.id },
            }),
        ).toMatchObject({ status: "ABANDONED" });
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: mandate.id },
            }),
        ).toMatchObject({ status: "FAILED", failureReason: "setup_expired" });
        expect(
            await prisma.$transaction((tx) =>
                chargeInFlightInTx(tx, b.organizationId),
            ),
        ).toBe(false);
    });

    it("an expired checkout paid on time: its autopay setup waits again and is read at Razorpay", async () => {
        const { b, frozen } = await firstBill();
        const mandate = await prisma.sarohMandate.create({
            data: {
                organizationId: b.organizationId,
                provider: "RAZORPAY",
                method: "UPI",
                maxAmountPaise: 100_000,
                currency: "INR",
                frequency: "MONTHLY",
                startAt: NOW,
                setupExpiresAt: NOW,
                setupBillId: frozen.bill.id,
            },
        });
        await prisma.sarohCharge.update({
            where: { id: frozen.charge!.id },
            data: { kind: "SETUP", mandateId: mandate.id },
        });
        const ends = frozen.bill.expiresAt!;
        await prisma.$transaction((tx) =>
            expireBillInTx(tx, frozen.bill.id, new Date(ends.getTime() + 1)),
        );
        const expired = await prisma.sarohBill.findUniqueOrThrow({
            where: { id: frozen.bill.id },
        });
        expect(
            await prisma.$transaction((tx) =>
                reopenOnTimeInTx(
                    tx,
                    expired,
                    new Date(ends.getTime() - 60_000),
                ),
            ),
        ).toBe(true);
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: mandate.id },
            }),
        ).toMatchObject({ status: "PENDING", failureReason: null });
        expect(
            await prisma.job.count({
                where: {
                    type: "billing.token.expire",
                    payload: { path: ["mandateId"], equals: mandate.id },
                },
            }),
        ).toBe(1);
    });
});
