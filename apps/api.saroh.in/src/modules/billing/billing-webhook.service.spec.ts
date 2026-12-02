// DB-free, network-free unit tests for the billing webhook inbox (S7-005).
// @saroh/database is mocked so nothing touches Postgres. Only the BILLING
// delegates (subscription/billingWebhookEvent) are real mocks; the MERCHANT
// delegates are mocked too and asserted NEVER-CALLED — proving the billing
// webhook path never crosses the credential boundary. The provider is a
// FakeBillingProvider doing a REAL HMAC-SHA256 hex compare against a fixed
// secret (no process.env).
jest.mock("@saroh/database", () => {
    const subscription = {
        findFirst: jest.fn(),
        findUniqueOrThrow: jest.fn(),
        update: jest.fn(),
    };
    const billingWebhookEvent = { createMany: jest.fn(), update: jest.fn() };
    // Needs action (DEC-166): an unmatched event is raised there.
    const billingAction = { createMany: jest.fn(() => ({ count: 1 })) };
    // No checkout owns these provider subscriptions (U15).
    const billingCheckout = { findUnique: jest.fn(() => null) };
    // Nor a messaging top-up (#1241).
    const messagingTopup = { findFirst: jest.fn(() => null) };
    // Nor a month's add-on bought on its own order (stage 9).
    const subscriptionAddonCharge = {
        findFirst: jest.fn(() => null),
        findMany: jest.fn(() => []),
        updateMany: jest.fn(() => ({ count: 0 })),
    };
    const subscriptionAddon = { upsert: jest.fn() };
    // Saroh's bills on tokens (billing map U9): routed before the above.
    const sarohMandate = { findFirst: jest.fn(() => null) };
    const sarohCharge = {
        findUnique: jest.fn(() => null),
        findUniqueOrThrow: jest.fn(),
    };
    const sarohInvoice = { findFirst: jest.fn(() => null) };
    // Merchant delegates — present ONLY so we can assert billing never uses them.
    const merchantPaymentProvider = { findUnique: jest.fn() };
    const paymentIntent = { findFirst: jest.fn(), update: jest.fn() };
    const paymentAttempt = { create: jest.fn() };
    const paymentRefund = { create: jest.fn(), findFirst: jest.fn() };
    const webhookEvent = { create: jest.fn(), update: jest.fn() };
    const order = { findUnique: jest.fn(), update: jest.fn() };
    const client: Record<string, unknown> = {
        subscription,
        billingWebhookEvent,
        billingAction,
        billingCheckout,
        messagingTopup,
        subscriptionAddonCharge,
        subscriptionAddon,
        sarohMandate,
        sarohCharge,
        sarohInvoice,
        // The row lock the reconcile takes.
        $queryRaw: jest.fn(() => []),
        merchantPaymentProvider,
        paymentIntent,
        paymentAttempt,
        paymentRefund,
        webhookEvent,
        order,
    };
    // One transaction: the inbox row and its effect together (U15).
    client.$transaction = jest.fn((fn: (tx: unknown) => unknown) => fn(client));
    return { prisma: client };
});

import { createHmac } from "node:crypto";

import { Logger, UnauthorizedException } from "@nestjs/common";
import { prisma } from "@saroh/database";

import { signatureFailuresInWindow } from "./billing-webhook-health";
import { BillingWebhookService } from "./billing-webhook.service";
import {
    FakeBillingProvider,
    FakeBillingProviderFactory,
} from "./providers/fake.provider";
import { SarohInvoicesService } from "./saroh-invoices.service";

const subFindFirst = prisma.subscription.findFirst as jest.Mock;
const subFindOne = prisma.subscription.findUniqueOrThrow as jest.Mock;
const subUpdate = prisma.subscription.update as jest.Mock;
const bweCreate = prisma.billingWebhookEvent.createMany as jest.Mock;
const bweUpdate = prisma.billingWebhookEvent.update as jest.Mock;

/** The subscription the event names: found, then read under its lock. */
function onSubscription(
    row: { status: string; paymentDueUntil?: Date | null } | null,
) {
    subFindFirst.mockResolvedValue(
        row ? { id: "sub_1", organizationId: "org_1" } : null,
    );
    if (row) {
        subFindOne.mockResolvedValue({
            id: "sub_1",
            organizationId: "org_1",
            provider: "RAZORPAY",
            providerSubscriptionId: "prov_sub_1",
            providerEventAt: null,
            pendingFrom: null,
            ...row,
        });
    }
}

