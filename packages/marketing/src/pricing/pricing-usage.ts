import type {
    Addon,
    AddonKind,
    Catalog,
    CatalogModule,
    Plan,
} from "@saroh/pricing-catalog";
import {
    addonOfferedOn,
    cellOf,
    limitWordsFor,
    offeredPlans,
} from "@saroh/pricing-catalog";

import { sentenceList } from "../sentence-list";
import { packOfferPaise, shownOffer } from "./launch-offer";
import type {
    PacksView,
    PricingSite,
    UsageCell,
    UsageRow,
    UsageView,
} from "./pricing-model";
import { NOT_INCLUDED } from "./pricing-model";

/**
 * "Usage beyond your plan": one row per catalogue row a business can add to,
 * one column per plan, each cell in one phrasing (the owner's brief of
 * 14 Oct 2026, after Vercel's pricing page). Every number is the
 * catalogue's, formatted and taxed as the site says (`PricingSite`); the code
 * holds only the words around them.
 */

type LimitKind = Exclude<AddonKind, "module">;

/** What one of a kind is called after a number: one, and many. */
const NOUN: Record<LimitKind, [string, string]> = {
    members: ["person", "people"],
    products: ["product", "products"],
    orders: ["order", "orders"],
    // Online ones only (DEC-095): the team's own bookings are never capped.
    bookings: ["online booking", "online bookings"],
    integrations: ["connection", "connections"],
    "ask-ai": ["question", "questions"],
};

/**
 * Rows counted over the billing period with no add-on to buy (plan
 * 2026-11-13-002, U10): the catalogue's id, the words, and the release
 * switch that hides the row until the feature ships. Ask AI shows no price
 * for more ("Request more" only); the API shows its allowance only.
 */
const PERIOD_ROWS: Partial<Record<string, { label: string; switch: string }>> =
    {
        "ask-ai-questions": { label: "Ask AI questions", switch: "ask-ai" },
        "api-requests": { label: "API requests", switch: "developers" },
    };

/** One plan's cell for a billing-period row: the allowance, nothing to buy. */
export function periodCell(
    module: CatalogModule,
    planId: string,
    count: (n: number) => string,
): string {
    const c = cellOf(module, planId);
    if (!c.inc) return NOT_INCLUDED;
    if (c.limit === null) return "No limit";
    return `${count(c.limit)} each billing period included`;
}

/**
 * Add-ons are bought on a paid plan billed through the provider
 * (`PRICING_ROLLOUT.md` › Add-ons), so a free plan offers none whatever the
 * add-on names.
 */
function addonFor(
    catalog: Catalog,
    plan: Plan,
    match: (a: Addon) => boolean,
): Addon | undefined {
    if (plan.pricePaise === 0) return undefined;
    return catalog.addons.find((a) => match(a) && addonOfferedOn(a, plan.id));
}

/** One plan's cell for a row a pack or a unit adds to. */
export function limitCell(input: {
    module: CatalogModule;
    planId: string;
    addon?: Addon;
    money: (paise: number) => string;
    count: (n: number) => string;
    /** The launch offer's percent off packs (U11): struck to it when above 0. */
    percent?: number;
}): UsageCell {
    const { count } = input;
    const c = cellOf(input.module, input.planId);
    if (!c.inc) return NOT_INCLUDED;
    if (c.limit === null) return "No limit";
    const pm = c.per === "month" ? " a month" : "";
    const included = `${count(c.limit)}${pm} included`;
    const a = input.addon;
    if (!a || a.kind === "module") return included;
    const [one, many] = NOUN[a.kind];
    const price = input.money(a.pricePaise);
    const per =
        a.mode === "unit" ? ` per ${one} a month` : ` per ${count(a.qty)}`;
    const step = a.mode === "unit" ? 1 : a.qty;
    const upTo =
        a.max === undefined
            ? ""
            : `, up to ${count(c.limit + a.max * step)} ${many}${pm}`;
    const percent = input.percent ?? 0;
    if (percent > 0) {
        return {
            lead: `${included}, then `,
            was: price,
            now: input.money(packOfferPaise(a.pricePaise, percent)),
            tail: `${per}${upTo}`,
        };
    }
    return `${included}, then ${price}${per}${upTo}`;
}

