import { parseCatalog } from "@saroh/pricing-catalog";
import { describe, expect, it } from "vitest";

import { offerHeadline, packOfferPaise } from "./launch-offer";
import type { PricingSite } from "./pricing-model";
import { pricingPageModel } from "./pricing-view";

/**
 * The sample catalogue (billing map README): India plans b 11,100 and c
 * 22,200 paise, the pack 3,300, offer b 8,325 / 88,800 yearly, c 16,650 /
 * 177,600, packs 25% off, 5 months; hidden plan d. Global b 1,100, c 2,200
 * cents, offer b 1,100, c 1,650, packs 0%. Made up: no real price.
 */
const india = (over: { withMax?: boolean } = {}) =>
    parseCatalog({
        plans: [
            { id: "a", name: "Plan A", pricePaise: 0, tagline: "" },
            { id: "b", name: "Plan B", pricePaise: 11_100, tagline: "" },
            { id: "c", name: "Plan C", pricePaise: 22_200, tagline: "" },
            ...(!over.withMax
                ? []
                : [
                      {
                          id: "d",
                          name: "Plan D",
                          pricePaise: 44_400,
                          tagline: "",
                      },
                  ]),
        ],
        groups: [{ id: "one", name: "One" }],
        modules: [
            {
                id: "products",
                name: "Products",
                group: "one",
                cells: {
                    a: { inc: true, text: "Few", card: "Few", limit: 10 },
                    b: { inc: true, text: "More", card: "More", limit: 100 },
                    c: { inc: true, text: "Most", card: "Most", limit: 200 },
                    ...(!over.withMax
                        ? {}
                        : {
                              d: {
                                  inc: true,
                                  text: "All",
                                  card: "All",
                                  limit: 400,
                              },
                          }),
                },
            },
        ],
        yearly: { on: true, paid: 9 },
        gst: { show: "excl" },
        addons: [
            {
                id: "more-things",
                kind: "products",
                name: "More things",
                pricePaise: 3_300,
                mode: "pack",
                qty: 10,
            },
        ],
        offer: {
            id: "sample-launch",
            plans: {
                b: { monthlyPaise: 8_325, yearlyPaise: 88_800 },
                c: { monthlyPaise: 16_650, yearlyPaise: 177_600 },
            },
            addonPercentOff: 25,
            months: 5,
            lastSignupDay: "2030-12-31",
        },
    });

const global = () =>
    parseCatalog({
        currency: "USD",
        tax: "none",
        plans: [
            { id: "a", name: "Free", pricePaise: 0, tagline: "" },
            { id: "b", name: "Grow", pricePaise: 1_100, tagline: "" },
            { id: "c", name: "Pro", pricePaise: 2_200, tagline: "" },
        ],
        groups: [{ id: "one", name: "One" }],
        modules: [
            {
                id: "products",
                name: "Products",
                group: "one",
                cells: {
                    a: { inc: true, text: "Few", card: "Few", limit: 10 },
                    b: { inc: true, text: "More", card: "More", limit: 100 },
                    c: { inc: true, text: "Most", card: "Most", limit: 200 },
                },
            },
        ],
        yearly: { on: false, paid: 10 },
        gst: { show: "excl" },
        addons: [],
        offer: {
            id: "sample-global",
            plans: { b: { monthlyPaise: 1_100 }, c: { monthlyPaise: 1_650 } },
            addonPercentOff: 0,
            months: 6,
            lastSignupDay: "2030-12-31",
        },
    });

const SITE: PricingSite = {
    money: (m) => `R${m}`,
    count: (n) => `${n}`,
    tax: {
        add: (m) => m,
        subExcl: "",
        subIncl: "",
        afterExcl: " + GST",
        afterIncl: " incl. GST",
        footnoteExcl: "",
        footnoteIncl: "",
        noteExcl: "",
        noteIncl: "",
    },
    date: (d) => `day ${d}`,
};

