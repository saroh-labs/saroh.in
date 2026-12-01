/**
 * The renewal sweep and the bill to pay (billing map U8) against a real
 * Postgres through the fake billing provider (no Razorpay call is made):
 * autopay renewals, bills to pay, payment due, lapse, cycle start, the kill
 * switch and the edge cases. Sample catalogue only; renewal 16 Jul 2030
 * (instant 15 Jul 18:30 UTC). Integration project, and under TEST_RLS=on.
 */
import { prisma } from "@saroh/database";

import {
    sampleGlobalCatalog,
    sampleIndiaCatalog,
} from "../../../../test/fixtures/bill-catalog";
import type { TokenBusiness } from "../../../../test/fixtures/token-bills";
import {
    installCatalogue,
    INTRA_29,
    payBillDirectly,
    sampleBill,
    storeBill,
    tokenBusiness,
} from "../../../../test/fixtures/token-bills";
import type { RenewalWorld } from "../../../../test/fixtures/token-renewals";
import {
    chargeJobs,
    chargesFlag,
    emailsOf,
    ist,
    liveToken,
    monthlyOnTokens,
    RENEWAL,
    renewalBills,
    renewalWorld,
} from "../../../../test/fixtures/token-renewals";
import { istStartOf } from "../bill-dates";
import { MovesApplyHandler } from "../moves-apply.handler";
import { closeOverduePayments } from "../payment-due";
import type { PeriodBill } from "../period-bill";
import { periodBillSchema } from "../period-bill";
import { composeRenewalReminder } from "../renewal-reminder";
import { applyBillCaptureInTx } from "./bill-capture";
import { tokenBillEmail } from "./bill-emails";
import { rebillLostDisputeInTx } from "./bill-to-pay";
import { nextBillOf } from "./next-bill";
import { afterBillCaptured } from "./token-confirm";

const VERSION = 801;
const GLOBAL_VERSION = 802;
const PACK = "more-things";
const OFFER_END = new Date("2030-11-16T00:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

let rows: Map<string, string>;
let globalRows: Map<string, string>;
let w: RenewalWorld;

beforeAll(async () => {
    rows = await installCatalogue(VERSION, sampleIndiaCatalog());
    globalRows = await installCatalogue(
        GLOBAL_VERSION,
        sampleGlobalCatalog(),
        "GLOBAL",
    );
});

beforeEach(() => {
    w = renewalWorld();
});

const offer = {
    offerId: "sample-launch",
    offerEndsAt: OFFER_END,
    offerStampedAt: new Date("2030-06-16T06:00:00Z"),
};

async function addPacks(b: TokenBusiness, quantity: number) {
    await prisma.subscriptionAddon.create({
        data: {
            organizationId: b.organizationId,
            subscriptionId: b.subscriptionId,
            addonId: PACK,
            quantity,
        },
    });
}

async function sweepAt(now: Date) {
    w.setNow(now);
    return w.sweep.sweep(now);
}

const subOf = (b: TokenBusiness) =>
    prisma.subscription.findUniqueOrThrow({
        where: { id: b.subscriptionId },
        include: { addons: true },
    });

/** A bill to pay paid by its link as the confirm would apply it. */
async function payByLink(billId: string, paidAt: Date) {
    const bill = await prisma.sarohBill.findUniqueOrThrow({
        where: { id: billId },
    });
    const orderId = `order_test${billId.slice(-10)}`;
    await prisma.sarohCharge.create({
        data: {
            organizationId: bill.organizationId,
            billId,
            kind: "PAY_LINK",
            status: "ORDERED",
            key: `sb_${billId}_9`,
            attempt: 9,
            amountPaise: bill.totalPaise,
            currency: bill.currency,
            providerOrderId: orderId,
        },
    });
    return prisma.$transaction((tx) =>
        applyBillCaptureInTx(
            tx,
            {
                providerOrderId: orderId,
                providerPaymentId: `pay_test${billId.slice(-10)}`,
                amountPaise: bill.totalPaise,
                currency: bill.currency,
                capturedAt: paidAt,
                method: "upi",
                via: "CONFIRM",
            },
            w.invoices,
        ),
    );
}

describe("autopay renewal (billing map U8, AE3)", () => {
    it("b + 1 pack in the offer on a 20,000 token: frozen at T-7 with no charge, charged at T-2, debited at the renewal, invoiced as frozen; the plan unchanged", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!, offer);
        await addPacks(b, 1);
        const token = await liveToken(w, b, 20_000);
        await chargesFlag(b.organizationId, true);

        await sweepAt(ist("2030-07-09", 1));
        const [bill] = await renewalBills(b.organizationId);
        expect(bill).toMatchObject({
            status: "OPEN",
            collectBy: "AUTOPAY",
            payBy: null,
            dueAt: null,
            cycleStart: new Date("2030-07-16T00:00:00.000Z"),
        });
        expect(bill!.totalPaise).toBe(12_745);
        expect(bill!.charges).toEqual([]);
        expect(await emailsOf(b.organizationId)).toEqual([]);

        // T-2: the CREATED charge and its PREPARE.
        const t2 = ist("2030-07-14");
        await sweepAt(t2);
        const [charged] = await renewalBills(b.organizationId);
        expect(charged!.charges).toHaveLength(1);
        const charge = charged!.charges[0]!;
        expect(charge).toMatchObject({
            kind: "RENEWAL_DEBIT",
            status: "CREATED",
            mandateId: token.id,
            amountPaise: 12_745,
        });
        expect((await chargeJobs(b.organizationId)).map((j) => j.step)).toEqual(
            ["PREPARE"],
        );

        // PREPARE: UPI's notice is an order with a notification; the debit waits for the renewal.
        await w.charges.prepare(charge.id, t2);
        const ordered = await prisma.sarohCharge.findUniqueOrThrow({
            where: { id: charge.id },
        });
        expect(ordered).toMatchObject({
            status: "ORDERED",
            notificationStatus: "PENDING",
            debitAfter: RENEWAL,
            method: "UPI",
        });
        const debit = (await chargeJobs(b.organizationId)).find(
            (j) => j.step === "DEBIT",
        );
        expect(debit?.runAt).toEqual(RENEWAL);
        expect((await subOf(b)).currentPeriodEnd).toEqual(RENEWAL);

        // The renewal: the notice delivered, the debit asked, Razorpay takes it.
        w.fake.tokens.merchant.settlePreDebit(
            ordered.providerOrderId!,
            "DELIVERED",
        );
        const renewed = new Date(RENEWAL.getTime() + 60_000);
        w.setNow(renewed);
        await w.charges.debit(charge.id, renewed);
        expect(
            (
                await prisma.sarohCharge.findUniqueOrThrow({
                    where: { id: charge.id },
                })
            ).status,
        ).toBe("DEBITING");
        w.fake.tokens.merchant.answerCharge(
            ordered.providerOrderId!,
            "SUCCEEDED",
        );
        expect(await w.charges.look(charge.id, renewed)).toBe("CAPTURED");

        const paid = await prisma.sarohBill.findUniqueOrThrow({
            where: { id: bill!.id },
            include: { sarohInvoice: true },
        });
        expect(paid.status).toBe("PAID");
        expect(paid.sarohInvoice?.totalPaise).toBe(12_745);
        const sub = await subOf(b);
        expect(sub).toMatchObject({
            currentPeriodEnd: istStartOf("2030-08-16"),
            planId: rows.get("b:month"),
            status: "ACTIVE",
        });
        expect(sub.addons[0]).toMatchObject({ quantity: 1 });
        // Again: already applied.
        expect(await w.charges.lookChargeOnce(charge.id, renewed)).toBe("NONE");
    });

    it("a card token's order needs no notice (CARD NONE)", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        await liveToken(w, b, 20_000, { method: "CARD" });
        await chargesFlag(b.organizationId, true);
        await sweepAt(ist("2030-07-09", 1));
        const t2 = ist("2030-07-14");
        await sweepAt(t2);
        const [bill] = await renewalBills(b.organizationId);
        await w.charges.prepare(bill!.charges[0]!.id, t2);
        expect(
            await prisma.sarohCharge.findUniqueOrThrow({
                where: { id: bill!.charges[0]!.id },
            }),
        ).toMatchObject({
            status: "ORDERED",
            notificationStatus: "NOT_NEEDED",
            method: "CARD",
        });
        const debit = (await chargeJobs(b.organizationId)).find(
            (j) => j.step === "DEBIT",
        );
        expect(debit?.runAt).toEqual(RENEWAL);
    });

    it("the sweep twice, and two at once: one bill, one charge", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        await liveToken(w, b, 20_000);
        await chargesFlag(b.organizationId, true);
        const t7 = ist("2030-07-09", 1);
        w.setNow(t7);
        await Promise.allSettled([w.sweep.sweep(t7), w.sweep.sweep(t7)]);
        await w.sweep.sweep(t7);
        const t2 = ist("2030-07-14");
        w.setNow(t2);
        await Promise.allSettled([w.sweep.sweep(t2), w.sweep.sweep(t2)]);
        const bills = await renewalBills(b.organizationId);
        expect(bills).toHaveLength(1);
        expect(bills[0]!.charges).toHaveLength(1);
    });
});

