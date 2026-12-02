import { parseEnv } from "../env";

/**
 * A deployed API (NODE_ENV=production) refuses to boot without the
 * addresses it puts in customers' and staff's emails, and its sender
 * (plan 2026-10-05-001 KTD-2). Unset, they used to fall back to production's
 * sites from any host.
 */
const BASE = { DATABASE_URL: "postgresql://u:p@localhost:5432/saroh-test" };
const DEPLOYED = {
    ...BASE,
    NODE_ENV: "production",
    RENDERER_URL: "https://saroh.app",
    APP_URL: "https://app.saroh.in",
    EMAIL_FROM: "Saroh <noreply@saroh.in>",
    ANALYTICS_IP_SALT: "a-test-salt",
    SMTP_HOST: "email-smtp.example.test",
    SMTP_USER: "user",
    SMTP_PASS: "pass",
};

const missing = (source: Record<string, string | undefined>) => {
    const parsed = parseEnv(source);
    return parsed.success
        ? []
        : parsed.error.issues.map((issue) => issue.path.join("."));
};

describe("the API's environment", () => {
    it("boots in production with its addresses and sender", () => {
        expect(missing(DEPLOYED)).toEqual([]);
    });

    it("refuses production without each of them, by name", () => {
        expect(
            missing({
                ...DEPLOYED,
                RENDERER_URL: undefined,
                APP_URL: undefined,
                EMAIL_FROM: undefined,
                ANALYTICS_IP_SALT: undefined,
                SMTP_HOST: undefined,
                SMTP_USER: undefined,
                SMTP_PASS: undefined,
            }),
        ).toEqual([
            "RENDERER_URL",
            "APP_URL",
            "EMAIL_FROM",
            "ANALYTICS_IP_SALT",
            "SMTP_USER",
            "SMTP_PASS",
        ]);
    });

    // 07 F11: the mailer also reads the older names, and sends through
    // Gmail with no host; an environment that mails today must still boot.
    it("boots in production with the mailer's older names, and no host", () => {
        expect(
            missing({
                ...DEPLOYED,
                EMAIL_FROM: undefined,
                SENDER_EMAIL_ID: "noreply@example.test",
                SMTP_HOST: undefined,
                SMTP_USER: undefined,
                SMTP_PASS: undefined,
                USER_ACCOUNT: "user",
                USER_PASSWORD: "pass",
            }),
        ).toEqual([]);
    });

    // 03-L8: a base URL left set would send Saroh's provider keys there.
    it("refuses the messaging providers' base URLs in production", () => {
        expect(
            missing({
                ...DEPLOYED,
                META_GRAPH_BASE_URL: "https://stub.example.com",
                MSG91_BASE_URL: "https://stub.example.com",
            }),
        ).toEqual(["META_GRAPH_BASE_URL", "MSG91_BASE_URL"]);
        expect(
            missing({
                ...BASE,
                NODE_ENV: "test",
                META_GRAPH_BASE_URL: "https://stub.example.com",
            }),
        ).toEqual([]);
    });

    it("refuses the link preview's test-only hosts in production", () => {
        expect(
            missing({ ...DEPLOYED, LINK_PREVIEW_TEST_HOSTS: "localhost" }),
        ).toEqual(["LINK_PREVIEW_TEST_HOSTS"]);
        expect(
            missing({
                ...BASE,
                NODE_ENV: "test",
                LINK_PREVIEW_TEST_HOSTS: "localhost",
            }),
        ).toEqual([]);
    });

    // Billing map U13: the dev tools switch and the test-mode keys.
    it("parses the dev tools switch and the test-mode keys, never required", () => {
        expect(
            missing({
                ...DEPLOYED,
                SAROH_BILLING_DEV_TOOLS: "on",
                SAROH_RAZORPAY_TEST_KEY_ID: "rzp_test_sample",
                SAROH_RAZORPAY_TEST_KEY_SECRET: "sample",
                SAROH_RAZORPAY_TEST_WEBHOOK_SECRET: "sample",
            }),
        ).toEqual([]);
        expect(
            missing({ ...DEPLOYED, SAROH_BILLING_DEV_TOOLS: "off" }),
        ).toEqual([]);
        expect(missing(DEPLOYED)).toEqual([]);
        expect(missing({ ...BASE, SAROH_BILLING_DEV_TOOLS: "yes" })).toEqual([
            "SAROH_BILLING_DEV_TOOLS",
        ]);
    });

    it("refuses the Stripe fake in production", () => {
        expect(missing({ ...DEPLOYED, STRIPE_FAKE: "1" })).toEqual([
            "STRIPE_FAKE",
        ]);
        expect(
            missing({ ...BASE, NODE_ENV: "test", STRIPE_FAKE: "1" }),
        ).toEqual([]);
    });

    it("refuses the fake Saroh token provider in production", () => {
        expect(missing({ ...DEPLOYED, SAROH_TOKENS_FAKE: "1" })).toEqual([
            "SAROH_TOKENS_FAKE",
        ]);
        expect(
            missing({ ...BASE, NODE_ENV: "test", SAROH_TOKENS_FAKE: "1" }),
        ).toEqual([]);
    });

    it("refuses Saroh Social's fake Meta in production", () => {
        expect(missing({ ...DEPLOYED, SOCIAL_FAKE: "1" })).toEqual([
            "SOCIAL_FAKE",
        ]);
        expect(
            missing({ ...BASE, NODE_ENV: "test", SOCIAL_FAKE: "1" }),
        ).toEqual([]);
    });

    it("refuses the Ask AI fake in production", () => {
        expect(missing({ ...DEPLOYED, AI_PROVIDER_FAKE: "1" })).toEqual([
            "AI_PROVIDER_FAKE",
        ]);
        expect(
            missing({ ...BASE, NODE_ENV: "test", AI_PROVIDER_FAKE: "1" }),
        ).toEqual([]);
    });

    it("refuses the custom domains' fakes in production", () => {
        expect(missing({ ...DEPLOYED, DOMAIN_HOSTING_FAKE: "1" })).toEqual([
            "DOMAIN_HOSTING_FAKE",
        ]);
        expect(
            missing({ ...BASE, NODE_ENV: "test", DOMAIN_HOSTING_FAKE: "1" }),
        ).toEqual([]);
        // Only `1` turns them on; anything else is a mistake, said at boot.
        expect(
            missing({ ...BASE, NODE_ENV: "test", DOMAIN_HOSTING_FAKE: "yes" }),
        ).toEqual(["DOMAIN_HOSTING_FAKE"]);
    });

    it("lets development and tests go without them", () => {
        expect(missing({ ...BASE, NODE_ENV: "development" })).toEqual([]);
        expect(missing({ ...BASE, NODE_ENV: "test" })).toEqual([]);
    });

    it("defaults Cashfree to production and takes sandbox", () => {
        const live = parseEnv(DEPLOYED);
        const test = parseEnv({ ...DEPLOYED, CASHFREE_ENV: "sandbox" });
        expect(live.success && live.data.CASHFREE_ENV).toBe("production");
        expect(test.success && test.data.CASHFREE_ENV).toBe("sandbox");
        expect(parseEnv({ ...DEPLOYED, CASHFREE_ENV: "live" }).success).toBe(
            false,
        );
    });
});