describe("the launch offer on the pricing page (U11, #1505)", () => {
    it("a pack's offer price is U4's add-on line: 3,300 at 25% is 2,475", () => {
        expect(packOfferPaise(3_300, 25)).toBe(2_475);
        expect(packOfferPaise(3_300, 0)).toBe(3_300);
        // Half-up on the line, as periodBill rounds it.
        expect(packOfferPaise(3_302, 25)).toBe(3_302 - 826);
    });

    it("the headline only when every plan's percent is the packs' percent", () => {
        expect(offerHeadline(india())).toBe(
            "25% off everything for your first 5 months",
        );
        expect(offerHeadline(global())).toBeNull();
        const even = india();
        const offer = even.offer;
        expect(offer).toBeDefined();
        if (!offer) return;
        const uneven = {
            ...even,
            offer: {
                ...offer,
                plans: { ...offer.plans, c: { monthlyPaise: 20_000 } },
            },
        };
        expect(offerHeadline(uneven)).toBeNull();
    });

    it("a card strikes the regular price, then says the months and the regular price", () => {
        const view = pricingPageModel(india(), SITE).views["month-excl"];
        expect(view.plans[1]).toMatchObject({
            price: "R8325",
            was: "R11100",
            tag: "Launch offer",
            trial: "25% off for your first 5 months",
            then: "then R11100 + GST a month",
            head: "First 5 months, then R11100 + GST a month",
        });
        expect(view.notice).toEqual({
            title: "25% off everything for your first 5 months",
            body: "Sign up by day 2030-12-31. Once per person.",
        });
    });

    it("a year: the offer's year, and Year 2 at the regular yearly price", () => {
        const view = pricingPageModel(india(), SITE).views["year-excl"];
        expect(view.plans[1]).toMatchObject({
            price: "R88800",
            was: "R99900",
            then: "Year 2: R99900 + GST",
            // The month it comes to is of the offer's year, not the regular one.
            sub: "About R7400 a month + GST",
            trial: "Save 33%",
        });
    });

    it("packs: one row each, offer price before the struck one (board PRP)", () => {
        const packs = pricingPageModel(india(), SITE).views["month-excl"].packs;
        expect(packs?.cols.map((c) => c.name)).toEqual(["Plan B", "Plan C"]);
        expect(packs?.per).toBe("a month + GST");
        expect(packs?.rows[0]).toEqual({
            label: "10 more products",
            cells: [
                { lead: "", was: "R3300", now: "R2475", tail: "" },
                { lead: "", was: "R3300", now: "R2475", tail: "" },
            ],
        });
        expect(packs?.notes[0]).toBe(
            "Launch offer: packs are 25% off for your first 5 months too, then the struck price.",
        );
    });

    it("packs struck to the offer price in the usage table", () => {
        const usage = pricingPageModel(india(), SITE).views["month-excl"].usage;
        const line = usage?.rows.find((r) => r.kind === "line");
        expect(line?.kind === "line" ? line.cells[1] : null).toEqual({
            lead: "100 included, then ",
            was: "R3300",
            now: "R2475",
            tail: " per 10",
        });
    });

    it("Global: Pro struck, Grow plain (equal prices), no GST words", () => {
        const view = pricingPageModel(global(), { ...SITE, tax: null }).views[
            "month-excl"
        ];
        expect(view.plans[1]).toMatchObject({ price: "R1100", was: undefined });
        expect(view.plans[2]).toMatchObject({
            price: "R1650",
            was: "R2200",
            then: "then R2200 a month",
        });
        // Its own line: the plans it lowers, never India-only words.
        expect(view.notice?.title).toBe("25% off Pro for your first 6 months");
    });

    it("Max: a column whenever the catalogue returns the plan", () => {
        expect(
            pricingPageModel(india({ withMax: true }), SITE).views[
                "month-excl"
            ].plans.map((p) => p.id),
        ).toEqual(["a", "b", "c", "d"]);
        // A hidden plan never reaches the page: the public catalogue drops it.
        expect(
            pricingPageModel(india(), SITE).views["month-excl"].plans.map(
                (p) => p.id,
            ),
        ).toEqual(["a", "b", "c"]);
    });
});
