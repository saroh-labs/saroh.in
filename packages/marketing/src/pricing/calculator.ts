import { moneyLocaleOf } from "@saroh/edition";

import { sentenceList } from "../sentence-list";

/**
 * The pricing page's cost calculator (board PRO, "What would Saroh cost
 * you?"): from four numbers (places, people, orders and bookings a month)
 * to the plan that holds them and what it costs, offer and tax shown. Pure
 * and free of the catalogue package, so the browser can run it: the server
 * turns the live catalogue into a `CalcModel` (`calculator-model.ts`) and
 * every figure here comes from it. Sums are minor units (paise, cents).
 */

export const CALC_DIMS = ["places", "people", "orders", "bookings"] as const;
export type CalcDim = (typeof CALC_DIMS)[number];
/** What a pack adds: one of the inputs, or products (said, never asked). */
export type PackDim = "people" | "orders" | "bookings" | "products";

export type CalcInputs = Record<CalcDim, number>;

export interface CalcPack {
    /** A pack's (or one unit's) monthly price, and in the launch offer. */
    price: number;
    offer: number;
    /** How much one adds; 1 for a unit (a team member). */
    qty: number;
    /** The most one business may hold. */
    max: number;
}

export interface CalcPlan {
    id: string;
    name: string;
    /** Monthly, before tax. */
    price: number;
    /** Monthly in the launch offer, when the offer covers this plan. */
    offer: number | null;
    /** What a yearly buyer pays, and the regular year; null: monthly only. */
    year: number | null;
    yearRegular: number | null;
    /** Each allowance: null is no limit, 0 not included. */
    limits: Record<CalcDim | "products", number | null>;
    packs: Partial<Record<PackDim, CalcPack>>;
}

export interface CalcModel {
    currency: string;
    /** The site's tax in percent (India's GST), or null: no tax line. */
    taxPercent: number | null;
    /** Offered plans, cheapest first. */
    plans: CalcPlan[];
    offer: {
        months: number;
        /** Off every pack in the offer months; 0 on Global. */
        packPercent: number;
        /** The last day to sign up, in the site's words. */
        ends: string | null;
        /** After the offer's note (" For new subscriptions in India."). */
        where: string;
    } | null;
    /** Whether a plan can be paid yearly at all. */
    yearly: boolean;
    /** Paid plans not on sale yet (Global): the answer is a planned price. */
    planned: boolean;
    /** The site's words under the button, by cycle (its cards' note). */
    reassure: { month: string; year: string } | null;
    /** The site's `tokens`: how packs are collected, when it can say. */
    tokens?: boolean;
    /** Said with a yearly price. */
    noRefunds: string;
}

export interface QuoteRow {
    label: string;
    value: string;
    was?: string;
}

export interface QuoteView {
    kind: "free" | "fits" | "cheaper" | "reason" | "talk" | "planned";
    /** "For 1 place, 4 people, 40 orders and 620 bookings a month". */
    summary: string;
    /** The plan the button starts, or null: Talk to us. */
    plan: {
        id: string;
        name: string;
        paid: boolean;
        cycle: "month" | "year";
    } | null;
    /** The answer: the plan's name (emphasised) then the rest. */
    fit: { name: string; rest: string };
    tag: string | null;
    total: string;
    was: string | null;
    per: string;
    then: string | null;
    rows: QuoteRow[];
    sum: QuoteRow | null;
    steps: { label: string; value: string; was?: string; sub: string }[] | null;
    note: string | null;
    ends: string | null;
    reassure: string | null;
    /** The next plan and where it starts to cost less. */
    aside: string | null;
    /** Whether `aside` names the crossing ("See where" goes with it). */
    asideCross: boolean;
    /** Under a field: how far past the plan's allowance, in packs. */
    over: Partial<Record<CalcDim, string>>;
    /** The phone's answer bar. */
    bar: { line: string; total: string };
}

/* ---------- money and words ---------- */

