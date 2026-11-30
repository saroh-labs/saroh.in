import { describe, expect, it } from "vitest";

import { BUSINESS_KIND_OPTIONS, businessKindOf } from "./business-words";

describe("the Businesses list's Real / Demo / All filter (DEC-284)", () => {
    it("reads demo and all from the address, and anything else as Real", () => {
        expect(businessKindOf("demo")).toBe("demo");
        expect(businessKindOf("all")).toBe("all");
        expect(businessKindOf(undefined)).toBeUndefined();
        expect(businessKindOf("real")).toBeUndefined();
        expect(businessKindOf("showcase")).toBeUndefined();
    });

    it("offers Demo and All beside the empty choice, Real", () => {
        expect(BUSINESS_KIND_OPTIONS).toEqual([
            { value: "demo", label: "Demo" },
            { value: "all", label: "All" },
        ]);
    });
});
