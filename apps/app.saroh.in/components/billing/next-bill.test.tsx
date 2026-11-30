import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
    bill,
    NOW,
    planLine,
    tokens,
} from "@/lib/saroh-billing/token-fixtures.test-data";
import { billBlocks } from "@/lib/saroh-billing/token-view";

import { NextBillCard } from "./next-bill";

/** Sample catalogue amounts (U3): 9,824, 7,832 and 12,745 paise. */
describe("NextBillCard (U11, board 1)", () => {
    const draw = (next = tokens()) =>
        billBlocks(next, { planName: "Plan B", yearly: false, now: NOW }).map(
            (block) => renderToStaticMarkup(<NextBillCard block={block} />),
        );

    it("the bill line by line: the offer struck, GST, the total, and how it's paid", () => {
        const [html] = draw();
        expect(html).toContain("Next bill · 16 Jul");
        expect(html).toContain("Plan B plan, 16 Jul to 15 Aug 2030");
        expect(html).toMatch(/<s[^>]*>.*₹111\.00<\/s>₹83\.25/);
        expect(html).toContain("GST (18%)");
        expect(html).toContain("₹98.24");
        expect(html).toContain("Autopay pays this from 16 Jul.");
    });

    it("a credit's minus stays on its amount", () => {
        const [html] = draw(
            tokens({
                plan: bill({
                    lines: [
                        planLine({ discountPaise: 0, taxablePaise: 11_100 }),
                        planLine({
                            kind: "CREDIT",
                            ref: "credit",
                            description:
                                "Credit for unused days, 16 Jun to 30 Jun 2030 (invoice SA/30-31/00012)",
                            discountPaise: 0,
                            taxablePaise: -4_463,
                            amountPaise: -5_266,
                        }),
                    ],
                    totals: { taxPaise: 1_195, totalPaise: 7_832 },
                }),
            }),
        );
        expect(html).toContain("−₹44.63");
        expect(html).toContain("₹78.32");
        // The amount never wraps; the words do.
        expect(html).toMatch(/whitespace-nowrap[^>]*>−₹44\.63/);
    });

    it("by link: the email's day and the day to pay by", () => {
        const [html] = draw(
            tokens({
                plan: bill({
                    collectBy: "PAY_LINK_EXPECTED",
                    payLinkReason: "AUTOPAY_OFF",
                    totals: { taxPaise: 1_944, totalPaise: 12_745 },
                }),
                token: null,
            }),
        );
        expect(html).toContain("₹127.45");
        expect(html).toContain(
            "We&#x27;ll email you this bill on 9 Jul to pay by 16 Jul.",
        );
    });
});
