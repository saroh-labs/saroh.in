import { describe, expect, it } from "vitest";

import { fakeCatalog, fakePricing } from "@/test/pricing-fixture";

import {
    blankCoupon,
    checkCoupon,
    couponChanges,
    percentText,
    refusedField,
} from "./coupons";
import { paiseToRupees, rupeesToPaise } from "./money";
import {
    addonClash,
    addonProspects,
    addonReach,
    addonSummary,
    blankOffer,
    canAddKind,
    dayOfText,
    dayText,
    gstExample,
    messagesUnder,
    modulesSomePlanLacks,
    newAddon,
    newAddonId,
    offerablePlans,
    paidPlans,
    setOfferPrice,
    toggleAddonPlan,
    yearlyLines,
} from "./offers";

describe("money", () => {
    it("reads rupees as text, never through floating point", () => {
        expect(rupeesToPaise("12.10")).toBe(1210);
        expect(rupeesToPaise("12.5")).toBe(1250);
        expect(rupeesToPaise("1,110")).toBe(111_000);
        expect(rupeesToPaise("abc")).toBeNull();
        expect(rupeesToPaise("1.234")).toBeNull();
        expect(paiseToRupees(111_000)).toBe("1110");
        expect(paiseToRupees(1205)).toBe("12.05");
    });
});

