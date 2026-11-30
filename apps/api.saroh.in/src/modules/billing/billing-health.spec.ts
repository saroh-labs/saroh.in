const db = {
    subscription: { count: jest.fn() },
    job: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn() },
    sarohMandate: { findMany: jest.fn() },
    sarohBill: { count: jest.fn(), findMany: jest.fn() },
    sarohCharge: { count: jest.fn() },
    billingWebhookEvent: { count: jest.fn() },
    billingAction: { count: jest.fn() },
};
const missing = jest.fn();
const send = jest.fn();

jest.mock("@saroh/database", () => ({ prisma: db }));
jest.mock("../../env", () => ({ env: {} }));
jest.mock("./tokens/money-check", () => ({ renewalsWithoutBill: missing }));
jest.mock("./tokens/renewal.job", () => ({
    BILLING_RENEWAL_SWEEP_TYPE: "billing.renewal.sweep",
}));
jest.mock("./billing-reconcile.job", () => ({
    BILLING_RECONCILE_TYPE: "billing.reconcile",
}));
jest.mock("./billing-alert", () => ({ billingAlerts: () => ({ send }) }));
jest.mock("../rate-limits/redis-client", () => ({ sharedRedis: () => null }));

import { Logger } from "@nestjs/common";

import {
    alertFailedBillingRows,
    sarohAutopay,
    sarohBillingKeys,
    sarohMoney,
    sarohPaymentDue,
    sarohRenewals,
    webhookSignatures,
    webhooksQuiet,
} from "./billing-health";

const NOW = new Date("2030-07-10T06:00:00Z");
const MIN = 60_000;

beforeEach(() => {
    jest.resetAllMocks();
    missing.mockResolvedValue([]);
    db.job.count.mockResolvedValue(0);
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
});

describe("saroh-renewals", () => {
    it("is not measured before any business is on tokens", async () => {
        db.subscription.count.mockResolvedValue(0);
        await expect(sarohRenewals(NOW)).resolves.toMatchObject({
            state: "unmeasured",
        });
    });

    it("fails with no waiting run, a failed last run, or a renewal due without a bill", async () => {
        db.subscription.count.mockResolvedValue(3);
        db.job.findFirst.mockResolvedValue(null);
        await expect(sarohRenewals(NOW)).resolves.toMatchObject({
            state: "failed",
            action: {
                consoleHref: "/operations/jobs?type=billing.renewal.sweep",
            },
        });

        db.job.findFirst
            .mockResolvedValueOnce({ runAt: NOW })
            .mockResolvedValueOnce({ status: "FAILED" });
        await expect(sarohRenewals(NOW)).resolves.toMatchObject({
            state: "failed",
            summary: "The last renewal run failed.",
        });

        db.job.findFirst
            .mockResolvedValueOnce({ runAt: NOW })
            .mockResolvedValueOnce({ status: "DONE" });
        missing.mockResolvedValue([{ subscriptionId: "s" }]);
        await expect(sarohRenewals(NOW)).resolves.toMatchObject({
            state: "failed",
            summary: expect.stringMatching(/1 renewal is due within two days/),
        });
        // Asked two days ahead, less two hours (the T-2 charge).
        expect(missing).toHaveBeenLastCalledWith(
            new Date(NOW.getTime() + 46 * 60 * MIN),
        );
    });

    it("warns when the waiting run is over 30 minutes late, else ok", async () => {
        db.subscription.count.mockResolvedValue(1);
        db.job.findFirst
            .mockResolvedValueOnce({
                runAt: new Date(NOW.getTime() - 31 * MIN),
            })
            .mockResolvedValueOnce({ status: "DONE" });
        await expect(sarohRenewals(NOW)).resolves.toMatchObject({
            state: "warn",
        });
        db.job.findFirst
            .mockResolvedValueOnce({ runAt: new Date(NOW.getTime() - 5 * MIN) })
            .mockResolvedValueOnce({ status: "DONE" });
        await expect(sarohRenewals(NOW)).resolves.toMatchObject({
            state: "ok",
        });
    });
});

