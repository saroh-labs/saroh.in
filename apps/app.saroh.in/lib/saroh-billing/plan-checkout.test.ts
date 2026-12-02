import { describe, expect, it } from "vitest";

import {
    checkoutIntent,
    planChangeHref,
    planIntentNote,
    tokenCheckoutResult,
    tokenRefusal,
} from "./plan-checkout";

describe("planChangeHref", () => {
    it("opens Plan and billing on the plan and cycle, nothing else", () => {
        expect(planChangeHref({ plan: "grow", cycle: "year" })).toBe(
            "/settings/billing?plan=grow&cycle=year",
        );
    });
});

describe("planIntentNote and checkoutIntent", () => {
    const paid = {
        kind: "paid" as const,
        plan: "grow",
        name: "Plan B",
        cycle: "year" as const,
        yearlyDropped: false,
    };

    it("a paid plan: named with its cycle, and the way to stay on Free", () => {
        expect(planIntentNote(paid)).toBe(
            "You picked Plan B, billed yearly. Once this is set up, you'll pay for it in Plan and billing. Until you do, it's on Free.",
        );
        expect(
            planIntentNote({ ...paid, cycle: "month", yearlyDropped: true }),
        ).toMatch(/billed monthly.*Yearly billing isn't offered right now/);
        expect(checkoutIntent(paid)).toEqual({
            plan: "grow",
            cycle: "year",
            name: "Plan B",
        });
    });

    it("an unknown plan: Free, said plainly, never echoing the link", () => {
        expect(planIntentNote({ kind: "unknown" })).toBe(
            "The plan in your link isn't one Saroh offers, so this starts on Free.",
        );
        expect(checkoutIntent({ kind: "unknown" })).toBeNull();
    });

    it("no plan: nothing said, nothing to check out", () => {
        expect(planIntentNote({ kind: "none" })).toBeNull();
        expect(checkoutIntent({ kind: "none" })).toBeNull();
    });

    it("unchecked: nothing said, the checkout decides", () => {
        const intent = {
            kind: "unchecked" as const,
            plan: "grow",
            cycle: "month" as const,
        };
        expect(planIntentNote(intent)).toBeNull();
        expect(checkoutIntent(intent)).toMatchObject({ plan: "grow" });
    });
});

describe("a token change's result kinds (U11)", () => {
    const handoff = {
        provider: "RAZORPAY",
        keyId: "rzp_test_1",
        orderId: "order_1",
        amountPaise: 9_824,
        currency: "INR",
    };

    it("a setup opens recurring; a one-time payment doesn't", () => {
        expect(
            tokenCheckoutResult({
                kind: "NEW",
                handoff: { ...handoff, recurring: true },
            }),
        ).toMatchObject({ kind: "SETUP", handoff: { recurring: true } });
        const paid = tokenCheckoutResult({ kind: "CHANGE", handoff });
        expect(paid?.kind).toBe("PAID");
        expect(
            paid && "handoff" in paid ? paid.handoff.recurring : null,
        ).toBeUndefined();
    });

    it("a bill of 0, a move at the cycle's end, an undo", () => {
        expect(
            tokenCheckoutResult({
                kind: "CHANGE",
                billId: "cbill1",
                handoff: null,
            }),
        ).toEqual({
            kind: "FREE_BILL",
        });
        expect(
            tokenCheckoutResult({
                kind: "SCHEDULED",
                effectiveOn: "2030-07-16",
            }),
        ).toEqual({ kind: "SCHEDULED", effectiveOn: "2030-07-16" });
        expect(tokenCheckoutResult({ kind: "NONE" })).toEqual({
            kind: "UNDONE",
        });
    });

    it("refused while collecting or while a bill is open, in the boards' words", () => {
        const words = (d: string) => (d === "2030-07-16" ? "16 Jul" : d);
        expect(tokenRefusal("renewal-in-flight", "2030-07-16", words)).toEqual({
            kind: "REFUSED_COLLECTING",
            error: "Your renewal is being collected. Try again after 16 Jul.",
        });
        expect(tokenRefusal("open-bill-first", undefined, words)).toEqual({
            kind: "REFUSED_DUE",
            error: "Pay the open bill first",
        });
        // Board 5: Global's cards aren't open yet.
        expect(tokenRefusal("GLOBAL_CARDS_OFF", undefined, words)).toEqual({
            kind: "REFUSED_CARDS_OFF",
            error: "Paying by card from outside India isn't open yet. We'll email you when it is.",
        });
        expect(tokenRefusal("something-else", undefined, words)).toBeNull();
    });
});
