/**
 * The token checkout's pure rules (billing map U7): every row of
 * `chooseCheckoutCollection`, in order, and every row of `changeKind`.
 * Sample catalogue figures only.
 */
import { sampleIndiaCatalog } from "../../../../test/fixtures/bill-catalog";
import { INTRA_29, sampleBill } from "../../../../test/fixtures/token-bills";
import type { PeriodBill } from "../period-bill";
import {
    changeKind,
    CheckoutRefused,
    chooseCheckoutCollection,
    chooseOneTimeCollection,
    HandToOneTime,
} from "./token-checkout-rules";

const STEPS = [20_000, 40_000, 60_000];
const OFFER = { offerId: "sample-launch", endsOn: "2030-08-01" };
const PACK = "more-things";

/** FIRST `b` in the offer: 9,824, step 20,000. */
const firstB = () =>
    sampleBill({
        kind: "FIRST",
        offer: OFFER,
        cycleStart: "2030-06-16",
    });

/** A bill whose autopay block says `autopay` (the rest as `firstB`). */
const withAutopay = (autopay: PeriodBill["autopay"]): PeriodBill => ({
    ...firstB(),
    autopay,
});

const choose = (
    over: Partial<Parameters<typeof chooseCheckoutCollection>[0]> = {},
) =>
    chooseCheckoutCollection({
        bill: firstB(),
        kind: "FIRST",
        autopay: "UPI",
        current: null,
        hasPhone: false,
        steps: STEPS,
        ...over,
    });

const active = (maxAmountPaise: number) => ({
    status: "ACTIVE",
    maxAmountPaise,
});

describe("chooseCheckoutCollection (billing map U7)", () => {
    it("1: above the top step is paid once, told before paying (R37)", () => {
        const bill = withAutopay({
            eligible: false,
            limitStepPaise: null,
            reason: "ABOVE_TOP_STEP",
        });
        expect(choose({ bill, autopay: "CARD" })).toEqual({
            collectBy: "ONE_TIME",
            reason: "ABOVE_TOP_STEP",
            method: null,
            stepPaise: null,
        });
    });

    it("1b: a yearly or non-rupee bill is U16's", () => {
        for (const reason of ["YEARLY", "NOT_INR"] as const) {
            const bill = withAutopay({
                eligible: false,
                limitStepPaise: null,
                reason,
            });
            expect(() => choose({ bill })).toThrow(HandToOneTime);
        }
    });

    it("2: autopay off is one payment: CHOSEN_OFF on a first plan (rule k), AUTOPAY_OFF on a change", () => {
        expect(choose({ autopay: "OFF" })).toMatchObject({
            collectBy: "ONE_TIME",
            reason: "CHOSEN_OFF",
        });
        expect(
            choose({ kind: "CHANGE", autopay: "OFF", current: active(20_000) }),
        ).toMatchObject({ collectBy: "ONE_TIME", reason: "AUTOPAY_OFF" });
    });

    it("3: a change with no autopay running stays off (R15)", () => {
        expect(choose({ kind: "CHANGE" })).toMatchObject({
            collectBy: "ONE_TIME",
            reason: "AUTOPAY_OFF",
        });
        expect(
            choose({
                kind: "CHANGE",
                current: { status: "PAUSED", maxAmountPaise: 20_000 },
            }),
        ).toMatchObject({ collectBy: "ONE_TIME", reason: "AUTOPAY_OFF" });
    });

    it("4: a change within the current step is paid once and the token keeps renewing (t24)", () => {
        expect(
            choose({ kind: "CHANGE", current: active(20_000) }),
        ).toMatchObject({
            collectBy: "ONE_TIME",
            reason: "WITHIN_STEP",
            stepPaise: 20_000,
        });
    });

    it("5: card autopay needs the profile's phone, refused before anything is made", () => {
        expect(() => choose({ autopay: "CARD" })).toThrow(CheckoutRefused);
        expect(choose({ autopay: "CARD", hasPhone: true })).toMatchObject({
            collectBy: "SETUP",
            method: "CARD",
        });
    });

    it("6: otherwise a setup at the bill's step, by the chosen method", () => {
        expect(choose()).toEqual({
            collectBy: "SETUP",
            reason: null,
            method: "UPI",
            stepPaise: 20_000,
        });
        // A change above the current token's step sets up the higher one.
        expect(
            choose({
                kind: "CHANGE",
                current: active(20_000),
                bill: withAutopay({
                    eligible: true,
                    limitStepPaise: 40_000,
                    reason: null,
                }),
            }),
        ).toMatchObject({ collectBy: "SETUP", stepPaise: 40_000 });
    });

    it("6 with U15 S9: the step also covers this bill's own first payment", () => {
        const bill = {
            ...withAutopay({
                eligible: true,
                limitStepPaise: 20_000,
                reason: null,
            }),
            totals: { ...firstB().totals, totalPaise: 24_000 },
        };
        expect(choose({ bill })).toMatchObject({ stepPaise: 40_000 });
        const over = {
            ...bill,
            totals: { ...bill.totals, totalPaise: 70_000 },
        };
        expect(choose({ bill: over })).toMatchObject({
            collectBy: "ONE_TIME",
            reason: "ABOVE_TOP_STEP",
        });
    });

    it("the sample catalogue's own bills: AE1 shape sets up 20,000", () => {
        expect(firstB().totals.totalPaise).toBe(9_824);
        expect(sampleIndiaCatalog().autopay.stepsPaise).toEqual(STEPS);
        expect(firstB().supply).toEqual(INTRA_29);
    });
});

