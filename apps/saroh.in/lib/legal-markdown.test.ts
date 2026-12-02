import { describe, expect, it } from "vitest";

import { PRIVACY, PRIVACY_TOKEN_BILLING } from "@/content/privacy";
import { REFUNDS, REFUNDS_TOKEN_BILLING } from "@/content/refunds";
import {
    LEGAL_PAGES,
    legalUpdatedOn,
    TOKEN_BILLING_TERMS_DAY,
} from "@/content/resources";
import { TERMS, TERMS_TOKEN_BILLING } from "@/content/terms";

import { inlineRuns, parseLegal, slugify } from "./legal-markdown";

describe("parseLegal", () => {
    it("reads headings, paragraphs, lists and tables", () => {
        const blocks = parseLegal(
            "## Who we are\n\nOne line.\n\n- **A.** first\n- second\n\n| What | Why |\n| --- | --- |\n| Account | To sign in |",
        );
        expect(blocks).toEqual([
            { kind: "heading", id: "who-we-are", text: "Who we are" },
            { kind: "paragraph", text: "One line." },
            { kind: "list", items: ["**A.** first", "second"] },
            {
                kind: "table",
                head: ["What", "Why"],
                rows: [["Account", "To sign in"]],
            },
        ]);
    });

    it("splits bold out of a line", () => {
        expect(inlineRuns("Our servers are in **India**. Some")).toEqual([
            { text: "Our servers are in ", bold: false },
            { text: "India", bold: true },
            { text: ". Some", bold: false },
        ]);
    });

    it("anchors headings without apostrophes", () => {
        expect(slugify("Why we're allowed to")).toBe("why-were-allowed-to");
    });
});

