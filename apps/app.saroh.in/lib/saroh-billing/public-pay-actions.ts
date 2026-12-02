"use server";

import { postPublicJson } from "@/lib/api/http";

import { cleanHandoff, windowReturnOf } from "./handoff";
import { payRelayHeaders } from "./pay-relay";
import type { CheckoutHandoff } from "./plan-view";
import type { PayState } from "./public-pay";
import { PAY_TOKEN, stateOfRefusal } from "./public-pay";

/**
 * A Saroh bill's pay link (billing map U8, U11, R35): the order for its
 * one bill, and the confirm of Razorpay's return. No session, no business:
 * the token alone names the bill. Actions take any input, so the token and
 * the return are checked again here. Each call carries the visitor's
 * signed relay, so the API's limit counts visitors, not this server.
 */

function reasonOf(body: unknown): string | null {
    const b = (body ?? {}) as { details?: unknown; error?: unknown };
    const inner =
        b.error && typeof b.error === "object"
            ? (b.error as { details?: unknown }).details
            : undefined;
    const d = (inner ?? b.details) as { reason?: unknown } | undefined;
    return typeof d?.reason === "string" ? d.reason : null;
}

const path = (token: string, step: "order" | "confirm") =>
    `/public/billing/pay/${encodeURIComponent(token)}/${step}`;

/** The window for this bill's order, or where the bill stands instead. */
export async function payLinkOrderAction(
    token: unknown,
): Promise<{ handoff: CheckoutHandoff } | { state: PayState }> {
    if (typeof token !== "string" || !PAY_TOKEN.test(token)) {
        return { state: "expired" };
    }
    try {
        const res = await postPublicJson(
            path(token, "order"),
            {},
            await payRelayHeaders(),
        );
        if (res.status === 200 || res.status === 201) {
            const handoff = cleanHandoff(res.body);
            return handoff ? { handoff } : { state: "failed" };
        }
        return { state: stateOfRefusal(res.status, reasonOf(res.body)) };
    } catch {
        return { state: "failed" };
    }
}

/** Razorpay's return, checked by the API: paid, still being checked, or not. */
export async function payLinkConfirmAction(
    token: unknown,
    returned: unknown,
): Promise<{ state: PayState }> {
    if (typeof token !== "string" || !PAY_TOKEN.test(token)) {
        return { state: "expired" };
    }
    const sent = windowReturnOf(returned);
    try {
        const res = await postPublicJson(
            path(token, "confirm"),
            sent,
            await payRelayHeaders(),
        );
        if (res.status !== 200) {
            return { state: stateOfRefusal(res.status, reasonOf(res.body)) };
        }
        const status = (res.body as { status?: unknown } | null)?.status;
        return {
            state:
                status === "PAID"
                    ? "paid"
                    : status === "FAILED"
                      ? "failed"
                      : "waiting",
        };
    } catch {
        // Couldn't ask: never a reason to pay again.
        return { state: "waiting" };
    }
}
