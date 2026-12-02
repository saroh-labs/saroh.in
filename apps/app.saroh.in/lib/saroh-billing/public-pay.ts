import { formatDay } from "@/lib/format/datetime";

import { billMoney } from "./money";

/**
 * A Saroh bill's single-bill pay page (billing map U8, U11, R35; board 6
 * frame 3): the business's name, the bill's dates and its total, nothing
 * else. Pure words; the reads are the page's and `public-pay-actions.ts`.
 */

/** `GET /public/billing/pay/:token` (U8 `PublicBillView`). */
export interface PublicBill {
    businessName: string;
    cycle: { from: string; to: string };
    totalPaise: number;
    currency: string;
    payBy: string | null;
    dueAt: string | null;
    status: "OPEN" | "COLLECTING" | "PAID" | "CLOSED";
}

/** The link's token, as the API mints it (32 bytes, base64url). */
export const PAY_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const PAY_WORDS = {
    title: "Pay your Saroh bill",
    paid: "This bill is paid.",
    // Not found says the same: a guessed link learns nothing.
    expired:
        "This link has ended. Pay from Plan and billing in Saroh, or reply to the bill's email.",
    collecting: "This bill is being collected by autopay.",
    failed: "The payment didn't go through. Try again or use another way to pay.",
    waiting:
        "We're checking your payment with Razorpay. You don't need to pay again.",
} as const;

/** What the page shows: the bill, and how it stands. */
export interface PayPageView {
    businessName: string;
    span: string;
    total: string;
    pay: string;
}

export function payPageView(bill: PublicBill): PayPageView {
    const total = billMoney(bill.totalPaise, bill.currency);
    return {
        businessName: bill.businessName,
        span: `Bill ${formatDay(bill.cycle.from)} to ${formatDay(bill.cycle.to)}`,
        total,
        pay: `Pay ${total}`,
    };
}

/** Where a pay link stands after an order or a confirm. */
export type PayState =
    "open" | "paid" | "expired" | "collecting" | "failed" | "waiting";

/** An order or confirm refused: which state it means. */
export function stateOfRefusal(
    status: number,
    reason: string | null,
): PayState {
    if (status === 404 || status === 410) return "expired";
    // Autopay takes this bill, or is taking it now: nothing to pay here.
    if (reason === "renewal-in-flight" || reason === "autopay-pays") {
        return "collecting";
    }
    // Not OPEN: paid, cancelled or lapsed. The API doesn't say which, so never "paid".
    if (reason === "bill-closed") return "expired";
    return "failed";
}
