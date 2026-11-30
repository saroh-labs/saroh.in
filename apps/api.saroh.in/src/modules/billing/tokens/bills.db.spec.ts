/**
 * Freezing Saroh's bills against a real Postgres (billing map U4): the
 * payer's once-per-person offer under two freezes at once, a change
 * waiting for a renewal being collected, one credit per bill, one renewal
 * bill per cycle, re-freezing, and a coupon's place held by an open bill.
 * Sample catalogue only. Integration project (TEST_DATABASE_URL); run
 * under TEST_RLS=on too, where the CHECKs hold.
 */
import { prisma } from "@saroh/database";

import {
    installCatalogue,
    paidJuneBusiness,
    tokenBusiness,
} from "../../../../test/fixtures/token-bills";
import { couponPlacesTaken } from "../../pricing/coupons.service";
import { istStartOf } from "../bill-dates";
import type { PeriodBill } from "../period-bill";
import type { BillInputsRequest } from "./bill-inputs";
import type { ChooseCollection } from "./bills";
import {
    freezeBillInTx,
    refreezeOpenBillsInTx,
    RenewalInFlight,
    voidBillInTx,
} from "./bills";

const NOW = new Date("2030-06-16T06:00:00Z");
let rows: Map<string, string>;

beforeAll(async () => {
    rows = await installCatalogue(201);
});

const oneTime: ChooseCollection = () => ({ collectBy: "ONE_TIME" });
const setup: ChooseCollection = () => ({ collectBy: "SETUP" });
const payLink: ChooseCollection = () => ({
    collectBy: "PAY_LINK",
    payLinkReason: "AUTOPAY_OFF",
    payBy: istStartOf("2030-07-01"),
    dueAt: istStartOf("2030-07-08"),
});

const freeze = (
    request: Omit<BillInputsRequest, "now">,
    choose: ChooseCollection = oneTime,
) =>
    prisma.$transaction((tx) =>
        freezeBillInTx(tx, { now: NOW, ...request }, choose),
    );

const renewal = (organizationId: string, choose = payLink) =>
    freeze({ organizationId, kind: "RENEWAL", stream: "PLAN" }, choose);

const toC = (organizationId: string) =>
    ({
        organizationId,
        kind: "CHANGE",
        stream: "PLAN",
        target: { planId: "c", cycle: "month", addons: [] },
    }) as const;

