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

const day = (key: string) => formatDay(key);

function plusDays(key: string, days: number): string {
    const d = new Date(`${key}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

/** The quote's summary, with its notices said in order. */
export interface TokenQuoteSummary extends QuoteSummary {
    /** Board 2, 11, 14, 15 and R36: each said under the bill. */
    notes: string[];
    /** The way the months after are paid can be chosen (board 2). */
    chooses: { link: boolean } | null;
    /** Nothing to pay: a credit covers it (Confirm, no window). */
    free: boolean;
    /** Board 13: the move waits past a bill already being collected. */
    notice: string | null;
}

/** The bill's lines, a discount on one item as its own minus line. */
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
        label: "Pay now",
        value: billMoney(q.bill.totals.totalPaise, currency),
    });
    out.push({
        label: "New cycle",
        value: `${day(q.bill.cycleStart)} to ${day(q.bill.cycleLast)}`,
    });
    if (q.next?.renewalTotalPaise !== null && q.next) {
        out.push({
            label: "Next bill",
            value: `${billMoney(q.next.renewalTotalPaise, currency)} on ${day(q.next.renewalOn)}`,
        });
    }
    if (q.next?.postOfferFrom && q.next.postOfferTotalPaise !== null) {
        out.push({
            label: `From ${day(q.next.postOfferFrom)}`,
            value: `${textMoney(q.next.postOfferTotalPaise, currency)} a month`,
        });
    }
    return out;
}

/** How the change is collected, in board 2, 11 and 15's words. */
export function collectNote(q: TokenQuote, currency: string): string | null {
    const c = q.collect;
    if (!c || !q.bill) return q.message;
    const total = textMoney(q.bill.totals.totalPaise, currency);
    const next = q.next;
    switch (c.reason) {
        case "WITHIN_STEP":
            return next?.renewalTotalPaise !== null && next
                ? `Your autopay continues. Next bill ${textMoney(next.renewalTotalPaise, currency)} on ${day(next.renewalOn)}.`
                : "Your autopay continues.";
        case "AUTOPAY_OFF":
            return "Paid once now. Autopay stays off.";
        case "ABOVE_TOP_STEP":
            // R37 (board 15); the token in use is cancelled (README a).
            return next?.renewalTotalPaise !== null && next
                ? `This brings your monthly bill to ${textMoney(next.renewalTotalPaise, currency)}, above the limit banks allow for autopay. Pay ${total} now; from ${day(next.renewalOn)} we'll email you a bill each month to pay by link.${q.kind === "NEW" ? "" : " Your current autopay stops."}`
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
export function offerNote(q: TokenQuote, currency: string): string | null {
    if (q.offer.refusal) return OFFER_REFUSED;
    if (!q.offer.applied || !q.offer.endsOn) return null;
    const plan = q.bill?.lines.find((l) => l.ref === "plan");
    const last = day(plusDays(q.offer.endsOn, -1));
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
        /** Today's India day, "YYYY-MM-DD": a move to Free now or later. */
        today?: string;
    },
): TokenQuoteSummary {
    const plan = q.plan.name;
    const current = opts.currentPlan ?? "your current plan";
    const cur = q.currency ?? opts.currency ?? PROFILE.sarohPlanMoney.currency;
    const base = {
        from: null,
        lines: [] as QuoteLine[],
        notes: [] as string[],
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
        const on = q.effectiveOn ? day(q.effectiveOn) : null;
        const pauses =
            q.pausesOnMove.length > 0 && on
                ? [`These pause on ${on}: ${q.pausesOnMove.join(", ")}.`]
                : [];
        const today = opts.today ?? null;
        // Board 12: Free at the cycle's end, or now while a bill is due.
        const freeLead =
            q.effectiveOn && today !== null && q.effectiveOn <= today
                ? `Your open bill is cancelled and you move to ${plan} now.`
                : q.effectiveOn
                  ? `${current} stays until ${day(plusDays(q.effectiveOn, -1))}, then ${plan}. Autopay stops now and nothing more is charged. Packs end with the plan. Payments aren't refunded.`
                  : null;
        return {
            ...base,
            title:
                q.kind === "TO_FREE" ? `Move to ${plan}` : `Change to ${plan}`,
            lead:
                (q.kind === "TO_FREE" ? freeLead : null) ??
                q.message ??
                (on
                    ? `From ${on} you're on ${plan}. Nothing is charged now.`
                    : `You move to ${plan}. Nothing is charged now.`),
            lines: q.bill ? quoteLines(q, cur) : [],
            notes: pauses,
            notice: q.notice ?? null,
            confirm:
                q.kind === "TO_FREE" ? `Move to ${plan}` : `Change to ${plan}`,
            toPayment: false,
        };
    }
    const free = q.bill?.totals.totalPaise === 0;
    const lead = free
        ? "Nothing to pay. Your new cycle starts today."
        : q.kind === "CHANGE"
          ? `This is paid now and starts today. If the payment doesn't go through, nothing changes.`
          : `${plan}${q.kind === "YEARLY" ? ", yearly," : ""} starts today. If the payment doesn't go through, you stay on ${current}.`;
    const notes = [
        offerNote(q, cur),
        collectNote(q, cur),
        q.collect?.problem ?? null,
    ]
        .filter((n): n is string => Boolean(n))
        .filter((n, i, all) => all.indexOf(n) === i);
    const collect = q.collect;
    const chooses =
        !free &&
        collect &&
        (collect.by === "SETUP" || collect.reason === "CHOSEN_OFF") &&
        q.kind !== "YEARLY"
            ? { link: q.kind === "NEW" }
            : null;
    const total = q.bill ? billMoney(q.bill.totals.totalPaise, cur) : "";
    return {
        title: q.kind === "CHANGE" ? "Add to your plan" : `Change to ${plan}`,
        from: null,
        lead,
        lines: quoteLines(q, cur),
        notes,
        chooses,
        free,
        notice: null,
        confirm: free ? "Confirm" : `Pay ${total}`,
        toPayment: !free,
    };
}
