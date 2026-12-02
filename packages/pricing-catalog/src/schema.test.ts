import { describe, expect, it } from "vitest";

import { resolveAccess, resolveAllAccess } from "./access";
import { cardLines } from "./card-lines";
import { edit, fixture, fixtureInput, legacyInput } from "./catalog.fixture";
import { entitlementsFor } from "./plan-rows";
import {
    addonMaxQuantity,
    addonOfferedOn,
    addonPlanNames,
    AUTOPAY_CHARGES_DEFAULT,
    AUTOPAY_CHARGES_MAX,
    autopayCharges,
    catalogMoney,
    catalogSchema,
    cellOf,
    freeOnlyCatalog,
    freeStylesOf,
    MAX_ADDON_QUANTITY,
    parseCatalog,
    trialFirstPaise,
    validateCatalog,
} from "./schema";
import { GLOBAL_SEED_CATALOG, SEED_CATALOG } from "./seed";

const errorsOf = (input: unknown) => {
    const r = validateCatalog(input);
    return r.ok ? [] : r.errors;
};

describe("a catalogue's currency and tax (stage 9)", () => {
    it("reads one saved before stage 9 as rupees and GST", () => {
        const c = fixture();
        expect([c.currency, c.tax]).toEqual(["INR", "gst"]);
        expect(catalogMoney({})).toEqual({ currency: "INR", tax: "gst" });
    });

    it("takes dollars with no tax", () => {
        const r = validateCatalog({
            ...legacyInput(),
            currency: "USD",
            tax: "none",
        });
        expect(r.ok).toBe(true);
    });

    it("refuses GST on a catalogue that isn't in rupees", () => {
        expect(
            errorsOf({ ...fixtureInput(), currency: "USD", tax: "gst" }),
        ).toContain("tax: GST applies only to a catalogue in rupees");
    });

    it("makes a free-only copy in dollars with no tax", () => {
        const c = freeOnlyCatalog(SEED_CATALOG, {
            currency: "USD",
            tax: "none",
        });
        expect(c.plans.map((p) => p.id)).toEqual(["free"]);
        expect(c.plans[0].pricePaise).toBe(0);
        expect(c.addons).toEqual([]);
        expect([c.currency, c.tax, c.yearly.on]).toEqual([
            "USD",
            "none",
            false,
        ]);
        for (const m of c.modules) {
            expect(Object.keys(m.cells).every((id) => id === "free")).toBe(
                true,
            );
        }
        // Free's rows and limits are India's.
        expect(entitlementsFor(c, "free")).toEqual(
            entitlementsFor(SEED_CATALOG, "free"),
        );
    });

    it("seeds Global with India's structure and no price", () => {
        expect(GLOBAL_SEED_CATALOG.currency).toBe("USD");
        expect(GLOBAL_SEED_CATALOG.tax).toBe("none");
        expect(GLOBAL_SEED_CATALOG.plans.map((p) => p.id)).toEqual(
            SEED_CATALOG.plans.map((p) => p.id),
        );
        expect(GLOBAL_SEED_CATALOG.modules).toEqual(SEED_CATALOG.modules);
        expect(
            [
                ...GLOBAL_SEED_CATALOG.plans.map((p) => p.pricePaise),
                ...GLOBAL_SEED_CATALOG.addons.map((a) => a.pricePaise),
            ].every((n) => n === 0),
        ).toBe(true);
        expect(GLOBAL_SEED_CATALOG.yearly.on).toBe(false);
    });
});

