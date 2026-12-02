import type { Catalog } from "@saroh/pricing-catalog";
import {
    autopayCharges,
    cellOf,
    chargedYearlyPaise,
    formatInr,
    GST_PERCENT,
    NO_REFUNDS_LINE,
    offeredPlans,
    planYearlySold,
    PRICE_NOTICE_DAYS,
    regularYearlyPaise,
} from "@saroh/pricing-catalog";

import { shownOffer } from "@saroh/marketing/launch-offer";
import type { PlanOffer } from "@saroh/marketing/pricing-model";
import { pastAllowanceNotes } from "@saroh/marketing/pricing-usage";
import { withoutSwitchedOff } from "@saroh/marketing/pricing-view";
import { sentenceList } from "@saroh/marketing/sentence-list";

import { claimOn, featuresOff } from "./feature-switches";
import { PRICING_SITE } from "./pricing-view";

export interface PricingQuestion {
    q: string;
    a: string;
}

/**
 * "Questions about paying" on /pricing (the 22 Nov boards). Every figure
 * is the catalogue's or the offers' (`GET /public/pricing`); a question
 * whose subject the catalogue doesn't have (no launch offer, no yearly)
 * is left out. The FAQ structured data reads the same list.
 */
export function pricingQuestions(
    whole: Catalog,
    offers: readonly PlanOffer[] = [],
    off: readonly string[] = featuresOff(),
    /** Saroh's own billing by tokens is switched on (`token-billing`, U14). */
    tokens: boolean = claimOn("token-billing"),
): PricingQuestion[] {
    const catalog = withoutSwitchedOff(whole, off);
    const paid = offeredPlans(catalog).filter((p) => p.pricePaise > 0);
    const money = formatInr;
    const items: PricingQuestion[] = [];
    const yearOffer = paid.some((p) => p.yearlyOfferPaise !== undefined);

    const launch = paid.flatMap((p) => {
        const o = offers.find((x) => x.planId === p.id && x.discountPaise > 0);
        if (!o) return [];
        const now = money(
            p.pricePaise - Math.min(o.discountPaise, p.pricePaise),
        );
        const first =
            o.months === 1 ? "first month" : `first ${o.months} months`;
        return [
            {
                ends: o.endsAt,
                line: `${p.name} is ${now} + GST a month for your ${first}, then ${money(p.pricePaise)} + GST.`,
            },
        ];
    });
    // The catalogue's launch offer (board PRP), else the plans' own offers.
    const block = shownOffer(catalog);
    if (block) {
        const inOffer = paid.filter((p) => p.id in block.plans);
        const pcts = new Set(
            inOffer.map((p) =>
                Math.round(
                    (100 * (p.pricePaise - block.plans[p.id].monthlyPaise)) /
                        p.pricePaise,
                ),
            ),
        );
        const pct = pcts.size === 1 ? [...pcts][0] : null;
        const months =
            block.months === 1 ? "first month" : `first ${block.months} months`;
        // The last signup day is inclusive.
        const by = PRICING_SITE.date
            ? ` by ${PRICING_SITE.date(block.lastSignupDay)}`
            : "";
        const packs = block.addonPercentOff > 0;
        const list = (f: (p: (typeof inOffer)[number]) => string) =>
            inOffer.map((p, i) =>
                i === 0
                    ? `${p.name} is ${f(p)} + GST a month`
                    : `${p.name} ${f(p)}`,
            );
        items.push({
            q: "How does the launch offer work?",
            a: [
                `Start a paid plan${by} and you pay ${pct !== null ? `${pct}% ` : ""}less for your ${months}${packs ? ", on the plan and on any packs or extra team members" : ""}: ${sentenceList(list((p) => money(block.plans[p.id].monthlyPaise)))}.`,
                "It's taken off at checkout, with no code to enter.",
                `From month ${block.months + 1} you pay the regular price shown struck through, ${sentenceList(
                    inOffer.map((p) => money(p.pricePaise)),
                    "or",
                )} + GST.`,
                "It's for new subscriptions in India.",
            ]
                .filter(Boolean)
                .join(" "),
        });
    } else if (launch.length) {
        const ends = launch
            .map((l) => l.ends)
            .filter((e): e is string => !!e)
            .sort()[0];
        const before =
            // `endsAt` is the instant the offer ends, not a last day.
            ends && PRICING_SITE.date
                ? ` before ${PRICING_SITE.date(ends)}`
                : "";
        items.push({
            q: "How does the launch offer work?",
            a: [
                `Start a paid plan${before} and you pay less at first.`,
                ...launch.map((l) => l.line),
                "It's taken off at checkout, with no code to enter.",
                yearOffer
                    ? "A yearly plan has its own offer price, so the launch offer doesn't come off it."
                    : "",
            ]
                .filter(Boolean)
                .join(" "),
        });
    }

    items.push({
        q: "How is GST charged?",
        a: `Use the switch above the plans to see prices before or with GST. ${GST_PERCENT}% GST is added at checkout and shown on its own line of your tax invoice.`,
    });

    if (paid.length) {
        items.push({
            q: "What happens if I go past my plan?",
            a: [
                "We let you know as you near your plan's allowance, and nothing you already have is deleted.",
                ...pastAllowanceNotes(catalog),
            ].join(" "),
        });
    }

    const yearlySold = paid.filter((p) => planYearlySold(catalog, p.id));
    if (catalog.yearly.on && yearlySold.length) {
        const years = yearlySold.map((p) => {
            const offered =
                block?.plans[p.id]?.yearlyPaise ?? p.yearlyOfferPaise;
            const charged = money(offered ?? chargedYearlyPaise(catalog, p));
            return offered !== undefined
                ? `${p.name} is ${charged} + GST for the year, paid once, instead of the regular ${money(regularYearlyPaise(catalog, p))}.`
                : `${p.name} is ${charged} + GST for the year, paid once.`;
        });
        const monthlyOnly = paid.filter((p) => !yearlySold.includes(p));
        const packPct = block?.addonPercentOff ?? 0;
        items.push({
            q: "Can I pay yearly?",
            a: [
                `Yes, on ${sentenceList(yearlySold.map((p) => p.name))}.`,
                ...years,
                // The old path charges what is left of the year on adding
                // (`addons.service.ts`, a year paid once).
                tokens
                    ? "Packs and extra team members are paid monthly, by autopay or a link."
                    : "Packs and extra team members added during the year are paid when you add them, for the rest of the year.",
                block && packPct > 0
                    ? `Packs and extra team members are ${packPct}% off in your ${block.months === 1 ? "first month" : `first ${block.months} months`}, then the regular price. The yearly plan price is itself the offer, so the plan's launch offer is for monthly plans only.`
                    : "",
                monthlyOnly.length
                    ? `${sentenceList(monthlyOnly.map((p) => p.name))} ${monthlyOnly.length === 1 ? "is" : "are"} monthly only for now.`
                    : "",
                NO_REFUNDS_LINE,
            ]
                .filter(Boolean)
                .join(" "),
        });
    }

    if (paid.length) {
        items.push({
            q: "How does paying work?",
            a: [
                tokens
                    ? "Monthly: pay by autopay with UPI or card, or by a link we email you. You approve autopay once, up to a monthly limit, and we only ever charge your bill."
                    : `Monthly: you approve autopay once, and it covers your next ${autopayCharges(catalog)} monthly charges. Before it runs out, we ask you to approve the next one.`,
                catalog.yearly.on
                    ? "Yearly: one payment for the year, no autopay."
                    : "",
                `If a price ever changes, we tell you at least ${PRICE_NOTICE_DAYS} days before.`,
                tokens
                    ? "If the new bill fits your autopay limit, nothing to approve."
                    : "",
            ]
                .filter(Boolean)
                .join(" "),
        });
        if (tokens) {
            items.push({
                q: "Can I change my plan?",
                a: "Yes, any time. Adding packs or moving up is paid now, and you're credited for the days you'd already paid for. Removing packs or moving down happens at the end of your cycle.",
            });
        }
        items.push({
            q: "Can I cancel or move down?",
            a: [
                "Yes, any time, in Settings › Plan and billing. Your records stay.",
                tokens
                    ? "Autopay stops at once; your plan runs to the end of the cycle you've paid for."
                    : "",
                NO_REFUNDS_LINE,
            ]
                .filter(Boolean)
                .join(" "),
        });
    }

    // Board PRP: which of the first two paid plans, pointing to the calculator.
    const low = paid.at(0);
    const high = paid.at(1);
    if (low && high) {
        const members = catalog.modules.find((m) => m.id === "members");
        const places = catalog.modules.find((m) => m.id === "locations");
        const roles = catalog.modules.find((m) => m.id === "roles");
        const has = (m: typeof members, id: string) =>
            m ? cellOf(m, id) : null;
        const seats = has(members, low.id);
        const lp = has(places, low.id);
        const hp = has(places, high.id);
        const reasons = [
            lp?.inc &&
            lp.limit !== null &&
            hp?.inc &&
            (hp.limit === null || hp.limit > lp.limit)
                ? lp.limit === 1
                    ? "a second place"
                    : `more than ${lp.limit} places`
                : "",
            roles && !has(roles, low.id)?.inc && has(roles, high.id)?.inc
                ? "custom roles"
                : "",
            `once your packs pass about ${money(high.pricePaise - low.pricePaise)} a month`,
        ].filter(Boolean);
        items.push({
            q: `${low.name} with packs, or ${high.name}?`,
            a: [
                seats?.inc && seats.limit !== null
                    ? `${low.name} already has ${seats.limit} team members.`
                    : "",
                `${high.name} is worth it for ${sentenceList(reasons, "or")}.`,
                "The calculator above shows where you land.",
            ]
                .filter(Boolean)
                .join(" "),
        });
    }
    items.push({
        q: "Do you have a referral programme?",
        a: "Yes. Ask us about it once you're on Saroh.",
    });
    return items;
}
