import type { Catalog, CatalogOffer } from "@saroh/pricing-catalog";
import { offeredPlans } from "@saroh/pricing-catalog";

/**
 * The launch offer as the pricing page says it (billing map U11, #1505),
 * from the catalogue's offer block (U3), never a coupon: what each plan
 * costs in it, the packs' price in it, and the one headline percent when
 * every plan shares it. Pure; the same helpers the page and its tests use.
 */

/** a / b rounded half-up, for non-negative integers (`periodBill`'s rounding). */
function divHalfUp(a: number, b: number): number {
    return Math.floor((2 * a + b) / (2 * b));
}

/**
 * A pack's monthly price in the offer: its list price less the offer's
 * add-on percent, the discount rounded half-up on the line as Saroh's bill
 * rounds it (U4 `periodBill`). The list price when the percent is 0.
 */
export function packOfferPaise(pricePaise: number, percentOff: number): number {
    return pricePaise - divHalfUp(pricePaise * percentOff, 100);
}

/** The offer block a visitor sees, or null: none, or none on a shown plan. */
export function shownOffer(catalog: Catalog): CatalogOffer | null {
    const offer = catalog.offer;
    if (!offer) return null;
    const paid = offeredPlans(catalog).filter((p) => p.pricePaise > 0);
    return paid.some((p) => p.id in offer.plans) ? offer : null;
}

/**
 * "‹p›% off everything for your first ‹months› months", only when every
 * offered paid plan's whole percent off equals the packs' percent and it is
 * above 0 (Global's packs take none, so it never has one). Null otherwise:
 * each card strikes its own price.
 */
export function offerHeadline(catalog: Catalog): string | null {
    const offer = shownOffer(catalog);
    if (!offer || offer.addonPercentOff <= 0) return null;
    const paid = offeredPlans(catalog).filter((p) => p.pricePaise > 0);
    const same = paid.every((p) => {
        if (!(p.id in offer.plans)) return false;
        const entry = offer.plans[p.id];
        const pct = Math.round(
            ((p.pricePaise - entry.monthlyPaise) / p.pricePaise) * 100,
        );
        return pct === offer.addonPercentOff;
    });
    if (!same) return null;
    const months = offer.months === 1 ? "month" : `${offer.months} months`;
    return `${offer.addonPercentOff}% off everything for your first ${months}`;
}
