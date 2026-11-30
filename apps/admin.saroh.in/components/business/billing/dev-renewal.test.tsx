import { describe, expect, it } from "vitest";

import { asOfFrom } from "./dev-renewal";

describe("asOfFrom", () => {
    it("is now (nothing sent) without a day", () => {
        expect(asOfFrom(undefined, "10:00")).toBeUndefined();
        expect(asOfFrom("", "")).toBeUndefined();
    });

    it("is the day's start without a time, in the browser's zone", () => {
        expect(asOfFrom("2030-07-09", "")).toBe(
            new Date("2030-07-09T00:00").toISOString(),
        );
    });

    it("takes the time given", () => {
        expect(asOfFrom("2030-07-09", "18:30")).toBe(
            new Date("2030-07-09T18:30").toISOString(),
        );
    });
});