describe("offers", () => {
    it("words yearly lines and the GST example from the catalogue's own prices", () => {
        const c = fakeCatalog();
        c.yearly = { on: true, paid: 10 };
        const lines = yearlyLines(c);
        expect(lines).toHaveLength(2);
        expect(lines[0]).toMatch(/^Plan B: .+ a year, about .+ a month$/);
        expect(gstExample(c)).toMatch(
            /^Plan B shows .+ \+ GST, or .+ incl\. GST \(18%\)$/,
        );
        c.gst = { show: "incl" };
        expect(gstExample(c)).toMatch(/incl\. GST, or .+ \+ GST/);
    });

    it("offers trials and yearly lines only on plans that cost something", () => {
        expect(paidPlans(fakeCatalog()).map((p) => p.id)).toEqual(["b", "c"]);
    });

    it("adds a limit add-on only for a module the catalogue has, at no price", () => {
        const c = fakeCatalog();
        expect(canAddKind(c, "products")).toBe(true);
        expect(canAddKind(c, "members")).toBe(false);
        const a = newAddon(c, "products", "a1");
        expect(a).toMatchObject({
            kind: "products",
            pricePaise: 0,
            qty: 1,
            mode: "pack",
        });
        expect(newAddon(c, "members", "a2")).toBeNull();
    });

    it("sells a module alone only when some plan lacks it", () => {
        const c = fakeCatalog();
        expect(canAddKind(c, "module")).toBe(false);
        c.modules = c.modules.map((m) => ({
            ...m,
            cells: { ...m.cells, a: { inc: false, off: "locked" } },
        }));
        expect(modulesSomePlanLacks(c).map((m) => m.id)).toEqual(["products"]);
        expect(newAddon(c, "module", "a1")).toMatchObject({
            module: "products",
            name: "Things",
        });
    });

    it("words an add-on as the design does", () => {
        const c = fakeCatalog();
        const pack = {
            id: "a1",
            kind: "products" as const,
            name: "x",
            pricePaise: 11_100,
            mode: "pack" as const,
            qty: 3,
        };
        expect(addonSummary(pack, c)).toMatch(/^\+3 products for .+ a month$/);
        expect(addonSummary({ ...pack, mode: "unit" }, c)).toMatch(
            / a month per product$/,
        );
    });

    it("counts businesses near a limit an add-on raises", () => {
        const c = fakeCatalog();
        const pricing = fakePricing({
            plans: [
                {
                    planId: "b",
                    name: "Plan B",
                    retired: false,
                    businesses: 5,
                    olderVersion: 0,
                },
            ],
            usage: {
                b: [
                    {
                        moduleId: "products",
                        businesses: 5,
                        measured: true,
                        using: 5,
                        highest: 1,
                        over: 1,
                        near: 2,
                        values: null,
                        line: null,
                    },
                ],
            },
        });
        const a = {
            id: "a1",
            kind: "products" as const,
            name: "x",
            pricePaise: 1,
            mode: "pack" as const,
            qty: 1,
        };
        expect(addonProspects(a, c, pricing)).toBe(
            "3 businesses near their limit could use it",
        );
    });

    describe("per plan (DEC-157)", () => {
        const pack = (id: string, plans?: string[], max?: number) => ({
            id,
            kind: "products" as const,
            name: id,
            pricePaise: 1,
            mode: "pack" as const,
            qty: 1,
            ...(plans ? { plans } : {}),
            ...(max ? { max } : {}),
        });

        it("starts a second add-on for the same thing on the plans left", () => {
            const c = fakeCatalog();
            expect(newAddon(c, "products", "a1")).not.toHaveProperty("plans");
            c.addons = [pack("first", ["b"])];
            expect(newAddon(c, "products", "a2")?.plans).toEqual(["a", "c"]);
            // Nothing left: it names none, and the row says what clashes.
            c.addons = [pack("first")];
            const second = newAddon(c, "products", "a2");
            expect(second).not.toHaveProperty("plans");
            if (!second) throw new Error("expected an add-on");
            c.addons.push(second);
            expect(addonClash(second, c)).toBe(
                "Plan A already has first. A plan takes one of them.",
            );
        });

        it("ticks and unticks a plan, in catalogue order; none left is every plan", () => {
            const c = fakeCatalog();
            expect(toggleAddonPlan(pack("x"), c, "c")).toEqual(["c"]);
            expect(toggleAddonPlan(pack("x", ["c"]), c, "a")).toEqual([
                "a",
                "c",
            ]);
            expect(toggleAddonPlan(pack("x", ["a", "c"]), c, "a")).toEqual([
                "c",
            ]);
            expect(toggleAddonPlan(pack("x", ["c"]), c, "c")).toBeUndefined();
        });

        it("says where it is offered and how many a business can hold", () => {
            const c = fakeCatalog();
            expect(addonReach(pack("x"), c)).toBe(
                "On every plan, up to 99 a business",
            );
            expect(addonReach(pack("x", ["b", "c"], 4), c)).toBe(
                "On Plan B and Plan C, up to 4 a business",
            );
            expect(
                addonReach(
                    { ...pack("x", ["b"]), kind: "module", module: "products" },
                    c,
                ),
            ).toBe("On Plan B");
        });

        it("finds no clash between add-ons on different plans", () => {
            const c = fakeCatalog();
            c.addons = [pack("first", ["b"]), pack("second", ["c"])];
            expect(c.addons.map((a) => addonClash(a, c))).toEqual(["", ""]);
        });

        it("counts prospects only on the plans it is offered on", () => {
            const c = fakeCatalog();
            const usage = (near: number) => [
                {
                    moduleId: "products",
                    businesses: 5,
                    measured: true,
                    using: 5,
                    highest: 1,
                    over: 0,
                    near,
                    values: null,
                    line: null,
                },
            ];
            const plan = (planId: string) => ({
                planId,
                name: planId,
                retired: false,
                businesses: 5,
                olderVersion: 0,
            });
            const pricing = fakePricing({
                plans: [plan("b"), plan("c")],
                usage: { b: usage(2), c: usage(4) },
            });
            expect(addonProspects(pack("x"), c, pricing)).toBe(
                "6 businesses near their limit could use it",
            );
            expect(addonProspects(pack("x", ["c"]), c, pricing)).toBe(
                "4 businesses near their limit could use it",
            );
        });
    });

    it("never reuses an add-on id", () => {
        const c = fakeCatalog();
        c.addons = [
            {
                id: `a${(1000).toString(36)}`,
                kind: "products",
                name: "x",
                pricePaise: 1,
                mode: "pack",
                qty: 1,
            },
        ];
        expect(newAddonId(c, 1000)).toBe(`a${(1001).toString(36)}`);
    });
});