describe("changeKind (billing map U7)", () => {
    const monthlyB = {
        paid: true,
        planId: "b",
        pricePaise: 11_100,
        cycle: "month" as const,
        addons: [{ addonId: PACK, quantity: 1 }],
    };
    const to = (
        planId: string,
        pricePaise: number,
        addons = monthlyB.addons,
        cycle: "month" | "year" = "month",
    ) => ({ planId, pricePaise, cycle, addons });

    it("no paid plan → a paid monthly plan is NEW (yearly is U16's); to Free is nothing", () => {
        expect(changeKind(null, to("b", 11_100, []))).toBe("NEW");
        expect(
            changeKind({ ...monthlyB, paid: false }, to("b", 11_100, [])),
        ).toBe("NEW");
        expect(changeKind(null, to("b", 11_100, [], "year"))).toBe("YEARLY");
        expect(changeKind(null, to("a", 0, []))).toBe("NONE");
    });

    it("the same plan and holdings is NONE; more of a pack is CHANGE; fewer is SCHEDULED", () => {
        expect(changeKind(monthlyB, to("b", 11_100))).toBe("NONE");
        expect(
            changeKind(
                monthlyB,
                to("b", 11_100, [{ addonId: PACK, quantity: 2 }]),
            ),
        ).toBe("CHANGE");
        expect(changeKind(monthlyB, to("b", 11_100, []))).toBe("SCHEDULED");
    });

    it("a dearer plan is UPGRADE, with fewer packs too; a cheaper one is SCHEDULED unless it adds more", () => {
        expect(changeKind(monthlyB, to("c", 22_200))).toBe("UPGRADE");
        expect(changeKind(monthlyB, to("c", 22_200, []))).toBe("UPGRADE");
        const onC = { ...monthlyB, planId: "c", pricePaise: 22_200 };
        expect(changeKind(onC, to("b", 11_100))).toBe("SCHEDULED");
        expect(
            changeKind(onC, to("b", 11_100, [{ addonId: PACK, quantity: 3 }])),
        ).toBe("UPGRADE");
    });

    it("paid → Free is TO_FREE; monthly → yearly is YEARLY; yearly → monthly waits for the year's end", () => {
        expect(changeKind(monthlyB, to("a", 0, []))).toBe("TO_FREE");
        expect(changeKind(monthlyB, to("b", 11_100, [], "year"))).toBe(
            "YEARLY",
        );
        const yearly = { ...monthlyB, cycle: "year" as const, addons: [] };
        expect(changeKind(yearly, to("b", 11_100, []))).toBe("SCHEDULED");
    });

    it("yearly → a dearer yearly plan is YEARLY (Y2); a cheaper one waits (Y5); the same is NONE", () => {
        const yearlyB = { ...monthlyB, cycle: "year" as const, addons: [] };
        expect(changeKind(yearlyB, to("c", 22_200, [], "year"))).toBe("YEARLY");
        const yearlyC = { ...yearlyB, planId: "c", pricePaise: 22_200 };
        expect(changeKind(yearlyC, to("b", 11_100, [], "year"))).toBe(
            "SCHEDULED",
        );
        expect(changeKind(yearlyB, to("b", 11_100, [], "year"))).toBe("NONE");
    });
});

describe("chooseOneTimeCollection (billing map U16)", () => {
    const one = (
        over: Partial<Parameters<typeof chooseOneTimeCollection>[0]> = {},
    ) =>
        chooseOneTimeCollection({
            bill: firstB(),
            kind: "FIRST",
            autopay: "UPI",
            current: null,
            hasPhone: false,
            steps: STEPS,
            ...over,
        });

    it.each(["YEARLY", "NOT_INR"] as const)(
        "a %s bill is paid once, whatever autopay was asked, and never needs a phone",
        (reason) => {
            const bill = withAutopay({
                eligible: false,
                limitStepPaise: null,
                reason,
            });
            for (const autopay of ["UPI", "CARD", "OFF"] as const) {
                expect(one({ bill, autopay, current: active(60_000) })).toEqual(
                    {
                        collectBy: "ONE_TIME",
                        reason,
                        method: null,
                        stepPaise: null,
                    },
                );
            }
        },
    );

    it("any other bill is U7's chooser: a setup, chosen off, within the step, above the top step", () => {
        expect(one()).toEqual(choose());
        expect(one({ autopay: "OFF" })).toEqual(choose({ autopay: "OFF" }));
        expect(one({ kind: "CHANGE", current: active(20_000) })).toEqual(
            choose({ kind: "CHANGE", current: active(20_000) }),
        );
        const top = withAutopay({
            eligible: false,
            limitStepPaise: null,
            reason: "ABOVE_TOP_STEP",
        });
        expect(one({ bill: top })).toMatchObject({
            collectBy: "ONE_TIME",
            reason: "ABOVE_TOP_STEP",
        });
        expect(() => one({ autopay: "CARD" })).toThrow(CheckoutRefused);
    });

    it("A1: a yearly plan's first pack bill (ADDONS, at the plan's floor) is a setup, or once when chosen off", () => {
        const pack = sampleBill({
            kind: "FIRST",
            stream: "ADDONS",
            cycle: "year",
            cycleStart: "2030-10-01",
            addons: [{ addonId: PACK, quantity: 1 }],
            offer: { offerId: "sample-launch", endsOn: "2030-09-01" },
        });
        expect(pack.totals.totalPaise).toBe(3_894);
        expect(one({ bill: pack })).toMatchObject({
            collectBy: "SETUP",
            stepPaise: 20_000,
        });
        expect(one({ bill: pack, autopay: "OFF" })).toMatchObject({
            collectBy: "ONE_TIME",
            reason: "CHOSEN_OFF",
        });
    });
});
