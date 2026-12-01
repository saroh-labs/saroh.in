/**
 * Razorpay's token, notice and payment webhooks as Saroh billing reads them
 * (billing map U9): hand-written bodies, signed with the real HMAC, through
 * the real adapter. No network; sample values only.
 */
import {
    FAKE_WEBHOOK_SECRET,
    notificationPayload,
    orderPaidPayload,
    paymentPayload,
    signedFakeWebhook,
    tokenPayload,
} from "../tokens/fake-webhooks";
import { RAZORPAY_WEBHOOK_SECRET } from "./platform-secrets";
import { RazorpayBillingProvider } from "./razorpay.provider";

const BILL = "cbill0000000000000000000a";
const MANDATE = "cmand0000000000000000000a";

function parsed(type: string, payload: Record<string, unknown>, at?: Date) {
    const provider = new RazorpayBillingProvider();
    const { rawBody, headers } = signedFakeWebhook(type, payload, {
        createdAt: at,
    });
    expect(provider.verifyWebhook(rawBody, headers)).toBe(true);
    const { "x-razorpay-event-id": _, ...noEventId } = headers;
    return provider.parseWebhook(JSON.parse(rawBody.toString()), noEventId);
}

beforeAll(() => {
    process.env[RAZORPAY_WEBHOOK_SECRET] = FAKE_WEBHOOK_SECRET;
});

