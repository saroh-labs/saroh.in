"use client";

import type { CalcModel } from "@saroh/marketing/calculator";
import { PricingCalculator as Calculator } from "@saroh/marketing/pricing-calculator";

import { SAROH_CONTACT_EMAIL } from "@/content/contact";
import { CALCULATOR_COPY } from "@/content/pricing";

import { CtaLink } from "../shared/buttons/cta-link";

/** The cost calculator as this site draws it: its words, its start button. */
export function PricingCalculator({ model }: { model: CalcModel }) {
    return (
        <Calculator
            model={model}
            title={CALCULATOR_COPY.title}
            lede={
                model.offer ? CALCULATOR_COPY.ledeOffer : CALCULATOR_COPY.lede
            }
            presets={CALCULATOR_COPY.presets}
            fields={CALCULATOR_COPY.fields}
            email={SAROH_CONTACT_EMAIL}
            until="plans-title"
            cta={(plan, look) => (
                <CtaLink
                    src="pricing-calculator"
                    plan={plan.id}
                    planName={plan.name}
                    paid={plan.paid}
                    cycle={plan.cycle}
                    {...look}
                />
            )}
        />
    );
}
