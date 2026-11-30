import {
    assertBillTransition,
    billStanding,
    chargeInFlight,
    heldCollecting,
} from "./bill-state";
import { BILL_STATUSES, CHARGE_KINDS, CHARGE_STATUSES } from "./values";

describe("assertBillTransition", () => {
    const legal = new Set([
        "OPEN>PAID",
        "OPEN>VOID",
        "OPEN>EXPIRED",
        "OPEN>LAPSED",
    ]);
    const pairs = BILL_STATUSES.flatMap((from) =>
        BILL_STATUSES.map((to) => [from, to] as const),
    );

    it.each(pairs.filter(([f, t]) => legal.has(`${f}>${t}`)))(
        "allows %s → %s",
        (from, to) => {
            expect(() => assertBillTransition(from, to)).not.toThrow();
        },
    );

    it.each(pairs.filter(([f, t]) => !legal.has(`${f}>${t}`)))(
        "refuses %s → %s",
        (from, to) => {
            expect(() => assertBillTransition(from, to)).toThrow(
                /Illegal bill transition/,
            );
        },
    );
});

describe("billStanding", () => {
    const now = new Date("2030-06-16T00:00:00Z");
    const open = {
        status: "OPEN",
        kind: "RENEWAL",
        collectBy: "PAY_LINK",
        payLinkReason: "AUTOPAY_OFF",
        payBy: new Date("2030-06-20T00:00:00Z"),
        dueAt: new Date("2030-06-27T00:00:00Z"),
    };

    it.each(["PAID", "VOID", "EXPIRED", "LAPSED"])(
        "is CLOSED for a %s bill",
        (status) => {
            expect(billStanding({ ...open, status }, now)).toBe("CLOSED");
        },
    );

    it.each(["FIRST", "CHANGE"])("is CHECKOUT_OPEN for %s", (kind) => {
        expect(billStanding({ ...open, kind, collectBy: "AUTOPAY" }, now)).toBe(
            "CHECKOUT_OPEN",
        );
    });

    it.each(["AUTOPAY", "SETUP"])("is COLLECTING by %s", (collectBy) => {
        expect(
            billStanding({ ...open, collectBy, payLinkReason: null }, now),
        ).toBe("COLLECTING");
    });

    it.each(["FAILED", "NOTICE_FAILED", "DISPUTE_LOST"])(
        "is PAYMENT_FAILED for a pay link after %s",
        (payLinkReason) => {
            expect(billStanding({ ...open, payLinkReason }, now)).toBe(
                "PAYMENT_FAILED",
            );
        },
    );

    it("is BILL_TO_PAY before payBy", () => {
        expect(billStanding(open, now)).toBe("BILL_TO_PAY");
    });

    it("is PAYMENT_DUE at payBy, after it, and when payBy is null", () => {
        expect(billStanding(open, open.payBy)).toBe("PAYMENT_DUE");
        expect(billStanding(open, new Date(open.payBy.getTime() + 1))).toBe(
            "PAYMENT_DUE",
        );
        expect(billStanding({ ...open, payBy: null }, now)).toBe("PAYMENT_DUE");
    });
});

describe("chargeInFlight", () => {
    const inFlight = (kind: string, status: string) =>
        ["SETUP", "RENEWAL_DEBIT"].includes(kind)
            ? ["CREATED", "ORDERED", "DEBITING", "UNKNOWN"].includes(status)
            : ["DEBITING", "UNKNOWN"].includes(status);

    it.each(
        CHARGE_KINDS.flatMap((kind) =>
            CHARGE_STATUSES.map(
                (status) => [kind, status, inFlight(kind, status)] as const,
            ),
        ),
    )("%s %s in flight: %s", (kind, status, expected) => {
        expect(chargeInFlight({ kind, status })).toBe(expected);
    });

    it("an ABANDONED setup is not in flight, an ORDERED one is", () => {
        expect(chargeInFlight({ kind: "SETUP", status: "ABANDONED" })).toBe(
            false,
        );
        expect(chargeInFlight({ kind: "SETUP", status: "ORDERED" })).toBe(true);
        expect(chargeInFlight({ kind: "ONE_TIME", status: "ORDERED" })).toBe(
            false,
        );
    });
});

describe("heldCollecting (F2: the payer's own setup doesn't hold the bill)", () => {
    it("Pay and set up autopay's own open SETUP order is not being collected", () => {
        expect(heldCollecting({ kind: "SETUP", status: "CREATED" })).toBe(
            false,
        );
        expect(heldCollecting({ kind: "SETUP", status: "ORDERED" })).toBe(
            false,
        );
    });

    it("a setup or debit the provider is debiting, or hasn't answered, still is", () => {
        expect(heldCollecting({ kind: "SETUP", status: "DEBITING" })).toBe(
            true,
        );
        expect(heldCollecting({ kind: "SETUP", status: "UNKNOWN" })).toBe(true);
        expect(
            heldCollecting({ kind: "RENEWAL_DEBIT", status: "ORDERED" }),
        ).toBe(true);
        expect(heldCollecting({ kind: "PAY_LINK", status: "ORDERED" })).toBe(
            false,
        );
    });
});