describe("freezeBillInTx (billing map U4)", () => {
    it("two first bills of one payer at once: one holds the offer, the other is refused it", async () => {
        const free = rows.get("a:month")!;
        const one = await tokenBusiness({ planRowId: free });
        const two = await tokenBusiness({
            planRowId: free,
            ownerUserId: one.ownerUserId,
        });
        const first = (organizationId: string) =>
            freeze({
                organizationId,
                kind: "FIRST",
                stream: "PLAN",
                target: { planId: "b", cycle: "month", addons: [] },
            });
        const results = await Promise.allSettled([
            first(one.organizationId),
            first(two.organizationId),
        ]);
        const done = results.map((r) => {
            if (r.status !== "fulfilled") throw r.reason;
            return r.value;
        });
        const held = done.filter((r) => r.bill.holdsOfferId !== null);
        const refused = done.filter((r) => r.offerRefusal !== null);
        expect(held).toHaveLength(1);
        expect(refused).toHaveLength(1);
        expect(refused[0]!.offerRefusal).toEqual({ rule: "SAME_OWNER" });
        expect(held[0]!.bill.totalPaise).toBe(9_824);
        expect(refused[0]!.bill.totalPaise).toBe(13_098);
        expect(held[0]!.charge).toMatchObject({
            kind: "ONE_TIME",
            status: "CREATED",
            attempt: 1,
            amountPaise: 9_824,
        });
        // Its IST day's end, plus 30 minutes.
        expect(held[0]!.bill.expiresAt).toEqual(
            new Date("2030-06-16T19:00:00.000Z"),
        );
    });

    it("another person's business with the same GSTIN: the offer is refused as SAME_GSTIN", async () => {
        const free = rows.get("a:month")!;
        // A sample GSTIN of this run's own, so no other spec's business shares it; two
        // owners and two billing profiles, so only the GSTIN ties them.
        const gstin = `29AAAAA${String(Date.now()).slice(-4)}A1ZY`;
        const one = await tokenBusiness({ planRowId: free, gstin });
        const two = await tokenBusiness({ planRowId: free, gstin });
        expect(two.ownerUserId).not.toBe(one.ownerUserId);
        const first = (organizationId: string) =>
            freeze({
                organizationId,
                kind: "FIRST",
                stream: "PLAN",
                target: { planId: "b", cycle: "month", addons: [] },
            });
        const held = await first(one.organizationId);
        expect(held.bill.holdsOfferId).not.toBeNull();
        expect(held.offerRefusal).toBeNull();

        const refused = await first(two.organizationId);
        expect(refused.offerRefusal).toEqual({ rule: "SAME_GSTIN" });
        expect(refused.bill.holdsOfferId).toBeNull();
        expect(refused.bill.totalPaise).toBe(13_098);
    });

    it("a change while a renewal is collected is refused with its date; an open renewal without a charge is voided", async () => {
        const { b } = await paidJuneBusiness(rows.get("b:month")!);
        const autopay = await renewal(b.organizationId, () => ({
            collectBy: "AUTOPAY",
            deferCharge: true,
        }));
        expect(autopay.charge).toBeNull();
        expect(autopay.bill).toMatchObject({ collectBy: "AUTOPAY" });

        // A renewal open with no charge: the change voids it.
        const change = await freeze(toC(b.organizationId));
        expect(change.status).toBe("FROZEN");
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: autopay.bill.id },
            }),
        ).toMatchObject({ status: "VOID", voidReason: "CHANGE_OPENED" });

        // A renewal whose debit is with the provider: refused.
        const again = await renewal(b.organizationId);
        await prisma.sarohCharge.create({
            data: {
                organizationId: b.organizationId,
                billId: again.bill.id,
                kind: "PAY_LINK",
                key: `sb_${again.bill.id}_1`,
                attempt: 1,
                amountPaise: again.bill.totalPaise,
                currency: "INR",
                status: "DEBITING",
            },
        });
        const refused = freeze(toC(b.organizationId));
        await expect(refused).rejects.toBeInstanceOf(RenewalInFlight);
        await expect(refused).rejects.toMatchObject({
            renewalOn: "2030-07-01",
        });
    });

    it("two changes crediting one bill: the second is refused", async () => {
        const { b } = await paidJuneBusiness(rows.get("b:month")!);
        const results = await Promise.allSettled([
            freeze(toC(b.organizationId), setup),
            freeze(toC(b.organizationId), setup),
        ]);
        expect(results.map((r) => r.status).sort()).toEqual([
            "fulfilled",
            "rejected",
        ]);
        expect(
            await prisma.sarohBill.count({
                where: { organizationId: b.organizationId, kind: "CHANGE" },
            }),
        ).toBe(1);
    });

    it("a renewal frozen twice is one bill", async () => {
        const { b } = await paidJuneBusiness(rows.get("b:month")!);
        const first = await renewal(b.organizationId);
        const second = await renewal(b.organizationId);
        expect(first.status).toBe("FROZEN");
        expect(second).toMatchObject({ status: "EXISTS" });
        expect(second.bill.id).toBe(first.bill.id);
        expect(first.bill).toMatchObject({
            kind: "RENEWAL",
            collectBy: "PAY_LINK",
            cycleStart: new Date("2030-07-01T00:00:00.000Z"),
        });
        expect(first.charge).toBeNull();
    });

    it("a renewal bill voided by a checkout given up: the next freeze makes a new one", async () => {
        const { b } = await paidJuneBusiness(rows.get("b:month")!);
        const first = await renewal(b.organizationId);
        await prisma.$transaction((tx) =>
            voidBillInTx(tx, first.bill.id, "CHANGE_OPENED", NOW),
        );
        const next = await renewal(b.organizationId);
        expect(next.status).toBe("FROZEN");
        expect(next.bill.id).not.toBe(first.bill.id);
        expect(next.bill.cycleStart).toEqual(first.bill.cycleStart);
    });

    it("re-freezing carries an admin credit added since; the old bill is VOID REFROZEN", async () => {
        const { b } = await paidJuneBusiness(rows.get("b:month")!);
        const first = await renewal(b.organizationId);
        const credit = await prisma.sarohBillAdjustment.create({
            data: {
                organizationId: b.organizationId,
                direction: "CREDIT",
                amountPaise: 500,
                currency: "INR",
                reason: "Sorry for the outage",
                createdByUserId: b.ownerUserId,
                auditEventId: "audit-u4",
            },
        });
        const [again] = await prisma.$transaction((tx) =>
            refreezeOpenBillsInTx(tx, b.organizationId, NOW),
        );
        const bill = again!.periodBill as PeriodBill;
        expect(bill.applied.adjustmentIds).toEqual([credit.id]);
        expect(again!.bill).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "AUTOPAY_OFF",
            creditPaise: 500,
        });
        expect(
            await prisma.sarohBillAdjustment.findUniqueOrThrow({
                where: { id: credit.id },
            }),
        ).toMatchObject({ billId: again!.bill.id });
        expect(
            await prisma.sarohBill.findUniqueOrThrow({
                where: { id: first.bill.id },
            }),
        ).toMatchObject({ status: "VOID", voidReason: "REFROZEN" });
    });

    it("re-freezing with a chooser takes its collection; without one keeps the old", async () => {
        const { b } = await paidJuneBusiness(rows.get("b:month")!);
        await renewal(b.organizationId);
        const [kept] = await prisma.$transaction((tx) =>
            refreezeOpenBillsInTx(tx, b.organizationId, NOW),
        );
        expect(kept!.bill.collectBy).toBe("PAY_LINK");
        const [chosen] = await prisma.$transaction((tx) =>
            refreezeOpenBillsInTx(tx, b.organizationId, NOW, () => ({
                collectBy: "AUTOPAY",
                deferCharge: true,
            })),
        );
        expect(chosen!.bill.collectBy).toBe("AUTOPAY");
        expect(chosen!.charge).toBeNull();
    });

    it("a coupon held by an open bill takes a place, beside the old path's checkout", async () => {
        const { b } = await paidJuneBusiness(rows.get("b:month")!);
        const other = await tokenBusiness({ planRowId: rows.get("b:month")! });
        const coupon = await prisma.pricingCoupon.create({
            data: {
                code: `U4HALF${Date.now()}`,
                discountPaise: 0,
                percentOff: 50,
                months: 2,
                planIds: ["b", "c"],
                maxRedemptions: 5,
            },
        });
        const change = await freeze({
            ...toC(b.organizationId),
            couponCode: coupon.code,
        });
        expect(change.bill.couponId).toBe(coupon.id);
        await prisma.billingCheckout.create({
            data: {
                organizationId: other.organizationId,
                planId: rows.get("c:month")!,
                provider: "RAZORPAY",
                providerSubscriptionId: `sub_u4_${Date.now()}`,
                providerPlanId: "plan_u4",
                pricePaise: 22_200,
                discountPaise: 11_100,
                discountCharges: 2,
                kind: "NEW",
                status: "OPEN",
                cycle: "month",
                couponId: coupon.id,
                expiresAt: new Date(NOW.getTime() + 60 * 60 * 1000),
            },
        });
        expect(await couponPlacesTaken(coupon.id, null, NOW)).toBe(2);
    });
});