/** Money as the site shows it: whole units, cents only when there are some. */
export function calcMoney(minor: number, currency: string): string {
    const cents = minor % 100 !== 0;
    return new Intl.NumberFormat(moneyLocaleOf(currency), {
        style: "currency",
        currency,
        minimumFractionDigits: cents ? 2 : 0,
        maximumFractionDigits: cents ? 2 : 0,
    }).format(minor / 100);
}

function calcCount(n: number, currency: string): string {
    return n.toLocaleString(moneyLocaleOf(currency));
}

/** One line with its tax, rounded half-up on the line (Saroh's bill). */
function taxed(minor: number, percent: number): number {
    return minor + Math.floor((2 * minor * percent + 100) / 200);
}

const NOUN: Record<PackDim | "places", [string, string]> = {
    places: ["place", "places"],
    people: ["person", "people"],
    orders: ["order", "orders"],
    bookings: ["booking", "bookings"],
    products: ["product", "products"],
};
const MONTHLY: ReadonlySet<string> = new Set(["orders", "bookings"]);

const noun = (d: PackDim | "places", n: number) => NOUN[d][n === 1 ? 0 : 1];

const firstMonths = (m: number) =>
    m === 1 ? "your first month" : `your first ${m} months`;

/* ---------- the answer ---------- */

interface PackLine {
    dim: Exclude<PackDim, "products">;
    n: number;
    qty: number;
    over: number;
    limit: number;
    price: number;
    now: number;
}

interface Fit {
    plan: CalcPlan;
    /** The first allowance the plan can't hold, even with packs. */
    blocked: CalcDim | null;
    lines: PackLine[];
    /** Plan and packs a month: regular, and in the offer. */
    regular: number;
    now: number;
}

function fitOf(model: CalcModel, plan: CalcPlan, inp: CalcInputs): Fit {
    let blocked: CalcDim | null = null;
    const lines: PackLine[] = [];
    for (const d of CALC_DIMS) {
        const limit = plan.limits[d];
        const used = inp[d];
        if (limit === null || used <= limit) continue;
        // Free has no packs (the boards): a pack is a paid plan's.
        const pack =
            d !== "places" && plan.price > 0 ? plan.packs[d] : undefined;
        const n = pack ? Math.ceil((used - limit) / pack.qty) : Infinity;
        if (!pack || n > pack.max) {
            blocked ??= d;
            continue;
        }
        lines.push({
            dim: d as PackLine["dim"],
            n,
            qty: pack.qty,
            over: used - limit,
            limit,
            price: n * pack.price,
            now: n * (model.offer ? pack.offer : pack.price),
        });
    }
    const packs = (k: "price" | "now") => lines.reduce((s, l) => s + l[k], 0);
    const planNow =
        model.offer && plan.offer !== null ? plan.offer : plan.price;
    return {
        plan,
        blocked,
        lines,
        regular: plan.price + packs("price"),
        now: planNow + packs("now"),
    };
}

/** "Grow + 13 booking packs + 1 extra team member". */
function packsShort(f: Fit): string {
    const parts = f.lines.map((l) =>
        l.dim === "people"
            ? `${l.n} extra team ${l.n === 1 ? "member" : "members"}`
            : `${l.n} ${NOUN[l.dim][0]} ${l.n === 1 ? "pack" : "packs"}`,
    );
    return [f.plan.name, ...parts].join(" + ");
}

/** A bill row's words for a pack line: "2 packs of 100 bookings". */
function packLabel(l: PackLine, currency: string): string {
    if (l.dim === "people") {
        return `${l.n} extra team ${l.n === 1 ? "member" : "members"}`;
    }
    return `${l.n} ${l.n === 1 ? "pack" : "packs"} of ${calcCount(l.qty, currency)} ${noun(l.dim, l.qty)}`;
}

