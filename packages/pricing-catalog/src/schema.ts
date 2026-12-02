import { z } from "zod";

import { MODULE_MAP, RETIRED_MODULE_IDS } from "./module-map";

/**
 * The pricing catalogue: one snapshot of plans, the module-by-plan matrix and
 * the offers (yearly, GST display, trials, add-ons). A published snapshot is a
 * `PricingCatalogVersion` row and never changes; the shared draft has the same
 * shape. Coupons are not part of a snapshot (they apply at once, outside
 * versions).
 *
 * Every amount is a whole number of the catalogue's currency's minor unit
 * (KTD-18; paise on India's). The design prototype held rupees; the snapshot
 * never does.
 */

/** Ids end up in billing keys (`catalog.<planId>`) and URLs (`?plan=`). */
const ID = /^[a-z][a-z0-9-]{0,39}$/;
const id = z.string().regex(ID, "Use lower-case letters, digits and dashes");
const paise = z.number().int().nonnegative();

export const LIMIT_PERIODS = ["", "month"] as const;
export type LimitPeriod = (typeof LIMIT_PERIODS)[number];

export const OFF_STATES = ["locked", "hidden"] as const;
export type OffState = (typeof OFF_STATES)[number];

export const PRICING_DISPLAY = ["show", "soon", "hidden"] as const;
export type PricingDisplay = (typeof PRICING_DISPLAY)[number];

export const GST_SHOW = ["excl", "incl"] as const;
export type GstShow = (typeof GST_SHOW)[number];

/**
 * The currency a catalogue's amounts are in (stage 9, KTD2). Every `*Paise`
 * field is a whole number of that currency's minor unit: paise for INR,
 * cents for USD. One catalogue, one currency.
 */
export const CATALOG_CURRENCIES = ["INR", "USD"] as const;
export type CatalogCurrency = (typeof CATALOG_CURRENCIES)[number];

/**
 * The tax Saroh adds to a catalogue's prices: India's GST, or none (an
 * export of services to a business abroad, KTD6).
 */
export const CATALOG_TAX = ["gst", "none"] as const;
export type CatalogTax = (typeof CATALOG_TAX)[number];

export const ADDON_KINDS = [
    "module",
    "members",
    "products",
    "orders",
    "bookings",
    "integrations",
    // More Ask AI questions a month (DEC-220): how Request more is granted.
    "ask-ai",
] as const;
export type AddonKind = (typeof ADDON_KINDS)[number];

export const ADDON_MODES = ["pack", "unit"] as const;
export type AddonMode = (typeof ADDON_MODES)[number];

/** The most of one add-on a business can hold, whatever the catalogue says. */
export const MAX_ADDON_QUANTITY = 99;

/** Trial length a catalogue may offer. A longer launch offer is a plan override (OQ-1). */
export const TRIAL_DAYS_MIN = 1;
export const TRIAL_DAYS_MAX = 60;
/** "Pay for N months, get 12". */
export const YEARLY_PAID_MIN = 1;
export const YEARLY_PAID_MAX = 12;

/**
 * How many monthly charges one autopay approval covers (DEC-161). Before
 * it runs out the business is asked to approve the next one; it is not a
 * price promise. Today's value; the owner may raise it (60, 120) by
 * publishing a version. A subscription keeps the count of the version it
 * was made on, so a change reaches only autopays approved after it.
 */
export const AUTOPAY_CHARGES_DEFAULT = 12;
/** One charge is a single payment, not autopay. */
export const AUTOPAY_CHARGES_MIN = 2;
/**
 * The most Razorpay was seen to accept for a monthly subscription's
 * `total_count` (test mode, 3 Oct 2026: 1,200; `PRICING_ROLLOUT.md` →
 * Razorpay test-mode spike). A UPI Autopay mandate's own longest validity
 * was not checked; try a new count with a test payment before publishing it.
 */
export const AUTOPAY_CHARGES_MAX = 1200;

