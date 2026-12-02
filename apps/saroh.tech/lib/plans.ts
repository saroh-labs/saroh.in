import { withBuildRetries } from "@saroh/marketing/build-retry";
import type { CalcModel } from "@saroh/marketing/calculator";
import { calculatorModel } from "@saroh/marketing/calculator-model";
import type {
    PlanCardView,
    PricingPageModel,
    PricingView,
} from "@saroh/marketing/pricing-model";
import {
    placeholderPricingModel,
    pricingPageModel,
} from "@saroh/marketing/pricing-view";
import { sentenceList } from "@saroh/marketing/sentence-list";
import type { Catalog } from "@saroh/pricing-catalog";
import {
    catalogMoney,
    cellOf,
    countedWhat,
    formatMinor,
    indiaOnlyWord,
    LIMIT_WORDS,
    limitWordsFor,
    parseCatalog,
    pausedWords,
} from "@saroh/pricing-catalog";

import type { FaqId } from "@/content/faq";
import { faqItems, PAY_CARD_ONLINE } from "@/content/faq";
import { FREE_PLAN_LINE } from "@/content/home";
import { planWords } from "@/content/plan-words";
import { PRICING } from "@/content/pricing";
import { featuresOff } from "@/lib/feature-switches";
import { formatDate } from "@/lib/tools/dates";

import { findClaims } from "../scripts/claims.mjs";

/** Words of India's catalogue that mean nothing on this edition (`indiaOnlyWord`). */
const indiaOnly = (text: string) => indiaOnlyWord(text) !== null;

/**
 * Rows for what a Global business can't use yet, hidden whatever the
 * catalogue says (15 Nov 2026): renewing memberships, until Subscriptions
 * works on Global. Take an id out once its feature does.
 */
const NOT_ON_GLOBAL_YET: ReadonlySet<string> = new Set(["subscriptions"]);

/** What this site may not claim on /pricing (`check-claims`: Stripe, "who can change", …). */
const claimed = (text: string | undefined) =>
    Boolean(text) && findClaims("/pricing", text).length > 0;

/** A text the page may print, or blank. */
const safe = (text: string) => (claimed(text) ? "" : text);

/**
 * The catalogue as this edition's pricing page may show it (owner, 8 Nov
 * 2026: "filter and flag"): a row whose name says something India-only is
 * hidden, and a plan's words that do are left blank, so the page never
 * prints them. The admin console flags the same words on the draft.
 *
 * Every catalogue text /pricing prints also passes this site's claim rules
 * (30 Nov 2026: the Global catalogue's row descriptions said "Stripe" and
 * "who can change"): a plan's tagline and button words, a row's
 * description, menu words and cells are left blank when they break one; a
 * row whose name or group does is hidden, and so is an add-on so named. The
 * catalogue is shared words; the claims are this site's. A plan's own name
 * isn't touched: `check-claims` still fails the build on one.
 */
export function withoutIndiaWords(catalog: Catalog): Catalog {
    const hiddenGroups = new Set(
        catalog.groups.filter((g) => claimed(g.name)).map((g) => g.id),
    );
    return {
        ...catalog,
        plans: catalog.plans.map((p) => ({
            ...p,
            tagline: safe(p.tagline),
            cta: safe(p.cta),
        })),
        addons: catalog.addons.filter((a) => !claimed(a.name)),
        modules: catalog.modules.map((m) =>
            NOT_ON_GLOBAL_YET.has(m.id) ||
            indiaOnly(`${m.name} ${m.what}`) ||
            claimed(m.name) ||
            hiddenGroups.has(m.group)
                ? { ...m, pricing: "hidden" }
                : {
                      ...m,
                      what: safe(m.what),
                      ...(m.menu !== undefined ? { menu: safe(m.menu) } : {}),
                      ...(m.child !== undefined
                          ? { child: safe(m.child) }
                          : {}),
                      cells: Object.fromEntries(
                          Object.entries(m.cells).map(([plan, cell]) => [
                              plan,
                              cell.inc &&
                              (indiaOnly(`${cell.text} ${cell.card}`) ||
                                  claimed(`${cell.text} ${cell.card}`))
                                  ? { ...cell, text: "", card: "" }
                                  : cell,
                          ]),
                      ),
                  },
        ),
    };
}

/**
 * The published catalogue, when the page is built, for Free's limits alone.
 * Anything short of a valid answer is null: no `API_URL`, no version published
 * (404), the API down, or a snapshot that doesn't validate. Locally the page then
 * keeps its general lines. A deploy's build (`CF_DEPLOY=1`) tries again for about
 * a minute (the API often redeploys at the same time) and then fails, so a site
 * without its pricing never goes live (owner, 1 Dec 2026).
 */
export async function readCatalog(
    api = process.env.API_URL?.trim(),
    fetcher: typeof fetch = fetch,
): Promise<Catalog | null> {
    return (await readPricing(api, fetcher))?.catalog ?? null;
}

/**
 * The catalogue and whether Saroh sells its paid plans now (stage 9,
 * DEC-211: the API's `offered`, its switch on and a paid plan published).
 * Null as {@link readCatalog} is.
 */