describe("saroh-autopay", () => {
    const setup = (method: string, status: string, activated: boolean) => ({
        method,
        status,
        activatedAt: activated ? NOW : null,
        setupExpiresAt: new Date(NOW.getTime() - MIN),
    });

    it("warns above 30% refused or unconfirmed with 5 or more setups, per method", async () => {
        db.sarohMandate.findMany.mockResolvedValue([
            setup("UPI", "ACTIVE", true),
            setup("UPI", "ACTIVE", true),
            setup("UPI", "ACTIVE", true),
            setup("UPI", "FAILED", false),
            setup("UPI", "PENDING", false),
            setup("CARD", "FAILED", false),
        ]);
        await expect(sarohAutopay(NOW)).resolves.toMatchObject({
            state: "warn",
            summary: expect.stringContaining("UPI 5/3/2, card 1/0/1"),
        });
    });

    it("stays ok under 5 setups, and is unmeasured with none", async () => {
        db.sarohMandate.findMany.mockResolvedValue([
            setup("CARD", "FAILED", false),
            setup("CARD", "FAILED", false),
        ]);
        await expect(sarohAutopay(NOW)).resolves.toMatchObject({ state: "ok" });
        db.sarohMandate.findMany.mockResolvedValue([]);
        await expect(sarohAutopay(NOW)).resolves.toMatchObject({
            state: "unmeasured",
        });
    });
});

describe("saroh-payment-due", () => {
    it("warns when over 20% of 5 or more of today's renewals failed, and sums by age", async () => {
        db.sarohBill.count
            .mockResolvedValueOnce(5) // today's renewals
            .mockResolvedValueOnce(2) // failed
            .mockResolvedValueOnce(1); // lapse within 7 days
        db.sarohBill.findMany.mockResolvedValue([
            { payBy: NOW },
            { payBy: new Date(NOW.getTime() - 4 * 24 * 60 * MIN) },
        ]);
        await expect(sarohPaymentDue(NOW)).resolves.toMatchObject({
            state: "warn",
            summary:
                "2 due now (0–2 days 1, 3–5 days 1, 6–7 days 0); 1 lapse to Free within 7 days; 2 of today's 5 renewals failed.",
        });
    });

    it("stays ok with too few renewals to judge", async () => {
        db.sarohBill.count
            .mockResolvedValueOnce(4)
            .mockResolvedValueOnce(4)
            .mockResolvedValueOnce(0);
        db.sarohBill.findMany.mockResolvedValue([]);
        await expect(sarohPaymentDue(NOW)).resolves.toMatchObject({
            state: "ok",
        });
    });
});

describe("saroh-money", () => {
    const report = (at: Date) => ({
        payload: {
            money: {
                at: at.toISOString(),
                day: "2030-07-09",
                raised: 0,
                failed: 0,
                counts: { due: 2, billed: 3, captured: 4, invoiced: 4 },
            },
        },
    });

    it("fails when the check didn't run in 26 hours", async () => {
        db.job.findMany.mockResolvedValue([
            report(new Date(NOW.getTime() - 27 * 60 * MIN)),
        ]);
        await expect(sarohMoney(NOW)).resolves.toMatchObject({
            state: "failed",
        });
    });

    it("warns on an open row from it, else ok with yesterday's counts", async () => {
        db.job.findMany.mockResolvedValue([{ payload: {} }, report(NOW)]);
        db.billingAction.count.mockResolvedValue(1);
        await expect(sarohMoney(NOW)).resolves.toMatchObject({
            state: "warn",
        });
        db.billingAction.count.mockResolvedValue(0);
        await expect(sarohMoney(NOW)).resolves.toEqual({
            state: "ok",
            summary:
                "Nothing to act on. 2030-07-09: 2 renewals due, 3 bills, 4 payments captured, 4 invoiced.",
        });
    });

    it("is unmeasured before its first run", async () => {
        db.job.findMany.mockResolvedValue([{ payload: {} }]);
        await expect(sarohMoney(NOW)).resolves.toMatchObject({
            state: "unmeasured",
        });
    });
});

