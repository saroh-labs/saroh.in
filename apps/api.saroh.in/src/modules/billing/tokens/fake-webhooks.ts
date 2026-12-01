/**
 * Hand-written Razorpay webhooks for Saroh's own billing (billing map U9),
 * signed with the real HMAC over a sample secret. Test-only: never a
 * captured payload, never a real figure, example.com only.
 *
 * `SarohWebhookFake` is the fake billing provider (tokens, refunds) whose
 * `verifyWebhook` and `parseWebhook` are the real Razorpay adapter's, so a
 * spec drives the webhook service exactly as Razorpay would.
 */
import { createHmac } from "node:crypto";

import type {
    ParsedBillingEvent,
    WebhookHeaders,
} from "../providers/billing-provider.port";
import { FakeBillingProvider } from "../providers/fake.provider";
import { RAZORPAY_WEBHOOK_SECRET } from "../providers/platform-secrets";
import { RazorpayBillingProvider } from "../providers/razorpay.provider";

/** A sample secret: the specs' only. */
export const FAKE_WEBHOOK_SECRET = "whsec_u9_sample_only";

let seq = 0;

export interface SignedWebhook {
    rawBody: Buffer;
    headers: WebhookHeaders;
}

/**
 * A Razorpay event `type` with `payload` (its entities), signed. `eventId`
 * is Razorpay's delivery id (a fresh one each call unless given);
 * `createdAt` the event's time.
 */
export function signedFakeWebhook(
    type: string,
    payload: Record<string, unknown>,
    opts: { eventId?: string; createdAt?: Date } = {},
): SignedWebhook {
    seq += 1;
    const createdAt = opts.createdAt ?? new Date();
    const rawBody = Buffer.from(
        JSON.stringify({
            entity: "event",
            account_id: "acc_sample",
            event: type,
            contains: Object.keys(payload),
            payload,
            created_at: Math.floor(createdAt.getTime() / 1000),
        }),
    );
    const signature = createHmac("sha256", FAKE_WEBHOOK_SECRET)
        .update(rawBody)
        .digest("hex");
    return {
        rawBody,
        headers: {
            "x-razorpay-signature": signature,
            "x-razorpay-event-id":
                opts.eventId ?? `evt_u9_${seq}_${Date.now()}`,
        },
    };
}

/** `payload.payment` for a payment on `orderId`. */
export function paymentPayload(p: {
    id: string;
    orderId: string;
    amount: number;
    status?: "captured" | "failed" | "authorized";
    method?: string;
    tokenId?: string;
    notes?: Record<string, string>;
    currency?: string;
    errorReason?: string;
    /** Razorpay's `created_at`: when the payer paid. */
    createdAt?: Date;
}): Record<string, unknown> {
    return {
        payment: {
            entity: {
                id: p.id,
                entity: "payment",
                order_id: p.orderId,
                amount: p.amount,
                currency: p.currency ?? "INR",
                status: p.status ?? "captured",
                method: p.method ?? "upi",
                ...(p.tokenId ? { token_id: p.tokenId } : {}),
                notes: p.notes ?? {},
                email: "payer@example.com",
                ...(p.createdAt
                    ? { created_at: Math.floor(p.createdAt.getTime() / 1000) }
                    : {}),
                ...(p.errorReason
                    ? {
                          error_code: "BAD_REQUEST_ERROR",
                          error_reason: p.errorReason,
                      }
                    : {}),
            },
        },
    };
}

/** `payload.payment` and `payload.order` for `order.paid`. */
export function orderPaidPayload(
    p: Parameters<typeof paymentPayload>[0],
): Record<string, unknown> {
    return {
        ...paymentPayload(p),
        order: {
            entity: {
                id: p.orderId,
                entity: "order",
                amount: p.amount,
                amount_paid: p.amount,
                status: "paid",
            },
        },
    };
}

/** `payload.token` for a `token.*` event. */
export function tokenPayload(t: {
    id: string;
    method?: "upi" | "card";
    maxAmount?: number;
    expiredAt?: Date;
    status?: string;
    failureReason?: string;
    vpa?: { username: string; handle: string };
    last4?: string;
}): Record<string, unknown> {
    const method = t.method ?? "upi";
    return {
        token: {
            entity: {
                id: t.id,
                entity: "token",
                method,
                max_amount: t.maxAmount ?? 20_000,
                ...(t.expiredAt
                    ? { expired_at: Math.floor(t.expiredAt.getTime() / 1000) }
                    : {}),
                recurring: true,
                recurring_details: {
                    status: t.status ?? "confirmed",
                    failure_reason: t.failureReason ?? null,
                },
                ...(method === "upi"
                    ? { vpa: t.vpa ?? { username: "sample", handle: "okbank" } }
                    : { card: { last4: t.last4 ?? "1111", network: "Visa" } }),
            },
        },
    };
}

/** `payload.notification` for `order.notification.*`. */
export function notificationPayload(orderId: string): Record<string, unknown> {
    return {
        notification: {
            entity: { id: `notif_${orderId}`, order_id: orderId },
        },
    };
}

/** `payload.dispute` for `payment.dispute.*`. */
export function disputePayload(d: {
    id: string;
    paymentId: string;
    amount?: number;
    status?: string;
}): Record<string, unknown> {
    return {
        dispute: {
            entity: {
                id: d.id,
                entity: "dispute",
                payment_id: d.paymentId,
                ...(d.amount !== undefined ? { amount: d.amount } : {}),
                ...(d.status ? { status: d.status } : {}),
                reason_code: "sample_reason",
            },
        },
    };
}

/**
 * The fake billing provider with the real Razorpay webhook verify and
 * parse, over {@link FAKE_WEBHOOK_SECRET}.
 */
export class SarohWebhookFake extends FakeBillingProvider {
    private readonly real = new RazorpayBillingProvider();

    constructor() {
        super("RAZORPAY");
        // The sample secret only; the real adapter reads it per call.
        globalThis.process.env[RAZORPAY_WEBHOOK_SECRET] = FAKE_WEBHOOK_SECRET;
    }

    override verifyWebhook(rawBody: Buffer, headers: WebhookHeaders): boolean {
        return this.real.verifyWebhook(rawBody, headers);
    }

    override parseWebhook(
        payload: unknown,
        headers?: WebhookHeaders,
    ): ParsedBillingEvent {
        return this.real.parseWebhook(payload, headers);
    }

    webhookSecretMissing(): boolean {
        return this.real.webhookSecretMissing();
    }
}