describe("a bill to pay (billing map U8, DEC-210)", () => {
    it("autopay off: opened at T-7 with no failed words; paid on 12 Jul, no payment due ever opens", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        await sweepAt(ist("2030-07-09", 1));
        const [bill] = await renewalBills(b.organizationId);
        expect(bill).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "AUTOPAY_OFF",
            payBy: RENEWAL,
            dueAt: new Date(RENEWAL.getTime() + 7 * DAY),
        });
        expect(await emailsOf(b.organizationId)).toEqual([
            "BILL_TO_PAY:OPENED",
        ]);
        expect((await payByLink(bill!.id, ist("2030-07-12", 10))).outcome).toBe(
            "APPLIED",
        );
        await sweepAt(ist("2030-07-16", 1));
        await sweepAt(ist("2030-07-24", 1));
        expect(await emailsOf(b.organizationId)).toEqual([
            "BILL_TO_PAY:OPENED",
            "INVOICE",
        ]);
        expect(await subOf(b)).toMatchObject({
            status: "ACTIVE",
            paymentDueUntil: null,
            currentPeriodEnd: istStartOf("2030-08-16"),
        });
    });

    it("unpaid: PAST_DUE until 23 Jul from the renewal, the reminder on 21 Jul, then Free, the bill LAPSED and the token marked", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        const token = await liveToken(w, b, 20_000);
        await prisma.sarohMandate.update({
            where: { id: token.id },
            data: { status: "PAUSED" },
        });
        w.fake.tokens.merchant.setMandateStatus(
            token.providerTokenId!,
            "PAUSED",
        );
        await sweepAt(ist("2030-07-09", 1));
        const [bill] = await renewalBills(b.organizationId);
        expect(bill).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "AUTOPAY_OFF",
        });

        await sweepAt(ist("2030-07-16", 1));
        const due = new Date(RENEWAL.getTime() + 7 * DAY);
        expect(await subOf(b)).toMatchObject({
            status: "PAST_DUE",
            paymentDueUntil: due,
        });
        await w.warnings.dueReminders(ist("2030-07-21", 9));
        await w.warnings.dueReminders(ist("2030-07-22", 9));
        await sweepAt(ist("2030-07-23", 1));
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: bill!.id },
            }),
        ).toMatchObject({
            status: "LAPSED",
        });
        expect(await subOf(b)).toMatchObject({
            status: "CANCELLED",
            paymentDueUntil: null,
        });
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token.id },
            }),
        ).toMatchObject({ isCurrent: false, cancelReason: "PLAN_ENDED" });
        expect(await emailsOf(b.organizationId)).toEqual([
            "BILL_TO_PAY:OPENED",
            "BILL_TO_PAY:RENEWAL_DAY",
            "PAYMENT_DUE_REMINDER",
            "PAYMENT_FAILED:true",
        ]);
    });

    it("a paused token resumed in the UPI app: the read at the freeze says ACTIVE, so autopay", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        const token = await liveToken(w, b, 20_000);
        await prisma.sarohMandate.update({
            where: { id: token.id },
            data: { status: "PAUSED" },
        });
        await chargesFlag(b.organizationId, true);
        await sweepAt(ist("2030-07-09", 1));
        const [bill] = await renewalBills(b.organizationId);
        expect(bill!.collectBy).toBe("AUTOPAY");
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token.id },
            }),
        ).toMatchObject({
            status: "ACTIVE",
        });
    });

    it("the charges flag off at the freeze: KILL_SWITCH, no charge, no order", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        await liveToken(w, b, 20_000);
        await sweepAt(ist("2030-07-09", 1));
        await sweepAt(ist("2030-07-14", 1));
        const [bill] = await renewalBills(b.organizationId);
        expect(bill).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "KILL_SWITCH",
        });
        expect(bill!.charges).toEqual([]);
        expect(
            w.fake.tokens.calls.filter((c) => c.op === "prepareCharge"),
        ).toEqual([]);
    });

    it("the flag off between T-2 and DEBIT: no debit call, the order left, the bill to pay opens", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        await liveToken(w, b, 20_000);
        await chargesFlag(b.organizationId, true);
        await sweepAt(ist("2030-07-09", 1));
        const t2 = ist("2030-07-14");
        await sweepAt(t2);
        const [bill] = await renewalBills(b.organizationId);
        const chargeId = bill!.charges[0]!.id;
        await w.charges.prepare(chargeId, t2);
        await chargesFlag(b.organizationId, false);
        await w.charges.debit(chargeId, new Date(RENEWAL.getTime() + 60_000));
        expect(w.fake.tokens.calls.filter((c) => c.op === "charge")).toEqual(
            [],
        );
        expect(
            await prisma.sarohCharge.findUniqueOrThrow({
                where: { id: chargeId },
            }),
        ).toMatchObject({
            status: "ABANDONED",
        });
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: bill!.id },
            }),
        ).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "KILL_SWITCH",
        });
        expect(await subOf(b)).toMatchObject({ status: "PAST_DUE" });
    });

    it("a final failure on 15 Jul: the autopay-failed email at once, payment due from the renewal to 23 Jul", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        await liveToken(w, b, 20_000, { method: "CARD" });
        await chargesFlag(b.organizationId, true);
        await sweepAt(ist("2030-07-09", 1));
        const t2 = ist("2030-07-14");
        await sweepAt(t2);
        const [bill] = await renewalBills(b.organizationId);
        const chargeId = bill!.charges[0]!.id;
        await w.charges.prepare(chargeId, t2);
        w.fake.tokens.failNext("charge", "REFUSED");
        await w.charges.debit(chargeId, ist("2030-07-15", 10));
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: bill!.id },
            }),
        ).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "FAILED",
            dueAt: new Date(RENEWAL.getTime() + 7 * DAY),
        });
        // The 3-day reminder went with the T-2 sweep, while it was still autopay.
        expect(await emailsOf(b.organizationId)).toEqual([
            "RENEWAL",
            "BILL_TO_PAY:OPENED",
        ]);
        await sweepAt(ist("2030-07-16", 1));
        expect(await subOf(b)).toMatchObject({
            status: "PAST_DUE",
            paymentDueUntil: new Date(RENEWAL.getTime() + 7 * DAY),
        });
        expect(await emailsOf(b.organizationId)).toEqual([
            "RENEWAL",
            "BILL_TO_PAY:OPENED",
            "BILL_TO_PAY:RENEWAL_DAY",
        ]);
        // Paid by link after the failed autopay: the anchor stays, the token stays current.
        await payByLink(bill!.id, ist("2030-07-18"));
        expect(await subOf(b)).toMatchObject({
            status: "ACTIVE",
            currentPeriodEnd: istStartOf("2030-08-16"),
            paymentDueUntil: null,
        });
        expect(
            await prisma.sarohMandate.count({
                where: { organizationId: b.organizationId, isCurrent: true },
            }),
        ).toBe(1);
    });

    it("an UNKNOWN charge across the renewal: nothing declared; LOOK finds it failed on 17 Jul, due 24 Jul; or captured, invoiced", async () => {
        for (const outcome of ["FAILED", "SUCCEEDED"] as const) {
            const b = await monthlyOnTokens(rows.get("b:month")!);
            await liveToken(w, b, 20_000, { method: "CARD" });
            await chargesFlag(b.organizationId, true);
            await sweepAt(ist("2030-07-09", 1));
            const t2 = ist("2030-07-14");
            await sweepAt(t2);
            const [bill] = await renewalBills(b.organizationId);
            const charge = bill!.charges[0]!;
            await w.charges.prepare(charge.id, t2);
            w.fake.tokens.failNext("charge", "UNKNOWN");
            await w.charges.debit(
                charge.id,
                new Date(RENEWAL.getTime() + 60_000),
            );
            const unknown = await prisma.sarohCharge.findUniqueOrThrow({
                where: { id: charge.id },
            });
            expect(unknown.status).toBe("UNKNOWN");
            await sweepAt(ist("2030-07-16", 2));
            expect(await emailsOf(b.organizationId)).toEqual(["RENEWAL"]);
            expect(await subOf(b)).toMatchObject({
                status: "ACTIVE",
                paymentDueUntil: null,
            });

            w.fake.tokens.pay(
                unknown.providerOrderId!,
                `pay_${outcome}${charge.id.slice(-6)}`,
                bill!.totalPaise,
                outcome,
            );
            const look = ist("2030-07-17", 10);
            expect(await w.charges.lookChargeOnce(charge.id, look)).toBe(
                outcome === "FAILED" ? "FAILED" : "CAPTURED",
            );
            const after = await prisma.sarohBill.findUniqueOrThrow({
                where: { id: bill!.id },
            });
            if (outcome === "FAILED") {
                expect(after).toMatchObject({
                    collectBy: "PAY_LINK",
                    payLinkReason: "FAILED",
                    dueAt: new Date(look.getTime() + 7 * DAY),
                });
                expect(await emailsOf(b.organizationId)).toEqual([
                    "RENEWAL",
                    "BILL_TO_PAY:RENEWAL_DAY",
                ]);
            } else {
                expect(after.status).toBe("PAID");
            }
        }
    });

    it("an admin charge before T-7 puts the bill above the 20,000 token: ABOVE_TOKEN at T-7, payment due on the renewal", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!, offer);
        await liveToken(w, b, 20_000);
        await chargesFlag(b.organizationId, true);
        await prisma.sarohBillAdjustment.create({
            data: {
                organizationId: b.organizationId,
                direction: "CHARGE",
                amountPaise: 9_000,
                currency: "INR",
                reason: "Sample charge",
                createdByUserId: b.ownerUserId,
                auditEventId: "audit_sample",
            },
        });
        await sweepAt(ist("2030-07-09", 1));
        const [bill] = await renewalBills(b.organizationId);
        expect(bill).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "ABOVE_TOKEN",
        });
        expect(bill!.totalPaise).toBeGreaterThan(20_000);
        await sweepAt(ist("2030-07-16", 1));
        expect(await emailsOf(b.organizationId)).toEqual([
            "BILL_TO_PAY:OPENED",
            "BILL_TO_PAY:RENEWAL_DAY",
        ]);
    });

    it("c + 9 packs after the offer (61,242): ABOVE_TOP_STEP, the current token marked", async () => {
        const b = await monthlyOnTokens(rows.get("c:month")!);
        await addPacks(b, 9);
        const token = await liveToken(w, b, 60_000);
        await chargesFlag(b.organizationId, true);
        await sweepAt(ist("2030-07-09", 1));
        const [bill] = await renewalBills(b.organizationId);
        expect(bill).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "ABOVE_TOP_STEP",
            totalPaise: 61_242,
        });
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token.id },
            }),
        ).toMatchObject({
            isCurrent: false,
            cancelReason: "ABOVE_TOP_STEP",
        });
    });

    it("Global c after the offer: always by link, GLOBAL, in dollars", async () => {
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
        await sweepAt(ist("2030-07-09", 1));
        const [bill] = await renewalBills(b.organizationId);
        expect(bill).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "GLOBAL",
            currency: "USD",
            totalPaise: 2_200,
            taxPaise: 0,
        });
    });
});

