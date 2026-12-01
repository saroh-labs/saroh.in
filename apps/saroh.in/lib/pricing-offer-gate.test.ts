import { describe, expect, it } from "vitest";

import { pricingQuestions } from "./pricing-faq";
import { pricingMarkdown } from "./pricing-md";
import { pricingCalculatorModel, pricingPageModel } from "./pricing-view";
import { fakeCatalog } from "./pricing.fixture";

/**
 * The API leaves `catalog.offer` out while checkout wouldn't charge it
 * (`SAROH_BILLING_TOKENS` off, or past its last day: review #1, #7). Every
 * place saroh.in says the offer reads the block, so with none served the
 * page, its packs, FAQ, calculator and /pricing.md say nothing of it.
 */
const withOffer = () =>
    fakeCatalog((c) => {
        c.offer = {
            id: "sample-launch",
            plans: {
                grow: { monthlyPaise: 8_325 },
                pro: { monthlyPaise: 16_650 },
            },
            addonPercentOff: 25,
            months: 5,
            lastSignupDay: "2030-12-31",
        };
    });

function offerTraces(catalog: ReturnType<typeof fakeCatalog>) {
    const model = pricingPageModel(catalog, [], []);
    const views = Object.values(model.views);
    const calc = pricingCalculatorModel(catalog);
    return {
        struck: views.some((v) => v.plans.some((p) => p.was !== undefined)),
        notice: views.some((v) => Boolean(v.notice)),
        packs: /was|offer/i.test(JSON.stringify(views.map((v) => v.packs))),
        yearly: /save up to|yearly offer price/.test(
            JSON.stringify(model.yearly),
        ),
        faq: pricingQuestions(catalog, [], [], true).some((q) =>
            /launch offer/i.test(q.q),
        ),
        calc: Boolean(calc?.offer) || !!calc?.plans.some((p) => p.offer),
        md: /~~|launch offer/i.test(
            pricingMarkdown("https://www.example.com", catalog),
        ),
    };
}

describe("saroh.in with no launch offer served (review #1)", () => {
    it("says the offer everywhere when the API serves it", () => {
        const t = offerTraces(withOffer());
        expect(t.struck).toBe(true);
        expect(t.faq).toBe(true);
        expect(t.calc).toBe(true);
        expect(t.md).toBe(true);
    });

    it("draws no launch offer and no struck price anywhere without it", () => {
        const { offer: _offer, ...rest } = withOffer();
        expect(offerTraces(rest)).toEqual({
            struck: false,
            notice: false,
            packs: false,
            yearly: false,
            faq: false,
            calc: false,
            md: false,
        });
    });
});
