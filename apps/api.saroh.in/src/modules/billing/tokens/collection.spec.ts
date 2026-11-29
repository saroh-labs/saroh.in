import { collectionOf, newCheckoutCollection } from "./collection";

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
