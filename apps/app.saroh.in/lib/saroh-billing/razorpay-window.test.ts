import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { windowReturnOf } from "./handoff";
import type { CheckoutHandoff } from "./plan-view";
import { openRazorpayWindow } from "./razorpay-window";

/**
 * Razorpay's window on a token checkout (billing map U7): its handler's
 * three values reach the caller, and `recurring: "1"` with the customer is
 * sent only for an autopay setup. A stand-in `Razorpay` records the options.
 */
const order: CheckoutHandoff = {
    provider: "RAZORPAY",
    keyId: "rzp_test_abc",
    subscriptionId: null,
    orderId: "order_A1",
    amountPaise: 9_824,
    currency: "INR",
    prefill: { name: "Shop", email: null, contact: null },
    customerId: "cust_1",
    notes: { saroh_bill: "bill_1" },
};

const RETURN = {
    razorpay_order_id: "order_A1",
    razorpay_payment_id: "pay_B2",
    razorpay_signature: "a".repeat(64),
};

let options: Record<string, unknown>;

beforeEach(() => {
    vi.stubGlobal("window", {
        Razorpay: class {
            constructor(o: Record<string, unknown>) {
                options = o;
            }
            open() {
                (options.handler as (r: unknown) => void)(RETURN);
            }
        },
    });
});
afterEach(() => vi.unstubAllGlobals());

describe("openRazorpayWindow (U7)", () => {
    it("hands Razorpay's three values to onReturn, then settles paid", async () => {
        const onReturn = vi.fn();
        await expect(
            openRazorpayWindow(order, "Plan B", onReturn),
        ).resolves.toBe("paid");
        expect(onReturn).toHaveBeenCalledWith(RETURN);
    });

    it("sends recurring and the customer only for an autopay setup", async () => {
        await openRazorpayWindow({ ...order, recurring: true }, "Plan B");
        expect(options).toMatchObject({
            recurring: "1",
            customer_id: "cust_1",
        });
        await openRazorpayWindow(order, "Plan B");
        expect(options).not.toHaveProperty("recurring");
    });
});

describe("windowReturnOf", () => {
    it("keeps only Razorpay's three ids, each of its own shape", () => {
        expect(windowReturnOf({ ...RETURN, amount: 1 })).toEqual(RETURN);
        expect(
            windowReturnOf({
                razorpay_order_id: "x",
                razorpay_signature: "zz",
            }),
        ).toEqual({});
        expect(windowReturnOf(null)).toEqual({});
    });
});
