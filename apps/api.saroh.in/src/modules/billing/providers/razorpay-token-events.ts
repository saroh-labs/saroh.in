import { safeFailureReason } from "../../payments/mandate-rules";
import {
    mandateMethodOf,
    razorpayTokenView,
} from "../../payments/providers/razorpay-mandates";
import type { ParsedBillingEvent, TokenChange } from "./billing-provider.port";

/**
 * Razorpay's token, notice and payment webhooks in Saroh billing's words
 * (billing map U9): what routes an event to a Saroh charge or token. The
 * token is read through the merchant parser's `razorpayTokenView`, so a
 * full VPA, card number or bank account never leaves this function; only a
 * masked handle or a card's last four.
 */

type Json = Record<string, unknown>;

const TOKEN_EVENTS: Readonly<Partial<Record<string, TokenChange["status"]>>> = {
    "token.confirmed": "ACTIVE",
    "token.paused": "PAUSED",
    "token.cancelled": "CANCELLED",
    "token.rejected": "FAILED",
};

/** A Prisma cuid: notes that aren't one are dropped, never matched. */
const CUID = /^c[a-z0-9]{19,31}$/;

export type SarohEventFields = Pick<
    ParsedBillingEvent,
    | "providerOrderId"
    | "paymentTokenId"
    | "paymentMethod"
    | "paymentFailureReason"
    | "sarohRef"
    | "token"
    | "notification"
>;

/** The U9 fields of one verified Razorpay webhook; only what it carries. */
export function razorpaySarohFields(
    type: string,
    body: unknown,
): SarohEventFields {
    const e = entities(body);
    const out: SarohEventFields = {};
    const orderId =
        text(e.payment?.order_id) ??
        text(e.order?.id) ??
        text(e.notification?.order_id);
    if (orderId) out.providerOrderId = orderId;

    const payment = e.payment;
    if (payment) {
        const tokenId = text(payment.token_id);
        if (tokenId) out.paymentTokenId = tokenId;
        const method = text(payment.method);
        if (method) out.paymentMethod = method.toLowerCase();
        if (type === "payment.failed") {
            // The specific reason when it is code-shaped, else the error's code.
            const reason = safeFailureReason(text(payment.error_reason));
            out.paymentFailureReason =
                reason !== "UNKNOWN"
                    ? reason
                    : safeFailureReason(text(payment.error_code));
        }
        const notes = (payment.notes ?? {}) as Json;
        const billId = text(notes.saroh_bill);
        const mandateId = text(notes.saroh_mandate);
        const ref = {
            ...(billId && CUID.test(billId) ? { billId } : {}),
            ...(mandateId && CUID.test(mandateId) ? { mandateId } : {}),
        };
        if (ref.billId || ref.mandateId) out.sarohRef = ref;
    }

    const status = TOKEN_EVENTS[type];
    const token = e.token;
    const tokenId = text(token?.id);
    if (status && token && tokenId) {
        const view = razorpayTokenView(token);
        const method = mandateMethodOf(token.method);
        out.token = {
            status,
            providerTokenId: tokenId,
            method: method === "UPI" || method === "CARD" ? method : null,
            maxAmountPaise: view.maxAmountCents,
            expiresAt: view.expiresAt,
            displayHint: view.displayHint,
            failureReason:
                status === "FAILED"
                    ? safeFailureReason(view.failureReason ?? "token_rejected")
                    : null,
        };
    }

    if (
        type === "order.notification.delivered" ||
        type === "order.notification.failed"
    ) {
        const noticeOrder = text(e.notification?.order_id);
        if (noticeOrder) {
            out.notification = {
                providerOrderId: noticeOrder,
                status: type.endsWith("delivered") ? "DELIVERED" : "FAILED",
            };
        }
    }
    return out;
}

/** The entity an event is about, for the inbox's fallback id. */
export function razorpayEntityId(body: unknown): string | undefined {
    const e = entities(body);
    return (
        text(e.subscription?.id) ??
        text(e.token?.id) ??
        text(e.notification?.id) ??
        text(e.payment?.id) ??
        text(e.order?.id)
    );
}

function entities(body: unknown): Partial<Record<string, Json>> {
    const payload =
        body && typeof body === "object" ? (body as Json).payload : undefined;
    if (!payload || typeof payload !== "object") return {};
    const out: Partial<Record<string, Json>> = {};
    for (const [key, value] of Object.entries(payload as Json)) {
        const entity =
            value && typeof value === "object"
                ? (value as Json).entity
                : undefined;
        if (entity && typeof entity === "object") out[key] = entity as Json;
    }
    return out;
}

function text(value: unknown): string | undefined {
    return typeof value === "string" && value.trim() !== ""
        ? value.trim()
        : undefined;
}