/** One plan's cell for a module a plan can add on its own. */
export function moduleCell(input: {
    module: CatalogModule;
    planId: string;
    addon?: Addon;
    money: (paise: number) => string;
    /** The launch offer's percent off add-ons (U11). */
    percent?: number;
}): UsageCell {
    if (cellOf(input.module, input.planId).inc) return "Included";
    if (!input.addon) return NOT_INCLUDED;
    const price = input.money(input.addon.pricePaise);
    const percent = input.percent ?? 0;
    if (percent > 0) {
        return {
            lead: "Add it for ",
            was: price,
            now: input.money(packOfferPaise(input.addon.pricePaise, percent)),
            tail: " a month",
        };
    }
    return `Add it for ${price} a month`;
}

/**
 * The rows: every catalogue row the pricing page shows that some offered
 * paid plan can add to, by group and in catalogue order: a capped row with
 * a pack or unit of its kind, or a row a plan leaves out with an add-on
 * that switches it on. A row nobody can grow past is left out, except a
 * billing-period row (`PERIOD_ROWS`), which shows unless its switch is in
 * `off`, so admin can fill it in before release.
 */
export function usageRows(
    catalog: Catalog,
    withTax: boolean,
    site: PricingSite,
    off: readonly string[] = [],
): { rows: UsageRow[]; modules: CatalogModule[] } {
    const money = (p: number) =>
        site.money(withTax && site.tax ? site.tax.add(p) : p);
    const plans = offeredPlans(catalog);
    const percent = shownOffer(catalog)?.addonPercentOff ?? 0;
    const rows: UsageRow[] = [];
    const modules: CatalogModule[] = [];
    for (const g of catalog.groups) {
        const lines: UsageRow[] = [];
        for (const m of catalog.modules) {
            if (m.group !== g.id || m.pricing === "hidden") continue;
            const period = PERIOD_ROWS[m.id];
            if (period) {
                if (off.includes(period.switch)) continue;
                lines.push({
                    kind: "line",
                    label: period.label,
                    what: m.what,
                    cells: plans.map((p) => periodCell(m, p.id, site.count)),
                });
                modules.push(m);
                continue;
            }
            const match = (a: Addon) =>
                a.kind === "module" ? a.module === m.id : a.kind === m.id;
            const addons = plans.map((p) => addonFor(catalog, p, match));
            // A pack raises a cap, a module add-on fills a gap: a row
            // shows when some plan has one it can use.
            const usable = plans.some((p, i) => {
                const c = cellOf(m, p.id);
                return (
                    !!addons[i] &&
                    (addons[i]?.kind === "module"
                        ? !c.inc
                        : c.inc && c.limit !== null)
                );
            });
            if (!usable) continue;
            const isModule = addons.some((a) => a?.kind === "module");
            lines.push({
                kind: "line",
                label: m.name,
                what: m.what,
                cells: plans.map((p, i) =>
                    (isModule ? moduleCell : limitCell)({
                        module: m,
                        planId: p.id,
                        addon: addons[i],
                        money,
                        count: site.count,
                        percent,
                    }),
                ),
            });
            modules.push(m);
        }
        if (lines.length) rows.push({ kind: "group", label: g.name }, ...lines);
    }
    return { rows, modules };
}

/** What a row counts, in words: "online bookings", else its name. */
function counted(m: CatalogModule): string {
    const what = limitWordsFor(m.id)?.what;
    return what ? what.replace(/ a month$/, "") : m.name.toLowerCase();
}

/**
 * The notes under the table, each true of the product today (DEC-157,
 * `PRICING_ROLLOUT.md` › Add-ons, `billing/metering.service.ts`).
 */
