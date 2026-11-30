/**
 * `billInputsInTx` against a real Postgres (billing map U4): which plan
 * row, holdings, supply, credit and adjustments each kind of bill reads.
 * Sample catalogue only. Integration project (TEST_DATABASE_URL).
 */
import { prisma } from "@saroh/database";

import { sampleIndiaCatalog } from "../../../../test/fixtures/bill-catalog";
import type { TokenBusiness } from "../../../../test/fixtures/token-bills";
import {
    installCatalogue,
    payBillDirectly,
    sampleBill,
    storeBill,
    tokenBusiness,
} from "../../../../test/fixtures/token-bills";
import { LAUNCH_OFFER_REASON } from "../../waitlist/launch-offer";
import { cycleEndOf, istStartOf } from "../bill-dates";
import { periodBill } from "../period-bill";
import type { BillInputsRequest } from "./bill-inputs";
import { billInputsInTx } from "./bill-inputs";

const NOW = new Date("2030-06-16T06:00:00Z");
let v1: Map<string, string>;
let v2: Map<string, string>;

beforeAll(async () => {
    v1 = await installCatalogue(101);
    // A later version where b costs more: what a FIRST reads, not a pack-only CHANGE.
    v2 = await installCatalogue(
        102,
        sampleIndiaCatalog((c) => {
            c.plans[1]!.pricePaise = 12_000;
        }),
    );
});

const read = (request: Omit<BillInputsRequest, "now">) =>
    prisma.$transaction((tx) => billInputsInTx(tx, { now: NOW, ...request }));

/** A monthly `b` business whose June bill (1 Jun–1 Jul) is paid. */
async function paidJune(gstState = "29"): Promise<{
    b: TokenBusiness;
    juneId: string;
}> {
    const row = v1.get("b:month")!;
    const b = await tokenBusiness({
        planRowId: row,
        gstState,
        sub: {
            collection: "TOKENS",
            anchorDay: 1,
            currentPeriodEnd: istStartOf("2030-07-01"),
        },
    });
    const june = await storeBill(
        b,
        row,
        sampleBill({ kind: "FIRST", catalogueVersion: 101 }),
    );
    await payBillDirectly(june.id);
    return { b, juneId: june.id };
}