const SECRET = "whsec_fake_platform_secret";

/** Every mocked merchant delegate — asserted never-called after each flow. */
function merchantDelegates(): jest.Mock[] {
    const p = prisma as unknown as Record<string, Record<string, jest.Mock>>;
    return [
        p.merchantPaymentProvider.findUnique,
        p.paymentIntent.findFirst,
        p.paymentIntent.update,
        p.paymentAttempt.create,
        p.paymentRefund.create,
        p.paymentRefund.findFirst,
        p.webhookEvent.create,
        p.webhookEvent.update,
        p.order.findUnique,
        p.order.update,
    ];
}

function expectNoMerchantAccess(): void {
    for (const delegate of merchantDelegates()) {
        expect(delegate).not.toHaveBeenCalled();
    }
}

function makeService() {
    const fake = new FakeBillingProvider("RAZORPAY", SECRET);
    const service = new BillingWebhookService(
        new FakeBillingProviderFactory(fake),
    );
    return { service, fake };
}

/** Sign the raw body exactly as the FakeBillingProvider verifies it. */
function sign(raw: Buffer, secret = SECRET): string {
    return createHmac("sha256", secret).update(raw).digest("hex");
}

/** Serialize a normalized event body (the FakeBillingProvider reads it back). */
function bodyOf(over: Record<string, unknown> = {}): Buffer {
    return Buffer.from(
        JSON.stringify({
            providerEventId: "evt_1",
            type: "subscription.pending",
            providerSubscriptionId: "prov_sub_1",
            status: "PAST_DUE",
            ...over,
        }),
    );
}

beforeEach(() => jest.clearAllMocks());

describe("BillingWebhookService signature verification", () => {
    it("accepts a valid HMAC and moves the subscription status", async () => {
        const { service } = makeService();
        onSubscription({ status: "ACTIVE" });
        bweCreate.mockResolvedValue({ count: 1 });

        const raw = bodyOf({ phase: "pending" });
        const result = await service.handle("razorpay", raw, {
            "x-fake-signature": sign(raw),
        });

        expect(result).toEqual({ status: "processed", changed: true });
        // ACTIVE → PAST_DUE moved once, the payment due for 7 days (DEC-210).
        expect(subUpdate).toHaveBeenCalledWith({
            where: { id: "sub_1" },
            data: { status: "PAST_DUE", paymentDueUntil: expect.any(Date) },
        });
        // Inbox row written and stamped processed, with the resolved org id.
        expect(bweCreate).toHaveBeenCalledWith(
            expect.objectContaining({
                data: [
                    expect.objectContaining({
                        provider: "RAZORPAY",
                        providerEventId: "evt_1",
                        organizationId: "org_1",
                    }),
                ],
                skipDuplicates: true,
            }),
        );
        expect(bweUpdate).toHaveBeenCalledWith(
            expect.objectContaining({
                data: { processedAt: expect.any(Date) },
            }),
        );
        expectNoMerchantAccess();
    });

    it("rejects a WRONG signature with 401 and writes NOTHING", async () => {
        const { service } = makeService();

        const raw = bodyOf();
        await expect(
            service.handle("razorpay", raw, {
                "x-fake-signature": sign(raw, "the-wrong-secret"),
            }),
        ).rejects.toBeInstanceOf(UnauthorizedException);

        expect(bweCreate).not.toHaveBeenCalled();
        expect(subUpdate).not.toHaveBeenCalled();
        expectNoMerchantAccess();
    });

    it("rejects an ABSENT signature with 401 and writes nothing", async () => {
        const { service } = makeService();

        const raw = bodyOf();
        await expect(
            service.handle("razorpay", raw, {}),
        ).rejects.toBeInstanceOf(UnauthorizedException);
        expect(bweCreate).not.toHaveBeenCalled();
    });

    it.each([
        ["a bad signature", false, "warn", "reason=bad", "bad"],
        [
            "a missing secret",
            true,
            "error",
            "reason=missing_secret",
            "missingSecret",
        ],
    ] as const)(
        "%s: 401, the named line and the counter move; no parse, no inbox (U9)",
        async (_, missing, level, words, counter) => {
            const { service, fake } = makeService();
            Object.assign(fake, { webhookSecretMissing: () => missing });
            const parse = jest.spyOn(fake, "parseWebhook");
            const log = jest
                .spyOn(Logger.prototype, level)
                .mockImplementation(() => undefined);
            const before = await signatureFailuresInWindow();
            const raw = bodyOf();
            await expect(
                service.handle("razorpay", raw, {
                    "x-fake-signature": sign(raw, "the-wrong-secret"),
                }),
            ).rejects.toBeInstanceOf(UnauthorizedException);
            const line = log.mock.calls
                .map((c) => String(c[0]))
                .find((l) => l.startsWith("billing_webhook_signature_failed"));
            expect(line).toBe(
                `billing_webhook_signature_failed provider=RAZORPAY ${words}`,
            );
            const after = await signatureFailuresInWindow();
            expect(after[counter]).toBe(before[counter] + 1);
            expect(parse).not.toHaveBeenCalled();
            expect(bweCreate).not.toHaveBeenCalled();
            log.mockRestore();
        },
    );
});

