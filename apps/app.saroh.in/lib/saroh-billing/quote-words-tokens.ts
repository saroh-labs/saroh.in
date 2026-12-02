import { PROFILE } from "@/lib/edition";
import { formatDay } from "@/lib/format/datetime";

import { billMoney, planMoney, plusTax, textMoney } from "./money";
import type { OfferStrike } from "./plan-view";
import type { QuoteLine, QuoteSummary } from "./quote-words";

/**
 * A change's quote on Saroh's own bills (billing map U7, U16, U11; boards
 * 2, 5, 11, 14, 15), in words: the bill the change freezes, line by line as
 * the API priced it (a discount as its own minus line, a credit with its
 * invoice number), GST on the net, what is paid now, the new cycle, the
 * next bill, and how the months after are paid. Every amount is the API's;
 * nothing here adds, takes off or works out tax.
 */

export type TokenChangeKind =
    "NONE" | "TO_FREE" | "NEW" | "UPGRADE" | "CHANGE" | "SCHEDULED" | "YEARLY";

export type CollectReason =
    | null
    | "WITHIN_STEP"
    | "AUTOPAY_OFF"
    | "ABOVE_TOP_STEP"
    | "CHOSEN_OFF"
    | "YEARLY"
    | "NOT_INR";

/** `GET …/billing/change-plan` on the token path (U7 `TokenQuoteView`). */
export interface TokenQuote {
    collection: "TOKENS";
    kind: TokenChangeKind;
    plan: { id: string; name: string; version: number };
    cycle: "month" | "year";
    bill: {
        lines: {
            kind: string;
            ref?: string;
            description: string;
            quantity?: number;
            unitPaise?: number;
            discountPaise?: number;
            taxablePaise?: number;
            gstRateBps?: number;
            amountPaise: number;
        }[];
        totals: {
            taxPaise: number;
            totalPaise: number;
            /** Every item's discount together, as the API summed it. */
            discountPaise?: number;
        };
        cycleStart: string;
        cycleLast: string;
    } | null;
    next: {
        renewalOn: string;
        renewalTotalPaise: number | null;
        postOfferFrom: string | null;
        postOfferTotalPaise: number | null;
    } | null;
    collect: {
        by: "SETUP" | "ONE_TIME";
        stepPaise: number | null;
        reason: CollectReason;
        problem: string | null;
        /** Paid once only because the bank hasn't confirmed autopay yet (board 11). */
        settingUp?: boolean;
    } | null;
    offer: { applied: boolean; endsOn: string | null; refusal: string | null };
    coupon: { code: string; applied: boolean; why: string | null } | null;
    effectiveOn: string | null;
    pausesOnMove: string[];
    message: string | null;
    /** Board 13: a move down that waits a cycle more, past a bill being collected. */
    notice?: string | null;
    then: TokenQuote | null;
    /** The currency of every amount (Saroh's plan money on this edition). */
    currency?: string;
}

/** Whether an answer of `GET …/billing/change-plan` is the token path's. */
export function isTokenQuote(q: unknown): q is TokenQuote {
    return (
        typeof q === "object" &&
        q !== null &&
        (q as { collection?: unknown }).collection === "TOKENS"
    );
}

/** R36, in the picker and checkout: the offer refused, no strike. */
export const OFFER_REFUSED =
    "The launch offer has already been used on an account linked to you or your GSTIN, so this plan is at the regular price.";

/** The same, by the plan's money: a GSTIN is India's alone. */
export function offerRefused(currency: string): string {
    return currency === "INR"
        ? OFFER_REFUSED
        : "The launch offer has already been used on an account linked to you, so this plan is at the regular price.";
}

/** "16 Jul"; the year only when it isn't today's (`today`, India's day). */
const day = (key: string, today?: string) =>
    formatDay(key, today ? { today } : {});

/** Board 11's words while the bank confirms autopay (the API's `SETTING_UP_WORDS`). */
export const SETTING_UP_NOTE =
    "Paid once now. Your bank is confirming autopay. This can take up to a day.";