describe("cycle start (billing map U8)", () => {
    it("a pending downgrade c → b: frozen at b's price, the plan unchanged until the cycle starts, then b", async () => {
        const b = await monthlyOnTokens(rows.get("c:month")!, {
            pendingPlanId: rows.get("b:month"),
            pendingFrom: RENEWAL,
        });
        await sweepAt(ist("2030-07-09", 1));
        const [bill] = await renewalBills(b.organizationId);
        expect(bill!.planId).toBe(rows.get("b:month"));
        await payByLink(bill!.id, ist("2030-07-12"));
        await sweepAt(ist("2030-07-15", 12));
        expect((await subOf(b)).planId).toBe(rows.get("c:month"));
        await sweepAt(ist("2030-07-16", 1));
        expect(await subOf(b)).toMatchObject({
            planId: rows.get("b:month"),
            pendingPlanId: null,
            pendingFrom: null,
        });
    });

    it("a pack removed: the renewal bill holds the lower quantity, applied at the cycle start", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        await addPacks(b, 2);
        await prisma.subscriptionAddon.updateMany({
            where: { subscriptionId: b.subscriptionId },
            data: { pendingQuantity: 1 },
        });
        await sweepAt(ist("2030-07-09", 1));
        const [bill] = await renewalBills(b.organizationId);
        await payByLink(bill!.id, ist("2030-07-12"));
        expect((await subOf(b)).addons[0]).toMatchObject({
            quantity: 2,
            pendingQuantity: 1,
        });
        await sweepAt(ist("2030-07-16", 1));
        expect((await subOf(b)).addons[0]).toMatchObject({
            quantity: 1,
            pendingQuantity: null,
        });
    });

    it("Free chosen for the cycle's end: no bill; at the renewal the plan ends and the token is marked", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!, {
            cancelAtPeriodEnd: true,
            pendingPlanId: rows.get("a:month"),
            pendingFrom: RENEWAL,
        });
        const token = await liveToken(w, b, 20_000);
        await sweepAt(ist("2030-07-09", 1));
        expect(await renewalBills(b.organizationId)).toEqual([]);
        await sweepAt(ist("2030-07-16", 1));
        expect(await subOf(b)).toMatchObject({ status: "CANCELLED" });
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token.id },
            }),
        ).toMatchObject({
            isCurrent: false,
            cancelReason: "PLAN_ENDED",
        });
        expect(await emailsOf(b.organizationId)).toEqual([]);
    });
});

