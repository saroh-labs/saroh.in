import { describe, expect, it } from "vitest";

import type { Override } from "./overrides";
import { isLive, priceOverridePaise } from "./overrides";

const d = (s: string) => new Date(`${s}T00:00:00Z`);

const price = (value: number, over: Partial<Override> = {}): Override => ({
    kind: "price",
    key: "price",
    value,
    createdAt: d("2030-06-01"),
    ...over,
});

describe("isLive and startsAt (billing map U10)", () => {
    it("is false before startsAt and true from it", () => {
        const o = price(9_000, { startsAt: d("2030-07-16") });
        expect(isLive(o, d("2030-07-15"))).toBe(false);
        expect(isLive(o, d("2030-07-16"))).toBe(true);
        expect(isLive(o, d("2030-08-01"))).toBe(true);
    });

    it("treats a null or absent startsAt as from when it was written", () => {
        expect(isLive(price(9_000), d("2030-06-01"))).toBe(true);
        expect(isLive(price(9_000, { startsAt: null }), d("2030-06-01"))).toBe(
            true,
        );
    });

    it("still ends at expiresAt and on revoke", () => {
        const o = price(9_000, {
            startsAt: d("2030-07-16"),
            expiresAt: d("2030-09-01"),
        });
        expect(isLive(o, d("2030-09-01"))).toBe(false);
        expect(
            isLive({ ...o, revokedAt: d("2030-07-20") }, d("2030-08-01")),
        ).toBe(false);
    });
});

describe("priceOverridePaise with a price waiting to start", () => {
    it("picks the started override over a newer one not yet started", () => {
        const started = price(9_000, { createdAt: d("2030-05-01") });
        const waiting = price(12_000, {
            createdAt: d("2030-06-10"),
            startsAt: d("2030-08-16"),
        });
        expect(priceOverridePaise([started, waiting], d("2030-07-01"))).toBe(
            9_000,
        );
        expect(priceOverridePaise([started, waiting], d("2030-08-16"))).toBe(
            12_000,
        );
    });

    it("is null while the only price waits", () => {
        const waiting = price(12_000, { startsAt: d("2030-08-16") });
        expect(priceOverridePaise([waiting], d("2030-07-01"))).toBeNull();
    });
});
