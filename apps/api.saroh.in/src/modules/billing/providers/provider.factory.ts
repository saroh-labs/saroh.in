import type { Provider } from "@nestjs/common";
import { NotFoundException } from "@nestjs/common";

import { FeatureFlagService } from "../../feature-flags/feature-flags.service";

import type {
    BillingProvider,
    BillingProviderFactory,
} from "./billing-provider.port";
import { BILLING_PROVIDER_FACTORY } from "./billing-provider.port";
import { CashfreeBillingProvider } from "./cashfree.provider";
import { razorpayBillingProvider } from "./fake-tokens-stack";

/**
 * Default {@link BillingProviderFactory}: resolves a provider name to its
 * concrete platform adapter. Constructed once; the adapters are stateless (they
 * read Saroh's platform secrets from `process.env` per call), so a single
 * instance is shared. An unknown provider name is a 404.
 */
export class DefaultBillingProviderFactory implements BillingProviderFactory {
    private readonly byName: Map<string, BillingProvider>;

    constructor(providers: BillingProvider[] = defaultProviders()) {
        this.byName = new Map(providers.map((p) => [p.name, p]));
    }

    get(name: string): BillingProvider {
        const provider = this.byName.get(name.toUpperCase());
        if (!provider) {
            throw new NotFoundException(`Unknown billing provider "${name}"`);
        }
        return provider;
    }
}

/**
 * With the flags service, Razorpay also bills by token (billing map U6);
 * `SAROH_TOKENS_FAKE` (test only) puts that on the fake.
 */
export function defaultProviders(
    flags?: Pick<FeatureFlagService, "isEnabled">,
    // Whether the browser stack's fake token provider is on; a spec says.
    fakeOn?: () => boolean,
): BillingProvider[] {
    return [
        razorpayBillingProvider(flags, fakeOn),
        new CashfreeBillingProvider(),
    ];
}

/**
 * Nest provider exposing the {@link BillingProviderFactory} under
 * {@link BILLING_PROVIDER_FACTORY}. Tests construct the services directly with a
 * `FakeBillingProviderFactory` instead.
 */
export const billingProviderFactoryProvider: Provider = {
    provide: BILLING_PROVIDER_FACTORY,
    inject: [FeatureFlagService],
    useFactory: (flags: FeatureFlagService): BillingProviderFactory =>
        new DefaultBillingProviderFactory(defaultProviders(flags)),
};
