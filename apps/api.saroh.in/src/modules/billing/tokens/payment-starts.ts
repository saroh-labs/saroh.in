/**
 * How many payments a business may start on Saroh's own bills (security
 * review, 30 Nov 2026): Pay now, a plan change and a pack each make a
 * Razorpay order and may make a token row, so a signed-in owner toggling
 * them is held to 10 in 10 minutes per business, as the public pay link is
 * per visitor.
 */
import { HttpException, HttpStatus } from "@nestjs/common";

import type { WindowLimiter } from "../../rate-limits/shared-window";
import { SharedRateLimiter } from "../../rate-limits/shared-window";

export const STARTS_PER_WINDOW = 10;
export const STARTS_WINDOW_MS = 10 * 60_000;

/** One window per business, shared by every replica (Redis), or this process. */
export function paymentStartLimiter(): WindowLimiter {
    return new SharedRateLimiter(
        "saroh-payment-starts",
        STARTS_PER_WINDOW,
        STARTS_WINDOW_MS,
    );
}

/** 429 once the business has started its 10 in the window; nothing is made. */
export async function limitPaymentStarts(
    limiter: WindowLimiter,
    organizationId: string,
    now: Date,
): Promise<void> {
    if (!(await limiter.take(`org:${organizationId}`, now.getTime()))) {
        throw new HttpException(
            "Too many requests. Try again in a few minutes.",
            HttpStatus.TOO_MANY_REQUESTS,
        );
    }
}
