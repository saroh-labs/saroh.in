"use client";

import { ButtonLink } from "@saroh/marketing/button";
import type { CalcModel } from "@saroh/marketing/calculator";
import { PricingCalculator } from "@saroh/marketing/pricing-calculator";

import { TellMeWhen } from "@/components/pricing/tell-me-when";
import { SUPPORT_EMAIL } from "@/content/contact";
import { planWords } from "@/content/plan-words";
import { CALCULATOR } from "@/content/pricing";
import { signupHref } from "@/site.config";

/**
 * The cost calculator, as the plan cards start a plan: Free starts; a paid
 * plan starts while paid plans are on sale, and until then the answer is a
 * planned price with Tell me when.
 */
export function Calculator({ model, on }: { model: CalcModel; on: boolean }) {
    return (
        <PricingCalculator
            model={model}
            title={CALCULATOR.title}
            lede={CALCULATOR.lede}
            presets={CALCULATOR.presets}
            fields={CALCULATOR.fields}
            email={SUPPORT_EMAIL}
            until="plans-title"
            cta={(plan, look) => (
                <ButtonLink
                    {...look}
                    href={
                        plan.paid && on
                            ? signupHref("pricing-calculator", {
                                  plan: plan.id,
                                  cycle: plan.cycle,
                              })
                            : signupHref("pricing-calculator")
                    }
                    data-cta={`calc-${plan.paid && on ? plan.id : "free"}`}
                >
                    {plan.paid && on
                        ? `${planWords(on).paidCard} ${plan.name}`
                        : "Start free"}
                </ButtonLink>
            )}
            tellMeWhen={(plan) => (
                <TellMeWhen
                    plan={plan}
                    look={{
                        variant: "secondary-on-ink",
                        className: "h-12 w-full",
                    }}
                />
            )}
        />
    );
}
