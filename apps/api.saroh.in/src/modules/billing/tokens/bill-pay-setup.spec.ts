/**
 * Pay and set up autopay's own rules (billing map U8 `PayBillDto`), with
 * no database: which bills may be paid with a setup, and Razorpay's rule
 * from U15 S9 that a first payment above the token's max is refused.
 * Sample catalogue figures only.
 */
import { sampleIndiaCatalog } from "../../../../test/fixtures/bill-catalog";
import type { PeriodBill } from "../period-bill";
import { periodBill } from "../period-bill";
import { assertSetupFits } from "./bill-pay.service";

function bill(over: (pb: PeriodBill) => PeriodBill = (pb) => pb) {
    const pb = over(
        periodBill({
            kind: "RENEWAL",
            stream: "PLAN",
            edition: "INDIA",
            catalog: sampleIndiaCatalog(),
            catalogueVersion: 7,
            planId: "b",
            cycle: "month",
            priceOverridePaise: null,
            addons: [],
            offer: null,
            coupon: null,
            cycleStart: "2030-06-01",
            anchorDay: 1,
            credited: null,
            adjustments: [],
            supply: {
                taxType: "INTRA",
                placeOfSupply: "29",
                billToState: "29",
                billToGstin: null,
            },
            sac: "998314",
            names: { plan: "Plan B", addons: {} },
        }),
    );
    return {
        bill: pb as unknown as object,
        currency: pb.currency,
        totalPaise: pb.totals.totalPaise,
    };
}

const reason = (fn: () => void): unknown => {
    try {
        fn();
        return null;
    } catch (error) {
        return (
            error as { getResponse?: () => { details?: unknown } }
        ).getResponse?.().details;
    }
};

describe("assertSetupFits (Pay and set up autopay)", () => {
    it("takes a rupee monthly bill within its autopay step", () => {
        const b = bill();
        expect(b.totalPaise).toBeGreaterThan(0);
        expect(() => assertSetupFits(b, "UPI", false)).not.toThrow();
        expect(() => assertSetupFits(b, "CARD", true)).not.toThrow();
    });

    it("refuses a card with no phone on who Saroh bills", () => {
        expect(reason(() => assertSetupFits(bill(), "CARD", false))).toEqual({
            reason: "CARD_NEEDS_PHONE",
        });
    });

    it("refuses a bill not in rupees", () => {
        const b = { ...bill(), currency: "USD" };
        expect(reason(() => assertSetupFits(b, "UPI", true))).toEqual({
            reason: "not-inr",
        });
    });

    it("refuses a yearly bill", () => {
        const b = bill((pb) => ({
            ...pb,
            cycle: "year",
            autopay: {
                eligible: false,
                limitStepPaise: null,
                reason: "YEARLY",
            },
        }));
        expect(reason(() => assertSetupFits(b, "UPI", true))).toEqual({
            reason: "yearly",
        });
    });

    it("refuses a bill above the top step", () => {
        const b = bill((pb) => ({
            ...pb,
            autopay: {
                eligible: false,
                limitStepPaise: null,
                reason: "ABOVE_TOP_STEP",
            },
        }));
        expect(reason(() => assertSetupFits(b, "UPI", true))).toEqual({
            reason: "above-top-step",
        });
    });

    it("refuses a first payment above the token's max (U15 S9)", () => {
        const b = bill();
        const pb = b.bill as PeriodBill;
        const above = {
            ...b,
            bill: {
                ...pb,
                autopay: { ...pb.autopay, limitStepPaise: b.totalPaise - 1 },
            },
        };
        expect(reason(() => assertSetupFits(above, "UPI", true))).toEqual({
            reason: "above-top-step",
        });
    });
});