/** The plan with the dimension that settles the plan before it, if any. */
function reasonOf(
    fits: Fit[],
    chosen: Fit,
): { prev: Fit; dim: "places" | "people" } | null {
    const i = fits.findIndex((f) => f.plan.id === chosen.plan.id);
    const prev = i > 0 ? fits.at(i - 1) : undefined;
    // Free to a paid plan is the plan fitting, not a reason to name.
    if (!prev || prev.plan.price === 0) return null;
    if (prev.blocked === "places" || prev.blocked === "people") {
        return { prev, dim: prev.blocked };
    }
    return null;
}

/** The most a plan holds of one thing, packs included, in words. */
function holds(p: CalcPlan, d: CalcDim, currency: string): string {
    const limit = p.limits[d];
    if (limit === null) return "No limit";
    const pack = d !== "places" && p.price > 0 ? p.packs[d] : undefined;
    const most = pack ? limit + pack.qty * pack.max : limit;
    const n = calcCount(most, currency);
    const what = `${noun(d, most)}${MONTHLY.has(d) ? " a month" : ""}`;
    return pack || (d === "places" && most > 1)
        ? `Up to ${n} ${what}`
        : `${n} ${what}`;
}

/**
 * Where the plan after the first paid one starts to cost less than it with
 * packs of bookings (or orders): the number of packs, or null.
 */
export function crossover(model: CalcModel): {
    low: CalcPlan;
    high: CalcPlan;
    dim: "bookings" | "orders";
    pack: CalcPack;
    n: number;
} | null {
    const i = model.plans.findIndex((p) => p.price > 0);
    const low = i >= 0 ? model.plans.at(i) : undefined;
    const high = i >= 0 ? model.plans.at(i + 1) : undefined;
    if (!low || !high || high.price <= low.price) return null;
    const dim = low.packs.bookings
        ? "bookings"
        : low.packs.orders
          ? "orders"
          : null;
    const pack = dim && low.packs[dim];
    if (!dim || !pack || pack.price <= 0) return null;
    const n = Math.floor((high.price - low.price) / pack.price) + 1;
    return n <= pack.max ? { low, high, dim, pack, n } : null;
}

function summaryOf(inp: CalcInputs, currency: string): string {
    const c = (n: number) => calcCount(n, currency);
    return `For ${c(inp.places)} ${noun("places", inp.places)}, ${c(inp.people)} ${noun("people", inp.people)}, ${c(inp.orders)} ${noun("orders", inp.orders)} and ${c(inp.bookings)} ${noun("bookings", inp.bookings)} a month`;
}

