/**
 * Sample payloads of `GET …/billing/next-bill` (billing map U11), on the
 * sample catalogue: plan `b` at 11,100 paise, its offer 8,325, the pack
 * 3,300 (2,475 in the offer), steps 20,000 / 40,000 / 60,000. Made up: no
 * real price.
 */
import type { NextBill, NextBills, TokenBillLine } from "./token-view";

export const NOW = new Date("2030-07-01T06:00:00.000Z");

export const planLine = (over: Partial<TokenBillLine> = {}): TokenBillLine => ({
    kind: "CHARGE",
    ref: "plan",
    description: "Plan B plan, 16 Jul to 15 Aug 2030",
    quantity: 1,
    unitPaise: 11_100,
    discountPaise: 2_775,
    taxablePaise: 8_325,
    gstRateBps: 1_800,
    amountPaise: 9_824,
    ...over,
});

export const bill = (over: Partial<NextBill> = {}): NextBill => ({
    billId: null,
    frozen: false,
    renewsOn: "2030-07-16",
    lines: [planLine()],
    totals: { taxPaise: 1_499, totalPaise: 9_824 },
    currency: "INR",
    collectBy: "AUTOPAY_EXPECTED",
    payLinkReason: null,
    payBy: null,
    dueAt: null,
    standing: null,
    autopay: { state: "ON", canCharge: true, replacing: false },
    offerEndsOn: null,
    postOfferTotalPaise: null,
    ...over,
});

/** A bill to pay, frozen, before its pay-by date. */
export const toPay = (over: Partial<NextBill> = {}): NextBill =>
    bill({
        billId: "cbill000000000000000000001",
        frozen: true,
        collectBy: "PAY_LINK",
        payLinkReason: "AUTOPAY_OFF",
        payBy: "2030-07-15T18:30:00.000Z",
        dueAt: "2030-07-22T18:30:00.000Z",
        standing: "BILL_TO_PAY",
        autopay: { state: "OFF", canCharge: false, replacing: false },
        ...over,
    });

export const tokens = (over: Partial<NextBills> = {}): NextBills => ({
    collection: "TOKENS",
    plan: bill(),
    addons: null,
    token: {
        method: "UPI",
        hint: "••••@okaxis",
        limitPaise: 20_000,
        pending: false,
    },
    ...over,
});

export const STEPS = [20_000, 40_000, 60_000];

/** The value, or the test fails here. */
export function must<T>(found: T | null | undefined): T {
    if (found === null || found === undefined) throw new Error("Not found");
    return found;
}
