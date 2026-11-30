import { BillingTokenError } from "./razorpay-tokens";
import { redact, requireTestModeKeys } from "./testmode-guard";

const GOOD = {
    SAROH_RAZORPAY_TEST_KEY_ID: "rzp_test_sample",
    SAROH_RAZORPAY_TEST_KEY_SECRET: "sample_secret_value",
};

describe("requireTestModeKeys", () => {
    it("throws naming the missing names, never a value", () => {
        expect(() => requireTestModeKeys({})).toThrow(
            "Test mode needs SAROH_RAZORPAY_TEST_KEY_ID and SAROH_RAZORPAY_TEST_KEY_SECRET",
        );
        expect(() =>
            requireTestModeKeys({ SAROH_RAZORPAY_TEST_KEY_ID: "rzp_test_x" }),
        ).toThrow(/^Test mode needs SAROH_RAZORPAY_TEST_KEY_SECRET$/);
    });

    it("refuses a live key, and says nothing of it", () => {
        let message = "";
        try {
            requireTestModeKeys({
                ...GOOD,
                SAROH_RAZORPAY_TEST_KEY_ID: "rzp_live_sample",
            });
        } catch (e) {
            message = (e as Error).message;
        }
        expect(message).toMatch(/not a Razorpay test key/);
        expect(message).not.toContain("rzp_live_sample");
        expect(message).not.toContain("sample_secret_value");
    });

    it("returns the test pair, with the webhook secret when set", () => {
        expect(requireTestModeKeys(GOOD)).toEqual({
            keyId: "rzp_test_sample",
            keySecret: "sample_secret_value",
            webhookSecret: undefined,
        });
        expect(
            requireTestModeKeys({
                ...GOOD,
                SAROH_RAZORPAY_TEST_WEBHOOK_SECRET: "whsec_sample",
            }).webhookSecret,
        ).toBe("whsec_sample");
    });

    it("never reads the platform key", () => {
        expect(() =>
            requireTestModeKeys({
                SAROH_RAZORPAY_KEY_ID: "rzp_test_platform",
                SAROH_RAZORPAY_KEY_SECRET: "platform_secret",
            } as never),
        ).toThrow(/Test mode needs/);
    });
});

describe("redact", () => {
    it("keeps status, Razorpay's code and description; drops headers, body and keys", () => {
        const err = {
            statusCode: 400,
            error: {
                code: "BAD_REQUEST_ERROR",
                description: "Amount exceeds maximum amount allowed.",
                metadata: { token_id: "token_sample" },
            },
            headers: { authorization: "Basic c2FtcGxl" },
            body: '{"key":"rzp_test_sample"}',
            config: { auth: { username: "rzp_test_sample" } },
        };
        expect(redact(err)).toEqual({
            status: 400,
            code: "BAD_REQUEST_ERROR",
            description: "Amount exceeds maximum amount allowed.",
        });
        expect(JSON.stringify(redact(err))).not.toMatch(/rzp_|Basic|token_/);
    });

    it("keeps a token refusal's kind, words and aboveLimit", () => {
        const err = new BillingTokenError("REFUSED", "over the token", true);
        expect(redact(err)).toMatchObject({
            code: "REFUSED",
            aboveLimit: true,
        });
    });

    it("answers {} for anything that isn't an object", () => {
        expect(redact("rzp_test_sample")).toEqual({});
        expect(redact(undefined)).toEqual({});
    });
});
