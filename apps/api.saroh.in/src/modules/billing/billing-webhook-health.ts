import type { HealthStore } from "../messaging/whatsapp-signin-health";
import {
    MemoryHealthStore,
    RedisHealthStore,
} from "../messaging/whatsapp-signin-health";
import { sharedRedis } from "../rate-limits/redis-client";

/**
 * Saroh's billing webhooks refused for their signature (billing map U9),
 * counted in 15-minute buckets (Redis; this process's memory without it)
 * so U14's Health row `billing-webhook-signatures` reads the last hour.
 * The `whatsapp-signin-health.ts` shape. Counting never fails a webhook.
 */

export type SignatureFailure = "bad" | "missing_secret";

const MINUTE_MS = 60_000;
const WINDOW_MS = 15 * MINUTE_MS;
const KEEP_MS = 2 * 60 * MINUTE_MS;
const KEY = "billing-webhook-sig";

let shared: HealthStore | undefined;
/** Billing's health store: Redis when there is one, this process's memory without. */
export function billingHealthStore(): HealthStore {
    if (!shared) {
        const redis = sharedRedis();
        shared = redis ? new RedisHealthStore(redis) : new MemoryHealthStore();
    }
    return shared;
}

const bucket = (now: number) => `${KEY}:w:${Math.floor(now / WINDOW_MS)}`;

/** One webhook refused for its signature. Never throws. */
export async function noteSignatureFailure(
    reason: SignatureFailure,
    now = Date.now(),
    store: HealthStore = billingHealthStore(),
): Promise<void> {
    try {
        await store.hincr(bucket(now), reason, KEEP_MS);
    } catch {
        // Health counting never fails the webhook.
    }
}

/** Refusals in the last hour (the last four 15-minute buckets). */
export async function signatureFailuresInWindow(
    now = Date.now(),
    store: HealthStore = billingHealthStore(),
): Promise<{ bad: number; missingSecret: number }> {
    let bad = 0;
    let missingSecret = 0;
    for (let i = 0; i < 4; i++) {
        const counts = await store.hgetall(bucket(now - i * WINDOW_MS));
        bad += Number(counts.bad) || 0;
        missingSecret += Number(counts.missing_secret) || 0;
    }
    return { bad, missingSecret };
}