describe("Razorpay token events for Saroh billing (billing map U9)", () => {
    it("reads a captured payment's order, token, method and notes", () => {
        const e = parsed(
            "payment.captured",
            paymentPayload({
                id: "pay_s1",
                orderId: "order_s1",
                amount: 12_745,
                method: "UPI",
                tokenId: "token_s1",
                notes: { saroh_bill: BILL, saroh_mandate: MANDATE },
            }),
        );
        expect(e).toMatchObject({
            providerOrderId: "order_s1",
            paymentTokenId: "token_s1",
            paymentMethod: "upi",
            sarohRef: { billId: BILL, mandateId: MANDATE },
            providerPaymentId: "pay_s1",
            paymentAmountPaise: 12_745,
            status: "IGNORED",
        });
    });

    it("reads when the payer paid by Razorpay's clock (payment created_at), not the event's (review 1 Dec)", () => {
        const paid = new Date("2031-06-01T00:28:00Z");
        const e = parsed(
            "payment.captured",
            paymentPayload({
                id: "pay_s9",
                orderId: "order_s9",
                amount: 100,
                createdAt: paid,
            }),
            new Date("2031-06-01T00:35:00Z"),
        );
        expect(e.paymentCreatedAt).toEqual(paid);
        expect(
            parsed(
                "payment.captured",
                paymentPayload({ id: "pay_s10", orderId: "o", amount: 1 }),
            ).paymentCreatedAt,
        ).toBeUndefined();
    });

    it("drops notes that aren't a cuid", () => {
        const e = parsed(
            "payment.captured",
            paymentPayload({
                id: "pay_s2",
                orderId: "order_s2",
                amount: 100,
                notes: { saroh_bill: "'; drop table", saroh_mandate: "x" },
            }),
        );
        expect(e.sarohRef).toBeUndefined();
    });

    it("an order.paid names its order", () => {
        const e = parsed(
            "order.paid",
            orderPaidPayload({
                id: "pay_s3",
                orderId: "order_s3",
                amount: 100,
            }),
        );
        expect(e.providerOrderId).toBe("order_s3");
        // The old path's reading is unchanged.
        expect(e.status).toBe("ACTIVE");
        expect(e.providerSubscriptionId).toBe("order_s3");
    });

    it("a failed payment carries only a short reason code", () => {
        const e = parsed(
            "payment.failed",
            paymentPayload({
                id: "pay_s4",
                orderId: "order_s4",
                amount: 100,
                status: "failed",
                errorReason: "payment_failed",
            }),
        );
        expect(e.paymentFailureReason).toBe("payment_failed");
        const prose = parsed(
            "payment.failed",
            paymentPayload({
                id: "pay_s5",
                orderId: "order_s5",
                amount: 100,
                status: "failed",
                errorReason: "Your bank declined this: call them",
            }),
        );
        expect(prose.paymentFailureReason).toBe("BAD_REQUEST_ERROR");
    });

    it.each([
        ["token.confirmed", "ACTIVE"],
        ["token.paused", "PAUSED"],
        ["token.cancelled", "CANCELLED"],
        ["token.rejected", "FAILED"],
    ])("%s reads the token as %s", (type, status) => {
        const expires = new Date("2040-07-16T00:00:00Z");
        const e = parsed(
            type,
            tokenPayload({
                id: "token_t1",
                maxAmount: 20_000,
                expiredAt: expires,
            }),
        );
        expect(e.token).toMatchObject({
            status,
            providerTokenId: "token_t1",
            method: "UPI",
            maxAmountPaise: 20_000,
            expiresAt: expires,
        });
        expect(e.status).toBe("IGNORED");
        expect(e.phase).toBe("other");
    });

    it("never keeps a full VPA or card number: only the masked hint", () => {
        const upi = parsed(
            "token.confirmed",
            tokenPayload({
                id: "token_t2",
                vpa: { username: "somebody.private", handle: "okbank" },
            }),
        );
        expect(upi.token?.displayHint).toBe("so•••@okbank");
        expect(JSON.stringify(upi)).not.toContain("somebody.private");

        const provider = new RazorpayBillingProvider();
        const body = tokenPayload({
            id: "token_t3",
            method: "card",
            last4: "4242",
        });
        const card = (body.token as { entity: Record<string, unknown> }).entity;
        (card.card as Record<string, unknown>).number = "4111111111114242";
        const e = provider.parseWebhook({
            event: "token.confirmed",
            payload: body,
            created_at: 1,
        });
        expect(e.token?.displayHint).toBe("•••• 4242");
        expect(JSON.stringify(e)).not.toContain("4111111111114242");
    });

    it("a rejected token keeps a short reason only", () => {
        const e = parsed(
            "token.rejected",
            tokenPayload({
                id: "token_t4",
                failureReason: "a long sentence here",
            }),
        );
        expect(e.token?.failureReason).toBe("UNKNOWN");
    });

    it.each(["order.notification.delivered", "order.notification.failed"])(
        "%s names its order and the notice's fate",
        (type) => {
            const e = parsed(type, notificationPayload("order_n1"));
            expect(e.notification).toEqual({
                providerOrderId: "order_n1",
                status: type.endsWith("delivered") ? "DELIVERED" : "FAILED",
            });
            expect(e.providerOrderId).toBe("order_n1");
        },
    );

    it.each([
        "token.confirmed",
        "token.paused",
        "token.cancelled",
        "token.rejected",
        "order.notification.delivered",
        "order.notification.failed",
        "payment.authorized",
        "payment.captured",
        "payment.failed",
    ])("%s changes no subscription on the old path (IGNORED)", (type) => {
        const e = parsed(type, {});
        expect(e.status).toBe("IGNORED");
        expect(e.phase).toBe("other");
    });

    it("the fallback id differs for two tokens in the same second", () => {
        const at = new Date("2030-07-10T00:00:00Z");
        const a = parsed(
            "token.confirmed",
            tokenPayload({ id: "token_a" }),
            at,
        );
        const b = parsed(
            "token.confirmed",
            tokenPayload({ id: "token_b" }),
            at,
        );
        expect(a.providerEventId).not.toBe(b.providerEventId);
        expect(a.providerEventId).toContain("token_a");
    });

    it("says when the webhook secret is missing", () => {
        const provider = new RazorpayBillingProvider();
        expect(provider.webhookSecretMissing()).toBe(false);
        const before = process.env[RAZORPAY_WEBHOOK_SECRET];
        delete process.env[RAZORPAY_WEBHOOK_SECRET];
        try {
            expect(provider.webhookSecretMissing()).toBe(true);
        } finally {
            process.env[RAZORPAY_WEBHOOK_SECRET] = before;
        }
    });
});