describe("coupons", () => {
    const plans = paidPlans(fakeCatalog());
    const now = new Date("2026-10-03T00:00:00.000Z");

    it("checks a new coupon the way the API would", () => {
        const form = {
            ...blankCoupon(plans),
            code: "ab",
            off: "1",
            maxUses: "5",
        };
        expect(
            checkCoupon(form, { isNew: true, plans, now }).errors.code,
        ).toBeTruthy();
        const ok = checkCoupon(
            { ...form, code: "launch-1" },
            { isNew: true, plans, now },
        );
        expect(ok.input).toMatchObject({
            code: "LAUNCH-1",
            discountPaise: 100,
            months: 1,
            maxRedemptions: 5,
            planIds: ["b", "c"],
        });
    });

    it("caps the discount at the price of each plan it names", () => {
        const form = {
            ...blankCoupon(plans),
            code: "BIG",
            off: "200",
            maxUses: "5",
        };
        const r = checkCoupon(form, { isNew: true, plans, now });
        expect(r.input).toBeNull();
        expect(r.errors.discountPaise).toBe(
            "The discount is more than Plan B costs a month.",
        );
    });

    it("refuses fewer uses than already made, and a past expiry only when it changed", () => {
        const coupon = {
            id: "c1",
            code: "OLD",
            discountPaise: 100,
            percentOff: null,
            months: 1,
            planIds: ["b"],
            razorpayOfferId: null,
            active: true,
            automatic: false,
            maxRedemptions: 5,
            expiresAt: "2026-09-01T00:00:00.000Z",
            uses: 3,
            createdAt: "",
            updatedAt: "",
        };
        const form = {
            code: "OLD",
            kind: "amount" as const,
            off: "1",
            months: "1",
            planIds: ["b"],
            maxUses: "2",
            expires: new Date(coupon.expiresAt),
            offerId: "",
            automatic: false,
        };
        const r = checkCoupon(form, {
            isNew: false,
            plans,
            now,
            savedExpiresAt: coupon.expiresAt,
            uses: 3,
        });
        expect(r.errors.maxRedemptions).toMatch(/3 businesses/);
        expect(r.errors.expiresAt).toBeUndefined();
        const ok = checkCoupon(
            { ...form, maxUses: "9" },
            {
                isNew: false,
                plans,
                now,
                savedExpiresAt: coupon.expiresAt,
                uses: 3,
            },
        );
        if (!ok.input) throw new Error("Expected a valid coupon");
        expect(couponChanges(coupon, ok.input)).toEqual({ maxRedemptions: 9 });
    });

    it("takes a Razorpay offer id in Razorpay's shape, or none", () => {
        const form = {
            ...blankCoupon(plans),
            code: "OFFER-1",
            off: "1",
            maxUses: "5",
        };
        const none = checkCoupon(form, { isNew: true, plans, now });
        expect(none.input?.razorpayOfferId).toBeNull();
        const linked = checkCoupon(
            { ...form, offerId: " offer_ABCDEFGHIJKLMN " },
            { isNew: true, plans, now },
        );
        expect(linked.input?.razorpayOfferId).toBe("offer_ABCDEFGHIJKLMN");
        for (const bad of [
            "offer_ABCDEFGHIJKLM",
            "offer_ABCDEFGHIJKLMNO",
            "plan_ABCDEFGHIJKLMNO",
        ]) {
            const r = checkCoupon(
                { ...form, offerId: bad },
                { isNew: true, plans, now },
            );
            expect(r.input).toBeNull();
            expect(r.errors.razorpayOfferId).toMatch(/offer_ and 14/);
        }
    });

    it("sends a changed or cleared Razorpay offer id, and nothing when it stays", () => {
        const coupon = {
            id: "c1",
            code: "OLD",
            discountPaise: 100,
            percentOff: null,
            months: 1,
            planIds: ["b"],
            razorpayOfferId: "offer_ABCDEFGHIJKLMN",
            active: true,
            automatic: false,
            maxRedemptions: 5,
            expiresAt: null,
            uses: 0,
            createdAt: "",
            updatedAt: "",
        };
        const input = {
            code: "OLD",
            discountPaise: 100,
            months: 1,
            planIds: ["b"],
            maxRedemptions: 5,
            expiresAt: null,
        };
        expect(
            couponChanges(coupon, {
                ...input,
                razorpayOfferId: "offer_ABCDEFGHIJKLMN",
            }),
        ).toEqual({});
        expect(
            couponChanges(coupon, {
                ...input,
                razorpayOfferId: "offer_NOPQRSTUVWXYZ1",
            }),
        ).toEqual({ razorpayOfferId: "offer_NOPQRSTUVWXYZ1" });
        expect(
            couponChanges(coupon, { ...input, razorpayOfferId: null }),
        ).toEqual({ razorpayOfferId: null });
    });

    it("takes a whole percent from 1 to 90 in place of an amount, never capped by a price", () => {
        const form = {
            ...blankCoupon(plans),
            code: "PCT-1",
            kind: "percent" as const,
            maxUses: "5",
        };
        for (const off of ["0", "91", "7.5", ""]) {
            const r = checkCoupon(
                { ...form, off },
                { isNew: true, plans, now },
            );
            expect(r.input).toBeNull();
            expect(r.errors.percentOff).toMatch(/1 to 90/);
        }
        expect(
            checkCoupon({ ...form, off: "90" }, { isNew: true, plans, now })
                .input,
        ).toMatchObject({ discountPaise: 0, percentOff: 90 });
    });

    it("sends the amount and the percent together when the kind or the number changes", () => {
        const coupon = {
            id: "c1",
            code: "OLD",
            discountPaise: 100,
            percentOff: null,
            months: 3,
            planIds: ["b"],
            razorpayOfferId: null,
            active: true,
            automatic: false,
            maxRedemptions: 5,
            expiresAt: null,
            uses: 0,
            createdAt: "",
            updatedAt: "",
        };
        const input = {
            code: "OLD",
            months: 3,
            planIds: ["b"],
            maxRedemptions: 5,
            expiresAt: null,
            razorpayOfferId: null,
        };
        expect(
            couponChanges(coupon, {
                ...input,
                discountPaise: 0,
                percentOff: 7,
            }),
        ).toEqual({ discountPaise: 0, percentOff: 7 });
        expect(
            couponChanges(
                { ...coupon, discountPaise: 0, percentOff: 7 },
                { ...input, discountPaise: 100, percentOff: null },
            ),
        ).toEqual({ discountPaise: 100, percentOff: null });
        expect(
            couponChanges(coupon, {
                ...input,
                discountPaise: 100,
                percentOff: null,
            }),
        ).toEqual({});
        expect(
            percentText({ ...coupon, discountPaise: 0, percentOff: 7 }),
        ).toBe("7% off · 3 months");
        expect(percentText(coupon)).toBe("");
    });

    it("reads the field a refusal names", () => {
        expect(refusedField({ field: "razorpayOfferId" })).toBe(
            "razorpayOfferId",
        );
        expect(refusedField({ field: "code" })).toBe("code");
        expect(refusedField({ field: "nope" })).toBeNull();
        expect(refusedField(["Validation failed"])).toBeNull();
    });
});