describe("the export series' prefix (stage 9, KTD6)", () => {
    it("starts without the export settings: an export invoice is refused instead (owner, 8 Nov 2026)", () => {
        expect(parseEnv(DEPLOYED).success).toBe(true);
    });

    it("refuses India's prefix, the default included, and a long one", () => {
        expect(
            parseEnv({ ...BASE, SAROH_INVOICE_PREFIX_GLOBAL: "SA" }).success,
        ).toBe(false);
        expect(
            parseEnv({
                ...BASE,
                SAROH_INVOICE_PREFIX: "TX",
                SAROH_INVOICE_PREFIX_GLOBAL: "TX",
            }).success,
        ).toBe(false);
        expect(
            parseEnv({ ...BASE, SAROH_INVOICE_PREFIX_GLOBAL: "TOOLONG" })
                .success,
        ).toBe(false);
        expect(
            parseEnv({ ...BASE, SAROH_INVOICE_PREFIX_GLOBAL: "GX" }).success,
        ).toBe(true);
    });

    // Global's media bucket (owner, 22 Nov 2026): all four or none.
    describe("Global's media bucket", () => {
        const GLOBAL = {
            R2_ENDPOINT: "https://account.r2.example.test",
            R2_GLOBAL_BUCKET: "global-media",
            R2_GLOBAL_PUBLIC_BASE_URL: "https://media.example.test",
            R2_GLOBAL_ACCESS_KEY_ID: "id",
            R2_GLOBAL_SECRET_ACCESS_KEY: "secret",
        };

        it("boots with none of them, as development, local and CI do", () => {
            expect(missing(BASE)).toEqual([]);
        });

        it("boots with all four and the endpoint", () => {
            expect(missing({ ...BASE, ...GLOBAL })).toEqual([]);
        });

        it("refuses a partial set, naming each one missing", () => {
            expect(
                missing({
                    ...BASE,
                    R2_GLOBAL_BUCKET: "global-media",
                    R2_GLOBAL_ACCESS_KEY_ID: "id",
                }),
            ).toEqual([
                "R2_GLOBAL_PUBLIC_BASE_URL",
                "R2_GLOBAL_SECRET_ACCESS_KEY",
                "R2_ENDPOINT",
            ]);
            expect(
                missing({ ...BASE, ...GLOBAL, R2_GLOBAL_BUCKET: undefined }),
            ).toEqual(["R2_GLOBAL_BUCKET"]);
        });
    });
});