describe("a yearly plan (billing map U8)", () => {
    async function yearly(over: Parameters<typeof monthlyOnTokens>[1] = {}) {
        return monthlyOnTokens(rows.get("b:year")!, {
            billingCycle: "year",
            anchorDay: 1,
            currentPeriodEnd: istStartOf("2031-04-01"),
            ...over,
        });
    }

    it("renews by link: opened 30 days ahead with the YEARLY words, reminded 7 and 1 days ahead, never a 3-day reminder", async () => {
        const b = await yearly();
        await sweepAt(ist("2031-03-01", 1));
        expect(await renewalBills(b.organizationId)).toHaveLength(0);
        await sweepAt(ist("2031-03-02", 1));
        const [bill] = await renewalBills(b.organizationId);
        expect(bill).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "YEARLY",
            cycle: "year",
            totalPaise: 117_882,
        });
        for (const day of [
            "2031-03-20",
            "2031-03-25",
            "2031-03-29",
            "2031-03-31",
        ]) {
            await sweepAt(ist(day, 1));
        }
        expect(await emailsOf(b.organizationId)).toEqual([
            "BILL_TO_PAY:OPENED",
            "BILL_TO_PAY:REMINDER",
            "BILL_TO_PAY:REMINDER",
        ]);
    });

    it("says the offer price was for the first year only on the renewal right after a year at an offer price", async () => {
        const b = await yearly();
        await sweepAt(ist("2031-03-02", 1));
        const [bill] = await renewalBills(b.organizationId);
        expect(bill).toMatchObject({ payLinkReason: "YEARLY" });
        const words = async () => {
            const r = await tokenBillEmail(
                {
                    kind: "BILL_TO_PAY",
                    organizationId: b.organizationId,
                    billId: bill!.id,
                    moment: "OPENED",
                },
                ist("2031-03-02", 2),
            ).compose();
            if (typeof r === "string") throw new Error(r);
            return r.html.replace(/&#39;/g, "'");
        };
        const line = "Your offer price was for the first year";
        // No year paid before it: nothing about an offer.
        expect(await words()).not.toContain(line);
        // The year before, paid at an offer price (not a coupon): said.
        const {
            id: _id,
            payLinkHash: _hash,
            invoiceId: _invoice,
            bill: frozen,
            ...rest
        } = await prisma.sarohBill.findUniqueOrThrow({
            where: { id: bill!.id },
        });
        const year = 365 * 24 * 60 * 60 * 1000;
        // A PAID bill carries its invoice (CHECK SarohBill_paid, enforced
        // where migrations run: the RLS mode).
        const yearInvoice = await prisma.sarohInvoice.create({
            data: {
                organizationId: rest.organizationId,
                number: `TST/YR/${bill!.id.slice(-8)}`,
                series: "TST/YR",
                chargeKey: `year-before:${bill!.id}`,
                source: "NEW",
                provider: "RAZORPAY",
                providerEventId: `evt_year_before_${bill!.id}`,
                planName: "Plan B",
                cycle: "year",
                periodStart: new Date(bill!.cycleStart.getTime() - year),
                periodEnd: bill!.cycleStart,
                issuedAt: ist("2030-04-01", 1),
                sellerName: "Saroh",
                billToName: "A shop",
                taxType: "INTRA",
                subtotalPaise: 10_000,
                discountPaise: 10_000,
                taxablePaise: 0,
                cgstPaise: 0,
                sgstPaise: 0,
                igstPaise: 0,
                taxPaise: 0,
                totalPaise: 0,
            },
        });
        const paid = await prisma.sarohBill.create({
            data: {
                ...rest,
                bill: frozen as object,
                invoiceId: yearInvoice.id,
                kind: "FIRST",
                status: "PAID",
                collectBy: "ONE_TIME",
                payLinkReason: null,
                payBy: null,
                dueAt: null,
                paidAt: ist("2030-04-01", 1),
                // Its money adds up (CHECK SarohBill_sums): a discounted year.
                subtotalPaise: 110_000,
                discountPaise: 10_000,
                creditPaise: 0,
                taxablePaise: 100_000,
                cgstPaise: 0,
                sgstPaise: 0,
                igstPaise: 0,
                taxPaise: 0,
                totalPaise: 100_000,
                cycleStart: new Date(bill!.cycleStart.getTime() - year),
                cycleEnd: bill!.cycleStart,
            },
        });
        expect(await words()).toContain(line);
        // A coupon's discount isn't the yearly offer.
        const coupon = await prisma.pricingCoupon.findFirst();
        if (coupon) {
            await prisma.sarohBill.update({
                where: { id: paid.id },
                data: { couponId: coupon.id },
            });
            expect(await words()).not.toContain(line);
        }
    });

    it("its packs cycle renews on its own date; unpaid, only the packs lapse and the plan stays; an unpaid yearly bill ends the packs too", async () => {
        const b = await yearly({ addonAnchorDay: 16, addonPeriodEnd: RENEWAL });
        await addPacks(b, 1);
        await sweepAt(ist("2030-07-09", 1));
        const [packs] = await renewalBills(b.organizationId);
        expect(packs).toMatchObject({
            stream: "ADDONS",
            collectBy: "PAY_LINK",
            payLinkReason: "AUTOPAY_OFF",
            totalPaise: 3_894,
        });
        await sweepAt(ist("2030-07-16", 1));
        expect(await subOf(b)).toMatchObject({
            status: "ACTIVE",
            paymentDueUntil: null,
            addonPaymentDueUntil: new Date(RENEWAL.getTime() + 7 * DAY),
        });
        await sweepAt(ist("2030-07-23", 1));
        const sub = await subOf(b);
        expect(sub).toMatchObject({
            status: "ACTIVE",
            billingCycle: "year",
            addonPeriodEnd: null,
            addonAnchorDay: null,
        });
        expect(sub.addons).toEqual([]);
        expect(await emailsOf(b.organizationId)).toContain("ADDONS_LAPSED");
    });
});