describe("BillingWebhookService token branch (billing map U9)", () => {
    const p = prisma as unknown as Record<string, Record<string, jest.Mock>>;

    it("routes a Saroh bill's order before any checkout or subscription lookup; nothing is unmatched", async () => {
        const service = new BillingWebhookService(
            new FakeBillingProviderFactory(
                new FakeBillingProvider("RAZORPAY", SECRET),
            ),
            undefined,
            new SarohInvoicesService(),
        );
        bweCreate.mockResolvedValue({ count: 1 });
        p.sarohCharge.findUnique.mockResolvedValueOnce({
            id: "charge_1",
            billId: "bill_1",
            organizationId: "org_1",
        });
        p.sarohCharge.findUniqueOrThrow.mockResolvedValueOnce({
            id: "charge_1",
            organizationId: "org_1",
            kind: "ONE_TIME",
            providerOrderId: "order_saroh_1",
            bill: { organizationId: "org_1" },
            mandate: null,
        });
        const raw = bodyOf({
            providerEventId: "evt_saroh_1",
            type: "payment.authorized",
            providerSubscriptionId: "order_saroh_1",
            providerOrderId: "order_saroh_1",
            status: "IGNORED",
        });
        const result = await service.handle("razorpay", raw, {
            "x-fake-signature": sign(raw),
        });
        expect(result).toEqual({ status: "ignored", changed: false });
        expect(p.billingCheckout.findUnique).not.toHaveBeenCalled();
        expect(subFindFirst).not.toHaveBeenCalled();
        expect(p.billingAction.createMany).not.toHaveBeenCalled();
        expect(bweCreate).toHaveBeenCalledWith(
            expect.objectContaining({
                data: [expect.objectContaining({ organizationId: "org_1" })],
            }),
        );
        expect(bweUpdate).toHaveBeenCalled();
        expectNoMerchantAccess();
    });

    it("keeps a token event for a token no row has yet, processed", async () => {
        const { service } = makeService();
        bweCreate.mockResolvedValue({ count: 1 });
        const raw = bodyOf({
            providerEventId: "evt_tok_1",
            type: "token.confirmed",
            providerSubscriptionId: undefined,
            status: "IGNORED",
            token: {
                status: "ACTIVE",
                providerTokenId: "token_unknown",
                method: "UPI",
                maxAmountPaise: 20_000,
                expiresAt: null,
                displayHint: null,
                failureReason: null,
            },
        });
        const result = await service.handle("razorpay", raw, {
            "x-fake-signature": sign(raw),
        });
        expect(result).toEqual({ status: "ignored", changed: false });
        expect(subFindFirst).not.toHaveBeenCalled();
        expect(bweUpdate).toHaveBeenCalled();
    });
});