function plusDays(key: string, days: number): string {
    const d = new Date(`${key}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

/** The quote's summary, with its notices said in order. */
export interface TokenQuoteSummary extends QuoteSummary {
    /** Board 2, 14, 15 and R36: each said under the bill, as plain text. */
    notes: string[];
    /** "Next bill · 16 Jul" in its own box under the bill (board 2), when the autopay line doesn't say it. */
    next: QuoteLine | null;
    /** R36 (board 2, frame 9): the offer refused, said above the bill. */
    offerRefused: string | null;
    /** The offer's price and what follows it, in bold under the bill (board 5, 14). */
    strong: string | null;
    /** "How you pay · Card only" with the API's line under it (board 5). */
    payBy: { label: string; value: string; note: string | null } | null;
    /** How the months after are paid, in its own line with a mark (board 2, 11, 15); "above" is board 15's blue note. */
    autopay: {
        text: string;
        mark: "continues" | "raises" | "info" | "above";
    } | null;
    /** What pauses on the day of a move down or to Free (board 12, 13). */
    pauses: { on: string; items: string[] } | null;
    /** The way out: "Cancel", or "Keep ‹plan›" for a move that waits (board 12, 13). */
    cancel: string;
    /** The way the months after are paid can be chosen (board 2); `approves`: the limit approved, said under the choice. */
    chooses: { link: boolean; approves: string | null } | null;
    /** Nothing to pay: a credit covers it (Confirm, no window). */
    free: boolean;
    /** Board 13: the move waits past a bill already being collected. */
    notice: string | null;
}

/** GST on the net, then the total (board 2; "Total, paid today" on board 5 and 14). */
function billTail(q: TokenQuote, currency: string, total: string): QuoteLine[] {
    if (!q.bill) return [];
    const out: QuoteLine[] = [];
    const rate = q.bill.lines.find((l) => (l.gstRateBps ?? 0) > 0)?.gstRateBps;
    if (q.bill.totals.taxPaise !== 0) {
        out.push({
            label: rate ? `GST ${rate / 100}%` : "GST",
            value: billMoney(q.bill.totals.taxPaise, currency),
        });
    }
    out.push({
        label: total,
        value: billMoney(q.bill.totals.totalPaise, currency),
    });
    return out;
}

/**
 * The bill's lines, GST, then "Total" (board 2). The discount is one minus
 * line after the items, each at its full price, when the API sent the
 * bill's whole discount and every discounted item is a single unit (its
 * unit price is its full price: the app works no amount out). Otherwise a
 * single-unit item's discount is its own minus line, as before.
 */
export function quoteLines(
    q: TokenQuote,
    currency: string,
    total = "Total",
): QuoteLine[] {
    if (!q.bill) return [];
    const out: QuoteLine[] = [];
    const off = q.coupon?.applied ? `Coupon ${q.coupon.code}` : "Launch offer";
    const whole = q.bill.totals.discountPaise ?? 0;
    const single = (l: (typeof q.bill.lines)[number]) =>
        l.quantity === 1 && l.unitPaise !== undefined;
    const once =
        whole > 0 &&
        q.bill.lines.every((l) => (l.discountPaise ?? 0) <= 0 || single(l));
    const lastCharge = q.bill.lines.map((l) => l.kind).lastIndexOf("CHARGE");
    q.bill.lines.forEach((l, i) => {
        const discount = l.discountPaise ?? 0;
        if (discount > 0 && single(l) && l.unitPaise !== undefined) {
            out.push({
                label: l.description,
                value: billMoney(l.unitPaise, currency),
            });
            if (!once) {
                out.push({
                    label: off,
                    value: `−${billMoney(discount, currency)}`,
                });
            }
        } else {
            out.push({
                label: l.description,
                value: billMoney(l.taxablePaise ?? l.amountPaise, currency),
            });
        }
        if (once && i === lastCharge) {
            out.push({ label: off, value: `−${billMoney(whole, currency)}` });
        }
    });
    return [...out, ...billTail(q, currency, total)];
}

/** Board 11, frame 1: what the checkout says once it is paid, under "You're on ‹plan›." */
export function paidWords(
    q: TokenQuote,
    setup: boolean,
    today?: string,
): string {
    const cur = q.currency ?? PROFILE.sarohPlanMoney.currency;
    const next = q.next;
    // Paid once with no autopay (a year, or Global by card): to which day, from the bill.
    const reason = q.collect?.reason;
    const last =
        !setup && q.bill && (reason === "YEARLY" || reason === "NOT_INR")
            ? day(q.bill.cycleLast, today)
            : null;
    // A first plan pays a whole cycle (a first year comes as YEARLY with no credit line): a change pays the rest of one.
    const whole =
        q.kind === "NEW" ||
        (q.kind === "YEARLY" &&
            Boolean(q.bill?.lines.every((l) => l.kind === "CHARGE")));
    const span = q.cycle === "year" ? "12 months" : "one month";
    return [
        setup
            ? "Your bank is confirming autopay. This can take up to a day."
            : null,
        last
            ? `${whole ? `Paid for ${span}, to` : "Paid to"} ${last}. No autopay.`
            : null,
        next && next.renewalTotalPaise !== null
            ? `Next bill ${textMoney(next.renewalTotalPaise, cur)} on ${day(next.renewalOn, today)}.${last && reason === "NOT_INR" ? " We email it to you to pay by card." : ""}`
            : null,
    ]
        .filter(Boolean)
        .join(" ");
}

/** "New cycle 16 Jun to 15 Jul", under the title (board 2). */
export function newCycle(q: TokenQuote, today?: string): string | null {
    return q.bill
        ? `New cycle ${day(q.bill.cycleStart, today)} to ${day(q.bill.cycleLast, today)}`
        : null;
}

/** How the change is collected, in board 2, 11 and 15's words. */
export function collectNote(
    q: TokenQuote,
    currency: string,
    today?: string,
): string | null {
    const c = q.collect;
    if (!c || !q.bill) return q.message;
    const total = textMoney(q.bill.totals.totalPaise, currency);
    const next = q.next;
    switch (c.reason) {
        case "WITHIN_STEP":
            return next?.renewalTotalPaise !== null && next
                ? `Your autopay continues. Next bill ${textMoney(next.renewalTotalPaise, currency)} on ${day(next.renewalOn, today)}.`
                : "Your autopay continues.";
        case "AUTOPAY_OFF":
            return c.settingUp
                ? SETTING_UP_NOTE
                : "Paid once now. Autopay stays off.";
        case "ABOVE_TOP_STEP":
            // R37 (board 15); the token in use is cancelled (README a).
            return next?.renewalTotalPaise !== null && next
                ? `This brings your monthly bill to ${textMoney(next.renewalTotalPaise, currency)}, above the limit banks allow for autopay. Pay ${total} now. From ${day(next.renewalOn, today)} we'll email you a bill each month to pay by link.${q.kind === "NEW" ? "" : " Your current autopay stops."}`
                : q.message;
        case null:
            if (c.by !== "SETUP" || c.stepPaise === null) return q.message;
            return q.kind === "NEW"
                ? `You approve up to ${textMoney(c.stepPaise, currency)} a month. We only ever charge your bill.`
                : `This raises your autopay limit to ${textMoney(c.stepPaise, currency)}. You'll approve it in your UPI app with this payment.`;
        default:
            // CHOSEN_OFF, YEARLY, NOT_INR: the API's own line (U7, U16).
            return q.message;
    }
}

