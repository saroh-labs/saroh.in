import { describe, expect, it } from "vitest";

import { formatDate } from "./format";
import type { OfferPreview } from "./offer-words";
import {
    confirmLabel,
    draftFrom,
    EMPTY_FIELDS,
    previewLines,
} from "./offer-words";

const INR = { currency: "INR", tax: "gst" } as const;
const USD = { currency: "USD", tax: "none" } as const;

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
        expect(
            previewLines(price({ startsAt: at, notice: false }), INR),
        ).toContain(`Applies from the next cycle, ${formatDate(at)}.`);
    });

    it("says a higher one waits 30 days, the email, and the autopay limit", () => {
        const at = "2030-08-15T18:30:00.000Z";
        const lines = previewLines(
            price({ startsAt: at, notice: true, aboveAutopayLimit: true }),
            INR,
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
        expect(previewLines(price(), INR).join(" ")).not.toContain(
            "Applies from",
        );
    });
});

describe("a custom price in the business's own money", () => {
    it("says rupees before GST for a business billed in rupees", () => {
        expect(previewLines(price(), INR)[0]).toBe(
            "They pay ₹150.00 a month before GST instead of ₹111.00.",
        );
        expect(confirmLabel(price(), INR)).toBe("Set their price to ₹150.00");
    });

    it("says dollars and no GST for a business billed in dollars", () => {
        expect(previewLines(price(), USD)[0]).toBe(
            "They pay USD 150.00 a month instead of USD 111.00.",
        );
        expect(confirmLabel(price(), USD)).toBe(
            "Set their price to USD 150.00",
        );
    });

    it("asks for the price in the business's currency", () => {
        const f = { ...EMPTY_FIELDS, price: "ten" };
        expect(draftFrom("price", f, USD).error).toBe(
            "Write the price in US dollars, like 1250 or 1250.50.",
        );
        expect(draftFrom("price", { ...f, price: "12.5" }, USD).draft).toEqual({
            kind: "price",
            pricePaise: 1250,
            expiresAt: undefined,
        });
    });
});