describe("billInputsInTx (billing map U4)", () => {
    it("a renewal reads the pending plan and the pending quantity", async () => {
        const { b } = await paidJune();
        await prisma.subscription.update({
            where: { id: b.subscriptionId },
            data: {
                pendingPlanId: v1.get("c:month")!,
                pendingFrom: istStartOf("2030-07-01"),
            },
        });
        await prisma.subscriptionAddon.create({
            data: {
                organizationId: b.organizationId,
                subscriptionId: b.subscriptionId,
                addonId: "more-things",
                quantity: 3,
                pendingQuantity: 1,
            },
        });
        const { input, context } = await read({
            organizationId: b.organizationId,
            kind: "RENEWAL",
            stream: "PLAN",
        });
        expect(input).toMatchObject({
            planId: "c",
            cycle: "month",
            cycleStart: "2030-07-01",
            anchorDay: 1,
            addons: [{ addonId: "more-things", quantity: 1 }],
            credited: null,
            catalogueVersion: 101,
        });
        expect(context.planRowId).toBe(v1.get("c:month"));
    });

    it("a change takes the credited bill's supply after the profile's state moved", async () => {
        const { b, juneId } = await paidJune();
        await prisma.billingProfile.update({
            where: { id: b.billingProfileId },
            data: { gstState: "27" },
        });
        const { input } = await read({
            organizationId: b.organizationId,
            kind: "CHANGE",
            stream: "PLAN",
            target: { planId: "c", cycle: "month", addons: [] },
            changeOn: "2030-06-16",
        });
        expect(input.credited).toMatchObject({
            billId: juneId,
            cycle: "month",
            cycleStart: "2030-06-01",
            cycleEnd: "2030-07-01",
            creditBasis: { totalPaise: 11_100 },
        });
        expect(input.supply).toEqual(input.credited!.supply);
        expect(input.supply.billToState).toBe("29");
    });

    it("a first bill reads the live version; a pack-only change keeps the subscription's", async () => {
        const fresh = await tokenBusiness({ planRowId: v1.get("a:month")! });
        const first = await read({
            organizationId: fresh.organizationId,
            kind: "FIRST",
            stream: "PLAN",
            target: { planId: "b", cycle: "month", addons: [] },
        });
        expect(first.input.catalogueVersion).toBe(102);
        expect(first.context.planRowId).toBe(v2.get("b:month"));
        expect(first.context.offerCandidate).toEqual({
            offerId: "sample-launch",
            endsOn: "2030-11-16",
        });

        const { b } = await paidJune();
        const pack = await read({
            organizationId: b.organizationId,
            kind: "CHANGE",
            stream: "PLAN",
            target: {
                planId: "b",
                cycle: "month",
                addons: [{ addonId: "more-things", quantity: 1 }],
            },
        });
        expect(pack.input.catalogueVersion).toBe(101);
        expect(pack.input.addons).toEqual([
            { addonId: "more-things", quantity: 1 },
        ]);
    });

    it("leaves out an adjustment not before a later cycle start", async () => {
        const { b } = await paidJune();
        const adjustment = (id: string, notBefore: string | null) =>
            prisma.sarohBillAdjustment.create({
                data: {
                    id: `${id}-${b.organizationId}`,
                    organizationId: b.organizationId,
                    direction: "CREDIT",
                    amountPaise: 500,
                    currency: "INR",
                    reason: "Sorry for the outage",
                    createdByUserId: b.ownerUserId,
                    auditEventId: `audit-${id}`,
                    notBeforeCycleStart: notBefore
                        ? new Date(`${notBefore}T00:00:00.000Z`)
                        : null,
                },
            });
        await adjustment("now", null);
        await adjustment("on", "2030-07-01");
        await adjustment("later", "2030-08-01");
        const { input } = await read({
            organizationId: b.organizationId,
            kind: "RENEWAL",
            stream: "PLAN",
        });
        expect(input.adjustments.map((a) => a.id.split("-")[0])).toEqual([
            "now",
            "on",
        ]);
    });

    it("refuses a TOKENS business with a launch-offer plan override", async () => {
        const { b } = await paidJune();
        await prisma.entitlementOverride.create({
            data: {
                organizationId: b.organizationId,
                kind: "plan",
                key: "plan",
                planKey: "c",
                reason: LAUNCH_OFFER_REASON,
                grantedByUserId: b.ownerUserId,
            },
        });
        await expect(
            read({
                organizationId: b.organizationId,
                kind: "RENEWAL",
                stream: "PLAN",
            }),
        ).rejects.toThrow(/ASSERT_NO_PLAN_OFFER/);
    });

    describe("the year-end merge", () => {
        async function yearlyWithPacks(profileState: string) {
            const yearRow = v1.get("b:year")!;
            const b = await tokenBusiness({
                planRowId: yearRow,
                gstState: "29",
                sub: {
                    collection: "TOKENS",
                    billingCycle: "year",
                    anchorDay: 1,
                    currentPeriodEnd: istStartOf("2031-04-01"),
                    pendingPlanId: v1.get("b:month")!,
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
                    quantity: 2,
                    pendingQuantity: 1,
                },
            });
            const addons = await storeBill(
                b,
                yearRow,
                sampleBill({
                    stream: "ADDONS",
                    kind: "RENEWAL",
                    cycle: "year",
                    catalogueVersion: 101,
                    cycleStart: "2031-03-15",
                    addons: [{ addonId: "more-things", quantity: 2 }],
                }),
            );
            await payBillDirectly(addons.id);
            await prisma.billingProfile.update({
                where: { id: b.billingProfileId },
                data: { gstState: profileState },
            });
            return { b, addonsBillId: addons.id };
        }

        it("credits the paid ADDONS bill containing the year's end and folds the held packs in", async () => {
            const { b, addonsBillId } = await yearlyWithPacks("29");
            const { input, context } = await read({
                organizationId: b.organizationId,
                kind: "RENEWAL",
                stream: "PLAN",
            });
            expect(input).toMatchObject({
                cycle: "month",
                cycleStart: "2031-04-01",
                anchorDay: 1,
                addons: [{ addonId: "more-things", quantity: 1 }],
            });
            expect(input.credited).toMatchObject({
                billId: addonsBillId,
                stream: "ADDONS",
            });
            expect(context.creditDropped).toBeNull();
        });

        it("drops the credit when the ADDONS bill's supply isn't the profile's", async () => {
            const { b } = await yearlyWithPacks("27");
            const { input, context } = await read({
                organizationId: b.organizationId,
                kind: "RENEWAL",
                stream: "PLAN",
            });
            expect(input.credited).toBeNull();
            expect(context.creditDropped).toBe("SUPPLY_CHANGED");
        });
    });

    it("monthly → yearly credits the monthly PLAN bill containing today", async () => {
        const { b, juneId } = await paidJune();
        const { input } = await read({
            organizationId: b.organizationId,
            kind: "CHANGE",
            stream: "PLAN",
            target: { planId: "b", cycle: "year", addons: [] },
        });
        expect(input.cycle).toBe("year");
        expect(input.credited).toMatchObject({
            billId: juneId,
            cycle: "month",
            stream: "PLAN",
        });
    });

    it("yearly → dearer yearly inside a paid year keeps the year's anchor, so its renewal is at the old year end (review 30 Nov)", async () => {
        const yearRow = v1.get("b:year")!;
        const b = await tokenBusiness({
            planRowId: yearRow,
            sub: {
                collection: "TOKENS",
                billingCycle: "year",
                anchorDay: 1,
                currentPeriodEnd: istStartOf("2031-03-01"),
            },
        });
        const year = await storeBill(
            b,
            yearRow,
            sampleBill({
                kind: "FIRST",
                cycle: "year",
                cycleStart: "2030-03-01",
                anchorDay: 1,
                catalogueVersion: 101,
            }),
        );
        await payBillDirectly(year.id);
        const { input } = await read({
            organizationId: b.organizationId,
            kind: "CHANGE",
            stream: "PLAN",
            target: { planId: "c", cycle: "year", addons: [] },
            changeOn: "2030-09-15",
        });
        expect(input.credited).toMatchObject({
            billId: year.id,
            cycle: "year",
        });
        expect(input.anchorDay).toBe(1);
        const pb = periodBill(input);
        expect(pb.period).toMatchObject({
            cycleStart: "2030-09-15",
            cycleEnd: "2031-03-01",
            anchorDay: 1,
        });
        expect(
            cycleEndOf(pb.period.cycleEnd, "year", pb.period.anchorDay),
        ).toBe("2032-03-01");
    });

    it("monthly → yearly starts its own anchor on the change day", async () => {
        const { b } = await paidJune();
        const { input } = await read({
            organizationId: b.organizationId,
            kind: "CHANGE",
            stream: "PLAN",
            target: { planId: "b", cycle: "year", addons: [] },
            changeOn: "2030-06-16",
        });
        expect(input.anchorDay).toBe(16);
    });

    it("an automatic coupon's code typed on a first bill: refused for a business that has paid before, taken by a new one (review 30 Nov)", async () => {
        const code = `AUTO${Date.now()}`;
        await prisma.pricingCoupon.create({
            data: {
                code,
                edition: "INDIA",
                discountPaise: 0,
                percentOff: 10,
                months: 3,
                planIds: ["b"],
                automatic: true,
                maxRedemptions: 100,
            },
        });
        const target = { planId: "b", cycle: "month" as const, addons: [] };
        const { b: paid } = await paidJune();
        await expect(
            read({
                organizationId: paid.organizationId,
                kind: "FIRST",
                stream: "PLAN",
                target,
                couponCode: code,
            }),
        ).rejects.toMatchObject({
            response: {
                message: `Coupon ${code} is for businesses starting their first paid plan.`,
            },
        });
        const fresh = await tokenBusiness({ planRowId: v1.get("a:month")! });
        const { input } = await read({
            organizationId: fresh.organizationId,
            kind: "FIRST",
            stream: "PLAN",
            target,
            couponCode: code,
        });
        expect(input.coupon).toMatchObject({ percentOff: 10 });
    });
});