/** The offer, or why it isn't there (R29, R36). */
export function offerNote(
    q: TokenQuote,
    currency: string,
    today?: string,
): string | null {
    if (q.offer.refusal) return offerRefused(currency);
    if (!q.offer.applied || !q.offer.endsOn) return null;
    const plan = q.bill?.lines.find((l) => l.ref === "plan");
    const last = day(plusDays(q.offer.endsOn, -1), today);
    if (plan?.unitPaise === undefined) return `Offer price until ${last}.`;
    const tax = currency === "INR" ? " + GST" : "";
    return `Offer price until ${last}, then ${textMoney(plan.unitPaise, currency)}${tax} a month.`;
}

/**
 * The pack a packs bill quoted after a yearly plan's payment is started
 * with (U16 Y3b): the add-ons `PUT` of one held pack at its quantity makes
 * the first monthly bill for every pack held. Null when none is quoted.
 */
export function packToStart(
    q: TokenQuote,
): { addonId: string; quantity: number } | null {
    const pack = q.bill?.lines.find(
        (l) =>
            l.kind === "CHARGE" &&
            l.ref !== undefined &&
            l.ref !== "plan" &&
            l.ref !== "credit" &&
            (l.quantity ?? 0) > 0,
    );
    return pack?.ref && pack.quantity
        ? { addonId: pack.ref, quantity: pack.quantity }
        : null;
}

/**
 * The picker's strike for one plan, from the API's quote for it: only on
 * the token path, only when the plan line carries the launch offer's
 * discount, and never when the offer is refused (R36) or a coupon gave the
 * discount. `months`: the catalogue offer's length, said only to a business
 * starting its first paid plan; any other is told the offer's last day.
 */
