/**
 * The guard for anything that calls Razorpay's TEST mode by hand (billing
 * map U13): the `*.testmode.spec.ts` suite. Its only keys are the three
 * `SAROH_RAZORPAY_TEST_*` names; the platform key is never read here, and a
 * key id that doesn't start `rzp_test_` stops the run before any call.
 */
import { env } from "../../../env";
import type { ProviderCredentials } from "../../payments/providers/provider.port";

export const TEST_KEY_NAMES = [
    "SAROH_RAZORPAY_TEST_KEY_ID",
    "SAROH_RAZORPAY_TEST_KEY_SECRET",
    "SAROH_RAZORPAY_TEST_WEBHOOK_SECRET",
] as const;

export interface TestModeKeys extends ProviderCredentials {
    /** Only the suite's own checks use it; unset skips them. */
    webhookSecret?: string;
}

/** The test keys, or a throw naming what is missing (never a value). */
export function requireTestModeKeys(
    source: Partial<Record<(typeof TEST_KEY_NAMES)[number], string>> = env,
): TestModeKeys {
    const keyId = source.SAROH_RAZORPAY_TEST_KEY_ID?.trim() ?? "";
    const keySecret = source.SAROH_RAZORPAY_TEST_KEY_SECRET?.trim() ?? "";
    const missing = [
        !keyId && "SAROH_RAZORPAY_TEST_KEY_ID",
        !keySecret && "SAROH_RAZORPAY_TEST_KEY_SECRET",
    ].filter(Boolean);
    if (missing.length) {
        throw new Error(`Test mode needs ${missing.join(" and ")}`);
    }
    if (!keyId.startsWith("rzp_test_")) {
        throw new Error(
            "SAROH_RAZORPAY_TEST_KEY_ID is not a Razorpay test key (rzp_test_…)",
        );
    }
    // An empty value counts as unset.
    const webhookSecret =
        source.SAROH_RAZORPAY_TEST_WEBHOOK_SECRET?.trim() === ""
            ? undefined
            : source.SAROH_RAZORPAY_TEST_WEBHOOK_SECRET?.trim();
    return { keyId, keySecret, webhookSecret };
}

export interface Redacted {
    status?: number;
    code?: string;
    description?: string;
    /** A token refusal over its maximum (`BillingTokenError`). */
    aboveLimit?: true;
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/**
 * What a failed call may print: its HTTP status, Razorpay's error code and
 * description. Headers, bodies, requests and keys are dropped.
 */
export function redact(err: unknown): Redacted {
    if (typeof err !== "object" || err === null) return {};
    const e = err as Record<string, unknown>;
    const inner = (
        typeof e.error === "object" && e.error !== null ? e.error : {}
    ) as Record<string, unknown>;
    const status =
        typeof e.statusCode === "number"
            ? e.statusCode
            : typeof e.status === "number"
              ? e.status
              : undefined;
    // Saroh's own errors: their kind (or outcome) and Razorpay's words.
    const code =
        str(inner.code) ?? str(e.kind) ?? str(e.outcome) ?? str(e.reason);
    const description =
        str(inner.description) ?? str(e.said) ?? str(e.description);
    return {
        ...(status !== undefined ? { status } : {}),
        ...(code ? { code } : {}),
        ...(description ? { description } : {}),
        ...(e.aboveLimit === true ? { aboveLimit: true as const } : {}),
    };
}