describe("Y3: packs a move to yearly kept, never billed (review 30 Nov)", () => {
    async function movedToYearly() {
        const b = await monthlyOnTokens(rows.get("b:year")!, {
            billingCycle: "year",
            anchorDay: 2,
            currentPeriodEnd: istStartOf("2031-07-02"),
        });
        await addPacks(b, 2);
        // The yearly bill of the move, paid; its checkout window closes 3 Jul 00:30.
        const moved = await storeBill(
            b,
            rows.get("b:year")!,
            sampleBill({
                kind: "FIRST",
                cycle: "year",
                cycleStart: "2030-07-02",
                anchorDay: 2,
                catalogueVersion: VERSION,
            }),
            { expiresAt: ist("2030-07-03", 0.5) },
        );
        await payBillDirectly(moved.id, ist("2030-07-02", 1));
        return b;
    }

    it("inside the move's window the packs stay; after it, with no add-on bill, they end", async () => {
        const b = await movedToYearly();
        await sweepAt(ist("2030-07-02", 12));
        expect((await subOf(b)).addons).toHaveLength(1);
        await sweepAt(ist("2030-07-04", 1));
        const sub = await subOf(b);
        expect(sub.addons).toEqual([]);
        expect(sub).toMatchObject({
            status: "ACTIVE",
            billingCycle: "year",
            addonPeriodEnd: null,
        });
    });

    it("an add-on bill still open: the packs wait for it", async () => {
        const b = await movedToYearly();
        await storeBill(
            b,
            rows.get("b:year")!,
            sampleBill({
                kind: "FIRST",
                stream: "ADDONS",
                cycle: "year",
                cycleStart: "2030-07-02",
                anchorDay: 2,
                catalogueVersion: VERSION,
                addons: [{ addonId: PACK, quantity: 2 }],
            }),
            { expiresAt: ist("2030-07-10") },
        );
        await sweepAt(ist("2030-07-04", 1));
        expect((await subOf(b)).addons).toHaveLength(1);
    });
});

