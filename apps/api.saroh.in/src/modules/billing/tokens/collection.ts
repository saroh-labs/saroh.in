/**
 * How a business pays Saroh (billing map U5): on a provider subscription
 * (`SUBSCRIPTIONS`, the old path) or on Saroh's own bills charged to a
 * token (`TOKENS`). The switch points read it only through `collectionOf`
 * (pinned by `seams.spec.ts`).
 */
import type { Collection } from "./values";

/**
 * The subscription's collection: the column; else `SUBSCRIPTIONS` when a
 * provider subscription id is set (a row from before the column); else
 * null (never paid). Never throws.
 */
export function collectionOf(
    sub: {
        collection: string | null;
        providerSubscriptionId: string | null;
    } | null,
): Collection | null {
    if (!sub) return null;
    if (sub.collection === "SUBSCRIPTIONS" || sub.collection === "TOKENS") {
        return sub.collection;
    }
    return sub.providerSubscriptionId ? "SUBSCRIPTIONS" : null;
}

/**
 * Where a new checkout goes: `SUBSCRIPTIONS` while the flag is off, when
 * the provider can't hold tokens, or while the business is still on a live
 * provider subscription; `TOKENS` otherwise.
 */
export function newCheckoutCollection(input: {
    flagOn: boolean;
    providerHasTokens: boolean;
    sub: {
        status: string;
        collection: string | null;
        providerSubscriptionId: string | null;
    } | null;
}): "TOKENS" | "SUBSCRIPTIONS" {
    if (!input.flagOn || !input.providerHasTokens) return "SUBSCRIPTIONS";
    const liveOld =
        input.sub !== null &&
        input.sub.status !== "CANCELLED" &&
        collectionOf(input.sub) === "SUBSCRIPTIONS";
    return liveOld ? "SUBSCRIPTIONS" : "TOKENS";
}