export function offerStrike(
    q: unknown,
    opts: { months: number | null; today?: string },
): OfferStrike | null {
    if (!isTokenQuote(q) || q.offer.refusal || !q.offer.applied) return null;
    if (q.coupon?.applied) return null;
    const line = q.bill?.lines.find((l) => l.ref === "plan");
    if (
        line?.quantity !== 1 ||
        line.unitPaise === undefined ||
        line.taxablePaise === undefined ||
        (line.discountPaise ?? 0) <= 0
    ) {
        return null;
    }
    const was = planMoney(line.unitPaise);
    const amount = planMoney(line.taxablePaise);
    const tax = plusTax();
    if (q.cycle === "year") {
        return {
            was,
            amount,
            line: `${amount}${tax} for your first year. Year 2 is ${was}${tax}.`,
        };
    }
    if (q.kind === "NEW" && opts.months) {
        return {
            was,
            amount,
            line: `${amount} a month for ${opts.months} months, then ${was}${tax}.`,
        };
    }
    const last = q.offer.endsOn
        ? formatDay(
              plusDays(q.offer.endsOn, -1),
              opts.today ? { today: opts.today } : {},
          )
        : null;
    return {
        was,
        amount,
        line: last
            ? `Offer price until ${last}, then ${was}${tax} a month.`
            : `Offer price, then ${was}${tax} a month.`,
    };
}

