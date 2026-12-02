import type { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";

import { FIXTURE_PASSWORD } from "../seed/data";
import { makeShowcaseBusinesses } from "./showcase-businesses";

/**
 * What the showcase script refuses before it writes anything (DEC-284).
 * The write itself — the dry run's counts, a second run adding no row, a
 * clash with a real business — is checked against Postgres in the API's
 * `showcase-businesses.db.spec.ts`, and the whole seed by running it
 * (runbook SHOWCASE_BUSINESSES.md).
 */

const SHARED = "postgresql://app@db.internal.example:5432/saroh";

/** A client that answers every read with nothing and records the call. */
function emptyClient() {
    const calls: string[] = [];
    const db = new Proxy(
        {},
        {
            get: (_, model: string) =>
                new Proxy(
                    {},
                    {
                        get: (__, method: string) => () => {
                            calls.push(`${model}.${method}`);
                            return Promise.resolve(
                                method === "findMany" ? [] : null,
                            );
                        },
                    },
                ),
        },
    ) as unknown as PrismaClient;
    return { db, calls };
}

describe("the showcase businesses script (DEC-284)", () => {
    it("off this machine, needs SEED_PASSWORD before it reads anything", async () => {
        const { db, calls } = emptyClient();
        const seed = vi.fn();
        await expect(
            makeShowcaseBusinesses(db, {
                env: { DATABASE_URL: SHARED },
                seed,
            }),
        ).rejects.toThrow(/SEED_PASSWORD/);
        expect(calls).toEqual([]);
        expect(seed).not.toHaveBeenCalled();
    });

    it("never takes the documented fixture password off this machine", async () => {
        const { db } = emptyClient();
        await expect(
            makeShowcaseBusinesses(db, {
                env: { DATABASE_URL: SHARED, SEED_PASSWORD: FIXTURE_PASSWORD },
            }),
        ).rejects.toThrow(/fixture password/);
    });

    it("off this machine, refuses a database with no live catalogue, writing nothing", async () => {
        const { db, calls } = emptyClient();
        const seed = vi.fn();
        await expect(
            makeShowcaseBusinesses(db, {
                env: {
                    DATABASE_URL: SHARED,
                    SEED_PASSWORD: "a-long-operator-password",
                },
                seed,
            }),
        ).rejects.toThrow(/No INDIA pricing catalogue is live/);
        expect(seed).not.toHaveBeenCalled();
        // Reads only.
        expect(calls.length).toBeGreaterThan(0);
        expect(
            calls.filter((c) => !/\.(find\w*|count|\$queryRaw)$/.test(c)),
        ).toEqual([]);
    });
});