/** The answer for four numbers, monthly or yearly, before or with tax. */
export function quote(
    model: CalcModel,
    raw: CalcInputs,
    opts: { yearly: boolean; withTax: boolean },
): QuoteView {
    const cur = model.currency;
    const inp: CalcInputs = {
        places: Math.max(1, Math.floor(raw.places || 0)),
        people: Math.max(1, Math.floor(raw.people || 0)),
        orders: Math.max(0, Math.floor(raw.orders || 0)),
        bookings: Math.max(0, Math.floor(raw.bookings || 0)),
    };
    const pct = model.taxPercent;
    const withTax = opts.withTax && pct !== null;
    const T = (m: number) => (withTax ? taxed(m, pct) : m);
    const M = (m: number) => calcMoney(m, cur);
    const count = (n: number) => calcCount(n, cur);
    // " + GST" after a sum before tax, " with GST" with it.
    const afterSum = pct === null ? "" : withTax ? " with GST" : " + GST";
    const perTax = pct === null ? "" : withTax ? ", GST included" : " + GST";
    const offer = model.offer;
    const months = offer?.months ?? 0;
    const summary = summaryOf(inp, cur);

    const fits = model.plans.map((p) => fitOf(model, p, inp));
    const ok = fits.filter((f) => f.blocked === null);
    const chosen = ok.reduce<Fit | null>(
        (best, f) => (!best || f.regular < best.regular ? f : best),
        null,
    );

    const base = {
        summary,
        tag: null,
        was: null,
        then: null,
        rows: [],
        sum: null,
        steps: null,
        note: null,
        ends: null,
        reassure: null,
        aside: null,
        asideCross: false,
        over: {},
    };

    if (!chosen) {
        const top = fits[fits.length - 1];
        const past = CALC_DIMS.filter((d) => {
            const lim = top.plan.limits[d];
            if (lim === null || inp[d] <= lim) return false;
            const pack = d !== "places" ? top.plan.packs[d] : undefined;
            return !pack || Math.ceil((inp[d] - lim) / pack.qty) > pack.max;
        });
        return {
            ...base,
            kind: "talk",
            plan: null,
            fit: { name: "", rest: `More than ${top.plan.name} holds.` },
            total: "Let’s talk",
            per: "",
            rows: [
                {
                    label: `${top.plan.name} holds`,
                    value: past.map((d) => holds(top.plan, d, cur)).join(", "),
                },
            ],
            sum: { label: "Or a plan set up with you", value: "By email" },
            bar: {
                line: `More than ${top.plan.name} holds`,
                total: "Let’s talk",
            },
        };
    }

    const p = chosen.plan;
    const over: QuoteView["over"] = {};
    for (const l of chosen.lines) {
        over[l.dim] =
            `${count(l.over)} past ${p.name}’s ${count(l.limit)}: ${packLabel(l, cur).replace(/ (bookings|orders|booking|order)$/, "")}`;
    }
    const next = model.plans.find((x) => x.price > p.price);

    // Free: everything fits under its limits.
    if (p.price === 0) {
        const limited = CALC_DIMS.filter((d) => {
            const lim = p.limits[d];
            return MONTHLY.has(d) && lim !== null && lim > 0;
        });
        const near = [...limited]
            .sort(
                (a, b) =>
                    inp[b] / (p.limits[b] ?? 1) - inp[a] / (p.limits[a] ?? 1),
            )
            .at(0);
        let note: string | null = null;
        if (near && next && !model.planned) {
            const lim = p.limits[near] ?? 0;
            const past = `Past ${count(lim)} ${noun(near, lim)}${MONTHLY.has(near) ? " a month" : ""}, ${next.name} is next: `;
            note =
                offer && next.offer !== null && next.offer < next.price
                    ? `${past}${M(T(next.offer))}${afterSum} for ${firstMonths(months)}, then ${M(T(next.price))}.`
                    : `${past}${M(T(next.price))}${afterSum} a month.`;
        }
        return {
            ...base,
            kind: "free",
            plan: { id: p.id, name: p.name, paid: false, cycle: "month" },
            fit: { name: p.name, rest: " fits, for now." },
            total: M(0),
            per: "a month",
            rows: limited.map((d) => {
                const lim = p.limits[d] ?? 0;
                return {
                    label: `${count(lim)} ${noun(d, lim)}${MONTHLY.has(d) ? " a month" : ""}`,
                    value: `${count(inp[d])} used`,
                };
            }),
            note,
            over,
            bar: { line: `${p.name} · a month`, total: M(0) },
        };
    }

    // Global before paid plans open: a planned price, nothing to pay.
    if (model.planned) {
        const free = fits.find((f) => f.plan.price === 0);
        const d = free?.blocked ?? "bookings";
        const lim = free?.plan.limits[d] ?? null;
        const what = (n: number) =>
            `${count(n)} ${noun(d, n)}${MONTHLY.has(d) ? " a month" : ""}`;
        return {
            ...base,
            kind: "planned",
            plan: { id: p.id, name: p.name, paid: true, cycle: "month" },
            fit: { name: p.name, rest: " would fit, once it opens." },
            tag: "Planned",
            total: M(p.price),
            per: "a month, planned price",
            rows: [
                ...(free && lim !== null
                    ? [
                          {
                              label: `${free.plan.name} today holds`,
                              value: what(lim),
                          },
                      ]
                    : []),
                { label: "You’d have", value: count(inp[d]) },
                { label: `${p.name}, planned`, value: holds(p, d, cur) },
            ],
            sum: { label: "Paid plans on sale", value: "Not yet" },
            note: `Nothing is on sale yet, so there’s nothing to pay. Start on ${free?.plan.name ?? "Free"} today; we’ll email you once, when ${p.name} opens, and you move up with everything you’ve made.`,
            bar: { line: `${p.name} · planned, a month`, total: M(p.price) },
        };
    }

    const yearly = opts.yearly && model.yearly && p.year !== null;
    const planNow = offer && p.offer !== null ? p.offer : p.price;
    const planPct =
        offer && p.offer !== null && p.offer < p.price
            ? Math.round((100 * (p.price - p.offer)) / p.price)
            : 0;
    const packPct = offer?.packPercent ?? 0;
    const packsReg = chosen.lines.reduce((s, l) => s + l.price, 0);
    const packsNow = chosen.lines.reduce((s, l) => s + l.now, 0);
    const later = `from month ${months + 1}`;

    const packRows = (suffix = ""): QuoteRow[] =>
        chosen.lines.map((l) => ({
            label: `${packLabel(l, cur)}${suffix}`,
            value: M(T(l.now)),
            ...(l.now < l.price ? { was: M(T(l.price)) } : {}),
        }));
    const seatRow: QuoteRow[] =
        p.limits.people !== null && inp.people <= p.limits.people
            ? [
                  {
                      label: `${count(inp.people)} of ${p.name}’s ${count(p.limits.people)} team members`,
                      value: M(0),
                  },
              ]
            : [];
    const ends = offer?.ends ? `Sign up by ${offer.ends}.` : null;

    let view: Omit<
        QuoteView,
        "kind" | "fit" | "rows" | "summary" | "over" | "aside" | "asideCross"
    >;
    let planRow: QuoteRow;
    if (yearly) {
        const year = p.year ?? 0;
        const regYear = p.yearRegular ?? year;
        const save = 12 * p.price - year;
        const packsOff = offer && packsNow < packsReg;
        // Extra team members are seats, not packs: name what the lines are.
        const seats = chosen.lines.some((l) => l.dim === "people");
        const packs = chosen.lines.some((l) => l.dim !== "people");
        const extrasWord =
            seats && packs
                ? "Packs and extra team members"
                : seats
                  ? "Extra team members"
                  : "Packs";
        planRow = {
            label: `${p.name} plan, the year`,
            value: M(T(year)),
            ...(year < regYear ? { was: M(T(regYear)) } : {}),
        };
        view = {
            plan: { id: p.id, name: p.name, paid: true, cycle: "year" },
            tag: year < regYear ? "Yearly offer" : null,
            total: M(T(year)),
            was: year < regYear ? M(T(regYear)) : null,
            per: `a year${perTax}, paid once for the year`,
            // Whole units a month, tax added first ("₹3,933", never "₹3,932.94"); the saving
            // rounded down, as the plan cards and the Yearly toggle say it (pricing-view.ts).
            then: `${M(Math.round(T(year) / 1200) * 100)} a month, paid once for the year${save > 0 ? ` · Save ${M(T(save))} (${Math.floor((100 * save) / (12 * p.price))}%) against monthly` : ""}`,
            sum:
                pct === null
                    ? null
                    : {
                          label: withTax
                              ? "Paid today, GST included"
                              : `Paid today, with ${pct}% GST`,
                          value: M(taxed(year, pct)),
                      },
            steps: [
                {
                    label: "Once, for 12 months",
                    value: M(T(year)),
                    sub: `${p.name}, ${year < regYear ? "the yearly offer" : "the year"}`,
                },
                ...(chosen.lines.length
                    ? [
                          {
                              label: packsOff
                                  ? `${extrasWord}, ${months === 1 ? "month 1" : `months 1 to ${months}`}`
                                  : `${extrasWord}, a month`,
                              value: M(T(packsNow)),
                              ...(packsOff ? { was: M(T(packsReg)) } : {}),
                              // Token path: paid monthly from the first pack;
                              // the old path charges the rest of the year on
                              // adding, so no monthly words (addons.service).
                              sub: [
                                  packsOff
                                      ? `${packPct}% off, then ${M(T(packsReg))} ${later}`
                                      : "",
                                  model.tokens
                                      ? "Paid monthly, from today"
                                      : "",
                              ]
                                  .filter(Boolean)
                                  .join(". "),
                          },
                      ]
                    : []),
            ],
            note: [
                offer && planPct > 0 && packPct > 0
                    ? `The yearly plan price is its own offer, so the plan’s ${planPct}% is for monthly plans. Packs and extra team members are ${packPct}% off in ${firstMonths(months)}, then the regular price.`
                    : "",
                model.noRefunds,
            ]
                .filter(Boolean)
                .join(" "),
            ends: offer && packPct > 0 ? ends : null,
            // An empty year note says nothing.
            reassure: model.reassure?.year.trim() ? model.reassure.year : null,
            bar: { line: `${p.name} · a year${perTax}`, total: M(T(year)) },
        };
    } else {
        const discounted = chosen.now < chosen.regular;
        planRow = {
            label: `${p.name} plan`,
            value: M(T(planNow)),
            ...(planNow < p.price ? { was: M(T(p.price)) } : {}),
        };
        const offWhat =
            packPct === planPct && chosen.lines.length
                ? `Plan and packs ${planPct}% off`
                : planPct > 0
                  ? `Plan ${planPct}% off`
                  : `Packs ${packPct}% off`;
        const regularSub =
            pct === null
                ? "Regular price"
                : withTax
                  ? `${M(chosen.regular)} before GST`
                  : `${M(taxed(chosen.regular, pct))} with GST`;
        view = {
            plan: { id: p.id, name: p.name, paid: true, cycle: "month" },
            tag: discounted
                ? planPct > 0
                    ? `Launch offer · ${planPct}% off`
                    : "Launch offer"
                : null,
            total: M(T(discounted ? chosen.now : chosen.regular)),
            was: discounted ? M(T(chosen.regular)) : null,
            per: `a month${perTax}${discounted ? `, for ${firstMonths(months)}` : ""}`,
            then: discounted
                ? withTax
                    ? `then ${M(T(chosen.regular))} a month with GST ${later}`
                    : `then ${M(chosen.regular)}${afterSum} a month ${later}`
                : null,
            sum:
                pct === null
                    ? null
                    : {
                          label: withTax
                              ? discounted
                                  ? "Now, GST included"
                                  : "Each month, GST included"
                              : `Each month${discounted ? " now" : ""}, with ${pct}% GST`,
                          value: M(
                              taxed(
                                  discounted ? chosen.now : chosen.regular,
                                  pct,
                              ),
                          ),
                      },
            steps: discounted
                ? [
                      {
                          label:
                              months === 1
                                  ? "Month 1"
                                  : `Months 1 to ${months}`,
                          value: M(T(chosen.now)),
                          sub: offWhat,
                      },
                      {
                          label: `From month ${months + 1}`,
                          value: M(T(chosen.regular)),
                          sub: regularSub,
                      },
                  ]
                : null,
            // One note when the offer prices it (its last day folded in),
            // the reassurance only when it doesn't.
            note: discounted
                ? `${planPct > 0 ? `${planPct}% off the plan` : ""}${planPct > 0 && packPct > 0 ? (packPct === planPct ? " and every pack" : ` and ${packPct}% off every pack`) : packPct > 0 ? `${packPct}% off every pack` : ""} for ${firstMonths(months)}, taken off at checkout. No code.${ends ? ` ${ends}` : ""}${offer?.where ?? ""}`
                : null,
            ends: null,
            reassure:
                discounted || !model.reassure?.month
                    ? null
                    : model.reassure.month,
            bar: discounted
                ? {
                      line: `${p.name} · now${pct === null ? "" : withTax ? ", with GST" : ", + GST"} · then ${M(T(chosen.regular))}`,
                      total: M(T(chosen.now)),
                  }
                : {
                      line: `${p.name} · a month${perTax}`,
                      total: M(T(chosen.regular)),
                  },
        };
    }
    const monthlyOnly =
        opts.yearly && model.yearly && p.year === null
            ? `${p.name} is monthly only for now.`
            : null;
    if (monthlyOnly)
        view.note = [monthlyOnly, view.note].filter(Boolean).join(" ");

    // The next plan, and where it starts to cost less (monthly view).
    let aside: string | null = null;
    let asideCross = false;
    if (!yearly && next) {
        const nextNow = offer && next.offer !== null ? next.offer : next.price;
        const would =
            nextNow < next.price
                ? `${next.name} would be ${M(T(nextNow))} now, ${M(T(next.price))} ${later}.`
                : `${next.name} would be ${M(T(next.price))}${afterSum} a month.`;
        const cross = crossover(model);
        asideCross =
            !!cross && cross.low.id === p.id && cross.high.id === next.id;
        aside =
            cross && asideCross
                ? `${would} It starts to cost less than ${p.name} at ${count(cross.n)} packs a month.`
                : would;
    }

    // Cheaper: a plan below fits too, but costs more with its packs.
    const below = ok
        .filter((f) => f.plan.price < p.price && f.plan.price > 0)
        .sort((a, b) => a.regular - b.regular)
        .at(0);
    if (below) {
        const saveNow = below.now - chosen.now;
        const saveLater = below.regular - chosen.regular;
        const rowOf = (f: Fit, label: string): QuoteRow => {
            const now = yearly ? f.regular : f.now;
            return {
                label,
                value: M(T(now)),
                ...(now < f.regular ? { was: M(T(f.regular)) } : {}),
            };
        };
        return {
            ...view,
            kind: "cheaper",
            summary,
            over,
            aside: null,
            asideCross: false,
            fit: {
                name: p.name,
                rest: ` costs less than ${below.plan.name} here.`,
            },
            rows: [
                rowOf(below, packsShort(below)),
                rowOf(
                    chosen,
                    chosen.lines.length
                        ? packsShort(chosen)
                        : `${p.name}, everything included`,
                ),
            ],
            sum: {
                label: `You save on ${p.name}`,
                value:
                    offer && saveNow > 0 && saveNow !== saveLater
                        ? `${M(T(saveNow))}, then ${M(T(saveLater))}`
                        : `${M(T(saveLater))} a month`,
            },
            steps: null,
            note:
                offer && !yearly && chosen.now < chosen.regular
                    ? `Launch offer on both sides, for ${firstMonths(months)}.`
                    : view.note,
        };
    }

    const reason = reasonOf(fits, chosen);
    if (reason) {
        const n = inp[reason.dim];
        return {
            ...view,
            kind: "reason",
            summary,
            over,
            aside,
            asideCross,
            fit: {
                name: p.name,
                rest: ` fits: you have ${count(n)} ${noun(reason.dim, n)}.`,
            },
            rows: [
                {
                    label: `${reason.prev.plan.name} holds`,
                    value: holds(reason.prev.plan, reason.dim, cur),
                },
                { label: `${p.name} holds`, value: holds(p, reason.dim, cur) },
                ...packRows(yearly ? ", a month" : ""),
            ],
        };
    }

    return {
        ...view,
        kind: "fits",
        summary,
        over,
        aside,
        asideCross,
        fit: { name: p.name, rest: " fits your business." },
        rows: [planRow, ...packRows(yearly ? ", a month" : ""), ...seatRow],
    };
}