export function usageNotes(
    catalog: Catalog,
    modules: CatalogModule[],
    withTax: boolean,
    site: PricingSite,
): string[] {
    const notes = [
        ...packTimingNotes(catalog, site),
        // `PUT …/billing/addons/:id`: limits move at once; on the token
        // path a removal waits for the cycle's end.
        site.tokens
            ? "Add one any time in Settings › Plan and billing, and your allowance grows at once. Removing one takes effect at the end of your cycle."
            : site.tokens === false
              ? "Add or remove it any time in Settings › Plan and billing, and your allowance changes at once."
              : "Add one any time in Settings › Plan and billing, and your allowance grows at once.",
    ];
    notes.push(...pastAllowanceNotes(catalog, modules));
    if (site.tax) {
        notes.push(withTax ? site.tax.noteIncl : site.tax.noteExcl);
    }
    return notes;
}

/**
 * When a pack is paid, by the way the site's plans are collected
 * (`PricingSite.tokens`): the token path charges on adding, with a credit
 * for days already paid, and a yearly plan's packs monthly from the first;
 * the old path bills after the month (`addon-charges.ts`), and a year paid
 * once charges what is left of the year on adding (`addons.service.ts`).
 * Nothing where the site can't say.
 */
export function packTimingNotes(
    catalog: Catalog,
    site: Pick<PricingSite, "tokens">,
): string[] {
    if (site.tokens === undefined) return [];
    const yearly = catalog.yearly.on;
    return site.tokens
        ? [
              "A pack is paid when you add it, and you're credited for the days you'd already paid.",
              yearly
                  ? "On a yearly plan, packs and extra team members are paid monthly, from the day you add the first."
                  : "",
          ].filter(Boolean)
        : [
              "A pack is billed after the month it covers. Added part-way through, it costs only the days left.",
              yearly
                  ? "On a yearly plan, a pack is paid when you add it, for the rest of your year."
                  : "",
          ].filter(Boolean);
}

/**
 * What happens past a plan's allowance, each true of the product today:
 * soft monthly rows still come in on paid plans (`rowGate`), and a free
 * plan's allowance is what it gets. Under the usage table and in the
 * pricing questions.
 */
export function pastAllowanceNotes(
    catalog: Catalog,
    modules: CatalogModule[] = usageRows(catalog, false, {
        money: String,
        count: String,
        tax: null,
    }).modules,
): string[] {
    const plans = offeredPlans(catalog);
    const paid = plans.filter((p) => p.pricePaise > 0);
    const notes: string[] = [];
    // A soft cell counts and tells, and never refuses (`rowGate`): said
    // for the monthly rows customers fill (orders, bookings) whose every
    // cap on a paid plan is soft.
    const soft = modules.filter((m) => {
        const caps = paid
            .map((p) => cellOf(m, p.id))
            .filter((c) => c.inc && c.limit !== null);
        return (
            caps.length > 0 &&
            caps.every((c) => c.inc && c.soft && c.per === "month")
        );
    });
    if (soft.length) {
        const on = paid.filter((p) =>
            soft.some((m) => {
                const c = cellOf(m, p.id);
                return c.inc && c.limit !== null;
            }),
        );
        notes.push(
            `On ${sentenceList(on.map((p) => p.name))}, ${sentenceList(soft.map(counted))} past the allowance still come in, so no customer is turned away.`,
        );
    }
    const free = plans.filter((p) => p.pricePaise === 0);
    if (free.length && paid.length) {
        notes.push(
            `On ${sentenceList(free.map((p) => p.name))}, the allowance is what you get: adding more is for paid plans.`,
        );
    }
    return notes;
}

/** The section, or null when no plan a visitor can choose can add anything. */
export function usageView(
    catalog: Catalog,
    withTax: boolean,
    site: PricingSite,
    off: readonly string[] = [],
): UsageView | null {
    const { rows, modules } = usageRows(catalog, withTax, site, off);
    if (!rows.length) return null;
    return { rows, notes: usageNotes(catalog, modules, withTax, site) };
}

const PACK_KINDS: { kind: LimitKind; monthly: boolean }[] = [
    { kind: "products", monthly: false },
    { kind: "orders", monthly: true },
    { kind: "bookings", monthly: true },
    { kind: "members", monthly: false },
    { kind: "ask-ai", monthly: false },
];

/**
 * The packs table (board PRP, "Packs, a month"): each pack or unit a paid
 * plan can add, its price on each plan, struck to the launch offer's when
 * the page shows one, then the board's notes. Null when nothing can be
 * added. Every figure is the catalogue's.
 */