export const includedCellSchema = z.object({
    inc: z.literal(true),
    /** The comparison table's words. */
    text: z.string(),
    /** The plan card's line; empty means the card leaves it out. */
    card: z.string().default(""),
    /**
     * A cap, or null for no cap. A whole number, except storage's GB, which
     * may have a fraction (half a GB): checked across the catalogue below.
     */
    limit: z.number().positive().nullable().default(null),
    per: z.enum(LIMIT_PERIODS).default(""),
    /**
     * A soft cap counts and tells the business when it's reached, and never
     * refuses: site visits, where turning a customer away is worse than a
     * conversation about the bill. Storage is hard or soft as its cell says
     * (a storage cell without it reads as soft: `storageSoftUnlessSaid`).
     */
    soft: z.boolean().default(false),
});

export const excludedCellSchema = z.object({
    inc: z.literal(false),
    /** Locked shows in the dashboard with an upgrade panel; hidden doesn't show. */
    off: z.enum(OFF_STATES).default("locked"),
});

export const cellSchema = z.discriminatedUnion("inc", [
    includedCellSchema,
    excludedCellSchema,
]);

export const trialSchema = z.object({
    on: z.boolean(),
    days: z.number().int().min(TRIAL_DAYS_MIN).max(TRIAL_DAYS_MAX),
    /**
     * What the first `days` cost, before GST, taken with the autopay set-up
     * (DEC-093: a nominal first month). Absent or zero: they're free, and the
     * provider's own small set-up check is refunded. Never more than the plan's
     * monthly price.
     */
    firstPaise: paise.optional(),
});

export const planSchema = z.object({
    id,
    name: z.string().min(1),
    /** Monthly price before GST. */
    pricePaise: paise,
    tagline: z.string().default(""),
    cta: z.string().default(""),
    featured: z.boolean().default(false),
    /** Retired plans keep their businesses; no new business can choose them. */
    retired: z.boolean().default(false),
    trial: trialSchema.optional(),
    /**
     * What a yearly buyer is charged before GST, when the plan has a yearly
     * offer (DEC-239): below the regular yearly price ("pay for N months,
     * get 12"), which the pricing page strikes through beside it. Absent:
     * no offer, the regular yearly price is charged.
     */
    yearlyOfferPaise: paise.positive().optional(),
    /**
     * Not shown on any pricing page or picker, and refused to a business
     * not already on it; businesses on it keep it and renew at its price.
     */
    hidden: z.boolean().default(false),
    /** No yearly price for this plan, whatever `yearly.on` says. */
    yearlyOff: z.boolean().default(false),
    /**
     * The autopay limit a business on this plan approves on the token path:
     * one of `autopay.stepsPaise`. Absent: the smallest step. INR only.
     */
    autopayStepPaise: paise.positive().optional(),
});

export const groupSchema = z.object({ id, name: z.string().min(1) });

export const moduleSchema = z.object({
    id,
    name: z.string().min(1),
    group: id,
    pricing: z.enum(PRICING_DISPLAY).default("show"),
    /** The dashboard rail entry it locks, and the child row under it. */
    menu: z.string().optional(),
    child: z.string().optional(),
    what: z.string().default(""),
    /** One cell per plan id; a missing cell reads as excluded and locked. */
    cells: z.record(z.string(), cellSchema),
});

export const yearlySchema = z.object({
    on: z.boolean(),
    paid: z.number().int().min(YEARLY_PAID_MIN).max(YEARLY_PAID_MAX),
});

export const gstSchema = z.object({ show: z.enum(GST_SHOW) });

export const autopaySchema = z.object({
    /** Monthly charges one autopay approval covers (DEC-161). */
    charges: z
        .number()
        .int()
        .min(
            AUTOPAY_CHARGES_MIN,
            `An autopay covers at least ${AUTOPAY_CHARGES_MIN} monthly charges`,
        )
        .max(
            AUTOPAY_CHARGES_MAX,
            `An autopay covers at most ${AUTOPAY_CHARGES_MAX} monthly charges (Razorpay's limit)`,
        ),
    /**
     * The autopay limits a token-path business approves, ascending (INR
     * only: tokens are rupee-only). Absent: no autopay on the token path.
     */
    stepsPaise: z
        .array(paise.positive("An autopay step must be more than 0"))
        .min(1)
        .max(5, "Autopay has at most 5 steps")
        .optional(),
});

