import { describe, expect, it } from "vitest";

import { formatDate } from "./format";
import type { OfferPreview } from "./offer-words";
import { previewLines } from "./offer-words";

const price = (over: Partial<OfferPreview> = {}): OfferPreview => ({
    kind: "price",
    endsAt: null,
    changes: [{ type: "price", fromPaise: 11_100, toPaise: 15_000 }],
    then: null,
    subject: "Plan B",
    days: null,
    ...over,
});

describe("previewLines › a custom price on Saroh's own bills (board 10)", () => {
    it("says a lower price applies from the next cycle", () => {
        const at = "2030-07-15T18:30:00.000Z";
        expect(previewLines(price({ startsAt: at, notice: false }))).toContain(
            `Applies from the next cycle, ${formatDate(at)}.`,
        );
    });

    it("says a higher one waits 30 days, the email, and the autopay limit", () => {
        const at = "2030-08-15T18:30:00.000Z";
        const lines = previewLines(
            price({ startsAt: at, notice: true, aboveAutopayLimit: true }),
        );
        expect(lines).toContain(
            `Applies from ${formatDate(at)} (30 days' notice). The business is emailed today.`,
        );
        expect(lines).toContain(
            "Above their autopay limit: they'll be asked to approve a higher limit, or pay by link.",
        );
        expect(lines.at(-1)).toBe("Until someone removes it.");
    });

    it("adds no From line on the old path", () => {
        expect(previewLines(price()).join(" ")).not.toContain("Applies from");
    });
});
