import "server-only";

import { createHmac } from "node:crypto";
import { isIP } from "node:net";

import { headers } from "next/headers";

import { env } from "@/env";

/**
 * The signed relay on a Saroh bill's pay link calls (billing map U8, R35).
 *
 * `/pay/[token]` reaches the API's `public/billing/pay/*` from this server,
 * so the API's per-caller limit would count every visitor as one. Each call
 * therefore carries the visitor's address in `x-saroh-relay`, the header the
 * API already trusts from saroh.app and saroh.in (ADR-011), signed with the
 * secret they share (`SITE_RELAY_SECRET`):
 *
 *     v1.<unix seconds>.<base64url(address)>.<base64url(host)>.<base64url(sig)>
 *
 * with `sig` = HMAC-SHA256 over `v1\n<seconds>\n<address>\n<host>`: the
 * API's `signSiteRelay` (`site-accounts/site-relay.ts`). The test pins the
 * same vector as saroh.app's and the API's. A relay that doesn't check
 * counts this server instead (`visitorKey`), so forging one buys nothing.
 *
 * The address comes only from Cloudflare's `cf-connecting-ip`, which a
 * visitor can't write; without it (local, CI) no relay is sent.
 */
export const RELAY_HEADER = "x-saroh-relay";
const VERSION = "v1";

/** The API's development fallback (`site-secrets.ts`); development and test only. */
const DEV_RELAY_SECRET =
    "saroh-dev-insecure-site-relay-secret-not-for-production";

const b64 = (value: string | Buffer) =>
    Buffer.from(value).toString("base64url");

/** The header value for one call. */
export function signRelay(
    input: { address: string; host: string; now?: number },
    secret: string,
): string {
    const seconds = String(Math.floor((input.now ?? Date.now()) / 1000));
    const bare = input.host.trim().toLowerCase().split(":")[0] ?? "";
    const host = bare.endsWith(".") ? bare.slice(0, -1) : bare;
    const sig = createHmac("sha256", secret)
        .update(`${VERSION}\n${seconds}\n${input.address}\n${host}`)
        .digest();
    return [VERSION, seconds, b64(input.address), b64(host), b64(sig)].join(
        ".",
    );
}

/** The secret to sign with, or null where there is none to use. */
export function relaySecret(
    configured: string | undefined,
    nodeEnv: string | undefined,
): string | null {
    if (configured) return configured;
    if (nodeEnv === "development" || nodeEnv === "test")
        return DEV_RELAY_SECRET;
    return null;
}

let warned = false;

/** The relay for these request headers, or none (no address, or no secret). */
export function relayFor(
    h: Pick<Headers, "get">,
    secret: string | null,
    now?: number,
): Record<string, string> {
    const raw = h.get("cf-connecting-ip")?.trim();
    const address = raw && isIP(raw) !== 0 ? raw : null;
    const host = h.get("host");
    if (!address || !host) return {};
    if (!secret) {
        if (!warned) {
            warned = true;
            console.error(
                "site_relay_secret_missing: payment link visitors share one limit (SITE_RELAY_SECRET)",
            );
        }
        return {};
    }
    return { [RELAY_HEADER]: signRelay({ address, host, now }, secret) };
}

/** This request's relay, for a call to the API's pay link routes. */
export async function payRelayHeaders(): Promise<Record<string, string>> {
    return relayFor(
        await headers(),
        relaySecret(env.SITE_RELAY_SECRET, env.NODE_ENV),
    );
}
