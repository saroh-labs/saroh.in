import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: vi.fn() }));

import { RELAY_HEADER, relayFor, relaySecret, signRelay } from "./pay-relay";

/**
 * The pay link's relay (billing map U8): the same header the API checks.
 * The vector is the one saroh.app's `site-relay.test.ts` and the API's
 * `site-relay.spec.ts` pin, so a change on any side fails here too.
 */
const DEV_SECRET = "saroh-dev-insecure-site-relay-secret-not-for-production";
const VECTOR =
    "v1.1790000000.MjAzLjAuMTEzLjc.a2F2aS5zYXJvaC5hcHA.gWBw2J0VLDl6pASl_GPNQIo-Uyh2iB9ORmVNYgUQykw";
const NOW = 1_790_000_000_000;

const h = (values: Record<string, string>) => new Headers(values);

describe("the pay link's signed relay", () => {
    it("signs the API's reference vector", () => {
        expect(
            signRelay(
                {
                    address: "203.0.113.7",
                    host: "Kavi.saroh.app:443",
                    now: NOW,
                },
                DEV_SECRET,
            ),
        ).toBe(VECTOR);
    });

    it("relays Cloudflare's address for the host served", () => {
        expect(
            relayFor(
                h({
                    "cf-connecting-ip": "203.0.113.7",
                    host: "kavi.saroh.app",
                }),
                DEV_SECRET,
                NOW,
            ),
        ).toEqual({ [RELAY_HEADER]: VECTOR });
    });

    it("never takes an address a visitor can write", () => {
        expect(
            relayFor(
                h({
                    "x-forwarded-for": "203.0.113.7",
                    "x-real-ip": "203.0.113.7",
                    host: "app.saroh.in",
                }),
                DEV_SECRET,
            ),
        ).toEqual({});
        expect(
            relayFor(
                h({ "cf-connecting-ip": "not-an-ip", host: "app.saroh.in" }),
                DEV_SECRET,
            ),
        ).toEqual({});
    });

    it("sends nothing without a secret, and the dev secret only in development and test", () => {
        const spy = vi
            .spyOn(console, "error")
            .mockImplementation(() => undefined);
        expect(
            relayFor(
                h({ "cf-connecting-ip": "203.0.113.7", host: "app.saroh.in" }),
                null,
            ),
        ).toEqual({});
        expect(spy).toHaveBeenCalledTimes(1);
        spy.mockRestore();
        expect(relaySecret(undefined, "production")).toBeNull();
        expect(relaySecret(undefined, "test")).toBe(DEV_SECRET);
        expect(relaySecret("x".repeat(32), "production")).toBe("x".repeat(32));
    });
});