/** "When Pro starts to pay": its words, and where the visitor sits on it. */
export function crossoverView(model: CalcModel, inp: CalcInputs) {
    const x = crossover(model);
    if (!x) return null;
    const { low, high, dim, pack, n } = x;
    const cur = model.currency;
    const M = (m: number) => calcMoney(m, cur);
    const count = (k: number) => calcCount(k, cur);
    const byPrice = new Map<number, string[]>();
    for (const d of ["orders", "bookings", "products", "people"] as const) {
        const pk = low.packs[d];
        if (!pk) continue;
        const words =
            d === "people"
                ? pk.qty === 1
                    ? "one more person"
                    : `${count(pk.qty)} more people`
                : `${count(pk.qty)} more ${noun(d, pk.qty)}`;
        byPrice.set(pk.price, [...(byPrice.get(pk.price) ?? []), words]);
    }
    const facts = [...byPrice].map(
        ([price, ws]) =>
            `Each pack is ${M(price)} on ${low.name}: ${sentenceList(ws, "or")}.`,
    );
    const lim = high.limits;
    const monthly = (["orders", "bookings"] as const)
        .filter((d) => lim[d] !== null && (lim[d] ?? 0) > 0)
        .map((d) => `${count(lim[d] ?? 0)} ${noun(d, lim[d] ?? 0)}`);
    const has = [
        monthly.length ? `${sentenceList(monthly)} a month` : "",
        ...(["people", "products"] as const).map((d) =>
            lim[d] !== null && (lim[d] ?? 0) > 0
                ? `${count(lim[d] ?? 0)} ${noun(d, lim[d] ?? 0)}`
                : "",
        ),
    ].filter(Boolean);
    if (has.length) facts.push(`${high.name} includes ${sentenceList(has)}.`);
    const also: string[] = [];
    const lp = low.limits.places;
    if (
        lp !== null &&
        (high.limits.places === null || high.limits.places > lp)
    ) {
        also.push(`more than ${count(lp)} ${noun("places", lp)}`);
    }
    const lpp = low.limits.people;
    if (lpp !== null) {
        const most =
            lpp +
            (low.packs.people
                ? low.packs.people.qty * low.packs.people.max
                : 0);
        if (high.limits.people === null || high.limits.people > most) {
            also.push(`more than ${count(most)} people`);
        }
    }
    if (also.length) {
        facts.push(
            `${high.name} is also the plan for ${sentenceList(also, "or")}.`,
        );
    }
    const o = model.offer;
    const pctOf = (p: CalcPlan) =>
        o && p.offer !== null
            ? Math.round((100 * (p.price - p.offer)) / p.price)
            : 0;
    const caption = [
        [
            model.taxPercent !== null ? "Before GST" : "",
            o ? `prices from month ${o.months + 1}` : "",
        ]
            .filter(Boolean)
            .join(", ")
            .replace(/^p/, "P"),
        o &&
        o.packPercent > 0 &&
        pctOf(low) === o.packPercent &&
        pctOf(high) === o.packPercent
            ? `The launch offer takes ${o.packPercent}% off both lines, so the crossing stays at ${count(n)}.`
            : "",
    ]
        .filter(Boolean)
        .map((s) => (s.endsWith(".") ? s : `${s}.`))
        .join(" ");
    const limit = low.limits[dim] ?? 0;
    const packs = Math.max(0, Math.ceil((inp[dim] - limit) / pack.qty));
    return {
        low,
        high,
        n,
        pack,
        title: `When ${high.name} starts to pay`,
        lede: `Past ${count(n - 1)} packs, ${high.name} is the cheaper plan.`,
        facts,
        caption,
        lowLabel: `${low.name} + packs`,
        packsAxis: `Packs a month on ${low.name}`,
        crossLabel: `${high.name} costs less from ${count(n)} packs`,
        highLabel: `${high.name} ${M(high.price)}`,
        you: {
            packs,
            cost: low.price + packs * pack.price,
            label: `You: ${count(packs)} ${packs === 1 ? "pack" : "packs"}, ${M(low.price + packs * pack.price)}`,
        },
        aria: `${low.name} plus packs against ${high.name}. ${low.name} is ${M(low.price)} and each pack adds ${M(pack.price)}; ${high.name} is ${M(high.price)} flat. From ${count(n)} packs a month, ${high.name} costs less.`,
        money: M,
    };
}
