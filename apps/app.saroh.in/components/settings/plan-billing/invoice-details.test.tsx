import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ChangeQuote } from "@/lib/saroh-billing/plan-view";

import {
    addressProblems,
    detailsAsked,
    detailsProblems,
    EMPTY_DETAILS,
    InvoiceDetailsFields,
    needsDetails,
    problemsSaid,
} from "./invoice-details";

const draw = (india: boolean) =>
    renderToStaticMarkup(
        <InvoiceDetailsFields
            asked={{
                name: false,
                email: false,
                address: false,
                state: false,
                phone: false,
            }}
            value={EMPTY_DETAILS}
            errors={{}}
            onChange={vi.fn()}
            india={india}
        />,
    );

/** "Details for Saroh's invoice": GST's fields are India's alone (owner, 1 Dec 2026). */
describe("InvoiceDetailsFields", () => {
    it("asks for the GST state and GSTIN in India", () => {
        const html = draw(true);
        expect(html).toContain("State your business is registered in");
        expect(html).toContain("GSTIN");
    });

    it("asks for neither outside India", () => {
        const html = draw(false);
        expect(html).not.toContain("State your business is registered in");
        expect(html).not.toContain("GSTIN");
    });
});

/** Abroad, the payment refuses without a phone (the API's `missingBillingDetails`). */
describe("a payer abroad in the change-plan dialog", () => {
    const quote = {
        billingDetails: { missing: ["phone"], phone: null },
    } as unknown as ChangeQuote;

    it("asks for the phone as required, in the API's words", () => {
        const asked = detailsAsked(quote);
        expect(asked.phoneRequired).toBe(true);
        expect(needsDetails(asked)).toBe(true);
        expect(detailsProblems(EMPTY_DETAILS, asked).phone).toBe(
            "Add a phone for Saroh's billing: card payments from abroad need one.",
        );
        const html = renderToStaticMarkup(
            <InvoiceDetailsFields
                asked={asked}
                value={EMPTY_DETAILS}
                errors={{}}
                onChange={vi.fn()}
                india={false}
            />,
        );
        expect(html).toContain("Card payments from abroad need one.");
        expect(html).not.toContain("(optional)");
    });

    it("takes a postcode that isn't a PIN", () => {
        const a = {
            addressLine1: "1 High St",
            addressLine2: "",
            city: "Leeds",
            postalCode: "LS1 1AA",
        };
        expect(addressProblems(a, true, false)).toEqual({});
        expect(addressProblems(a, true, true).postalCode).toBe(
            "A PIN code is six digits, like 560038.",
        );
    });
});

describe("problemsSaid", () => {
    it("says how many and where they start, in the form's order; nothing for none", () => {
        expect(problemsSaid({})).toBeNull();
        expect(problemsSaid({ gstin: "A GSTIN is 15 characters." })).toBe(
            "1 thing to fix: the GSTIN.",
        );
        expect(
            problemsSaid({
                billingState: "x",
                city: "x",
                addressLine1: "x",
            }),
        ).toBe("3 things to fix, starting with the address.");
    });
});