describe("saroh-billing-keys", () => {
    const keys =
        (id: string | undefined, all = true) =>
        (name: string) =>
            name === "SAROH_RAZORPAY_KEY_ID" ? id : all ? "set" : undefined;

    it("fails on a test key in production and a live key elsewhere, never printing it", () => {
        const test = "rzp_test_SECRETPART";
        const prod = sarohBillingKeys(false, keys(test), true);
        expect(prod.state).toBe("failed");
        expect(prod.summary).not.toContain("SECRETPART");
        const live = "rzp_live_SECRETPART";
        const dev = sarohBillingKeys(false, keys(live), false);
        expect(dev.state).toBe("failed");
        expect(dev.summary).not.toContain("SECRETPART");
    });

    it("fails when token billing is on and a key is missing", () => {
        expect(
            sarohBillingKeys(true, keys("rzp_test_x", false), false),
        ).toMatchObject({ state: "failed" });
    });

    it("says live or test when they match", () => {
        expect(sarohBillingKeys(true, keys("rzp_live_x"), true)).toEqual({
            state: "ok",
            summary: "live",
        });
        expect(sarohBillingKeys(false, keys("rzp_test_x"), false)).toEqual({
            state: "ok",
            summary: "test",
        });
    });
});

describe("billing-webhook-signatures", () => {
    const read = (bad: number, missingSecret: number) => async () => ({
        bad,
        missingSecret,
    });
    it("warns on bad signatures however many (anyone can post junk), fails only on a missing secret", async () => {
        await expect(webhookSignatures(NOW, read(0, 0))).resolves.toMatchObject(
            { state: "ok" },
        );
        await expect(webhookSignatures(NOW, read(1, 0))).resolves.toMatchObject(
            { state: "warn" },
        );
        await expect(
            webhookSignatures(NOW, read(500, 0)),
        ).resolves.toMatchObject({ state: "warn" });
        await expect(webhookSignatures(NOW, read(0, 1))).resolves.toMatchObject(
            { state: "failed" },
        );
    });
});

describe("billing-webhooks-quiet", () => {
    it("warns on a capture in a day with no Razorpay billing webhook", async () => {
        db.sarohCharge.count.mockResolvedValue(1);
        db.billingWebhookEvent.count.mockResolvedValue(0);
        await expect(webhooksQuiet(NOW)).resolves.toMatchObject({
            state: "warn",
            action: { consoleHref: "/operations/webhooks" },
        });
        db.billingWebhookEvent.count.mockResolvedValue(3);
        await expect(webhooksQuiet(NOW)).resolves.toMatchObject({
            state: "ok",
        });
    });
});

describe("alertFailedBillingRows", () => {
    it("emails each failed row by its key, and nothing for the rest", async () => {
        db.subscription.count.mockResolvedValue(2);
        db.job.findFirst.mockResolvedValue(null); // saroh-renewals fails
        db.job.findMany.mockResolvedValue([]);
        db.sarohMandate.findMany.mockResolvedValue([]);
        db.sarohBill.count.mockResolvedValue(0);
        db.sarohBill.findMany.mockResolvedValue([]);
        db.sarohCharge.count.mockResolvedValue(0);
        db.billingWebhookEvent.count.mockResolvedValue(0);
        const mail = jest.fn(async () => 1);
        const failed = await alertFailedBillingRows(
            { isEnabled: async () => false },
            NOW,
            mail,
        );
        const codes = (mail.mock.calls as unknown as [{ code: string }][]).map(
            (c) => c[0].code,
        );
        expect(codes).toContain("saroh-renewals");
        expect(codes).not.toContain("saroh-autopay");
        expect(failed).toBe(codes.length);
    });
});