export function packsView(
    catalog: Catalog,
    withTax: boolean,
    site: PricingSite,
): PacksView | null {
    const money = (p: number) =>
        site.money(withTax && site.tax ? site.tax.add(p) : p);
    const offer = shownOffer(catalog);
    const percent = offer?.addonPercentOff ?? 0;
    const paid = offeredPlans(catalog).filter((p) => p.pricePaise > 0);
    const priced = (a: Addon | undefined, tail = ""): UsageCell => {
        if (!a) return NOT_INCLUDED;
        const was = money(a.pricePaise);
        return percent > 0
            ? {
                  lead: "",
                  was,
                  now: money(packOfferPaise(a.pricePaise, percent)),
                  tail,
              }
            : `${was}${tail}`;
    };
    const lines: {
        label: string;
        addons: (Addon | undefined)[];
        cells: UsageCell[];
    }[] = [];
    for (const { kind, monthly } of PACK_KINDS) {
        const addons = paid.map((p) =>
            addonFor(catalog, p, (a) => a.kind === kind),
        );
        const first = addons.find((a) => a);
        if (!first) continue;
        const [one, many] = NOUN[kind];
        const label =
            kind === "members"
                ? "An extra team member"
                : kind === "ask-ai"
                  ? `${site.count(first.qty)} more Ask AI ${first.qty === 1 ? one : many}`
                  : first.mode === "unit"
                    ? `One more ${one}${monthly ? " a month" : ""}`
                    : `${site.count(first.qty)} more ${many.replace(/^online /, "")}${monthly ? " a month" : ""}`;
        lines.push({
            label,
            addons,
            cells: addons.map((a) =>
                priced(
                    a,
                    kind === "members" && a?.max !== undefined
                        ? ` each, up to ${site.count(a.max)} more`
                        : "",
                ),
            ),
        });
    }
    // An add-on that switches a feature on, by its own name.
    const modules = [
        ...new Set(
            catalog.addons
                .filter((a) => a.kind === "module")
                .map((a) => a.module ?? a.id),
        ),
    ];
    for (const id of modules) {
        const addons = paid.map((p) =>
            addonFor(
                catalog,
                p,
                (a) => a.kind === "module" && (a.module ?? a.id) === id,
            ),
        );
        const first = addons.find((a) => a);
        if (!first) continue;
        lines.push({
            label: first.name,
            addons,
            cells: addons.map((a) => priced(a)),
        });
    }
    if (!lines.length) return null;
    const keep = paid
        .map((_, j) => j)
        .filter((j) => lines.some((l) => l.addons[j]));
    const months =
        offer?.months === 1
            ? "your first month"
            : `your first ${offer?.months ?? 0} months`;
    const notes: string[] = [];
    if (percent > 0) {
        notes.push(
            `Launch offer: packs are ${percent}% off for ${months} too, then the struck price.`,
        );
    }
    // The yearly packs' offer is said once, in "Can I pay yearly?".
    notes.push(...packTimingNotes(catalog, site));
    const free = offeredPlans(catalog).filter((p) => p.pricePaise === 0);
    const [soft] = pastAllowanceNotes(catalog).filter((n) =>
        n.includes("still come in"),
    );
    const lead = [
        soft
            ? soft
                  .replace(/^On [^,]+, /, "")
                  .replace(/ past the allowance/, " past your plan")
            : "",
        `Add a pack when you need more${free.length ? `; ${sentenceList(free.map((p) => p.name))} has none` : ""}.`,
    ]
        .filter(Boolean)
        .map((s) => s[0].toUpperCase() + s.slice(1))
        .join(" ");
    return {
        cols: keep.map((j) => ({
            id: paid[j].id,
            name: paid[j].name,
            featured: paid[j].featured,
        })),
        per: site.tax
            ? withTax
                ? `a month${site.tax.afterIncl}`
                : `a month${site.tax.afterExcl}`
            : "a month",
        rows: lines.map((l) => ({
            label: l.label,
            cells: keep.map((j) => l.cells[j]),
        })),
        lead,
        notes,
    };
}
