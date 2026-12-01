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
        totals: { taxPaise: number; totalPaise: number };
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
    /** How the months after are paid, in its own muted line with a mark (board 2, 11, 15). */
    autopay: { text: string; mark: "continues" | "raises" | "info" } | null;
    /** What pauses on the day of a move down or to Free (board 12, 13). */
    pauses: { on: string; items: string[] } | null;
    /** The way out: "Cancel", or "Keep ‹plan›" for a move that waits (board 12, 13). */
    cancel: string;
    /** The way the months after are paid can be chosen (board 2). */
    chooses: { link: boolean } | null;
    /** Nothing to pay: a credit covers it (Confirm, no window). */
    free: boolean;
    /** Board 13: the move waits past a bill already being collected. */
    notice: string | null;
}

/** The bill's lines, a discount on one item as its own minus line, GST, then "Total" (board 2). */
export function quoteLines(q: TokenQuote, currency: string): QuoteLine[] {
    if (!q.bill) return [];
    const out: QuoteLine[] = [];
    for (const l of q.bill.lines) {
        const discount = l.discountPaise ?? 0;
        if (discount > 0 && l.quantity === 1 && l.unitPaise !== undefined) {
            out.push({
                label: l.description,
                value: billMoney(l.unitPaise, currency),
            });
            out.push({
                label: q.coupon?.applied
                    ? `Coupon ${q.coupon.code}`
                    : "Launch offer",
                value: `−${billMoney(discount, currency)}`,
            });
        } else {
            out.push({
                label: l.description,
                value: billMoney(l.taxablePaise ?? l.amountPaise, currency),
            });
        }
    }
    const rate = q.bill.lines.find((l) => (l.gstRateBps ?? 0) > 0)?.gstRateBps;
    if (q.bill.totals.taxPaise !== 0) {
        out.push({
            label: rate ? `GST (${rate / 100}%)` : "GST",
            value: billMoney(q.bill.totals.taxPaise, currency),
        });
    }
    out.push({
        label: "Total",
        value: billMoney(q.bill.totals.totalPaise, currency),
    });
    return out;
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
    const notes = [
        offerNote(q, cur, today),
        q.next?.postOfferFrom && q.next.postOfferTotalPaise !== null
            ? `From ${d(q.next.postOfferFrom)}: ${textMoney(q.next.postOfferTotalPaise, cur)} a month`
            : null,
        free ? "Nothing to pay. Your new cycle starts today." : null,
        q.collect?.problem ?? null,
    ]
        .filter((n): n is string => Boolean(n))
        .filter((n, i, all) => all.indexOf(n) === i && n !== said);
    const collect = q.collect;
    const chooses =
        !free &&
        collect &&
        (collect.by === "SETUP" || collect.reason === "CHOSEN_OFF") &&
        q.kind !== "YEARLY"
            ? { link: q.kind === "NEW" }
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
        next,
        autopay:
            said && !free
                ? {
                      text: said,
                      mark:
                          reason === "WITHIN_STEP"
                              ? "continues"
                              : raises
                                ? "raises"
                                : "info",
                  }
                : null,
        chooses,
        free,
        confirm: free ? "Confirm" : `Pay ${total}`,
        toPayment: !free,
    };
}