export async function readPricing(
    api = process.env.API_URL?.trim(),
    fetcher: typeof fetch = fetch,
): Promise<{ catalog: Catalog; offered: boolean; cardOnline: boolean } | null> {
    const deploying =
        process.env.CF_DEPLOY === "1" &&
        process.env.NEXT_PHASE === "phase-production-build";
    if (!api) {
        if (deploying)
            throw new Error("[pricing] API_URL is unset in a deploy");
        return null;
    }
    const once = async () => {
        const res = await fetcher(`${api}/public/pricing`, {
            headers: { accept: "application/json" },
            cache: "force-cache",
            signal: AbortSignal.timeout(5000),
        });
        // A deploy needs a published catalogue: no 404 fallback there.
        if (res.status === 404 && !deploying) return null;
        if (!res.ok) throw new Error(`GET /public/pricing: ${res.status}`);
        const body = (await res.json()) as {
            catalog?: unknown;
            offered?: unknown;
            cardOnline?: unknown;
        };
        return {
            catalog: parseCatalog(body.catalog),
            offered: body.offered === true,
            cardOnline: body.cardOnline === true,
        };
    };
    if (deploying) return withBuildRetries(once);
    try {
        return await once();
    } catch (err) {
        console.warn(
            "[pricing] the catalogue could not be read; Free keeps its general lines",
            err instanceof Error ? err.message : err,
        );
        return null;
    }
}

/**
 * Whether Saroh sells Grow and Pro here now: the API's `offered`, read once
 * per build (the fetch is cached). Every plan line follows it
 * (`content/plan-words.ts`); no answer is off.
 */
export async function paidPlansOn(
    /** A page that has read the API already passes what it read. */
    read:
        | { offered: boolean }
        | null
        | Promise<{ offered: boolean } | null> = readPricing(),
): Promise<boolean> {
    return (await read)?.offered ?? false;
}

const freePlanOf = (catalog: Catalog) =>
    catalog.plans.find(
        (p) => p.id === "free" && p.pricePaise === 0 && !p.retired,
    );

/** "Your website" → "your website"; "1 website" stays. */
const lowerFirst = (s: string) =>
    /^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s;

/**
 * The line under a hero's buttons, as saroh.in builds it: "Free to start: 1
 * website, … and …. No card needed.", from Free's card lines for the modules
 * `FREE_PLAN_LINE` picks. With no catalogue, or none of them, the fallback.
 */
export function freePlanLine(catalog: Catalog | null): string {
    const { lead, modules, tail, fallback } = FREE_PLAN_LINE;
    const free = catalog && freePlanOf(catalog);
    if (!catalog || !free) return fallback;
    const parts = modules.flatMap((id) => {
        const m = catalog.modules.find((x) => x.id === id);
        if (m?.pricing !== "show") return [];
        const cell = cellOf(m, free.id);
        return cell.inc && cell.card && !indiaOnly(cell.card)
            ? [lowerFirst(cell.card)]
            : [];
    });
    return parts.length ? `${lead}: ${sentenceList(parts)}. ${tail}` : fallback;
}

/** A page's questions. "start-free" lists Free's limits when the catalogue was read. */
export function faqWithPlans(
    catalog: Catalog | null,
    ids: FaqId[],
    /** The API's `cardOnline` (`STRIPE_PAYMENTS`): the pay answer says card online only then. */
    cardOnline = false,
    /** The API's `offered` ({@link paidPlansOn}): the domain answer's plan words. */
    plansOn: boolean,
) {
    const domain = planWords(plansOn).domain;
    const limits = catalog && freeLimitLines(catalog);
    return faqItems(ids).map((item, i) =>
        ids[i] === "start-free" && limits
            ? {
                  ...item,
                  a: `Free includes ${sentenceList(limits.map(lowerFirst))}. No card needed.`,
              }
            : ids[i] === "pay" && cardOnline
              ? { ...item, a: `${item.a} ${PAY_CARD_ONLINE}` }
              : ids[i] === "domain"
                ? { ...item, a: `${item.a} ${domain}` }
                : item,
    );
}

/**
 * Free's limits, in saroh.in's words: its card line, or for a capped row with
 * none, the words the limit's own notices use. It reads Free's cells and
 * nothing else, so a price or a paid plan's contents can't reach the page.
 * Null when the catalogue has no free plan or says nothing for it.
 */
export function freeLimitLines(catalog: Catalog): string[] | null {
    const free = freePlanOf(catalog);
    if (!free) return null;
    const lines = catalog.modules.flatMap((m) => {
        if (m.pricing !== "show") return [];
        const cell = cellOf(m, free.id);
        if (!cell.inc) return [];
        const words = limitWordsFor(m.id);
        const line =
            cell.card ||
            (words && cell.limit !== null
                ? `${cell.limit.toLocaleString("en-US")} ${countedWhat(words.what, cell.limit)}`
                : "");
        return line && !indiaOnly(line) ? [line] : [];
    });
    return lines.length ? lines : null;
}