const OFFER_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day written YYYY-MM-DD. */
function isCalendarDay(s: string): boolean {
    if (!DAY.test(s)) return false;
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * The launch offer: a business whose first paid plan starts on or before
 * `lastSignupDay` (IST, inclusive) pays these prices for `months` from its
 * first payment. `id` is stamped on the subscription; a new offer gets a
 * new id. Read on the token path only; `yearlyOfferPaise` is the old path's.
 */
export const offerSchema = z.object({
    id: z.string().regex(OFFER_ID, "Use lower-case letters, digits and dashes"),
    plans: z.record(
        z.string(),
        z.object({
            monthlyPaise: paise.positive(),
            yearlyPaise: paise.positive().optional(),
        }),
    ),
    addonPercentOff: z.number().int().min(0).max(90),
    months: z.number().int().min(1).max(24),
    lastSignupDay: z
        .string()
        .refine(isCalendarDay, "Use a real day, written YYYY-MM-DD"),
});

export const addonSchema = z.object({
    id,
    kind: z.enum(ADDON_KINDS),
    /** The module a `module` add-on switches on; absent for every other kind. */
    module: id.optional(),
    name: z.string().min(1),
    /** Monthly price before GST, per pack or per unit. */
    pricePaise: paise,
    mode: z.enum(ADDON_MODES),
    /** How much one pack adds (packs only; a unit adds one). */
    qty: z.number().int().positive(),
    /**
     * The plans it is offered on (DEC-157). Absent or empty: every plan. A
     * price that differs by plan is two add-ons of one kind, each naming its
     * plans.
     */
    plans: z.array(id).optional(),
    /** The most of it one business may hold; absent: `MAX_ADDON_QUANTITY`. */
    max: z.number().int().optional(),
});

/**
 * A look, a font pair or a colourway's id in `freeStyles`: a look or a pair
 * as `@saroh/block-contract` keys it (`quiet`, `fraunces-inter-tight`); a
 * colourway as `<template>:<colourway>` (`salon:kesar`), since a
 * colourway's id is only unique within its template.
 */
const STYLE_ID = /^[a-z][a-z0-9-]{0,39}$/;
const COLOURWAY_ID = /^[a-z][a-z0-9-]{0,39}:[a-z][a-z0-9-]{0,39}$/;
const styleIdSchema = z
    .string()
    .regex(STYLE_ID, "Use lower-case letters, digits and dashes");
const colourwayIdSchema = z
    .string()
    .regex(COLOURWAY_ID, "Name a colourway as template:colourway");

/**
 * Which looks, font pairs and colourways every business may choose
 * (DEC-177). Free ones work on every plan; the rest need the plan's
 * `themes` row. Kept here, never in code, so making one free (or paid) is
 * publishing a version, not a release. A free/paid mark, not a price.
 *
 * Absent (every version before DEC-177) or an empty list: none of that kind
 * is free beyond what a site is always allowed (the visitor's system font,
 * its own template's fonts and colourway, Classic and what it already has),
 * which the API decides (`site-style-free.ts`).
 */
export const freeStylesSchema = z.object({
    looks: z.array(styleIdSchema).default([]),
    fontPairs: z.array(styleIdSchema).default([]),
    colourways: z.array(colourwayIdSchema).default([]),
});

/** The three kinds `freeStyles` lists, in the order the admin shows them. */
export const FREE_STYLE_KINDS = ["looks", "fontPairs", "colourways"] as const;
export type FreeStyleKind = (typeof FREE_STYLE_KINDS)[number];

/**
 * A snapshot's rows, less the ones the product has retired
 * (`RETIRED_MODULE_IDS`): a version published while one was sold still
 * reads, without it. An add-on that only switched such a row on goes too.
 */
const catalogShape = z.object({
    plans: z.array(planSchema).min(1),
    groups: z.array(groupSchema),
    modules: z
        .array(moduleSchema)
        .transform((rows) => rows.filter((m) => !RETIRED_MODULE_IDS.has(m.id))),
    yearly: yearlySchema,
    gst: gstSchema,
    /** Absent from every version before stage 9: India's, in rupees. */
    currency: z.enum(CATALOG_CURRENCIES).default("INR"),
    /** Absent from every version before stage 9: GST. */
    tax: z.enum(CATALOG_TAX).default("gst"),
    /** Absent from a version published before DEC-161: 12, as it was then. */
    autopay: autopaySchema.default({ charges: AUTOPAY_CHARGES_DEFAULT }),
    addons: z
        .array(addonSchema)
        .default([])
        .transform((rows) =>
            rows.filter(
                (a) =>
                    !(
                        a.kind === "module" &&
                        a.module !== undefined &&
                        RETIRED_MODULE_IDS.has(a.module)
                    ),
            ),
        ),
    freeStyles: freeStylesSchema.optional(),
    /** The launch offer (token path). Absent: none. */
    offer: offerSchema.optional(),
    /**
     * What one Saroh-sent verification message costs the business, in paise,
     * by channel (DEC-191). Absent, or a channel left out: that channel has
     * no price, and nothing is sent on it.
     */
    messagePrices: z
        .object({
            whatsapp: paise.optional(),
            sms: paise.optional(),
            email: paise.optional(),
        })
        .optional(),
    /**
     * The money packs a business can buy for its messaging wallet (DEC-191,
     * #1241): each credits `amountPaise` (before GST). Absent: none sold.
     */
    messagePacks: z
        .array(
            z.object({
                id: z.string().trim().min(1).max(64),
                amountPaise: paise.positive(),
            }),
        )
        .optional(),
});

function duplicates(ids: readonly string[]): string[] {
    const seen = new Set<string>();
    const dup = new Set<string>();
    for (const x of ids) (seen.has(x) ? dup : seen).add(x);
    return Array.from(dup);
}

/** A catalogue snapshot, with the rules that span its parts. */
export const catalogSchema = catalogShape.superRefine((c, ctx) => {
    const issue = (message: string, path: (string | number)[]) =>
        ctx.addIssue({ code: "custom", message, path });

    for (const [list, label] of [
        [c.plans.map((p) => p.id), "plans"],
        [c.groups.map((g) => g.id), "groups"],
        [c.modules.map((m) => m.id), "modules"],
        [c.addons.map((a) => a.id), "addons"],
        [(c.messagePacks ?? []).map((m) => m.id), "messagePacks"],
    ] as const) {
        for (const d of duplicates(list))
            issue(`Two ${label} share the id "${d}"`, [label]);
    }

    for (const kind of FREE_STYLE_KINDS) {
        for (const d of duplicates(c.freeStyles?.[kind] ?? [])) {
            issue(`"${d}" is listed as free twice`, ["freeStyles", kind]);
        }
    }

    // GST is India's tax on a sale in rupees; an export carries none.
    if (c.tax === "gst" && c.currency !== "INR") {
        issue("GST applies only to a catalogue in rupees", ["tax"]);
    }

    const featured = c.plans.filter((p) => p.featured);
    if (featured.length > 1) {
        issue("Only one plan can be highlighted", ["plans"]);
    }

    c.plans.forEach((p, i) => {
        if (p.trial?.on && p.pricePaise === 0) {
            issue(`${p.name} is free, so it can't have a free trial`, [
                "plans",
                i,
                "trial",
            ]);
        }
        if ((p.trial?.firstPaise ?? 0) > p.pricePaise) {
            issue(`${p.name}'s first month can't cost more than a month`, [
                "plans",
                i,
                "trial",
                "firstPaise",
            ]);
        }
        if (p.yearlyOff && p.yearlyOfferPaise !== undefined) {
            issue(
                `${p.name} has no yearly price, so it can't have a yearly offer`,
                ["plans", i, "yearlyOfferPaise"],
            );
        } else if (
            p.yearlyOfferPaise !== undefined &&
            p.yearlyOfferPaise >= p.pricePaise * c.yearly.paid
        ) {
            issue(
                `${p.name}'s yearly offer must cost less than its regular yearly price`,
                ["plans", i, "yearlyOfferPaise"],
            );
        }
    });

    // Autopay steps (token path): rupees only, going up, a plan's on the ladder.
    const steps = c.autopay.stepsPaise;
    const usd = c.currency !== "INR";
    if (steps && usd) {
        issue("Autopay steps are for rupee plans only", [
            "autopay",
            "stepsPaise",
        ]);
    }
    if (steps?.some((x, i) => i > 0 && x <= steps[i - 1])) {
        issue("Autopay steps must go up", ["autopay", "stepsPaise"]);
    }
    c.plans.forEach((p, i) => {
        if (p.autopayStepPaise === undefined) return;
        if (usd) {
            issue("Autopay steps are for rupee plans only", [
                "plans",
                i,
                "autopayStepPaise",
            ]);
        } else if (!steps?.includes(p.autopayStepPaise)) {
            issue(`${p.name}'s autopay step must be one of the steps`, [
                "plans",
                i,
                "autopayStepPaise",
            ]);
        }
    });

    if (c.offer) {
        for (const [planId, o] of Object.entries(c.offer.plans)) {
            const path = ["offer", "plans", planId];
            const p = c.plans.find((x) => x.id === planId);
            if (!p) {
                issue(
                    `The offer names a plan that doesn't exist: ${planId}`,
                    path,
                );
                continue;
            }
            if (p.retired) {
                issue(`${p.name} is retired, so it can't have an offer`, path);
                continue;
            }
            if (p.pricePaise === 0) {
                issue(`${p.name} is free, so it can't have an offer`, path);
                continue;
            }
            if (o.monthlyPaise > p.pricePaise) {
                issue(
                    `${p.name}'s offer must not cost more than its regular price`,
                    [...path, "monthlyPaise"],
                );
            }
            if (o.yearlyPaise === undefined) continue;
            // planYearlySold (offer.ts) inlined: offer.ts imports this file.
            // A retired plan was turned away above.
            if (!(c.yearly.on && !p.yearlyOff)) {
                issue(
                    `${p.name} has no yearly price, so it can't have a yearly offer`,
                    [...path, "yearlyPaise"],
                );
            } else if (o.yearlyPaise > p.pricePaise * c.yearly.paid) {
                issue(
                    `${p.name}'s offer must not cost more than its regular price`,
                    [...path, "yearlyPaise"],
                );
            }
        }
    }

    const planIds = new Set(c.plans.map((p) => p.id));
    const groupIds = new Set(c.groups.map((g) => g.id));
    const moduleIds = new Set(c.modules.map((m) => m.id));

    c.modules.forEach((m, i) => {
        if (!groupIds.has(m.group)) {
            issue(`${m.name} is in a group that doesn't exist: ${m.group}`, [
                "modules",
                i,
                "group",
            ]);
        }
        for (const planId of Object.keys(m.cells)) {
            if (!planIds.has(planId)) {
                issue(`${m.name} has a cell for an unknown plan: ${planId}`, [
                    "modules",
                    i,
                    "cells",
                    planId,
                ]);
            }
        }
        // Only storage counts in a unit with fractions (GB).
        const fractional =
            Object.prototype.hasOwnProperty.call(MODULE_MAP, m.id) &&
            MODULE_MAP[m.id].limitKey === "storageGb";
        for (const [planId, cell] of Object.entries(m.cells)) {
            if (
                cell.inc &&
                cell.limit !== null &&
                !fractional &&
                !Number.isInteger(cell.limit)
            ) {
                issue(`${m.name}'s limit must be a whole number`, [
                    "modules",
                    i,
                    "cells",
                    planId,
                    "limit",
                ]);
            }
        }
        if (m.child && !m.menu) {
            issue(`${m.name} names a menu row without its menu`, [
                "modules",
                i,
                "child",
            ]);
        }
    });

    c.addons.forEach((a, i) => {
        if (a.kind === "module") {
            if (!a.module || !moduleIds.has(a.module)) {
                issue(`${a.name} must name a module that exists`, [
                    "addons",
                    i,
                    "module",
                ]);
            }
        } else if (a.module !== undefined) {
            issue(`${a.name} adds to a limit, so it names no module`, [
                "addons",
                i,
                "module",
            ]);
        }
        if (a.kind !== "module" && !moduleIds.has(a.kind)) {
            issue(`${a.name} raises ${a.kind}, which isn't in the catalogue`, [
                "addons",
                i,
                "kind",
            ]);
        }
        for (const planId of a.plans ?? []) {
            if (!planIds.has(planId)) {
                issue(`${a.name} is offered on an unknown plan: ${planId}`, [
                    "addons",
                    i,
                    "plans",
                ]);
            }
        }
        if (a.max !== undefined && (a.max < 1 || a.max > MAX_ADDON_QUANTITY)) {
            issue(
                `${a.name}'s maximum must be from 1 to ${MAX_ADDON_QUANTITY}`,
                ["addons", i, "max"],
            );
        }
        // One price a plan: two add-ons for the same thing never share one.
        for (const b of c.addons.slice(0, i)) {
            if (b.kind !== a.kind || b.module !== a.module) continue;
            const shared = c.plans.find(
                (p) => addonOfferedOn(a, p.id) && addonOfferedOn(b, p.id),
            );
            if (shared) {
                issue(
                    `${b.name} and ${a.name} are both offered on ${shared.name}; a plan takes one of them`,
                    ["addons", i, "plans"],
                );
            }
        }
    });
});

export type Catalog = z.infer<typeof catalogSchema>;
export type CatalogInput = z.input<typeof catalogSchema>;
export type Plan = z.infer<typeof planSchema>;
export type Group = z.infer<typeof groupSchema>;
export type CatalogModule = z.infer<typeof moduleSchema>;
export type Cell = z.infer<typeof cellSchema>;
export type IncludedCell = z.infer<typeof includedCellSchema>;
export type ExcludedCell = z.infer<typeof excludedCellSchema>;
export type Addon = z.infer<typeof addonSchema>;
export type Yearly = z.infer<typeof yearlySchema>;
export type Trial = z.infer<typeof trialSchema>;
export type Autopay = z.infer<typeof autopaySchema>;
export type CatalogOffer = z.infer<typeof offerSchema>;
export type FreeStyles = z.infer<typeof freeStylesSchema>;

/**
 * A catalogue's currency and tax mode. Tolerates a snapshot or draft read
 * without the schema, or one from before stage 9: rupees and GST.
 */
export function catalogMoney(
    catalog: { currency?: string; tax?: string } | null | undefined,
): { currency: CatalogCurrency; tax: CatalogTax } {
    const currency = (CATALOG_CURRENCIES as readonly string[]).includes(
        catalog?.currency ?? "",
    )
        ? (catalog?.currency as CatalogCurrency)
        : "INR";
    return { currency, tax: catalog?.tax === "none" ? "none" : "gst" };
}

/** A cell the snapshot leaves out reads as excluded and locked. */
export const MISSING_CELL: ExcludedCell = { inc: false, off: "locked" };

/**
 * What a plan's offer charges for its first days, before GST (DEC-093): the
 * catalogue's nominal first month, or zero when they're free or there's no
 * offer.
 */
export function trialFirstPaise(plan: Pick<Plan, "trial">): number {
    return plan.trial?.on ? (plan.trial.firstPaise ?? 0) : 0;
}

/**
 * How many monthly charges one autopay approval covers on this catalogue
 * (DEC-161). Tolerates a snapshot or draft read without the schema (no
 * `autopay`): that is the count every version before it had.
 */
export function autopayCharges(
    catalog: { autopay?: { charges?: number } } | null | undefined,
): number {
    return catalog?.autopay?.charges ?? AUTOPAY_CHARGES_DEFAULT;
}

/**
 * The looks, font pairs and colourways a catalogue makes free (DEC-177),
 * every list present. Tolerates a snapshot or draft read without the schema,
 * or one published before DEC-177: none is free then.
 */
export function freeStylesOf(
    catalog: { freeStyles?: Partial<FreeStyles> } | null | undefined,
): FreeStyles {
    const f = catalog?.freeStyles;
    return {
        looks: [...(f?.looks ?? [])],
        fontPairs: [...(f?.fontPairs ?? [])],
        colourways: [...(f?.colourways ?? [])],
    };
}

/** Whether an add-on is offered on a plan: every plan unless it names some. */
export function addonOfferedOn(
    addon: { plans?: readonly string[] },
    planId: string,
): boolean {
    return !addon.plans?.length || addon.plans.includes(planId);
}

/** The most of an add-on one business may hold. */
export function addonMaxQuantity(addon: { max?: number }): number {
    return addon.max ?? MAX_ADDON_QUANTITY;
}

/**
 * "Plan B and Plan C" for an add-on that names its plans, in catalogue
 * order; empty when it is offered on every plan.
 */
export function addonPlanNames(
    catalog: Pick<Catalog, "plans">,
    addon: { plans?: readonly string[] },
): string {
    const names = catalog.plans
        .filter((p) => addon.plans?.includes(p.id))
        .map((p) => p.name);
    const last = names.pop();
    if (!last) return "";
    return names.length ? `${names.join(", ")} and ${last}` : last;
}

export function cellOf(module: CatalogModule, planId: string): Cell {
    return module.cells[planId] ?? MISSING_CELL;
}

/** Parse a snapshot, throwing a readable error. */
/**
 * Storage was soft on every plan until DEC-227 made it follow its cell, and
 * a cell saved before then has no `soft`: it stays soft. Only an explicit
 * `soft: false` makes storage hard (N4). Every other row's missing `soft`
 * is hard, as the schema defaults it.
 */
function storageSoftUnlessSaid(input: unknown): unknown {
    if (!input || typeof input !== "object") return input;
    const modules = (input as { modules?: unknown }).modules;
    if (!Array.isArray(modules)) return input;
    return {
        ...input,
        modules: modules.map((m: unknown) => {
            const row = m as { id?: unknown; cells?: unknown } | null;
            if (
                !row ||
                typeof row.id !== "string" ||
                !Object.prototype.hasOwnProperty.call(MODULE_MAP, row.id) ||
                MODULE_MAP[row.id].limitKey !== "storageGb" ||
                !row.cells ||
                typeof row.cells !== "object"
            )
                return m;
            const cells = Object.fromEntries(
                Object.entries(row.cells).map(
                    ([plan, c]: [string, unknown]) => {
                        const cell = c as {
                            inc?: unknown;
                            soft?: unknown;
                        } | null;
                        return [
                            plan,
                            cell?.inc === true && cell.soft === undefined
                                ? { ...cell, soft: true }
                                : c,
                        ];
                    },
                ),
            );
            return { ...row, cells };
        }),
    };
}

export function parseCatalog(input: unknown): Catalog {
    return catalogSchema.parse(storageSoftUnlessSaid(input));
}

/** Validate without throwing: the messages the admin shows next to Publish. */
export function validateCatalog(
    input: unknown,
): { ok: true; catalog: Catalog } | { ok: false; errors: string[] } {
    const r = catalogSchema.safeParse(storageSoftUnlessSaid(input));
    if (r.success) return { ok: true, catalog: r.data };
    return {
        ok: false,
        errors: r.error.issues.map((i) =>
            i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message,
        ),
    };
}

/**
 * A catalogue with only its free plans, in another currency and tax mode
 * (stage 9, KTD3b): the Global edition's first version, made from India's
 * live one so Free's rows and limits match without a number in the repo.
 * Paid plans, their cells, first-month offers, add-ons, yearly and message
 * prices go; nothing in it has a price to set.
 */
export function freeOnlyCatalog(
    catalog: Catalog,
    money: { currency: CatalogCurrency; tax: CatalogTax },
): Catalog {
    const plans = catalog.plans
        .filter((p) => p.pricePaise === 0 && !p.retired)
        .map(({ trial: _trial, autopayStepPaise: _step, ...p }) => p);
    const ids = new Set(plans.map((p) => p.id));
    return parseCatalog({
        ...catalog,
        ...money,
        plans,
        modules: catalog.modules.map((m) => ({
            ...m,
            cells: Object.fromEntries(
                Object.entries(m.cells).filter(([id]) => ids.has(id)),
            ),
        })),
        yearly: { ...catalog.yearly, on: false },
        // Autopay steps are rupees only; an offer has no free plan to price.
        autopay: { charges: catalog.autopay.charges },
        offer: undefined,
        addons: [],
        messagePrices: undefined,
        messagePacks: undefined,
    });
}
