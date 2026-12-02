import type { Catalog, CatalogInput } from "@saroh/pricing-catalog";
import { parseCatalog } from "@saroh/pricing-catalog";

/**
 * The billing map's sample catalogues (U3, U4): made-up figures, never a
 * real plan's. India: `b` 11,100 and `c` 22,200 paise, pack 3,300, yearly
 * "pay 9", offer `b` 8,325 / 88,800 yearly, `c` 16,650 / 177,600 yearly,
 * add-ons 25% for 5 months, steps 20,000 / 40,000 / 60,000. Global: `b`
 * 1,100 and `c` 2,200 cents, offer `c` 1,650, pack 330, no steps.
 */
function sampleInput(): CatalogInput {
    return {
        plans: [
            { id: "a", name: "Plan A", pricePaise: 0 },
            {
                id: "b",
                name: "Plan B",
                pricePaise: 11_100,
                autopayStepPaise: 20_000,
            },
            {
                id: "c",
                name: "Plan C",
                pricePaise: 22_200,
                autopayStepPaise: 40_000,
            },
        ],
        groups: [{ id: "g1", name: "Group one" }],
        modules: [
            {
                id: "products",
                name: "Things",
                group: "g1",
                cells: {
                    a: { inc: true, text: "11", card: "11", limit: 11 },
                    b: { inc: true, text: "111", card: "111", limit: 111 },
                    c: { inc: true, text: "222", card: "222", limit: 222 },
                },
            },
            {
                id: "members",
                name: "People",
                group: "g1",
                cells: {
                    a: { inc: true, text: "1", card: "1", limit: 1 },
                    b: { inc: true, text: "3", card: "3", limit: 3 },
                    c: { inc: true, text: "33", card: "33", limit: 33 },
                },
            },
        ],
        yearly: { on: true, paid: 9 },
        gst: { show: "excl" },
        autopay: { charges: 12, stepsPaise: [20_000, 40_000, 60_000] },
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
                id: "more-things",
                kind: "products",
                name: "More things",
                pricePaise: 3_300,
                mode: "pack",
                qty: 11,
            },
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
        ],
    };
}

export function sampleIndiaCatalog(edit?: (c: CatalogInput) => void): Catalog {
    const input = sampleInput();
    edit?.(input);
    return parseCatalog(input);
}

export function sampleGlobalCatalog(edit?: (c: CatalogInput) => void): Catalog {
    const input: CatalogInput = {
        ...sampleInput(),
        currency: "USD",
        tax: "none",
        autopay: { charges: 12 },
        plans: [
            { id: "a", name: "Plan A", pricePaise: 0 },
            { id: "b", name: "Plan B", pricePaise: 1_100 },
            { id: "c", name: "Plan C", pricePaise: 2_200 },
        ],
        offer: {
            id: "sample-launch-global",
            plans: {
                b: { monthlyPaise: 1_100 },
                c: { monthlyPaise: 1_650 },
            },
            addonPercentOff: 0,
            months: 5,
            lastSignupDay: "2030-12-31",
        },
        addons: [
            {
                id: "more-things",
                kind: "products",
                name: "More things",
                pricePaise: 330,
                mode: "pack",
                qty: 11,
            },
        ],
    };
    edit?.(input);
    return parseCatalog(input);
}