describe("the launch offer (billing map U3)", () => {
    it("prices paid, unretired plans, hidden ones included", () => {
        const c = fakeCatalog();
        c.plans[2] = { ...c.plans[2], hidden: true };
        expect(offerablePlans(c).map((p) => p.id)).toEqual(["b", "c"]);
        c.plans[2] = { ...c.plans[2], retired: true };
        expect(offerablePlans(c).map((p) => p.id)).toEqual(["b"]);
    });

    it("sets and clears a plan's prices; a yearly one needs a monthly one", () => {
        const o = blankOffer("2030-12-31");
        setOfferPrice(o, "b", "year", 88_800);
        expect(o.plans).toEqual({});
        setOfferPrice(o, "b", "month", 8_325);
        setOfferPrice(o, "b", "year", 88_800);
        expect(o.plans.b).toEqual({ monthlyPaise: 8_325, yearlyPaise: 88_800 });
        setOfferPrice(o, "b", "year", 0);
        expect(o.plans.b).toEqual({ monthlyPaise: 8_325 });
        setOfferPrice(o, "b", "month", 0);
        expect(o.plans).toEqual({});
    });

    it("reads and writes the last day as the operator's calendar day", () => {
        expect(dayText(new Date(2030, 11, 31))).toBe("2030-12-31");
        expect(dayOfText("2030-12-31")?.getDate()).toBe(31);
        expect(dayOfText("someday")).toBeUndefined();
    });

    it("picks the draft's messages under a path", () => {
        const errors = new Map([
            ["offer.id", "Bad id"],
            ["offer.plans.b.monthlyPaise", "Too dear"],
            ["offers", "Not this one"],
            ["autopay.stepsPaise", "Autopay steps must go up"],
        ]);
        expect(messagesUnder(errors, "offer")).toEqual(["Bad id", "Too dear"]);
        expect(messagesUnder(errors, "autopay.stepsPaise")).toEqual([
            "Autopay steps must go up",
        ]);
    });
});