describe("the two paths stay apart (billing map U8, switch points 4a and 4b)", () => {
    it("a business on SUBSCRIPTIONS is never picked; a TOKENS business is never moved by the old sweep or the old payment-due close", async () => {
        const old = await monthlyOnTokens(rows.get("b:month")!, {
            collection: "SUBSCRIPTIONS",
            providerSubscriptionId: "sub_old",
        });
        const report = await sweepAt(ist("2030-07-09", 1));
        expect(await renewalBills(old.organizationId)).toEqual([]);
        expect(report.picked).toBe(0);

        const b = await monthlyOnTokens(rows.get("b:month")!, {
            status: "PAST_DUE",
            paymentDueUntil: ist("2030-07-01"),
            pendingPlanId: rows.get("c:month"),
            pendingFrom: ist("2030-07-01"),
        });
        await new MovesApplyHandler().sweep(ist("2030-07-09"));
        await closeOverduePayments(ist("2030-07-09"), {
            error: jest.fn(),
            log: jest.fn(),
        });
        expect(await subOf(b)).toMatchObject({
            status: "PAST_DUE",
            planId: rows.get("b:month"),
            pendingPlanId: rows.get("c:month"),
        });
    });
});

describe("a lost dispute (billing map U8, R31)", () => {
    it("REBILL: the same lines and supply, payment due at once for 7 days; a second call returns null", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        await sweepAt(ist("2030-07-09", 1));
        const [bill] = await renewalBills(b.organizationId);
        await payByLink(bill!.id, ist("2030-07-12"));
        const now = ist("2030-07-20", 10);
        const id = await prisma.$transaction((tx) =>
            rebillLostDisputeInTx(tx, bill!.id, now),
        );
        const rebill = await prisma.sarohBill.findUniqueOrThrow({
            where: { id: id! },
        });
        expect(rebill).toMatchObject({
            kind: "REBILL",
            collectBy: "PAY_LINK",
            payLinkReason: "DISPUTE_LOST",
            totalPaise: bill!.totalPaise,
            taxType: bill!.taxType,
            cycleStart: bill!.cycleStart,
            dueAt: new Date(now.getTime() + 7 * DAY),
        });
        expect(await subOf(b)).toMatchObject({ status: "PAST_DUE" });
        expect(
            await prisma.$transaction((tx) =>
                rebillLostDisputeInTx(tx, bill!.id, now),
            ),
        ).toBeNull();
    });
});

