import type { Catalog } from "@saroh/pricing-catalog";
import { parseCatalog } from "@saroh/pricing-catalog";
import { describe, expect, it } from "vitest";

import type { CalcInputs, CalcModel } from "./calculator";
import { calcMoney, crossover, crossoverView, quote } from "./calculator";
import { calculatorModel } from "./calculator-model";
import type { PricingSite } from "./pricing-model";

function need(m: CalcModel | null): CalcModel {
    if (!m) throw new Error("no calculator model");
    return m;
}

// Made up on purpose (Plan A/B/C, 111, 222): no real plan, price or limit.
const cell = (limit: number | null, per: "" | "month" = "") => ({
    inc: true as const,
    text: "x",
    card: "",
    limit,
    per,
});
function catalog(): Catalog {
    return parseCatalog({
        plans: [
            { id: "a", name: "Plan A", pricePaise: 0 },
            { id: "b", name: "Plan B", pricePaise: 11_100, featured: true },
            { id: "c", name: "Plan C", pricePaise: 22_200 },
            { id: "d", name: "Plan D", pricePaise: 33_300, hidden: true },
        ],
        groups: [{ id: "g", name: "G" }],
        modules: [
            {
                id: "locations",
                name: "Places",
                group: "g",
                cells: { a: cell(1), b: cell(1), c: cell(3) },
            },
            {
                id: "members",
                name: "People",
                group: "g",
                cells: { a: cell(1), b: cell(3), c: cell(33) },
            },
            {
                id: "orders",
                name: "Orders",
                group: "g",
                cells: { a: cell(11, "month"), b: cell(null), c: cell(null) },
            },
            {
                id: "bookings",
                name: "Bookings",
                group: "g",
                cells: {
                    a: cell(7, "month"),
                    b: cell(70, "month"),
                    c: cell(700, "month"),
                },
            },
        ],
        yearly: { on: true, paid: 9 },
        gst: { show: "excl" },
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
        addons: [
            {
                id: "one-person",
                kind: "members",
                name: "One more person",
                pricePaise: 1_100,
                mode: "unit",
                qty: 1,
                plans: ["b"],
                max: 4,
            },
            {
                id: "one-person-c",
                kind: "members",
                name: "One more person",
                pricePaise: 900,
                mode: "unit",
                qty: 1,
                plans: ["c"],
                max: 7,
            },
            {
                id: "more-bookings",
                kind: "bookings",
                name: "More bookings",
                pricePaise: 1_000,
                mode: "pack",
                qty: 10,
                plans: ["b", "c"],
                max: 30,
            },
        ],
    });
}

/** A deep copy to edit. */
function edit(c: Catalog, fn: (c: Catalog) => void): Catalog {
    const out = structuredClone(c);
    fn(out);
    return out;
}

const SITE: PricingSite = {
    money: (m) => calcMoney(m, "INR"),
    count: (n) => String(n),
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
    date: (iso) => `day ${iso}`,
    paidNote: (_c, yearly) => (yearly ? "Once a year." : "Autopay."),
};

const model = (c = catalog(), planned = false) =>
    need(calculatorModel(c, SITE, { where: " Here only.", planned }));

const at = (i: Partial<CalcInputs>): CalcInputs => ({
    places: 1,
    people: 1,
    orders: 0,
    bookings: 0,
    ...i,
});
const MONTH = { yearly: false, withTax: false };

describe("calculatorModel", () => {
    it("reads plans, limits, packs and the offer from the catalogue", () => {
        const m = model();
        expect(m.plans.map((p) => p.id)).toEqual(["a", "b", "c"]); // d is hidden
        const b = m.plans[1];
        expect(b.limits.bookings).toBe(70);
        expect(b.limits.orders).toBeNull();
        expect(b.packs.bookings).toEqual({
            price: 1_000,
            offer: 750,
            qty: 10,
            max: 30,
        });
        expect(b.packs.people).toEqual({
            price: 1_100,
            offer: 825,
            qty: 1,
            max: 4,
        });
        expect(b.year).toBe(88_800);
        expect(b.yearRegular).toBe(99_900);
        expect(m.offer).toEqual({
            months: 5,
            packPercent: 25,
            ends: "day 2030-12-31",
            where: " Here only.",
        });
        expect(m.taxPercent).toBe(18);
    });

    it("is null when no plan has a price", () => {
        const c = edit(catalog(), (x) => {
            for (const p of x.plans) p.pricePaise = 0;
        });
        expect(calculatorModel(c, SITE)).toBeNull();
    });
});

