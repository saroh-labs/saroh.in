import type { RunMarks } from "../../../common/test-run";
import { isTestRun } from "../../../common/test-run";
import { declaredNodeEnv, env } from "../../../env";
import type { FeatureFlagService } from "../../feature-flags/feature-flags.service";
import type { BillingProvider } from "./billing-provider.port";
import { FakeBillingTokens } from "./fake-tokens";
import { FakeProviderCustomers } from "./fake.provider";
import { RazorpayBillingProvider } from "./razorpay.provider";

/**
 * The test-only switch that runs Saroh's own bills on tokens on the fake
 * token provider (billing map U11's browser journeys, `E2E_SAROH_TOKENS`):
 * `SAROH_TOKENS_FAKE=1` registers {@link StackTokensRazorpay} in place of
 * Razorpay's adapter, so the browser stack sets up autopay, takes a bill's
 * payment and confirms it without calling Razorpay.
 *
 * Two locks, as `STRIPE_FAKE` has: the API refuses to boot with it under
 * NODE_ENV=production (`env.ts`), and it is honoured only in a test run
 * (`common/test-run.ts`).
 */
export function sarohTokensFakeAllowed(
    value: string | undefined,
    run: RunMarks,
): boolean {
    return value === "1" && isTestRun(run);
}

/** Whether this process runs Saroh's token billing on the fake. */
export function sarohTokensFakeOn(): boolean {
    return sarohTokensFakeAllowed(env.SAROH_TOKENS_FAKE, {
        nodeEnvs: [declaredNodeEnv, env.NODE_ENV],
        ci: env.CI,
    });
}

/**
 * The stack's webhook secret: a public test value, so a browser spec can
 * sign the events Razorpay would send after the window (the token's
 * payment and its confirmation). Never a real secret.
 */
export const STACK_WEBHOOK_SECRET = "whsec_stack_sample_only";

/**
 * Razorpay's adapter with Saroh's token billing, its customers and its
 * window's key swapped for fakes (`FakeBillingTokens` in its stack mode:
 * a signed return pays). Everything else is the real adapter's, as on
 * the stack today.
 */
export class StackTokensRazorpay extends RazorpayBillingProvider {
    override readonly tokens: FakeBillingTokens;
    override readonly customers = new FakeProviderCustomers();

    constructor(flags?: Pick<FeatureFlagService, "isEnabled">) {
        super(flags);
        this.tokens = new FakeBillingTokens();
        this.tokens.paysOnReturn = true;
    }

    override publicKey(): string | null {
        return "fake_key";
    }

    protected override webhookSecretOrNull(): string | null {
        return STACK_WEBHOOK_SECRET;
    }
}

/** Razorpay's adapter for this process: the stack's fake, or the real one. */
export function razorpayBillingProvider(
    flags?: Pick<FeatureFlagService, "isEnabled">,
    fakeOn: () => boolean = sarohTokensFakeOn,
): BillingProvider {
    return fakeOn()
        ? new StackTokensRazorpay(flags)
        : new RazorpayBillingProvider(flags);
}
