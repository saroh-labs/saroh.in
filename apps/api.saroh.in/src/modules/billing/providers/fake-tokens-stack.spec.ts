/**
 * The test-only SAROH_TOKENS_FAKE switch (billing map U13 follow-up): the
 * browser stack's Saroh bills on the fake token provider. Never under a
 * declared production, and a signed window return is the payment only in
 * the stack's mode. Sample figures only.
 */
import { FakeBillingTokens, fakeReturnSignature } from "./fake-tokens";
import {
    razorpayBillingProvider,
    sarohTokensFakeAllowed,
    StackTokensRazorpay,
} from "./fake-tokens-stack";
import { RazorpayBillingProvider } from "./razorpay.provider";

describe("SAROH_TOKENS_FAKE: only in a test run", () => {
    it("is on for `1` under Jest or on the CI browser stack", () => {
        expect(
            sarohTokensFakeAllowed("1", { nodeEnvs: ["test", "test"] }),
        ).toBe(true);
        expect(
            sarohTokensFakeAllowed("1", {
                nodeEnvs: [undefined, "development"],
                ci: "1",
            }),
        ).toBe(true);
    });

    it("is refused under production, outside a test run, and unset", () => {
        expect(
            sarohTokensFakeAllowed("1", {
                nodeEnvs: ["production", "production"],
                ci: "true",
            }),
        ).toBe(false);
        expect(
            sarohTokensFakeAllowed("1", {
                nodeEnvs: [undefined, "production"],
                ci: "1",
            }),
        ).toBe(false);
        expect(
            sarohTokensFakeAllowed("1", {
                nodeEnvs: ["development", "development"],
            }),
        ).toBe(false);
        expect(
            sarohTokensFakeAllowed(undefined, { nodeEnvs: ["test", "test"] }),
        ).toBe(false);
    });

    it("the factory picks the real adapter unless the switch is on", () => {
        const real = razorpayBillingProvider(undefined, () => false);
        expect(real).toBeInstanceOf(RazorpayBillingProvider);
        expect(real).not.toBeInstanceOf(StackTokensRazorpay);
        const fake = razorpayBillingProvider(undefined, () => true);
        expect(fake).toBeInstanceOf(StackTokensRazorpay);
        expect(fake.name).toBe("RAZORPAY");
        expect(fake.publicKey?.()).toBe("fake_key");
        expect(fake.customers?.configured()).toBe(true);
        expect(fake.tokens).toBeInstanceOf(FakeBillingTokens);
    });
});

describe("the fake's stack mode: a signed return pays", () => {
    const bill = {
        organizationId: "org_1",
        billId: "cbill",
        attempt: 1,
        amountPaise: 9_824,
        currency: "INR",
    };

    it("is off by default: a return alone pays nothing", async () => {
        const tokens = new FakeBillingTokens();
        const { providerOrderId } = await tokens.createBillOrder(bill);
        await tokens.verifyReturn({
            providerOrderId,
            providerPaymentId: "pay_1",
            signature: fakeReturnSignature(providerOrderId, "pay_1"),
        });
        await expect(
            tokens.findCharge({ organizationId: "org_1", providerOrderId }),
        ).resolves.toMatchObject({ status: "NONE" });
    });

    it("a signed return pays the bill order for its amount; a forged one doesn't", async () => {
        const tokens = new FakeBillingTokens();
        tokens.paysOnReturn = true;
        const { providerOrderId } = await tokens.createBillOrder(bill);
        await expect(
            tokens.verifyReturn({
                providerOrderId,
                providerPaymentId: "pay_1",
                signature: "0".repeat(64),
            }),
        ).resolves.toBe(false);
        await expect(
            tokens.findCharge({ organizationId: "org_1", providerOrderId }),
        ).resolves.toMatchObject({ status: "NONE" });
        await expect(
            tokens.verifyReturn({
                providerOrderId,
                providerPaymentId: "pay_1",
                signature: fakeReturnSignature(providerOrderId, "pay_1"),
            }),
        ).resolves.toBe(true);
        await expect(
            tokens.findCharge({ organizationId: "org_1", providerOrderId }),
        ).resolves.toEqual({
            status: "SUCCEEDED",
            providerPaymentId: "pay_1",
            amountPaise: 9_824,
            currency: "INR",
        });
    });

    it("a signed return on a setup pays its first payment and approves the token", async () => {
        const tokens = new FakeBillingTokens();
        tokens.paysOnReturn = true;
        const { setupOrderId } = await tokens.createSetup({
            organizationId: "org_1",
            purpose: { billId: "cbill", attempt: 1 },
            method: "UPI",
            providerCustomerId: "cust_fake",
            customerPhone: null,
            firstAmountPaise: 9_824,
            maxAmountPaise: 15_000,
            startAt: new Date("2030-08-01T00:00:00.000Z"),
            description: "Saroh bill",
        });
        await tokens.verifyReturn({
            providerOrderId: setupOrderId,
            providerPaymentId: "pay_2",
            signature: fakeReturnSignature(setupOrderId, "pay_2"),
        });
        await expect(
            tokens.findCharge({
                organizationId: "org_1",
                providerOrderId: setupOrderId,
            }),
        ).resolves.toMatchObject({ status: "SUCCEEDED", amountPaise: 9_824 });
        await expect(
            tokens.getToken({
                organizationId: "org_1",
                providerCustomerId: "cust_fake",
                providerTokenId: null,
                setupOrderId,
            }),
        ).resolves.toMatchObject({ status: "ACTIVE" });
    });
});