describe("a lost dispute bills the frozen bill again (review 30 Nov)", () => {
    /** A paid bill `pb` credits, on `credited`'s invoice. */
    async function creditOf(credited: { id: string; bill: unknown }) {
        const inv = await prisma.sarohInvoice.findUniqueOrThrow({
            where: { billId: credited.id },
        });
        const frozen = periodBillSchema.parse(credited.bill);
        return {
            billId: credited.id,
            invoiceId: inv.id,
            invoiceNumber: inv.number,
            stream: "PLAN" as const,
            cycle: frozen.cycle,
            cycleStart: frozen.period.cycleStart,
            cycleEnd: frozen.period.cycleEnd,
            creditBasis: frozen.creditBasis,
            supply: INTRA_29,
        };
    }

    async function rebillOf(paid: { id: string }, pb: PeriodBill) {
        const id = await prisma.$transaction((tx) =>
            rebillLostDisputeInTx(tx, paid.id, ist("2030-10-01", 10)),
        );
        const rebill = await prisma.sarohBill.findUniqueOrThrow({
            where: { id: id! },
        });
        const frozen = periodBillSchema.parse(rebill.bill);
        expect(rebill).toMatchObject({
            kind: "REBILL",
            totalPaise: pb.totals.totalPaise,
            cycleStart: new Date(`${pb.period.cycleStart}T00:00:00.000Z`),
        });
        expect(frozen.kind).toBe("REBILL");
        expect(frozen.period).toEqual(pb.period);
        expect(frozen.lines).toEqual(pb.lines);
        expect(frozen.totals).toEqual(pb.totals);
        expect(frozen.creditBasis).toEqual(pb.creditBasis);
        expect(frozen.applied.adjustmentIds).toEqual([]);
        return frozen;
    }

    it("a monthly CHANGE with a credit: the same total, credit line included", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!, {
            anchorDay: 1,
            currentPeriodEnd: istStartOf("2030-07-01"),
        });
        const june = await storeBill(
            b,
            rows.get("b:month")!,
            sampleBill({ kind: "FIRST", catalogueVersion: VERSION }),
        );
        await payBillDirectly(june.id);
        const pb = sampleBill({
            kind: "CHANGE",
            planId: "c",
            catalogueVersion: VERSION,
            cycleStart: "2030-06-16",
            anchorDay: 16,
            credited: await creditOf(june),
        });
        expect(pb.totals.creditPaise).toBeGreaterThan(0);
        const change = await storeBill(b, rows.get("c:month")!, pb, {
            creditedBillId: june.id,
        });
        await payBillDirectly(change.id);
        await rebillOf(change, pb);
    });

    it("a rule-1a yearly CHANGE: the same short cycle to the old year end, never a whole year", async () => {
        const b = await monthlyOnTokens(rows.get("b:year")!, {
            billingCycle: "year",
            anchorDay: 1,
            currentPeriodEnd: istStartOf("2031-03-01"),
        });
        const year = await storeBill(
            b,
            rows.get("b:year")!,
            sampleBill({
                kind: "FIRST",
                cycle: "year",
                cycleStart: "2030-03-01",
                anchorDay: 1,
                catalogueVersion: VERSION,
            }),
        );
        await payBillDirectly(year.id);
        const pb = sampleBill({
            kind: "CHANGE",
            planId: "c",
            cycle: "year",
            catalogueVersion: VERSION,
            cycleStart: "2030-09-15",
            anchorDay: 1,
            credited: await creditOf(year),
        });
        expect(pb.period.cycleEnd).toBe("2031-03-01");
        const change = await storeBill(b, rows.get("c:year")!, pb, {
            creditedBillId: year.id,
        });
        await payBillDirectly(change.id);
        const frozen = await rebillOf(change, pb);
        expect(frozen.period.cycleEnd).toBe("2031-03-01");
    });
});

describe("the year-end merge (billing map U8, owner 29 Nov (e))", () => {
    const YEAR_END = istStartOf("2031-04-01");

    /** Yearly b to 1 Apr 2031, monthly b waiting from then, one pack on its own cycle. */
    async function yearEnd(addonAnchorDay: number, addonPeriodEnd: string) {
        const b = await monthlyOnTokens(rows.get("b:year")!, {
            billingCycle: "year",
            anchorDay: 1,
            currentPeriodEnd: YEAR_END,
            pendingPlanId: rows.get("b:month"),
            pendingFrom: YEAR_END,
            addonAnchorDay,
            addonPeriodEnd: istStartOf(addonPeriodEnd),
        });
        await addPacks(b, 1);
        await chargesFlag(b.organizationId, true);
        return b;
    }

    /** The packs' bill for the cycle from `cycleStart`, OPEN by link, due on `dueOn`. */
    const packsBill = (b: TokenBusiness, cycleStart: string, dueOn: string) =>
        storeBill(
            b,
            rows.get("b:year")!,
            sampleBill({
                kind: "RENEWAL",
                stream: "ADDONS",
                cycle: "year",
                cycleStart,
                anchorDay: Number(cycleStart.slice(8, 10)),
                addons: [{ addonId: PACK, quantity: 1 }],
                catalogueVersion: VERSION,
            }),
            {
                collectBy: "PAY_LINK",
                payLinkReason: "AUTOPAY_OFF",
                payBy: istStartOf(cycleStart),
                dueAt: istStartOf(dueOn),
                expiresAt: null,
            },
        );

    const openMerged = async (b: TokenBusiness) =>
        (await renewalBills(b.organizationId)).find(
            (x) => x.stream === "PLAN" && x.status === "OPEN",
        );

    it("a packs cycle that would start in the last 7 days isn't billed; the merged bill takes the pack, with no credit", async () => {
        const b = await yearEnd(28, "2031-03-28");
        await liveToken(w, b, 20_000);
        await sweepAt(ist("2031-03-25", 1));
        const bills = await renewalBills(b.organizationId);
        expect(bills.map((x) => x.stream)).toEqual(["PLAN"]);
        expect(bills[0]).toMatchObject({
            cycle: "month",
            collectBy: "AUTOPAY",
            creditPaise: 0,
            creditedBillId: null,
            subtotalPaise: 14_400,
        });
    });

    it("the token's max below the merged bill: a bill to pay, ABOVE_TOKEN", async () => {
        const b = await yearEnd(28, "2031-03-28");
        await liveToken(w, b, 10_000);
        await sweepAt(ist("2031-03-25", 1));
        expect(await openMerged(b)).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "ABOVE_TOKEN",
        });
    });

    it("the packs bill paid by link after the merge froze: re-frozen with the credit; once its charge is in flight, an operator is asked, once", async () => {
        for (const inFlight of [false, true]) {
            const b = await yearEnd(15, "2031-03-15");
            await liveToken(w, b, 20_000);
            const packs = await packsBill(b, "2031-03-15", "2031-04-05");
            await sweepAt(ist("2031-03-25", 1));
            const merged = await openMerged(b);
            expect(merged).toMatchObject({
                creditedBillId: null,
                collectBy: "AUTOPAY",
            });
            if (inFlight) await sweepAt(ist("2031-03-30", 1));
            await payByLink(packs.id, ist("2031-03-26", 10));
            await afterBillCaptured(packs.id, ist("2031-03-26", 10));
            await afterBillCaptured(packs.id, ist("2031-03-26", 11));
            const now = await openMerged(b);
            if (inFlight) {
                expect(now!.id).toBe(merged!.id);
                expect(
                    await prisma.billingAction.count({
                        where: {
                            organizationId: b.organizationId,
                            code: "saroh_merge_credit_missed",
                        },
                    }),
                ).toBe(1);
            } else {
                expect(
                    await prisma.sarohBill.findUniqueOrThrow({
                        where: { id: merged!.id },
                    }),
                ).toMatchObject({ status: "VOID", voidReason: "REFROZEN" });
                expect(now).toMatchObject({
                    creditedBillId: packs.id,
                    creditPaise: 1_490,
                });
            }
        }
    });

    it("the packs bill lapses after the merge froze: the merged bill is re-frozen without the pack", async () => {
        const b = await yearEnd(15, "2031-03-15");
        await packsBill(b, "2031-03-15", "2031-03-26");
        await sweepAt(ist("2031-03-25", 1));
        expect((await openMerged(b))!.subtotalPaise).toBe(14_400);
        await sweepAt(ist("2031-03-26", 1));
        const after = await openMerged(b);
        expect(after!.subtotalPaise).toBe(11_100);
        expect((await subOf(b)).addons).toEqual([]);
        expect(await subOf(b)).toMatchObject({
            status: "ACTIVE",
            billingCycle: "year",
        });
    });
});