/**
 * What Free's limits do, for /pricing: each capped row's line, and what its own
 * notices say happens at the limit (`LIMIT_WORDS`, the words the API refuses
 * in). The team's row stays out, since these pages speak to one person (DEC-203).
 * Null with no catalogue: the page keeps its footnote.
 */
export function freeUsage(
    catalog: Catalog | null,
): { label: string; at: string }[] | null {
    const free = catalog && freePlanOf(catalog);
    if (!catalog || !free) return null;
    const rows = catalog.modules.flatMap((m) => {
        if (m.pricing !== "show") return [];
        const cell = cellOf(m, free.id);
        const words = limitWordsFor(m.id);
        if (
            !cell.inc ||
            cell.limit === null ||
            !words ||
            words === LIMIT_WORDS.teamMembers
        ) {
            return [];
        }
        const label =
            cell.card ||
            `${cell.limit.toLocaleString("en-US")} ${countedWhat(words.what, cell.limit)}`;
        return indiaOnly(label)
            ? []
            : [{ label, at: pausedWords(words, cell.soft) }];
    });
    return rows.length ? rows : null;
}

/**
 * The pricing page's plans: the whole catalogue in its own money, dollars
 * with no tax, once a paid plan is published (owner, 15 Nov 2026: show the
 * prices, coming soon, before Saroh sells them). The paid plans' cards keep
 * Coming soon and Tell me when until billing is on (`components/pricing`).
 * Never an India catalogue, which is in rupees; with no catalogue, Free's
 * general lines and paid plans with no price. A yearly offer (struck price,
 * "save up to X%") and the launch offer show only once paid plans are on
 * sale (`on`, DEC-211).
 */
export function pricingModel(
    whole: Catalog | null = null,
    on = false,
): PricingPageModel {
    // Not on sale: no yearly offer and no launch offer on a Coming soon card.
    const catalog =
        whole && !on
            ? {
                  ...whole,
                  offer: undefined,
                  plans: whole.plans.map(
                      ({ yearlyOfferPaise: _offer, ...plan }) => plan,
                  ),
              }
            : whole;
    const money = catalog ? catalogMoney(catalog) : null;
    if (
        catalog &&
        money?.tax === "none" &&
        catalog.plans.some((p) => p.pricePaise > 0)
    ) {
        return pricingPageModel(
            withoutIndiaWords(catalog),
            {
                money: (minor) => formatMinor(minor, money.currency),
                count: (n) => n.toLocaleString("en-US"),
                tax: null,
                // The offer's last day, a calendar day (no GSTIN here).
                date: formatDate,
            },
            // A feature's rows wait on its release switch, as on saroh.in.
            featuresOff(),
        );
    }
    const limits = catalog && freeLimitLines(catalog);
    const model = placeholderPricingModel({
        plans: PRICING.plans,
        price: PRICING.noPrice,
        note: "",
        details: "",
    });
    const words = (plan: PlanCardView): PlanCardView => {
        const { tagline, ...rest } = PRICING.words[plan.id];
        return {
            ...plan,
            tagline,
            ...(plan.cta.paid
                ? { lead: PRICING.paidLead, lines: [] }
                : {
                      ...rest,
                      per: "",
                      lines: (limits
                          ? [...limits, ...PRICING.freeAlways]
                          : PRICING.freeLines
                      ).map((t) => ({ t, soon: false })),
                  }),
        };
    };
    const view: PricingView = {
        plans: model.views["month-excl"].plans.map(words),
        usage: null,
        footnote: limits ? "" : PRICING.footnote,
        notice: null,
    };
    return {
        ...model,
        views: {
            "month-excl": view,
            "month-incl": view,
            "year-excl": view,
            "year-incl": view,
        },
        rows: [],
    };
}

/** Home's and a solution page's card: Free's alone, the one plan with something to press. */
export function freeCardModel(catalog: Catalog | null): PricingPageModel {
    const model = pricingModel(catalog);
    const view = model.views["month-excl"];
    const free: PricingView = {
        ...view,
        plans: view.plans.filter((plan) => !plan.cta.paid),
    };
    return {
        ...model,
        views: {
            "month-excl": free,
            "month-incl": free,
            "year-excl": free,
            "year-incl": free,
        },
    };
}

/**
 * The cost calculator's numbers (board PROPricingGlobal): the catalogue in
 * its own money with no tax, as the page shows it. Before paid plans are
 * on sale (`on`) the answer is a planned price, with no offer and no
 * yearly. Null without a dollar catalogue with a paid price.
 */
export function calculatorFor(
    whole: Catalog | null,
    on = false,
): CalcModel | null {
    const money = whole ? catalogMoney(whole) : null;
    if (!whole || money?.tax !== "none") return null;
    return calculatorModel(
        withoutIndiaWords(whole),
        {
            money: (minor) => formatMinor(minor, money.currency),
            count: (n) => n.toLocaleString("en-US"),
            tax: null,
            date: formatDate,
        },
        { planned: !on },
    );
}