describe("the catalogue schema", () => {
    it("accepts a whole catalogue and fills the defaults", () => {
        const c = fixture();
        expect(c.plans.map((p) => p.id)).toEqual(["a", "b", "c", "d"]);
        expect(c.plans[0].retired).toBe(false);
        expect(c.modules[0].pricing).toBe("show");
    });

    it("takes a fraction of a GB on storage only (owner, 20 Nov 2026)", () => {
        const withStorage = fixtureInput();
        withStorage.modules.push({
            id: "storage",
            name: "Photos and videos",
            group: "g1",
            cells: {
                a: { inc: true, text: "Half", limit: 2.5 },
            },
        });
        expect(errorsOf(withStorage)).toEqual([]);
        const things = fixtureInput();
        const cell = things.modules[1].cells.a;
        if (cell.inc) cell.limit = 2.5;
        expect(errorsOf(things)).toContain(
            "modules.1.cells.a.limit: Things's limit must be a whole number",
        );
    });

    it("reads a storage cell without soft as soft; only soft: false is hard (N4)", () => {
        const input = fixtureInput();
        input.modules.push({
            id: "storage",
            name: "Photos and videos",
            group: "g1",
            cells: {
                a: { inc: true, text: "3 GB", limit: 3 },
                b: { inc: true, text: "7 GB", limit: 7, soft: false },
            },
        });
        const storage = parseCatalog(input).modules.find(
            (m) => m.id === "storage",
        );
        expect(storage?.cells.a).toMatchObject({ soft: true });
        expect(storage?.cells.b).toMatchObject({ soft: false });
        // Another row without soft stays hard.
        expect(parseCatalog(input).modules[1].cells.a).toMatchObject({
            soft: false,
        });
    });

    it("reads a missing cell as excluded and locked", () => {
        const c = edit(fixture(), (x) => {
            delete x.modules[0].cells.c;
        });
        expect(cellOf(c.modules[0], "c")).toEqual({
            inc: false,
            off: "locked",
        });
    });

    // A version published while "View-only people" was sold (DEC-105)
    // still carries its row; DEC-155 retired it.
    describe("a snapshot with the retired reviewers row", () => {
        const old = () => {
            const input = fixtureInput();
            input.modules.push({
                id: "reviewers",
                name: "View-only people",
                group: "g2",
                what: "People who only look.",
                cells: {
                    a: { inc: true, text: "1", card: "", limit: 1 },
                    b: { inc: true, text: "2", card: "2 lookers", limit: 2 },
                    c: { inc: true, text: "22", card: "", limit: 22 },
                },
            });
            return input;
        };

        it("still reads, without the row", () => {
            const r = validateCatalog(old());
            expect(r.ok).toBe(true);
            const c = catalogSchema.parse(old());
            expect(c.modules.map((m) => m.id)).not.toContain("reviewers");
            expect(c.modules.map((m) => m.id)).toEqual(
                fixture().modules.map((m) => m.id),
            );
        });

        it("caps and shows nothing for it, on any plan", () => {
            const c = catalogSchema.parse(old());
            const access = { catalog: c, planId: "a", now: new Date(0) };
            expect(
                resolveAllAccess(access).map((m) => m.moduleId),
            ).not.toContain("reviewers");
            // Asked for by name it is a row the catalogue doesn't know: on,
            // with no cap.
            expect(resolveAccess(access, "reviewers")).toMatchObject({
                state: "on",
                limit: null,
            });
            expect(entitlementsFor(c, "a")).not.toHaveProperty("reviewers");
            expect(cardLines(c, "b").lines.map((l) => l.t)).not.toContain(
                "2 lookers",
            );
            // The team's own cap is untouched.
            expect(resolveAccess(access, "members").limit).toBe(1);
        });

        it("drops an add-on that only switched it on, and keeps the rest", () => {
            const input = old();
            input.addons?.push({
                id: "lookers-alone",
                kind: "module",
                module: "reviewers",
                name: "Lookers",
                pricePaise: 1_100,
                mode: "pack",
                qty: 1,
            });
            const r = validateCatalog(input);
            expect(r.ok).toBe(true);
            const c = catalogSchema.parse(input);
            expect(c.addons.map((a) => a.id)).toEqual(
                fixture().addons.map((a) => a.id),
            );
        });
    });

    // A version published while DEC-086's allowance was in the sample
    // catalogue still carries its "saroh-emails" row and its monthly limit;
    // #1134 removed the code, and stored catalogues (local, dev and
    // production) must still read.
    describe("a stored snapshot with the removed saroh-emails row", () => {
        const stored = () => {
            const input = fixtureInput();
            input.modules.push({
                id: "saroh-emails",
                name: "Booking emails Saroh sends",
                group: "g2",
                what: "Booking emails Saroh sends your customers.",
                cells: {
                    a: { inc: true, text: "7 a month", card: "", limit: 7 },
                    b: { inc: true, text: "77 a month", card: "", limit: 77 },
                    c: {
                        inc: true,
                        text: "777",
                        card: "777 emails",
                        limit: 777,
                    },
                },
            });
            // As stored: JSON, read back.
            return JSON.parse(JSON.stringify(input)) as unknown;
        };

        it("still parses, without the row", () => {
            expect(validateCatalog(stored()).ok).toBe(true);
            const c = parseCatalog(stored());
            expect(c.modules.map((m) => m.id)).toEqual(
                fixture().modules.map((m) => m.id),
            );
        });

        it("caps, counts and shows nothing for it", () => {
            const c = catalogSchema.parse(stored());
            const access = { catalog: c, planId: "a", now: new Date(0) };
            expect(
                resolveAllAccess(access).map((m) => m.moduleId),
            ).not.toContain("saroh-emails");
            expect(resolveAccess(access, "saroh-emails")).toMatchObject({
                state: "on",
                limit: null,
            });
            expect(entitlementsFor(c, "c")).not.toHaveProperty("saroh-emails");
            expect(cardLines(c, "c").lines.map((l) => l.t)).not.toContain(
                "777 emails",
            );
        });
    });

    it("rejects two highlighted plans", () => {
        const input = fixtureInput();
        input.plans[2].featured = true;
        expect(errorsOf(input)).toContain(
            "plans: Only one plan can be highlighted",
        );
    });

    it("rejects a trial on a free plan", () => {
        const input = fixtureInput();
        input.plans[0].trial = { on: true, days: 7 };
        expect(errorsOf(input).join()).toMatch(
            /is free, so it can't have a free trial/,
        );
    });

    it("keeps a trial within 1 to 60 days", () => {
        const input = fixtureInput();
        input.plans[1].trial = { on: true, days: 61 };
        expect(errorsOf(input).length).toBeGreaterThan(0);
        input.plans[1].trial = { on: true, days: 60 };
        expect(errorsOf(input)).toEqual([]);
    });

    it("keeps a paid first month within the plan's monthly price", () => {
        const input = fixtureInput();
        const price = input.plans[1].pricePaise;
        input.plans[1].trial = { on: true, days: 30, firstPaise: price + 1 };
        expect(errorsOf(input).join()).toMatch(
            /first month can't cost more than a month/,
        );
        input.plans[1].trial = { on: true, days: 30, firstPaise: 7 };
        expect(errorsOf(input)).toEqual([]);
    });

    it("keeps a yearly offer above nothing and below the regular year (DEC-239)", () => {
        const input = fixtureInput();
        // Plan B: 111 a month, the fixture's year pays for 9 months.
        const regular = input.plans[1].pricePaise * input.yearly.paid;
        input.plans[1].yearlyOfferPaise = regular;
        expect(errorsOf(input).join()).toMatch(
            /yearly offer must cost less than its regular yearly price/,
        );
        input.plans[1].yearlyOfferPaise = 0;
        expect(errorsOf(input).length).toBeGreaterThan(0);
        // Free has no regular year to go under.
        input.plans[1].yearlyOfferPaise = regular - 1;
        input.plans[0].yearlyOfferPaise = 1;
        expect(errorsOf(input).join()).toMatch(/Plan A's yearly offer/);
        delete input.plans[0].yearlyOfferPaise;
        expect(errorsOf(input)).toEqual([]);
        // A snapshot from before it reads unchanged, with no offer.
        expect(fixture().plans[1].yearlyOfferPaise).toBeUndefined();
    });

    it("reads a plan's first-month charge only while its offer is on", () => {
        expect(
            trialFirstPaise({ trial: { on: true, days: 30, firstPaise: 7 } }),
        ).toBe(7);
        expect(
            trialFirstPaise({ trial: { on: false, days: 30, firstPaise: 7 } }),
        ).toBe(0);
        expect(trialFirstPaise({ trial: { on: true, days: 30 } })).toBe(0);
        expect(trialFirstPaise({})).toBe(0);
    });

    it("rejects yearly billing that pays for no months, or more than 12", () => {
        const input = fixtureInput();
        input.yearly = { on: true, paid: 0 };
        expect(errorsOf(input).length).toBeGreaterThan(0);
        input.yearly = { on: true, paid: 13 };
        expect(errorsOf(input).length).toBeGreaterThan(0);
    });

    describe("how many monthly charges one autopay covers (DEC-161)", () => {
        it("is 12 for a version published before the setting", () => {
            const input = legacyInput() as Record<string, unknown>;
            delete input.autopay;
            const c = parseCatalog(input);
            expect(c.autopay).toEqual({ charges: 12 });
            expect(AUTOPAY_CHARGES_DEFAULT).toBe(12);
            expect(autopayCharges(c)).toBe(12);
        });

        it("takes another count the provider accepts", () => {
            const input = legacyInput();
            input.autopay = { charges: 60 };
            expect(autopayCharges(parseCatalog(input))).toBe(60);
            input.autopay = { charges: AUTOPAY_CHARGES_MAX };
            expect(errorsOf(input)).toEqual([]);
        });

        it("refuses one charge, a part charge, or more than Razorpay takes", () => {
            for (const charges of [0, 1, 12.5, AUTOPAY_CHARGES_MAX + 1]) {
                const input = fixtureInput();
                input.autopay = { charges };
                expect(errorsOf(input).length).toBeGreaterThan(0);
            }
        });

        it("reads a draft or snapshot without it as 12", () => {
            expect(autopayCharges({})).toBe(12);
            expect(autopayCharges(null)).toBe(12);
        });
    });

    describe("the launch offer, autopay steps, hidden and no yearly (U3)", () => {
        // The sample offer and steps (never the real figures).
        const sample = () => {
            const input = fixtureInput();
            input.offer = {
                id: "sample-launch",
                plans: {
                    b: { monthlyPaise: 8_325, yearlyPaise: 88_800 },
                    c: { monthlyPaise: 16_650, yearlyPaise: 177_600 },
                },
                addonPercentOff: 25,
                months: 5,
                lastSignupDay: "2030-12-31",
            };
            input.autopay = {
                charges: 12,
                stepsPaise: [20_000, 40_000, 60_000],
            };
            input.plans[1].autopayStepPaise = 20_000;
            input.plans[2].autopayStepPaise = 40_000;
            return input;
        };
        const offerOf = (input: ReturnType<typeof sample>) => {
            if (!input.offer) throw new Error("no offer");
            return input.offer;
        };
        const offerB = (input: ReturnType<typeof sample>) =>
            offerOf(input).plans.b;

        it("accepts the sample and reads hidden and no yearly as false", () => {
            const c = parseCatalog(sample());
            expect(c.offer?.id).toBe("sample-launch");
            expect(c.plans[1]).toMatchObject({
                hidden: false,
                yearlyOff: false,
            });
        });

        it("refuses an offer above the regular price and accepts one equal to it", () => {
            const input = sample();
            offerB(input).monthlyPaise = 11_101;
            expect(errorsOf(input)).toContain(
                "offer.plans.b.monthlyPaise: Plan B's offer must not cost more than its regular price",
            );
            offerB(input).monthlyPaise = 11_100;
            expect(errorsOf(input)).toEqual([]);
        });

        it("refuses a yearly offer above price × yearly.paid", () => {
            const input = sample();
            offerB(input).yearlyPaise = 11_100 * 9 + 1;
            expect(errorsOf(input)).toContain(
                "offer.plans.b.yearlyPaise: Plan B's offer must not cost more than its regular price",
            );
            offerB(input).yearlyPaise = 11_100 * 9;
            expect(errorsOf(input)).toEqual([]);
        });

        it("refuses a yearly offer on a plan with no yearly", () => {
            const input = sample();
            input.plans[1].yearlyOff = true;
            expect(errorsOf(input)).toContain(
                "offer.plans.b.yearlyPaise: Plan B has no yearly price, so it can't have a yearly offer",
            );
            delete offerB(input).yearlyPaise;
            expect(errorsOf(input)).toEqual([]);
            input.plans[1].yearlyOfferPaise = 50_000;
            expect(errorsOf(input)).toContain(
                "plans.1.yearlyOfferPaise: Plan B has no yearly price, so it can't have a yearly offer",
            );
            // yearly.on false: no yearly offer price anywhere.
            const off = sample();
            off.yearly = { on: false, paid: 9 };
            expect(errorsOf(off).join()).toMatch(/Plan B has no yearly price/);
        });

        it("refuses steps that don't go up, more than 5, or on a USD catalogue", () => {
            const input = sample();
            input.autopay = {
                charges: 12,
                stepsPaise: [20_000, 20_000, 60_000],
            };
            input.plans[2].autopayStepPaise = 20_000;
            expect(errorsOf(input)).toContain(
                "autopay.stepsPaise: Autopay steps must go up",
            );
            input.autopay = { charges: 12, stepsPaise: [1, 2, 3, 4, 5, 6] };
            expect(errorsOf(input).length).toBeGreaterThan(0);
            const usd = sample();
            usd.currency = "USD";
            usd.tax = "none";
            expect(errorsOf(usd)).toContain(
                "autopay.stepsPaise: Autopay steps are for rupee plans only",
            );
            expect(errorsOf(usd)).toContain(
                "plans.1.autopayStepPaise: Autopay steps are for rupee plans only",
            );
        });

        it("refuses a plan step that isn't on the ladder", () => {
            const input = sample();
            input.plans[1].autopayStepPaise = 30_000;
            expect(errorsOf(input)).toContain(
                "plans.1.autopayStepPaise: Plan B's autopay step must be one of the steps",
            );
        });

        it("refuses an offer naming an unknown, retired or free plan", () => {
            const input = sample();
            offerOf(input).plans.zz = { monthlyPaise: 100 };
            expect(errorsOf(input).join()).toMatch(/doesn't exist: zz/);
            delete offerOf(input).plans.zz;
            input.plans[2].retired = true;
            expect(errorsOf(input).join()).toMatch(/Plan C is retired/);
            input.plans[2].retired = false;
            offerOf(input).plans.a = { monthlyPaise: 100 };
            expect(errorsOf(input).join()).toMatch(/Plan A is free/);
        });

        it("refuses a last signup day that isn't a real day, and a bad id", () => {
            const input = sample();
            offerOf(input).lastSignupDay = "2030-02-30";
            expect(errorsOf(input).join()).toMatch(/offer.lastSignupDay/);
            offerOf(input).lastSignupDay = "2032-02-29";
            expect(errorsOf(input)).toEqual([]);
            offerOf(input).id = "-launch";
            expect(errorsOf(input).join()).toMatch(/offer.id/);
        });

        it("parses a catalogue with none of the new fields as before", () => {
            const c = parseCatalog(legacyInput());
            expect(c.offer).toBeUndefined();
            expect(c.autopay).toEqual({ charges: 12 });
            expect(c.plans.every((p) => !p.hidden && !p.yearlyOff)).toBe(true);
            expect(c.plans.every((p) => p.autopayStepPaise === undefined)).toBe(
                true,
            );
        });
    });

    describe("per-message prices (DEC-191)", () => {
        it("reads a version published before them as none priced", () => {
            expect(parseCatalog(fixtureInput()).messagePrices).toBeUndefined();
        });

        it("keeps a channel's paise and refuses a negative or fractional one", () => {
            const input = fixtureInput() as Record<string, unknown>;
            input.messagePrices = { whatsapp: 7 };
            expect(parseCatalog(input).messagePrices).toEqual({ whatsapp: 7 });
            input.messagePrices = { whatsapp: -1, sms: 1.5 };
            expect(errorsOf(input)).toHaveLength(2);
        });
    });

    describe("messaging money packs (DEC-191)", () => {
        it("reads a version published before them as none sold", () => {
            expect(parseCatalog(fixtureInput()).messagePacks).toBeUndefined();
        });

        it("keeps a pack and refuses an empty, fractional or repeated one", () => {
            const input = fixtureInput() as Record<string, unknown>;
            input.messagePacks = [{ id: "small", amountPaise: 123 }];
            expect(parseCatalog(input).messagePacks).toEqual([
                { id: "small", amountPaise: 123 },
            ]);
            input.messagePacks = [
                { id: "a", amountPaise: 0 },
                { id: "b", amountPaise: 1.5 },
            ];
            expect(errorsOf(input)).toHaveLength(2);
            input.messagePacks = [
                { id: "a", amountPaise: 1 },
                { id: "a", amountPaise: 2 },
            ];
            expect(errorsOf(input)).toHaveLength(1);
        });
    });

    describe("which looks, typefaces and colourways are free (DEC-177)", () => {
        it("reads a version published before it as none free", () => {
            const c = parseCatalog(fixtureInput());
            expect(c.freeStyles).toBeUndefined();
            expect(freeStylesOf(c)).toEqual({
                looks: [],
                fontPairs: [],
                colourways: [],
            });
            expect(freeStylesOf(null)).toEqual(freeStylesOf({}));
        });

        it("frees no look beyond Classic in the sample catalogue (owner, 21 Oct)", () => {
            // Classic is always free by rule and needs no entry; Quiet,
            // Folio and Live come with the `themes` row.
            expect(freeStylesOf(SEED_CATALOG).looks).toEqual([]);
        });

        it("keeps the lists, filling a missing one as empty", () => {
            const input = fixtureInput() as Record<string, unknown>;
            input.freeStyles = { looks: ["quiet", "folio"] };
            const c = parseCatalog(input);
            expect(freeStylesOf(c)).toEqual({
                looks: ["quiet", "folio"],
                fontPairs: [],
                colourways: [],
            });
        });

        it("names a colourway with its template, and nothing twice", () => {
            const input = fixtureInput() as Record<string, unknown>;
            input.freeStyles = { colourways: ["kesar"] };
            expect(errorsOf(input)).toEqual([
                "freeStyles.colourways.0: Name a colourway as template:colourway",
            ]);
            input.freeStyles = {
                looks: ["Quiet"],
                fontPairs: ["archivo", "archivo"],
                colourways: ["salon:kesar"],
            };
            expect(errorsOf(input)).toEqual([
                "freeStyles.looks.0: Use lower-case letters, digits and dashes",
                'freeStyles.fontPairs: "archivo" is listed as free twice',
            ]);
        });
    });

    it("rejects a limit that isn't a positive whole number", () => {
        for (const limit of [0, -1, 1.5]) {
            const input = fixtureInput();
            input.modules[1].cells.a = { inc: true, text: "x", limit };
            expect(errorsOf(input).length).toBeGreaterThan(0);
        }
    });

    it("rejects a price that isn't whole paise", () => {
        const input = fixtureInput();
        input.plans[1].pricePaise = 111.5;
        expect(errorsOf(input).length).toBeGreaterThan(0);
    });

    it("rejects duplicate ids, unknown groups and cells for unknown plans", () => {
        const input = fixtureInput();
        input.plans[2].id = "b";
        input.plans[2].featured = false;
        input.modules[0].group = "nowhere";
        expect(errorsOf(input).join("\n")).toMatch(
            /Two plans share the id "b"/,
        );
        expect(errorsOf(input).join("\n")).toMatch(/group that doesn't exist/);

        const other = fixtureInput();
        other.modules[0].cells.zz = { inc: true, text: "x" };
        expect(errorsOf(other).join()).toMatch(/unknown plan: zz/);
    });

    it("rejects ids that can't be a billing key", () => {
        const input = fixtureInput();
        input.plans[0].id = "Plan A";
        expect(errorsOf(input).length).toBeGreaterThan(0);
    });

    it("checks add-on kinds and modes from the design", () => {
        const withAddons = (
            edit: (addons: Record<string, unknown>[]) => void,
        ) => {
            const input = fixtureInput();
            const addons = (input.addons ?? []) as Record<string, unknown>[];
            edit(addons);
            return { ...input, addons };
        };
        const noModule = withAddons((a) => {
            a[2] = { ...a[2], module: undefined };
        });
        expect(errorsOf(noModule).join()).toMatch(/must name a module/);

        const stray = withAddons((a) => {
            a[0] = { ...a[0], module: "site" };
        });
        expect(errorsOf(stray).join()).toMatch(/names no module/);

        const badKind = withAddons((a) => {
            a[0] = { ...a[0], kind: "cookies" };
        });
        expect(errorsOf(badKind).length).toBeGreaterThan(0);

        const badMode = withAddons((a) => {
            a[0] = { ...a[0], mode: "bulk" };
        });
        expect(errorsOf(badMode).length).toBeGreaterThan(0);
    });

    it("offers an add-on on every plan unless it names some (DEC-157)", () => {
        const c = fixture();
        const [things, person, , personC] = c.addons;
        expect(c.plans.every((p) => addonOfferedOn(things, p.id))).toBe(true);
        expect(addonOfferedOn({ plans: [] }, "a")).toBe(true);
        expect(c.plans.filter((p) => addonOfferedOn(person, p.id))).toEqual([
            c.plans[1],
        ]);
        expect(addonPlanNames(c, things)).toBe("");
        expect(addonPlanNames(c, personC)).toBe("Plan C");
        expect(addonPlanNames(c, { plans: ["c", "a", "b"] })).toBe(
            "Plan A, Plan B and Plan C",
        );
        expect(addonMaxQuantity(things)).toBe(MAX_ADDON_QUANTITY);
        expect(addonMaxQuantity(person)).toBe(4);
    });

    it("rejects an add-on's unknown plan and a maximum out of range", () => {
        const withAddon = (patch: Record<string, unknown>) => {
            const input = fixtureInput();
            const addons = (input.addons ?? []) as Record<string, unknown>[];
            addons[1] = { ...addons[1], ...patch };
            return { ...input, addons };
        };
        expect(errorsOf(withAddon({ plans: ["b", "zz"] })).join()).toMatch(
            /One more person is offered on an unknown plan: zz/,
        );
        for (const max of [0, -1, MAX_ADDON_QUANTITY + 1]) {
            expect(errorsOf(withAddon({ max })).join()).toMatch(
                /One more person's maximum must be from 1 to 99/,
            );
        }
        expect(errorsOf(withAddon({ max: 1.5 })).length).toBeGreaterThan(0);
        expect(errorsOf(withAddon({ max: 1 }))).toEqual([]);
        expect(errorsOf(withAddon({ max: MAX_ADDON_QUANTITY }))).toEqual([]);
    });

    it("rejects two add-ons for the same thing on one plan", () => {
        const withAddon = (i: number, patch: Record<string, unknown>) => {
            const input = fixtureInput();
            const addons = (input.addons ?? []) as Record<string, unknown>[];
            addons[i] = { ...addons[i], ...patch };
            return { ...input, addons };
        };
        // Both name Plan C.
        expect(errorsOf(withAddon(1, { plans: ["b", "c"] })).join()).toMatch(
            /One more person and One more person on C are both offered on Plan C; a plan takes one of them/,
        );
        // One names no plan, so it is on every plan the other names.
        expect(errorsOf(withAddon(3, { plans: undefined })).join()).toMatch(
            /both offered on Plan B/,
        );
        expect(errorsOf(withAddon(3, { plans: [] })).join()).toMatch(
            /both offered on Plan B/,
        );
        // Module add-ons clash only over the same module.
        const twoModules = fixtureInput();
        twoModules.addons?.push({
            id: "roles-alone",
            kind: "module",
            module: "roles",
            name: "Roles",
            pricePaise: 4_400,
            mode: "pack",
            qty: 1,
        });
        expect(errorsOf(twoModules)).toEqual([]);
        twoModules.addons?.push({
            id: "roles-again",
            kind: "module",
            module: "roles",
            name: "Roles again",
            pricePaise: 5_500,
            mode: "pack",
            qty: 1,
            plans: ["a"],
        });
        expect(errorsOf(twoModules).join()).toMatch(
            /Roles and Roles again are both offered on Plan A/,
        );
    });

    it("still reads a snapshot written before add-ons named plans", () => {
        const input = fixtureInput();
        input.addons = input.addons?.slice(0, 1);
        const c = parseCatalog(JSON.parse(JSON.stringify(input)));
        expect(c.addons[0]).not.toHaveProperty("plans");
        expect(c.addons[0]).not.toHaveProperty("max");
    });

    it("round-trips through JSON, as a version row stores it", () => {
        const c = fixture();
        expect(catalogSchema.parse(JSON.parse(JSON.stringify(c)))).toEqual(c);
    });
});
