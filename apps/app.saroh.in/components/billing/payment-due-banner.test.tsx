import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
    must,
    NOW,
    planLine,
    tokens,
    toPay,
} from "@/lib/saroh-billing/token-fixtures.test-data";
import { tokenBanner } from "@/lib/saroh-billing/token-view";

import {
    PAY_DUE_HREF,
    PaymentDueBanner,
    SET_UP_HREF,
} from "./payment-due-banner";

const due = { planName: "Grow", dueBy: "2026-11-13T09:30:00.000Z" };

describe("PaymentDueBanner (DEC-210)", () => {
    it("says the payment failed, the method failed, the date to pay by, and Pay now", () => {
        const html = renderToStaticMarkup(<PaymentDueBanner due={due} />);
        expect(html).toContain("Your payment for Grow didn’t go");
        expect(html).toContain("The card or autopay it was paid with failed");
        expect(html).toContain("to keep Grow");
        expect(html).toContain("you move to Free, and everything you made");
        expect(html).toContain(`href="${PAY_DUE_HREF}"`);
        expect(html).toContain("Pay now");
    });

    it("shows nothing when nothing is due", () => {
        expect(renderToStaticMarkup(<PaymentDueBanner due={null} />)).toBe("");
        expect(renderToStaticMarkup(<PaymentDueBanner due={undefined} />)).toBe(
            "",
        );
    });
});

describe("PaymentDueBanner on Saroh's own bills (U11, board 7)", () => {
    const opts = { planName: "Plan B", now: NOW };
    const cases = {
        failed: tokens({
            plan: toPay({
                standing: "PAYMENT_FAILED",
                payLinkReason: "FAILED",
            }),
        }),
        billToPay: tokens({ plan: toPay() }),
        due: tokens({ plan: toPay({ standing: "PAYMENT_DUE" }) }),
        addonBillToPay: tokens({
            plan: toPay({
                standing: null,
                billId: null,
                payLinkReason: "YEARLY",
            }),
            addons: toPay({ lines: [planLine({ ref: "more-things" })] }),
        }),
    };

    it("says each why in its words, Pay now to the bill", () => {
        const said: Record<string, string> = {
            failed: "payment didn’t go through",
            billToPay: "Your Saroh bill is ready.",
            due: "Your Saroh bill is due.",
            addonBillToPay: "Your packs bill is ready.",
        };
        for (const [why, next] of Object.entries(cases)) {
            const banner = tokenBanner(next, opts);
            expect(banner?.why).toBe(why);
            const html = renderToStaticMarkup(
                <PaymentDueBanner {...must(banner)} at="desk" />,
            );
            expect(html.replace(/&#x27;|'/g, "’")).toContain(said[why]);
            expect(html).toContain(`href="${PAY_DUE_HREF}"`);
        }
    });

    it("says a payment didn't go through only when one didn't", () => {
        for (const [why, next] of Object.entries(cases)) {
            const html = renderToStaticMarkup(
                <PaymentDueBanner
                    {...must(tokenBanner(next, opts))}
                    at="phone"
                />,
            );
            expect(/didn(’|&#x27;|')t go through/.test(html)).toBe(
                why === "failed",
            );
        }
    });

    it("board 7: full width under the top bar at the desk, an inset card on a phone; the tone's red words", () => {
        const banner = must(tokenBanner(cases.billToPay, opts));
        const desk = renderToStaticMarkup(
            <PaymentDueBanner {...banner} at="desk" />,
        );
        const phone = renderToStaticMarkup(
            <PaymentDueBanner {...banner} at="phone" />,
        );
        expect(desk).toContain("max-desk:hidden");
        expect(desk).toContain("border-b");
        expect(phone).toContain("desk:hidden");
        expect(phone).toContain("rounded-lg");
        expect(desk).not.toMatch(
            /font-semibold leading-normal text-foreground/,
        );
        // The amount with its paise (board 7).
        expect(desk).toMatch(/Pay ₹[\d,]+\.\d\d by/);
    });

    it("a higher limit or an expiring card: Set up autopay", () => {
        const html = renderToStaticMarkup(
            <PaymentDueBanner
                why="raiseLimit"
                words="Your next bill is ₹98.24, above your autopay limit."
                action="setUp"
                at="desk"
            />,
        );
        expect(html).toContain(`href="${SET_UP_HREF}"`);
        expect(html).toContain("Set up autopay");
    });
});