describe("BillingWebhookService idempotency", () => {
    it("a duplicate delivery (the inbox row exists) is a 200 no-op that moves NOTHING", async () => {
        const { service } = makeService();
        onSubscription({ status: "ACTIVE" });
        bweCreate.mockResolvedValueOnce({ count: 0 });

        const raw = bodyOf();
        const result = await service.handle("razorpay", raw, {
            "x-fake-signature": sign(raw),
        });
        expect(result).toEqual({ status: "duplicate", changed: false });
        expect(subUpdate).not.toHaveBeenCalled();
        expect(bweUpdate).not.toHaveBeenCalled();
    });

    it("a same→same target is an ignored no-op (never asserted, never written)", async () => {
        const { service } = makeService();
        // Already due (DEC-210): a second failure changes nothing.
        onSubscription({
            status: "PAST_DUE",
            paymentDueUntil: new Date(Date.now() + 86_400_000),
        });
        bweCreate.mockResolvedValue({ count: 1 });

        const raw = bodyOf({ phase: "pending" }); // PAST_DUE == PAST_DUE
        const result = await service.handle("razorpay", raw, {
            "x-fake-signature": sign(raw),
        });

        expect(result).toEqual({ status: "ignored", changed: false });
        expect(subUpdate).not.toHaveBeenCalled();
    });
});

describe("BillingWebhookService state machine", () => {
    it("REJECTS an illegal transition (CANCELLED → ACTIVE) — status unchanged, event unprocessed", async () => {
        const { service } = makeService();
        onSubscription({ status: "CANCELLED" }); // terminal
        bweCreate.mockResolvedValue({ count: 1 });

        const raw = bodyOf({
            type: "subscription.activated",
            status: "ACTIVE",
            phase: "activated",
        });
        const result = await service.handle("razorpay", raw, {
            "x-fake-signature": sign(raw),
        });

        expect(result.status).toBe("failed");
        expect(subUpdate).not.toHaveBeenCalled();
        // Not stamped processed (left for inspection).
        expect(bweUpdate).not.toHaveBeenCalled();
        expectNoMerchantAccess();
    });

    it("raises an event for a subscription Saroh has no row for, and leaves it not applied (DEC-166)", async () => {
        const { service } = makeService();
        onSubscription(null);
        bweCreate.mockResolvedValue({ count: 1 });

        const raw = bodyOf();
        const result = await service.handle("razorpay", raw, {
            "x-fake-signature": sign(raw),
        });

        expect(result).toEqual({ status: "ignored", changed: false });
        expect(subUpdate).not.toHaveBeenCalled();
        // Not applied: Provider events lists it, and Needs action has it.
        expect(bweUpdate).not.toHaveBeenCalled();
        expect(prisma.billingAction.createMany).toHaveBeenCalledWith({
            data: [
                expect.objectContaining({
                    organizationId: null,
                    code: "billing_webhook_unmatched",
                    dedupeKey: "webhook-unmatched:RAZORPAY:evt_1",
                }),
            ],
            skipDuplicates: true,
        });
        // The inbox still records it (org id null since unresolved).
        expect(bweCreate).toHaveBeenCalledWith(
            expect.objectContaining({
                data: [expect.objectContaining({ organizationId: null })],
            }),
        );
    });
});

describe("a month's add-on bought on its own order (stage 9)", () => {
    const charges = () =>
        prisma.subscriptionAddonCharge as unknown as Record<string, jest.Mock>;

    it("holds what the paid order added, once, and never touches merchant payments", async () => {
        const { service } = makeService();
        onSubscription(null);
        bweCreate.mockResolvedValue({ count: 1 });
        charges().findFirst.mockResolvedValueOnce({
            subscriptionId: "sub_1",
            organizationId: "org_1",
        });
        charges().findMany.mockResolvedValueOnce([
            { id: "row_1", addonId: "pack", quantity: 2, status: "SENT" },
        ]);

        const raw = bodyOf({
            type: "order.paid",
            providerSubscriptionId: "order_1",
            status: "ACTIVE",
            phase: "charged",
        });
        const result = await service.handle("razorpay", raw, {
            "x-fake-signature": sign(raw),
        });

        expect(result).toEqual({ status: "processed", changed: true });
        expect(prisma.subscriptionAddon.upsert).toHaveBeenCalledWith(
            expect.objectContaining({
                update: { quantity: { increment: 2 } },
            }),
        );
        expect(charges().updateMany).toHaveBeenCalledWith({
            where: { id: { in: ["row_1"] }, status: "SENT" },
            data: { status: "INVOICED", invoiceId: null },
        });
        expect(prisma.billingAction.createMany).not.toHaveBeenCalled();
        expectNoMerchantAccess();
    });
});
