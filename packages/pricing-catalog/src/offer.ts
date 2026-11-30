import type { Catalog, CatalogOffer, Plan } from "./schema";

/**
 * The launch offer and autopay steps a catalogue holds for the token path
 * (U3). Pure: no clock, no database. Each takes a parsed catalogue; a
 * version published before U3 has neither, so every reader returns its
 * "none" value.
 */

type OfferCatalog = Pick<Catalog, "plans" | "yearly" | "currency"> & {
    offer?: CatalogOffer;
    autopay: { stepsPaise?: number[] };
};

export function offerFor(catalog: Pick<Catalog, "offer">): CatalogOffer | null {
    return catalog.offer ?? null;
}

/** The offer price before tax for one cycle, or null when the plan has none. */
export function offerPlanPaise(
    catalog: OfferCatalog,
    planId: string,
    cycle: "month" | "year",
): number | null {
    const entry = catalog.offer?.plans[planId];
    if (!entry || !catalog.plans.some((p) => p.id === planId)) return null;
    if (cycle === "month") return entry.monthlyPaise;
    return planYearlySold(catalog, planId) ? (entry.yearlyPaise ?? null) : null;
}

/** Whether a first paid plan starting on `firstPaidOn` (IST day) gets the offer. */
export function offerEligible(
    offer: Pick<CatalogOffer, "lastSignupDay">,
    firstPaidOn: string,
): boolean {
    // Both are YYYY-MM-DD, so string order is day order.
    return firstPaidOn <= offer.lastSignupDay;
}

/** The autopay steps, ascending; none on a non-rupee catalogue or without them. */
export function autopayStepsOf(catalog: OfferCatalog): number[] {
    if (catalog.currency !== "INR") return [];
    return [...(catalog.autopay.stepsPaise ?? [])];
}

/** A plan's autopay step: its own, else the smallest step, else null. */
export function planStepPaise(
    catalog: OfferCatalog,
    planId: string,
): number | null {
    const plan = catalog.plans.find((p) => p.id === planId);
    const steps = autopayStepsOf(catalog);
    if (!plan || steps.length === 0) return null;
    return plan.autopayStepPaise ?? steps[0];
}

/** Whether a plan is sold by the year. */
export function planYearlySold(
    catalog: Pick<Catalog, "plans" | "yearly">,
    planId: string,
): boolean {
    const plan = catalog.plans.find((p) => p.id === planId);
    return !!plan && catalog.yearly.on && !plan.yearlyOff && !plan.retired;
}

/** The plans a new business may choose, in order: neither retired nor hidden. */
export function sellablePlans(catalog: Pick<Catalog, "plans">): Plan[] {
    return catalog.plans.filter((p) => !p.retired && !p.hidden);
}
