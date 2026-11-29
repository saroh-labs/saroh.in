import type { BillingProviderFactory } from "../providers/billing-provider.port";
import { FakeBillingProvider } from "../providers/fake.provider";
import { collectionOf, newCheckoutCollection } from "./collection";
import { tokensForNewCheckout } from "./tokens";

describe("collectionOf", () => {
    it("is the column when it is set", () => {
        expect(
            collectionOf({
                collection: "TOKENS",
                providerSubscriptionId: null,
            }),
        ).toBe("TOKENS");
        expect(
            collectionOf({
                collection: "SUBSCRIPTIONS",
                providerSubscriptionId: "sub_1",
            }),
        ).toBe("SUBSCRIPTIONS");
    });

    it("is SUBSCRIPTIONS for a provider subscription id alone", () => {
        expect(
            collectionOf({ collection: null, providerSubscriptionId: "sub_1" }),
        ).toBe("SUBSCRIPTIONS");
    });

    it("is null when neither is set, or there is no subscription", () => {
        expect(
            collectionOf({ collection: null, providerSubscriptionId: null }),
        ).toBeNull();
        expect(collectionOf(null)).toBeNull();
    });
});

describe("newCheckoutCollection", () => {
    const old = {
        status: "ACTIVE",
        collection: "SUBSCRIPTIONS",
        providerSubscriptionId: "sub_1",
    };
    const neverPaid = {
        status: "ACTIVE",
        collection: null,
        providerSubscriptionId: null,
    };
    const on = { flagOn: true, providerHasTokens: true };

    it("is SUBSCRIPTIONS with the flag off", () => {
        expect(
            newCheckoutCollection({ ...on, flagOn: false, sub: neverPaid }),
        ).toBe("SUBSCRIPTIONS");
    });

    it("is SUBSCRIPTIONS when the provider has no tokens", () => {
        expect(
            newCheckoutCollection({
                ...on,
                providerHasTokens: false,
                sub: neverPaid,
            }),
        ).toBe("SUBSCRIPTIONS");
    });

    it("is SUBSCRIPTIONS for a business on a live old subscription", () => {
        expect(newCheckoutCollection({ ...on, sub: old })).toBe(
            "SUBSCRIPTIONS",
        );
        expect(
            newCheckoutCollection({
                ...on,
                sub: { ...old, collection: null },
            }),
        ).toBe("SUBSCRIPTIONS");
    });

    it("is TOKENS once the old subscription is cancelled", () => {
        expect(
            newCheckoutCollection({
                ...on,
                sub: { ...old, status: "CANCELLED" },
            }),
        ).toBe("TOKENS");
    });

    it("is TOKENS for a business that never paid, or has no subscription", () => {
        expect(newCheckoutCollection({ ...on, sub: neverPaid })).toBe("TOKENS");
        expect(newCheckoutCollection({ ...on, sub: null })).toBe("TOKENS");
    });
});

describe("tokensForNewCheckout", () => {
    const withTokens = new FakeBillingProvider();
    const factory = (p = withTokens): BillingProviderFactory => ({
        get: () => p,
    });
    const db = (
        sub: {
            status: string;
            collection: string | null;
            providerSubscriptionId: string | null;
        } | null,
    ) => ({ subscription: { findUnique: () => Promise.resolve(sub) } });
    const flag = (on: boolean) => ({ isEnabled: () => Promise.resolve(on) });
    const free = {
        status: "ACTIVE",
        collection: null,
        providerSubscriptionId: null,
    };

    it("follows the flag for a business that never paid", async () => {
        const ask = (on: boolean) =>
            tokensForNewCheckout(db(free) as never, "org", factory(), flag(on));
        await expect(ask(true)).resolves.toBe(true);
        await expect(ask(false)).resolves.toBe(false);
    });

    it("stays on tokens with the flag off once a business is on them", async () => {
        await expect(
            tokensForNewCheckout(
                db({ ...free, collection: "TOKENS" }) as never,
                "org",
                factory(),
                flag(false),
            ),
        ).resolves.toBe(true);
    });

    it("keeps a live provider subscription, and a provider with no tokens, on the old path", async () => {
        await expect(
            tokensForNewCheckout(
                db({ ...free, providerSubscriptionId: "sub_1" }) as never,
                "org",
                factory(),
                flag(true),
            ),
        ).resolves.toBe(false);
        const noTokens = Object.assign(new FakeBillingProvider(), {
            tokens: undefined,
        });
        await expect(
            tokensForNewCheckout(
                db(free) as never,
                "org",
                factory(noTokens),
                flag(true),
            ),
        ).resolves.toBe(false);
    });
});
