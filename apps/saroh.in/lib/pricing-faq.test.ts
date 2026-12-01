import { formatInr, NO_REFUNDS_LINE } from "@saroh/pricing-catalog";
import { describe, expect, it } from "vitest";

import { pricingQuestions } from "./pricing-faq";
import { fakeCatalog } from "./pricing.fixture";

describe("pricingQuestions", () => {
    it("asks about the launch offer only while there is one, with its figures and end date", () => {
        const none = pricingQuestions(fakeCatalog(), [], []);
        expect(none.map((i) => i.q)).not.toContain(
            "How does the launch offer work?",
        );
        const offer = pricingQuestions(
            fakeCatalog(),
            [
                {
                    planId: "grow",
                    discountPaise: 1_100,
                    months: 3,
                    endsAt: "2030-01-01T00:00:00.000Z",
                },
            ],
            [],
        );
        const a = offer.find(
            (i) => i.q === "How does the launch offer work?",
        )?.a;
        // The last signup day is inclusive: "by", never "before".
        expect(a).toContain("Start a paid plan by 1 Jan 2030");
        expect(a).toContain(
            `Plan B is ${formatInr(10_000)} + GST a month for your first 3 months, then ${formatInr(11_100)} + GST.`,
        );
    });

    it("says yearly from the catalogue, with the no-refunds line", () => {
        const items = pricingQuestions(fakeCatalog(), [], []);
        const yearly = items.find((i) => i.q === "Can I pay yearly?")?.a;
        expect(yearly).toMatch(/^Yes, on Plan B and Plan C\./);
        expect(yearly).toContain(NO_REFUNDS_LINE);
        expect(items.map((i) => i.q)).toContain("How is GST charged?");
    });

    it("leaves yearly out when the catalogue has none", () => {
        const items = pricingQuestions(
            fakeCatalog((c) => {
                c.yearly = { on: false, paid: 10 };
            }),
            [],
            [],
        );
        expect(items.map((i) => i.q)).not.toContain("Can I pay yearly?");
    });

    describe("paying words follow the token-billing claim switch (U14)", () => {
        const answer = (tokens: boolean, q: string) =>
            pricingQuestions(fakeCatalog(), [], [], tokens).find(
                (i) => i.q === q,
            )?.a;

        it("on: autopay up to a limit or a link, and changing plans; never the old run-out words", () => {
            const items = pricingQuestions(fakeCatalog(), [], [], true);
            for (const item of items) {
                expect(item.a).not.toContain("covers your next");
                expect(item.a).not.toContain("approve the next one");
            }
            expect(answer(true, "How does paying work?")).toContain(
                "Monthly: pay by autopay with UPI or card, or by a link we email you. You approve autopay once, up to a monthly limit, and we only ever charge your bill.",
            );
            expect(answer(true, "How does paying work?")).toContain(
                "If the new bill fits your autopay limit, nothing to approve.",
            );
            expect(answer(true, "Can I change my plan?")).toBe(
                "Yes, any time. Adding packs or moving up is paid now, and you're credited for the days you'd already paid for. Removing packs or moving down happens at the end of your cycle.",
            );
            expect(answer(true, "Can I cancel or move down?")).toContain(
                "Autopay stops at once; your plan runs to the end of the cycle you've paid for.",
            );
        });

        it("packs on a yearly plan: monthly by autopay or a link on, the rest of the year on adding off", () => {
            expect(answer(true, "Can I pay yearly?")).toContain(
                "Packs and extra team members are paid monthly, by autopay or a link.",
            );
            expect(answer(false, "Can I pay yearly?")).toContain(
                "Packs and extra team members added during the year are paid when you add them, for the rest of the year.",
            );
            for (const t of [true, false]) {
                expect(answer(t, "Can I pay yearly?")).not.toContain(
                    "billed after the month",
                );
            }
        });

        it("off: today's words, and no question about changing plans", () => {
            expect(answer(false, "How does paying work?")).toContain(
                "covers your next",
            );
            expect(answer(false, "Can I change my plan?")).toBeUndefined();
            expect(answer(false, "Can I cancel or move down?")).not.toContain(
                "Autopay stops",
            );
        });
    });

    it("the catalogue's launch offer, Grow or Pro, and referrals (board PRP)", () => {
        const items = pricingQuestions(
            fakeCatalog((c) => {
                c.offer = {
                    id: "sample",
                    plans: {
                        grow: { monthlyPaise: 9_990 },
                        pro: { monthlyPaise: 19_980 },
                    },
                    addonPercentOff: 10,
                    months: 4,
                    lastSignupDay: "2030-01-01",
                };
            }),
            [],
            [],
        );
        const offer = items.find(
            (i) => i.q === "How does the launch offer work?",
        )?.a;
        expect(offer).toContain(
            `you pay 10% less for your first 4 months, on the plan and on any packs or extra team members: Plan B is ${formatInr(9_990)} + GST a month and Plan C ${formatInr(19_980)}.`,
        );
        expect(offer).toContain("From month 5 you pay the regular price");
        expect(offer).toContain("Start a paid plan by ");
        // The packs-on-yearly offer is said once, in "Can I pay yearly?".
        expect(offer).not.toContain("A yearly plan has its own price");
        expect(items.find((i) => i.q === "Can I pay yearly?")?.a).toContain(
            "Packs and extra team members are 10% off",
        );
        // "We let you know" once in its answer.
        expect(
            items
                .find((i) => i.q === "What happens if I go past my plan?")
                ?.a.match(/let you know/g),
        ).toHaveLength(1);
        expect(items.map((i) => i.q).slice(-2)).toEqual([
            "Plan B with packs, or Plan C?",
            "Do you have a referral programme?",
        ]);
        expect(items.at(-2)?.a).toContain(
            "The calculator above shows where you land.",
        );
    });
});