describe("quote: the six outcomes", () => {
    it("Free fits while everything is under its limits", () => {
        const q = quote(model(), at({ bookings: 5 }), MONTH);
        expect(q.kind).toBe("free");
        expect(q.fit).toEqual({ name: "Plan A", rest: " fits, for now." });
        expect(q.total).toBe("₹0");
        expect(q.plan).toMatchObject({ id: "a", paid: false });
        expect(q.note).toBe(
            "Past 7 bookings a month, Plan B is next: ₹83.25 + GST for your first 5 months, then ₹111.",
        );
    });

    it("Grow fits, with packs in the launch offer", () => {
        const q = quote(model(), at({ people: 2, bookings: 85 }), MONTH);
        expect(q.kind).toBe("fits");
        expect(q.fit.name).toBe("Plan B");
        // 15 past 70: 2 packs; plan 83.25 + packs 15.00 in the offer.
        expect(q.over.bookings).toBe("15 past Plan B’s 70: 2 packs of 10");
        expect(q.tag).toBe("Launch offer · 25% off");
        expect(q.total).toBe("₹98.25");
        expect(q.was).toBe("₹131");
        expect(q.per).toBe("a month + GST, for your first 5 months");
        expect(q.then).toBe("then ₹131 + GST a month from month 6");
        expect(q.rows).toEqual([
            { label: "Plan B plan", value: "₹83.25", was: "₹111" },
            { label: "2 packs of 10 bookings", value: "₹15", was: "₹20" },
            { label: "2 of Plan B’s 3 team members", value: "₹0" },
        ]);
        expect(q.sum).toEqual({
            label: "Each month now, with 18% GST",
            value: "₹115.94",
        });
        expect(q.steps?.[0]).toEqual({
            label: "Months 1 to 5",
            value: "₹98.25",
            sub: "Plan and packs 25% off",
        });
        // One note, its last day folded in; no stacked "ends" or reassurance.
        expect(q.note).toBe(
            "25% off the plan and every pack for your first 5 months, taken off at checkout. No code. Sign up by day 2030-12-31. Here only.",
        );
        expect(q.ends).toBeNull();
        expect(q.reassure).toBeNull();
        expect(q.aside).toBe(
            "Plan C would be ₹166.50 now, ₹222 from month 6. It starts to cost less than Plan B at 12 packs a month.",
        );
    });

    it("says when Pro costs less than Grow with packs", () => {
        // 115 past 70: 12 packs; B is 111 + 120 = 231 against C's 222.
        const q = quote(model(), at({ bookings: 185 }), MONTH);
        expect(q.kind).toBe("cheaper");
        expect(q.fit).toEqual({
            name: "Plan C",
            rest: " costs less than Plan B here.",
        });
        expect(q.rows[0]).toEqual({
            label: "Plan B + 12 booking packs",
            value: "₹173.25",
            was: "₹231",
        });
        expect(q.rows[1]).toEqual({
            label: "Plan C, everything included",
            value: "₹166.50",
            was: "₹222",
        });
        expect(q.sum).toEqual({
            label: "You save on Plan C",
            value: "₹6.75, then ₹9",
        });
    });

    it("a second place means the plan that holds it", () => {
        const q = quote(model(), at({ places: 2, bookings: 10 }), MONTH);
        expect(q.kind).toBe("reason");
        expect(q.fit).toEqual({
            name: "Plan C",
            rest: " fits: you have 2 places.",
        });
        expect(q.rows.slice(0, 2)).toEqual([
            { label: "Plan B holds", value: "1 place" },
            { label: "Plan C holds", value: "Up to 3 places" },
        ]);
    });

    it("past every plan is Talk to us, with no made-up total", () => {
        const q = quote(model(), at({ places: 4, people: 50 }), MONTH);
        expect(q.kind).toBe("talk");
        expect(q.plan).toBeNull();
        expect(q.fit.rest).toBe("More than Plan C holds.");
        expect(q.total).toBe("Let’s talk");
        expect(q.rows[0].value).toBe("Up to 3 places, Up to 40 people");
    });

    it("GST on: every figure carries it", () => {
        const q = quote(model(), at({ people: 2, bookings: 85 }), {
            yearly: false,
            withTax: true,
        });
        expect(q.total).toBe("₹115.94");
        expect(q.was).toBe("₹154.58");
        expect(q.per).toBe("a month, GST included, for your first 5 months");
        expect(q.then).toBe("then ₹154.58 a month with GST from month 6");
        expect(q.sum?.label).toBe("Now, GST included");
    });
});

describe("quote: yearly, GST included", () => {
    it("says a whole amount a month, with no paise, and the saving rounded down", () => {
        const q = quote(model(), at({ bookings: 85 }), {
            yearly: true,
            withTax: true,
        });
        expect(q.then).toMatch(/^₹[\d,]+ a month, paid once for the year/);
        expect(q.then).not.toMatch(/\.\d\d a month/);
    });
});