describe("the Privacy Policy", () => {
    const blocks = parseLegal(PRIVACY.body);

    it("has the owner's sixteen sections, in order", () => {
        expect(
            blocks.flatMap((b) => (b.kind === "heading" ? [b.text] : [])),
        ).toEqual([
            "Who we are",
            "Two kinds of data",
            "What we collect",
            "Why we're allowed to",
            "Who we share it with",
            "Sub-processors",
            "Google user data",
            "Deleting data a Meta app connected",
            "Where it's stored",
            "How long we keep it",
            "Your rights",
            "If there's a breach",
            "Cookies",
            "How we protect it",
            "Age",
            "Changes",
        ]);
    });

    it("keeps every table whole: rows as wide as their header", () => {
        const tables = blocks.flatMap((b) => (b.kind === "table" ? [b] : []));
        expect(tables).toHaveLength(3);
        for (const t of tables) {
            for (const row of t.rows) expect(row).toHaveLength(t.head.length);
        }
    });

    it("loses no words: every line of the source is in a block", () => {
        const text = JSON.stringify(blocks);
        for (const line of PRIVACY.body.split("\n")) {
            const words = line
                .replace(/^## |^- |^\|/g, "")
                .split("|")
                .map((c) => c.trim())
                .filter((c) => c && !/^-+$/.test(c));
            for (const w of words)
                expect(text).toContain(JSON.stringify(w).slice(1, -1));
        }
    });

    it("names no price", () => {
        expect(PRIVACY.body).not.toMatch(/₹|Rs\.?\s?\d|INR/);
    });
});

describe("the Terms and the Refund and Cancellation Policy", () => {
    const headings = (body: string) =>
        parseLegal(body).flatMap((b) => (b.kind === "heading" ? [b.text] : []));

    it("the Terms have the owner's sections, in order", () => {
        expect(headings(TERMS.body)).toEqual([
            "The agreement",
            "Your account and team",
            "Plans and billing",
            "Moving to a lower plan",
            "Cancelling and refunds",
            "Early access",
            "Money you take",
            "Your customers and your business",
            "Your data and content",
            "What you can't do",
            "Fair use",
            "Your website and domain",
            "The source code",
            "Availability and changes",
            "Closing an account",
            "Liability",
            "Changes to these terms",
            "Law and disputes",
        ]);
    });

    it("the refund policy names who we are first, then its sections", () => {
        const blocks = parseLegal(REFUNDS.body);
        expect(blocks[0]).toMatchObject({ kind: "paragraph" });
        expect(headings(REFUNDS.body)).toEqual([
            "Cancelling",
            "Refunds",
            "Introductory first month",
            "Charged by mistake",
            "Your customers' payments",
            "Nothing is shipped",
            "Questions or complaints",
        ]);
    });

    it("both say cancelling is by email, and neither promises what isn't built", () => {
        for (const body of [TERMS.body, REFUNDS.body]) {
            expect(body).toContain("by writing to contact@saroh.in");
            // Cancelling in Settings and the reminder before each payment wait for #805.
            expect(body).not.toMatch(/cancel[^.]*in Settings/i);
            expect(body).not.toMatch(/before each (monthly )?payment/i);
        }
    });

    it("names no price or rate; those live in the database", () => {
        for (const body of [TERMS.body, REFUNDS.body]) {
            expect(body).not.toMatch(/₹|Rs\.?\s?\d|INR|\d+\s?%/);
        }
    });

    it("says the autopay and a new price in the owner's words, with no term and no price lock (DEC-161)", () => {
        expect(TERMS.body).toContain(
            "- A paid plan is paid monthly by UPI Autopay or card. Each autopay you approve covers 12 monthly charges; before it runs out we ask you to approve the next one, and if you don't, your plan moves to Free.",
        );
        expect(TERMS.body).toContain(
            "- We'll give you at least 30 days' notice by email before a price you pay goes up, and ask you to approve the new amount. Until you do, you keep paying the price you have.",
        );
        for (const body of [TERMS.body, REFUNDS.body]) {
            expect(body).not.toMatch(
                /\bterm of 12|your term|next term|price doesn't change|only from your next/i,
            );
        }
    });
});

describe("the accepted billing text, drawn with the token-billing switch (U14)", () => {
    const headings = (body: string) =>
        parseLegal(body).flatMap((b) => (b.kind === "heading" ? [b.text] : []));

    it("the Terms gain Unpaid bills after Moving to a lower plan, and drop the 12-charge autopay and the first month", () => {
        const h = headings(TERMS_TOKEN_BILLING.body);
        expect(h[h.indexOf("Moving to a lower plan") + 1]).toBe("Unpaid bills");
        expect(h.length).toBe(headings(TERMS.body).length + 1);
        for (const gone of [
            "12 monthly charges",
            "approve the next one",
            "introductory first month",
            "don't approve the next autopay",
        ]) {
            expect(TERMS_TOKEN_BILLING.body).not.toContain(gone);
        }
        expect(TERMS_TOKEN_BILLING.body).toContain(
            "- Monthly plans in India are paid by UPI Autopay or card. You approve autopay once, up to a monthly limit shown before you approve, and we only ever charge your bill.",
        );
        expect(TERMS_TOKEN_BILLING.body).toContain(
            "If a bill isn't paid by its date, or autopay fails, you have 7 days to pay; after that your plan moves to Free, as above.",
        );
        expect(TERMS_TOKEN_BILLING.body).toContain(
            "You can cancel at any time in Settings › Plan, or by writing to contact@saroh.in.",
        );
    });

    it("the refund policy credits a change and drops the first month", () => {
        expect(headings(REFUNDS_TOKEN_BILLING.body)).not.toContain(
            "Introductory first month",
        );
        expect(REFUNDS_TOKEN_BILLING.body).toContain(
            "When you change your plan or packs, the unused days of your paid cycle are credited on your next invoice; that credit is never paid out.",
        );
    });

    it("the privacy policy says what Razorpay keeps of the autopay token", () => {
        expect(PRIVACY_TOKEN_BILLING.body).toContain(
            "For autopay, Razorpay keeps a payment token for your UPI or card; we keep only its status, limit and a masked hint (the last four digits, or a masked UPI handle).",
        );
        expect(PRIVACY_TOKEN_BILLING.body).toContain(
            "Razorpay stores the payment token.",
        );
    });

    it("names no price, rate or limit figure", () => {
        for (const body of [
            TERMS_TOKEN_BILLING.body,
            REFUNDS_TOKEN_BILLING.body,
        ]) {
            expect(body).not.toMatch(/₹|Rs\.?\s?\d|INR|\d+\s?%|15,?000/);
        }
    });

    it("moves Last updated only while the token text is drawn", () => {
        const terms = LEGAL_PAGES.find((p) => p.id === "terms");
        if (!terms) throw new Error("no Terms page");
        expect(legalUpdatedOn(terms, false)).toBe(terms.publishOn);
        expect(legalUpdatedOn(terms, true)).toBe(TOKEN_BILLING_TERMS_DAY);
    });
});