export function tokenQuoteSummary(
    q: TokenQuote,
    opts: {
        currentPlan?: string | null;
        currency?: string;
        /** Today's India day, "YYYY-MM-DD": a move to Free now or later, and no year on this year's days. */
        today?: string;
        /** A pack's checkout (board 2): "Add 1 products pack". */
        title?: string;
        /** The picked card's offer line (board 5, 14), said again in a first checkout paid once. */
        offerLine?: string | null;
        /** The catalogue's "pay N months, get 12" (board 14). */
        yearlyPaid?: number | null;
    },
): TokenQuoteSummary {
    const plan = q.plan.name;
    const current = opts.currentPlan ?? "your current plan";
    const cur = q.currency ?? opts.currency ?? PROFILE.sarohPlanMoney.currency;
    const today = opts.today;
    const d = (key: string) => day(key, today);
    const base = {
        from: null,
        lines: [] as QuoteLine[],
        notes: [] as string[],
        offerRefused: null,
        strong: null,
        payBy: null,
        next: null,
        autopay: null,
        pauses: null,
        cancel: "Cancel",
        chooses: null,
        free: false,
        notice: null,
    };
    if (q.kind === "NONE") {
        return {
            ...base,
            title: `Stay on ${plan}`,
            lead: `The change waiting for the end of this cycle is called off, and you stay on ${plan}. Nothing is charged.`,
            confirm: "Undo the change",
            toPayment: false,
        };
    }
    if (q.kind === "SCHEDULED" || q.kind === "TO_FREE") {
        const on = q.effectiveOn ? d(q.effectiveOn) : null;
        const pauses =
            q.pausesOnMove.length > 0 && on
                ? { on, items: q.pausesOnMove }
                : null;
        const keep = opts.currentPlan ? `Keep ${opts.currentPlan}` : "Cancel";
        if (q.kind === "TO_FREE") {
            // Board 12: Free at the cycle's end, or now while a bill is due.
            const lead =
                q.effectiveOn && today !== undefined && q.effectiveOn <= today
                    ? `Your open bill is cancelled and you move to ${plan} now.`
                    : q.effectiveOn
                      ? `${current} stays until ${d(plusDays(q.effectiveOn, -1))}, then ${plan}. Autopay stops now and nothing more is charged. Packs end with the plan. Payments aren't refunded.`
                      : (q.message ??
                        `You move to ${plan}. Nothing is charged now.`);
            return {
                ...base,
                title: `Choose ${plan}`,
                lead,
                pauses,
                cancel: keep,
                confirm: `Choose ${plan}`,
                toPayment: false,
            };
        }
        // Board 13. A yearly plan's move to monthly says the merged bill in the API's words.
        const lead =
            q.bill && q.message
                ? q.message
                : on
                  ? `From ${on} you're on ${plan}. Nothing is charged now.`
                  : (q.message ??
                    `You move to ${plan}. Nothing is charged now.`);
        return {
            ...base,
            title: `Move to ${plan}`,
            lead,
            lines: q.bill ? quoteLines(q, cur) : [],
            pauses,
            notice: q.notice ?? null,
            cancel: keep,
            confirm: `Move to ${plan}`,
            toPayment: false,
        };
    }
    const free = q.bill?.totals.totalPaise === 0;
    const reason = q.collect?.reason ?? null;
    const said = collectNote(q, cur, today);
    const offerRefusedNote = q.offer.refusal ? offerRefused(cur) : null;
    // The price after the offer is said once (board 2): a move up says the
    // new plan's bill from its date (frame 4), anything else the offer's line.
    const after =
        q.next?.postOfferFrom && q.next.postOfferTotalPaise !== null
            ? `From ${d(q.next.postOfferFrom)}: ${textMoney(q.next.postOfferTotalPaise, cur)} a month`
            : null;
    const offered = offerRefusedNote ? null : offerNote(q, cur, today);
    const notes = [
        after && q.kind === "UPGRADE" ? null : offered,
        offered && q.kind !== "UPGRADE" ? null : after,
        q.collect?.problem ?? null,
    ]
        .filter((n): n is string => Boolean(n))
        .filter((n, i, all) => all.indexOf(n) === i && n !== said);
    const collect = q.collect;
    // Boards 5 and 14: a first paid plan paid once (Global by card, or a year).
    // shortcut: a year bought from a monthly plan is told apart by its credit line; upgrade when the API says what the business is on.
    if (
        q.bill &&
        !free &&
        collect?.by === "ONE_TIME" &&
        (reason === "YEARLY" || reason === "NOT_INR") &&
        (q.kind === "NEW" ||
            (q.kind === "YEARLY" &&
                q.bill.lines.every((l) => l.kind === "CHARGE")))
    ) {
        const yearly = q.cycle === "year";
        const span = `${d(q.bill.cycleStart)} to ${d(q.bill.cycleLast)}`;
        const offered =
            q.offer.applied && !q.coupon?.applied ? opts.offerLine : null;
        const strong =
            offered && yearly && opts.yearlyPaid
                ? offered.replace(
                      /\.$/,
                      ` (pay ${opts.yearlyPaid} months, get 12).`,
                  )
                : (offered ?? null);
        return {
            ...base,
            title: `Start ${plan}`,
            lead: `One payment for ${yearly ? "12 months" : "one month"}, no autopay. You're on ${plan} as soon as it goes through. If it doesn't go through, you stay on ${current}.`,
            // A coupon keeps its own named line.
            lines: q.coupon?.applied
                ? quoteLines(q, cur, "Total, paid today")
                : [
                      ...q.bill.lines.map((l) => ({
                          label:
                              l.ref === "plan"
                                  ? `${plan}, ${yearly ? "yearly" : "monthly"} · ${span}`
                                  : l.description,
                          value: billMoney(
                              l.taxablePaise ?? l.amountPaise,
                              cur,
                          ),
                          ...((l.discountPaise ?? 0) > 0 &&
                          l.quantity === 1 &&
                          l.unitPaise !== undefined
                              ? { was: billMoney(l.unitPaise, cur) }
                              : {}),
                      })),
                      ...billTail(q, cur, "Total, paid today"),
                  ],
            // The bold line says the offer; the plain one only when there is none to say.
            notes: strong
                ? notes.filter((n) => n !== offerNote(q, cur, today))
                : notes,
            offerRefused: offerRefusedNote,
            strong,
            payBy:
                reason === "NOT_INR"
                    ? { label: "How you pay", value: "Card only", note: said }
                    : null,
            confirm: "Continue to payment",
            toPayment: true,
        };
    }
    // Board 2, frame 7: a first plan's limit is said under its choice, not in a line of its own.
    const approves =
        q.kind === "NEW" && collect?.by === "SETUP" && reason === null
            ? said
            : null;
    const chooses =
        !free &&
        collect &&
        (collect.by === "SETUP" || collect.reason === "CHOSEN_OFF") &&
        q.kind !== "YEARLY"
            ? { link: q.kind === "NEW", approves }
            : null;
    // Within the step the autopay line says the next bill itself (board 2, 1 and 4).
    const next =
        q.next && q.next.renewalTotalPaise !== null && reason !== "WITHIN_STEP"
            ? {
                  label: `Next bill · ${d(q.next.renewalOn)}`,
                  value: billMoney(q.next.renewalTotalPaise, cur),
              }
            : null;
    const raises =
        collect?.by === "SETUP" && reason === null && q.kind !== "NEW";
    const total = q.bill ? billMoney(q.bill.totals.totalPaise, cur) : "";
    return {
        ...base,
        title:
            opts.title ??
            (q.kind === "CHANGE" ? "Add to your plan" : `Change to ${plan}`),
        lead: newCycle(q, today) ?? "",
        lines: quoteLines(q, cur),
        notes,
        offerRefused: offerRefusedNote,
        next,
        autopay: free
            ? {
                  text: "Nothing to pay. Your new cycle starts today.",
                  mark: "info",
              }
            : said && !(chooses && approves)
              ? {
                    text: said,
                    mark:
                        reason === "WITHIN_STEP"
                            ? "continues"
                            : raises
                              ? "raises"
                              : reason === "ABOVE_TOP_STEP"
                                ? "above"
                                : "info",
                }
              : null,
        chooses,
        free,
        confirm: free ? "Confirm" : `Pay ${total}`,
        toPayment: !free,
    };
}
