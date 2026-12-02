import { describe, expect, it } from "vitest";

import { edit, fixture, legacyInput } from "./catalog.fixture";
import {
    autopayStepsOf,
    offerEligible,
    offerFor,
    offerPlanPaise,
    planStepPaise,
    planYearlySold,
    sellablePlans,
} from "./offer";
import type { Catalog } from "./schema";
import { parseCatalog } from "./schema";

// The fixture's sample offer and steps (never the real figures); B takes
// the smallest step, C has no yearly offer here.
const sample = (): Catalog =>
    edit(fixture(), (c) => {
        delete c.plans[1].autopayStepPaise;
        if (c.offer) delete c.offer.plans.c.yearlyPaise;
    });
const legacy = () => parseCatalog(legacyInput());

describe("the launch offer and autopay steps (U3)", () => {
    it("reads the offer, or null on a catalogue without one", () => {
        expect(offerFor(sample())?.id).toBe("sample-launch");
        expect(offerFor(legacy())).toBeNull();
    });

    it("prices a plan's offer by cycle", () => {
        const c = sample();
        expect(offerPlanPaise(c, "b", "month")).toBe(8_325);
        expect(offerPlanPaise(c, "b", "year")).toBe(88_800);
        // C has no yearly offer entry; A has no entry; zz is unknown.
        expect(offerPlanPaise(c, "c", "year")).toBeNull();
        expect(offerPlanPaise(c, "a", "month")).toBeNull();
        expect(offerPlanPaise(c, "zz", "month")).toBeNull();
        expect(offerPlanPaise(legacy(), "b", "month")).toBeNull();
    });

    it("is eligible on and before the last day, not after", () => {
        const offer = { lastSignupDay: "2030-12-31" };
        expect(offerEligible(offer, "2030-12-31")).toBe(true);
        expect(offerEligible(offer, "2030-01-01")).toBe(true);
        expect(offerEligible(offer, "2031-01-01")).toBe(false);
    });

    it("gives a plan its step, else the smallest, else none", () => {
        const c = sample();
        expect(autopayStepsOf(c)).toEqual([20_000, 40_000, 60_000]);
        expect(planStepPaise(c, "c")).toBe(40_000);
        expect(planStepPaise(c, "b")).toBe(20_000);
        expect(planStepPaise(c, "zz")).toBeNull();
        expect(planStepPaise(legacy(), "b")).toBeNull();
        const usd = edit(c, (x) => {
            x.currency = "USD";
        });
        expect(autopayStepsOf(usd)).toEqual([]);
        expect(planStepPaise(usd, "c")).toBeNull();
    });

    it("sells neither hidden nor retired plans, and no year on a no-yearly plan", () => {
        const c = edit(sample(), (x) => {
            x.plans[1].hidden = true;
            x.plans[2].yearlyOff = true;
        });
        // D is the fixture's hidden plan.
        expect(sellablePlans(c).map((p) => p.id)).toEqual(["a", "c"]);
        expect(sellablePlans(fixture()).map((p) => p.id)).toEqual([
            "a",
            "b",
            "c",
        ]);
        const retired = edit(c, (x) => {
            x.plans[2].retired = true;
        });
        expect(sellablePlans(retired).map((p) => p.id)).toEqual(["a"]);
        expect(planYearlySold(c, "c")).toBe(false);
        expect(planYearlySold(c, "b")).toBe(true);
        expect(planYearlySold(c, "zz")).toBe(false);
        expect(planYearlySold(retired, "c")).toBe(false);
        expect(
            planYearlySold(
                edit(c, (x) => (x.yearly.on = false)),
                "b",
            ),
        ).toBe(false);
        // No yearly: the offer's yearly price isn't read either.
        expect(offerPlanPaise(c, "c", "year")).toBeNull();
    });
});