describe("quote: yearly, no offer, Global", () => {
    it("pays the year once, packs at the offer price", () => {
        const q = quote(model(), at({ bookings: 85 }), {
            yearly: true,
            withTax: false,
        });
        expect(q.plan?.cycle).toBe("year");
        expect(q.tag).toBe("Yearly offer");
        expect(q.total).toBe("₹888");
        expect(q.was).toBe("₹999");
        expect(q.per).toBe("a year + GST, paid once for the year");
        expect(q.then).toBe(
            "₹74 a month, paid once for the year · Save ₹444 (33%) against monthly",
        );
        expect(q.sum).toEqual({
            label: "Paid today, with 18% GST",
            value: "₹1,047.84",
        });
        expect(q.steps?.[1]).toMatchObject({
            label: "Packs, months 1 to 5",
            value: "₹15",
            was: "₹20",
        });
        expect(q.note).toContain("We don't refund payments");
        expect(q.reassure).toBe("Once a year.");
        // No site path: no words on when packs are paid.
        expect(q.steps?.[1]?.sub).toBe("25% off, then ₹20 from month 6");
    });

    it("names extra team members as such, never as packs", () => {
        const opts = { yearly: true, withTax: false };
        expect(quote(model(), at({ people: 4 }), opts).steps?.[1]?.label).toBe(
            "Extra team members, months 1 to 5",
        );
        expect(
            quote(model(), at({ people: 4, bookings: 85 }), opts).steps?.[1]
                ?.label,
        ).toBe("Packs and extra team members, months 1 to 5");
    });

    it("packs on a yearly plan: paid monthly from today on the token path only", () => {
        const opts = { yearly: true, withTax: false };
        const tokens = need(
            calculatorModel(catalog(), { ...SITE, tokens: true }, {}),
        );
        expect(quote(tokens, at({ bookings: 85 }), opts).steps?.[1]?.sub).toBe(
            "25% off, then ₹20 from month 6. Paid monthly, from today",
        );
        // The old path charges the rest of the year on adding: no monthly words.
        const old = need(
            calculatorModel(catalog(), { ...SITE, tokens: false }, {}),
        );
        expect(quote(old, at({ bookings: 85 }), opts).steps?.[1]?.sub).toBe(
            "25% off, then ₹20 from month 6",
        );
    });

    it("a plan sold monthly only says so on the yearly view", () => {
        const c = edit(catalog(), (x) => {
            x.plans[2].yearlyOff = true;
        });
        const q = quote(model(c), at({ places: 2 }), {
            yearly: true,
            withTax: false,
        });
        expect(q.plan?.cycle).toBe("month");
        expect(q.note).toMatch(/^Plan C is monthly only for now\./);
    });

    it("without an offer, regular prices only", () => {
        const c = edit(catalog(), (x) => {
            delete x.offer;
        });
        const q = quote(model(c), at({ bookings: 85 }), MONTH);
        expect(q.tag).toBeNull();
        expect(q.was).toBeNull();
        expect(q.total).toBe("₹131");
        expect(q.then).toBeNull();
        expect(q.steps).toBeNull();
        expect(q.ends).toBeNull();
        // With no offer note, the reassurance shows.
        expect(q.reassure).toBe("Autopay.");
    });

    it("Global: dollars, no tax line, packs without the offer", () => {
        const c = edit(catalog(), (x) => {
            x.currency = "USD";
            x.tax = "none";
            if (x.offer) x.offer.addonPercentOff = 0;
        });
        const g = need(calculatorModel(c, { ...SITE, tax: null }));
        expect(g.taxPercent).toBeNull();
        const q = quote(g, at({ bookings: 85 }), {
            yearly: false,
            withTax: true,
        });
        expect(q.total).toBe("$103.25");
        expect(q.per).toBe("a month, for your first 5 months");
        expect(q.rows[1]).toEqual({
            label: "2 packs of 10 bookings",
            value: "$20",
        });
        expect(q.sum).toBeNull();
        expect(q.steps?.[0].sub).toBe("Plan 25% off");
    });

    it("Global before paid plans open: a planned price, nothing to pay", () => {
        const q = quote(model(catalog(), true), at({ bookings: 30 }), MONTH);
        expect(q.kind).toBe("planned");
        expect(q.fit.rest).toBe(" would fit, once it opens.");
        expect(q.total).toBe("₹111");
        expect(q.rows[0]).toEqual({
            label: "Plan A today holds",
            value: "7 bookings a month",
        });
        expect(q.sum).toEqual({
            label: "Paid plans on sale",
            value: "Not yet",
        });
    });
});

describe("crossover", () => {
    it("finds where the next plan costs less than packs", () => {
        const x = crossover(model());
        expect(x).toMatchObject({ dim: "bookings", n: 12 });
        expect(x?.low.id).toBe("b");
        expect(x?.high.id).toBe("c");
    });
});

describe("crossoverView", () => {
    it("says the crossing and the visitor's place on it", () => {
        const v = crossoverView(model(), at({ bookings: 85 }));
        expect(v?.title).toBe("When Plan C starts to pay");
        expect(v?.lede).toBe("Past 11 packs, Plan C is the cheaper plan.");
        expect(v?.facts).toEqual([
            "Each pack is ₹10 on Plan B: 10 more bookings.",
            "Each pack is ₹11 on Plan B: one more person.",
            "Plan C includes 700 bookings a month and 33 people.",
            "Plan C is also the plan for more than 1 place or more than 7 people.",
        ]);
        expect(v?.caption).toBe(
            "Before GST, prices from month 6. The launch offer takes 25% off both lines, so the crossing stays at 12.",
        );
        expect(v?.you).toMatchObject({ packs: 2, label: "You: 2 packs, ₹131" });
    });
});