describe("prices and reads (billing map U8)", () => {
    it("the offer ends mid-cycle (AE4 shape): the c renewal starting 31 Jul is discounted; the one starting 1 Aug is full price", async () => {
        const ending = {
            ...offer,
            offerEndsAt: new Date("2030-08-01T00:00:00.000Z"),
        };
        const before = await monthlyOnTokens(rows.get("c:month")!, {
            ...ending,
            anchorDay: 31,
            currentPeriodEnd: istStartOf("2030-07-31"),
        });
        const from = await monthlyOnTokens(rows.get("c:month")!, {
            ...ending,
            anchorDay: 1,
            currentPeriodEnd: istStartOf("2030-08-01"),
        });
        await sweepAt(ist("2030-07-25", 1));
        const [discounted] = await renewalBills(before.organizationId);
        const [full] = await renewalBills(from.organizationId);
        expect(full!.totalPaise).toBe(26_196);
        expect(discounted!.totalPaise).toBeLessThan(26_196);
        expect(discounted!.discountPaise).toBeGreaterThan(0);
    });

    it("the next bill: expected by link before the freeze, the frozen bill after", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        const before = await nextBillOf(
            prisma,
            b.organizationId,
            ist("2030-07-01"),
        );
        expect(before).toMatchObject({
            collection: "TOKENS",
            addons: null,
            plan: {
                billId: null,
                frozen: false,
                renewsOn: "2030-07-16",
                collectBy: "PAY_LINK_EXPECTED",
                payLinkReason: "AUTOPAY_OFF",
            },
        });
        await sweepAt(ist("2030-07-09", 1));
        const after = await nextBillOf(
            prisma,
            b.organizationId,
            ist("2030-07-10"),
        );
        expect(after.plan).toMatchObject({
            frozen: true,
            collectBy: "PAY_LINK",
            standing: "BILL_TO_PAY",
            totals: { totalPaise: before.plan!.totals.totalPaise },
        });
    });

    it("the next bill names the token autopay uses (U11): method, hint and limit, never its id", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        const none = await nextBillOf(
            prisma,
            b.organizationId,
            ist("2030-07-01"),
        );
        expect(none.token).toBeNull();
        await liveToken(w, b, 20_000, { method: "CARD" });
        const read = await nextBillOf(
            prisma,
            b.organizationId,
            ist("2030-07-01"),
        );
        expect(read.token).toMatchObject({
            method: "CARD",
            limitPaise: 20_000,
            pending: false,
        });
        expect(Object.keys(read.token ?? {}).sort()).toEqual([
            "hint",
            "limitPaise",
            "method",
            "pending",
        ]);
    });

    it("the 3-day reminder reads the frozen bill: autopay's words, or a bill to pay's", async () => {
        const auto = await monthlyOnTokens(rows.get("b:month")!, offer);
        await addPacks(auto, 1);
        await liveToken(w, auto, 20_000);
        await chargesFlag(auto.organizationId, true);
        const link = await monthlyOnTokens(rows.get("b:month")!);
        await sweepAt(ist("2030-07-09", 1));
        await sweepAt(ist("2030-07-13", 1));
        const url = "https://app.example.com/settings/billing";
        const words = async (b: TokenBusiness) => {
            const r = await composeRenewalReminder(
                prisma,
                {
                    organizationId: b.organizationId,
                    subscriptionId: b.subscriptionId,
                    renewsAt: RENEWAL.toISOString(),
                },
                ist("2030-07-13", 2),
                url,
            );
            if (typeof r === "string") throw new Error(r);
            return r.html.replace(/&#39;/g, "'");
        };
        expect(await words(auto)).toContain(
            "your autopay pays ₹127.45, GST included",
        );
        expect(await words(link)).toContain(
            "is ready. Pay it by 16 Jul 2030, any time before then.",
        );
        expect(await emailsOf(link.organizationId)).toContain("RENEWAL");
    });
});
