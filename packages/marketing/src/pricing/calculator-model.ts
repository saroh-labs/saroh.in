import type { Catalog } from "@saroh/pricing-catalog";
import {
    addonMaxQuantity,
    addonOfferedOn,
    cellOf,
    chargedYearlyPaise,
    GST_PERCENT,
    NO_REFUNDS_LINE,
    planYearlySold,
    regularYearlyPaise,
} from "@saroh/pricing-catalog";

import type { CalcModel, CalcPack, CalcPlan, PackDim } from "./calculator";
import { packOfferPaise, shownOffer } from "./launch-offer";
import type { PricingSite } from "./pricing-model";

/** The catalogue row behind each of the calculator's numbers. */
const MODULE = {
    places: "locations",
    people: "members",
    orders: "orders",
    bookings: "bookings",
    products: "products",
} as const;

/** The add-on kind that adds to each. */
const KIND: Record<PackDim, string> = {
    people: "members",
    orders: "orders",
    bookings: "bookings",
    products: "products",
};

/**
 * The calculator's numbers from the live catalogue, worked out on the
 * server (the browser never carries the catalogue): the plans a visitor
 * can choose, cheapest first, with their allowances, packs, yearly prices
 * and the launch offer the page shows (`shownOffer`). Null when no plan has
 * a price: there is nothing to work out.
 */
export function calculatorModel(
    catalog: Catalog,
    site: PricingSite,
    opts: {
        /** After the offer's note, e.g. " For new subscriptions in India." */
        where?: string;
        /** Paid plans not on sale yet: no offer, no yearly (Global). */
        planned?: boolean;
    } = {},
): CalcModel | null {
    const plans = catalog.plans
        .filter((p) => !p.retired && !p.hidden)
        .sort((a, b) => a.pricePaise - b.pricePaise);
    if (!plans.some((p) => p.pricePaise > 0)) return null;
    const offer = opts.planned ? null : shownOffer(catalog);
    const limitOf = (id: string, plan: string) => {
        const m = catalog.modules.find((x) => x.id === id);
        if (!m) return null;
        const cell = cellOf(m, plan);
        return cell.inc ? cell.limit : 0;
    };
    const calcPlans: CalcPlan[] = plans.map((p) => {
        const packs: CalcPlan["packs"] = {};
        for (const dim of Object.keys(KIND) as PackDim[]) {
            const a = catalog.addons.find(
                (x) => x.kind === KIND[dim] && addonOfferedOn(x, p.id),
            );
            if (!a) continue;
            const pack: CalcPack = {
                price: a.pricePaise,
                offer: offer
                    ? packOfferPaise(a.pricePaise, offer.addonPercentOff)
                    : a.pricePaise,
                qty: a.mode === "unit" ? 1 : a.qty,
                max: addonMaxQuantity(a),
            };
            packs[dim] = pack;
        }
        const entry = offer?.plans[p.id];
        const yearly =
            !opts.planned && p.pricePaise > 0 && planYearlySold(catalog, p.id);
        return {
            id: p.id,
            name: p.name,
            price: p.pricePaise,
            offer: entry ? entry.monthlyPaise : null,
            year: yearly
                ? (entry?.yearlyPaise ?? chargedYearlyPaise(catalog, p))
                : null,
            yearRegular: yearly ? regularYearlyPaise(catalog, p) : null,
            limits: {
                places: limitOf(MODULE.places, p.id),
                people: limitOf(MODULE.people, p.id),
                orders: limitOf(MODULE.orders, p.id),
                bookings: limitOf(MODULE.bookings, p.id),
                products: limitOf(MODULE.products, p.id),
            },
            packs,
        };
    });
    return {
        currency: catalog.currency,
        taxPercent: catalog.tax === "gst" && site.tax ? GST_PERCENT : null,
        plans: calcPlans,
        offer: offer
            ? {
                  months: offer.months,
                  packPercent: offer.addonPercentOff,
                  ends: site.date ? site.date(offer.lastSignupDay) : null,
                  where: opts.where ?? "",
              }
            : null,
        yearly:
            !opts.planned &&
            catalog.yearly.on &&
            calcPlans.some((p) => p.year !== null),
        planned: !!opts.planned,
        reassure: site.paidNote
            ? {
                  month: site.paidNote(catalog, false),
                  year: site.paidNote(catalog, true),
              }
            : null,
        noRefunds: NO_REFUNDS_LINE,
        tokens: site.tokens,
    };
}
