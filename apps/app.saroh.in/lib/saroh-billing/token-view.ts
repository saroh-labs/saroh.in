import { editionProfile } from "@saroh/edition";

import { formatDate, formatDay, localDateKey } from "@/lib/format/datetime";

import { billMoney, textMoney } from "./money";
import type { PlanNote, StatusPart } from "./plan-status";
import { tokenRefusal } from "./token-refusal";

/**
 * Settings › Plan and billing on Saroh's own bills (billing map U11, boards
 * 1, 3, 4, 6, 7, 11, 12): the notes in U2's one-message order, the next
 * bill line by line, the Autopay row, Pay now's sheet and the shell's one
 * banner, from `GET …/billing/next-bill` (U8's `nextBillOf`). Pure.
 *
 * Every amount is the API's frozen bill or preview, printed as sent: this
 * file never adds, takes off or works out tax (KTD "one bill"). Dates are
 * the bills' India days, said as days ("16 Jul"); a bill's instants
 * (pay by, due) are said in India's time, where the bills are cut.
 */

/** The zone Saroh's bills are cut in: India's, on both editions (`bill-dates.ts`). */
export const BILL_ZONE = editionProfile("INDIA").defaultZone;
const ZONE = BILL_ZONE;

// ── The API's shapes (`B/tokens/next-bill.ts`) ─────────────────────────

export type BillStanding =
    | "CLOSED"
    | "CHECKOUT_OPEN"
    | "COLLECTING"
    | "BILL_TO_PAY"
    | "PAYMENT_FAILED"
    | "PAYMENT_DUE";

export type AutopayStateName =
    | "SETTING_UP"
    | "OFF"
    | "PAUSED"
    | "EXPIRES_BEFORE_RENEWAL"
    | "BELOW_BILL"
    | "ON";

/** A line as `periodBill` freezes it; credits carry negative amounts. */
export interface TokenBillLine {
    kind: string;
    ref: string;
    description: string;
    quantity: number;
    unitPaise: number;
    discountPaise: number;
    taxablePaise: number;
    gstRateBps: number;
    amountPaise: number;
}

export interface NextBill {
    billId: string | null;
    frozen: boolean;
    /** The India day the cycle starts. */
    renewsOn: string;
    lines: TokenBillLine[];
    totals: { taxPaise: number; totalPaise: number };
    currency: string;
    /** AUTOPAY | PAY_LINK (frozen), AUTOPAY_EXPECTED | PAY_LINK_EXPECTED. */
    collectBy: string;
    payLinkReason: string | null;
    payBy: string | null;
    dueAt: string | null;
    standing: BillStanding | null;
    autopay: {
        state: AutopayStateName;
        canCharge: boolean;
        replacing: boolean;
    };
    offerEndsOn: string | null;
    postOfferTotalPaise: number | null;
}

export interface AutopayToken {
    method: "UPI" | "CARD";
    hint: string | null;
    limitPaise: number;
    pending: boolean;
}

export interface NextBills {
    collection: string | null;
    plan: NextBill | null;
    addons: NextBill | null;
    token?: AutopayToken | null;
    /** The last setup was a card the bank rejected after it paid this cycle (board 7). */
    cardRefused?: boolean;
    /** The plan's line on the bill that paid for this cycle: regular price and what was charged. */
    planNow?: { unitPaise: number; taxablePaise: number } | null;
}

// ── Words ──────────────────────────────────────────────────────────────

/** "16 Jul", with the year when it isn't this one. */
export function dayText(key: string, today?: string): string {
    return formatDay(key, today ? { today } : {});
}

/** An instant the bill holds (pay by, due), as India's day. */
function instantText(iso: string, now?: Date): string {
    return formatDate(iso, ZONE, now ? { now } : {});
}

/** `key` moved by whole days. */
function plusDays(key: string, days: number): string {
    const d = new Date(`${key}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

/** The words a bill's dates and amounts need: one "today". */
interface Said {
    today: string;
    now: Date;
}

const saidOf = (now: Date): Said => ({ now, today: localDateKey(now, ZONE) });

/** R27, the same everywhere autopay is approved. */
export function approveLine(limitPaise: number, currency = "INR"): string {
    return `You approve up to ${textMoney(limitPaise, currency)} a month. We only ever charge your bill.`;
}

const PAYABLE: ReadonlySet<BillStanding> = new Set<BillStanding>([
    "BILL_TO_PAY",
    "PAYMENT_DUE",
    "PAYMENT_FAILED",
]);

/** A frozen bill the business pays by link now. */
export function payable(
    bill: NextBill | null,
): bill is NextBill & { billId: string } {
    return Boolean(bill?.billId && bill.standing && PAYABLE.has(bill.standing));
}

const linkPaid = (b: NextBill) =>
    b.collectBy === "PAY_LINK" || b.collectBy === "PAY_LINK_EXPECTED";

// ── The notes (U2's one-message order) ─────────────────────────────────

export const PAY_NOW_HREF = "#pay-due";
export const SET_UP_HREF = "#set-up-autopay";

const pay = { label: "Pay now", href: PAY_NOW_HREF };
const setUp = { label: "Set up autopay", href: SET_UP_HREF };

function note(
    kind: PlanNote["kind"],
    lead: string,
    tone: PlanNote["tone"],
    action: PlanNote["action"] = null,
): PlanNote {
    return { kind, tone, lead, iso: null, tail: "", action };
}

/**
 * One note per true state, never two of one rank: a bill to pay or a
 * failed payment, the packs bill, what autopay can't do, a renewal being
 * collected, a setup being confirmed, the offer ending. No trial or first
 * month note: the token path has none (README b).
 */
export function tokenNotes(
    next: NextBills,
    opts: { planName: string; now: Date },
): PlanNote[] {
    const s = saidOf(opts.now);
    const out: PlanNote[] = [];
    const plan = next.plan;
    if (plan?.standing === "PAYMENT_FAILED" && plan.dueAt) {
        out.push(
            note(
                "paymentFailed",
                `Your ${dayText(plan.renewsOn, s.today)} payment didn't go through. Pay by ${instantText(plan.dueAt, s.now)} to keep ${opts.planName}.`,
                "attention",
                pay,
            ),
        );
    } else if (plan?.standing === "BILL_TO_PAY" && plan.payBy) {
        out.push(
            note(
                "billToPay",
                `Your Saroh bill is ready. Pay ${billMoney(plan.totals.totalPaise, plan.currency)} by ${instantText(plan.payBy, s.now)}.`,
                "attention",
                pay,
            ),
        );
    } else if (plan?.standing === "PAYMENT_DUE" && plan.dueAt) {
        out.push(
            note(
                "billToPay",
                `Your Saroh bill is due. Pay by ${instantText(plan.dueAt, s.now)} to keep ${opts.planName}.`,
                "attention",
                pay,
            ),
        );
    }
    const packs = next.addons;
    if (payable(packs)) {
        const by = packs.payBy ?? packs.dueAt;
        out.push(
            note(
                "addonBillToPay",
                by
                    ? `Your packs bill is ready. Pay by ${instantText(by, s.now)} to keep your packs.`
                    : "Your packs bill is ready. Pay it to keep your packs.",
                "attention",
                pay,
            ),
        );
    }
    // The bill autopay pays, as the Autopay row picks it: a yearly plan's packs.
    const on = plan?.payLinkReason === "YEARLY" ? packs : (plan ?? packs);
    const auto = on?.autopay;
    // A setup is waiting for its bank beside a token that can't pay: never ask to set up twice.
    const waiting = Boolean(auto?.replacing) && auto?.state !== "ON";
    if (on && auto && !payable(on) && autopayApplies(on) && !waiting) {
        const day = dayText(on.renewsOn, s.today);
        if (auto.state === "BELOW_BILL") {
            out.push(
                note(
                    "raiseLimit",
                    `Your next bill is ${textMoney(on.totals.totalPaise, on.currency)}, above your autopay limit. Approve a higher limit before ${day}, or we'll email you the bill.`,
                    "attention",
                    setUp,
                ),
            );
        } else if (auto.state === "EXPIRES_BEFORE_RENEWAL") {
            out.push(
                note(
                    "cardExpiring",
                    `Your card expires before ${day}. Set up autopay again to keep paying automatically.`,
                    "attention",
                    setUp,
                ),
            );
        } else if (auto.state === "OFF") {
            out.push(
                note(
                    "setUpAutopay",
                    next.cardRefused
                        ? `This card can't be used for autopay. You've paid for this month. Set up autopay with UPI or another card before ${day}.`
                        : "Autopay is off. Set it up, or pay each bill when we email it.",
                    "info",
                    setUp,
                ),
            );
        } else if (auto.state === "PAUSED") {
            out.push(
                note(
                    "setUpAutopay",
                    "You paused autopay in your UPI app. Set it up again, or pay each bill when we email it.",
                    "info",
                    setUp,
                ),
            );
        }
    }
    const collecting = [plan, packs].find((b) => b?.standing === "COLLECTING");
    if (collecting) {
        out.push(
            note(
                "collecting",
                `Your ${dayText(collecting.renewsOn, s.today)} bill is being collected by autopay.`,
                "info",
            ),
        );
    }
    if (auto?.state === "SETTING_UP" || waiting) {
        out.push(
            note(
                "settingUp",
                "You've paid. Your bank is confirming autopay. This can take up to a day.",
                "info",
            ),
        );
    }
    const offer = offerLine(plan, s.today);
    if (offer && plan?.postOfferTotalPaise !== null) {
        out.push(note("offerEnding", offer, "info"));
    }
    return out;
}

/**
 * Whether this bill could be taken by autopay at all: an India monthly
 * bill under the top step. Global, a yearly plan's bill and a bill above
 * the limit banks allow are paid by link, with no autopay to set up.
 */
export function autopayApplies(bill: NextBill): boolean {
    return (
        // A bill not in rupees (the API's GLOBAL reason) is paid by link.
        bill.currency === "INR" &&
        bill.payLinkReason !== "YEARLY" &&
        bill.payLinkReason !== "ABOVE_TOP_STEP"
    );
}

/** R29: "Offer price until ‹last day›, then ‹regular› + GST a month." */
export function offerLine(
    plan: NextBill | null,
    today?: string,
): string | null {
    if (!plan?.offerEndsOn) return null;
    const line = plan.lines.find((l) => l.ref === "plan");
    if (!line || line.discountPaise <= 0) return null;
    // The offer's end is the first day at the regular price.
    const last = dayText(plusDays(plan.offerEndsOn, -1), today);
    const tax = plan.currency === "INR" ? " + GST" : "";
    return `Offer price until ${last}, then ${textMoney(line.unitPaise, plan.currency)}${tax} a month.`;
}

/**
 * The plan card's launch offer (board 1): the regular price struck, the
 * offer price now, and until when. Null off the offer, on a yearly plan
 * (its line says "a month"), and once the offer's end is the page's note
 * (board 14 draws the card with the price alone).
 */
export function planOffer(
    next: NextBills,
    now: Date,
    /** A move to another plan waits: the next bill is that plan's, not this one's. */
    moving = false,
): { was: string | null; amount: string; offer: string | null } | null {
    if (moving) {
        // What this cycle was charged, and no "then": it leaves the plan first.
        const paid = next.planNow;
        const currency = next.plan?.currency ?? next.addons?.currency;
        if (!paid || !currency) return null;
        return {
            was:
                paid.taxablePaise < paid.unitPaise
                    ? textMoney(paid.unitPaise, currency)
                    : null,
            amount: textMoney(paid.taxablePaise, currency),
            offer: null,
        };
    }
    const plan = next.plan;
    if (!plan || plan.payLinkReason === "YEARLY") return null;
    const line = offerLine(plan, saidOf(now).today);
    const priced = plan.lines.find((l) => l.ref === "plan");
    if (!line || !priced) return null;
    const amount = textMoney(priced.taxablePaise, plan.currency);
    return plan.postOfferTotalPaise === null
        ? {
              was: textMoney(priced.unitPaise, plan.currency),
              amount,
              offer: line,
          }
        : { was: null, amount, offer: null };
}

// ── The next bill, line by line (board 1) ──────────────────────────────

export interface BillRow {
    description: string;
    amount: string;
    /** The regular amount, struck, when a discount came off one item. */
    was: string | null;
    /** A line under the plan's: the offer's end. */
    under: string | null;
    credit: boolean;
    total: boolean;
}

export interface BillBlock {
    stream: "PLAN" | "ADDONS";
    label: string;
    head: string;
    rows: BillRow[];
    foot: string | null;
}

/** A bill's rows: each line as given, GST, the total. Never a sum. */
export function billRows(bill: NextBill, today?: string): BillRow[] {
    const offer = offerLine(bill, today);
    const rows: BillRow[] = bill.lines.map((l) => ({
        description: l.description,
        amount: billMoney(l.taxablePaise, bill.currency),
        // Struck only for one item: its regular price is the unit's.
        was:
            l.discountPaise > 0 && l.quantity === 1
                ? billMoney(l.unitPaise, bill.currency)
                : null,
        under: l.ref === "plan" ? offer : null,
        credit: l.amountPaise < 0,
        total: false,
    }));
    const rate = bill.lines.find((l) => l.gstRateBps > 0)?.gstRateBps ?? null;
    if (bill.totals.taxPaise !== 0) {
        rows.push({
            description: rate ? `GST (${rate / 100}%)` : "GST",
            amount: billMoney(bill.totals.taxPaise, bill.currency),
            was: null,
            under: null,
            credit: false,
            total: false,
        });
    }
    rows.push({
        description: "Total",
        amount: billMoney(bill.totals.totalPaise, bill.currency),
        was: null,
        under: null,
        credit: false,
        total: true,
    });
    return rows;
}

/** How the bill will be paid, under it (board 1, 4, 5). */
export function billFoot(
    bill: NextBill,
    s: Said,
    /** The plan's bill on a yearly plan (its packs' bill is monthly). */
    yearlyPlan = false,
): string | null {
    const day = dayText(bill.renewsOn, s.today);
    // Not in rupees: the API's GLOBAL pay-link reason, always by link.
    if (bill.currency !== "INR") {
        return yearlyPlan
            ? "Before each year, we email you a bill to pay by card."
            : "Each month we email you a bill to pay by card.";
    }
    if (payable(bill)) return null;
    if (bill.standing === "COLLECTING" || !linkPaid(bill)) {
        // Board 1: collection starts two days before the cycle (the API's CHARGE_LEAD_MS).
        return `Autopay pays this from ${dayText(plusDays(bill.renewsOn, -2), s.today)}.`;
    }
    const yearly = bill.payLinkReason === "YEARLY";
    const emailed = dayText(
        plusDays(bill.renewsOn, yearly ? -30 : -7),
        s.today,
    );
    if (bill.payLinkReason === "ABOVE_TOP_STEP") {
        return `We'll email it on ${emailed}.`;
    }
    return `We'll email you this bill on ${emailed} to pay by ${day}.`;
}

export function billBlocks(
    next: NextBills,
    opts: { planName: string; yearly: boolean; now: Date },
): BillBlock[] {
    const s = saidOf(opts.now);
    const out: BillBlock[] = [];
    const two = Boolean(next.plan && next.addons);
    if (next.plan) {
        const day = dayText(next.plan.renewsOn, s.today);
        out.push({
            stream: "PLAN",
            label: two ? `Next bill, ${opts.planName} yearly` : "Next bill",
            head: two
                ? `${opts.planName} yearly · ${day}`
                : `Next bill · ${day}`,
            rows: billRows(next.plan, s.today),
            // Board 11: while the bank confirms autopay, nothing says how
            // the bill is paid; the note above and the Autopay row do.
            foot:
                next.plan.autopay.state === "SETTING_UP" ||
                (next.plan.autopay.replacing &&
                    next.plan.autopay.state !== "ON")
                    ? null
                    : billFoot(next.plan, s, opts.yearly),
        });
    }
    if (next.addons) {
        const day = dayText(next.addons.renewsOn, s.today);
        out.push({
            stream: "ADDONS",
            label: two ? "Next bill, packs" : "Next bill",
            head: two ? `Packs · ${day}` : `Next bill · ${day}`,
            rows: billRows(next.addons, s.today),
            foot: billFoot(next.addons, s),
        });
    }
    return out;
}

// ── The Autopay row (board 1, 4, 11, 12) ───────────────────────────────

export interface AutopayRowView {
    kind: "on" | "settingUp" | "off" | "paused" | "aboveLimit";
    method: "UPI" | "CARD" | null;
    /** The words, with the masked hint said apart (`hint`). */
    lead: string;
    hint: string | null;
    tail: string;
    sub: string | null;
    /** A setup waiting for its bank beside the token in use. */
    replacing: string | null;
    action: "turnOff" | "setUp" | null;
    /** Turn off's confirm (board 12). */
    turnOff: string | null;
}

/**
 * The row: none on Global or a yearly plan with no packs (their bills come
 * by email, said under the bill).
 */
export function autopayRow(
    next: NextBills,
    opts: { planName: string; topStepPaise: number | null; now: Date },
): AutopayRowView | null {
    const s = saidOf(opts.now);
    const bill =
        next.plan?.payLinkReason === "YEARLY"
            ? next.addons
            : (next.plan ?? next.addons);
    if (bill?.currency !== "INR") {
        return null;
    }
    const day = dayText(bill.renewsOn, s.today);
    if (bill.payLinkReason === "ABOVE_TOP_STEP") {
        return {
            kind: "aboveLimit",
            method: null,
            lead: "No autopay for this amount.",
            hint: null,
            tail: "",
            sub:
                opts.topStepPaise !== null
                    ? `Banks don't allow automatic payments above ${textMoney(opts.topStepPaise, "INR")} a month, so we email you a bill each month.`
                    : "Banks don't allow automatic payments this large, so we email you a bill each month.",
            replacing: null,
            action: null,
            turnOff: null,
        };
    }
    const token = next.token ?? null;
    const state = bill.autopay.state;
    // A new setup waits for its bank beside a paused, expiring or too-small token.
    const waiting = bill.autopay.replacing && state !== "ON";
    if (state === "PAUSED" && !waiting) {
        return {
            kind: "paused",
            method: token?.method ?? null,
            // Board 1: the note says it was paused; the row says when the bill comes.
            lead: `Autopay is off. We'll email you a bill to pay on ${day}.`,
            hint: null,
            tail: "",
            sub: null,
            replacing: null,
            action: "setUp",
            turnOff: null,
        };
    }
    if (!token || state === "OFF") {
        return {
            kind: "off",
            method: null,
            lead: `Autopay is off. We'll email you a bill to pay on ${day}.`,
            hint: null,
            tail: "",
            sub: null,
            replacing: null,
            action: "setUp",
            turnOff: null,
        };
    }
    const method = token.method === "CARD" ? "Card" : "UPI";
    const limit = ` · up to ${textMoney(token.limitPaise, "INR")} a month`;
    if (token.pending || waiting) {
        return {
            kind: "settingUp",
            method: token.method,
            lead: `${method} `,
            hint: token.hint,
            tail: limit,
            sub: approveLine(token.limitPaise),
            replacing: null,
            action: null,
            turnOff: null,
        };
    }
    // A current token that can't pay this bill: the bill goes by email unless it's set up again.
    if (state === "BELOW_BILL" || state === "EXPIRES_BEFORE_RENEWAL") {
        return {
            kind: "off",
            method: token.method,
            lead: `${method} `,
            hint: token.hint,
            tail: limit,
            sub:
                state === "BELOW_BILL"
                    ? `Your next bill is above this limit, so we'll email it to pay on ${day} unless you approve a higher one.`
                    : `This card expires before ${day}, so we'll email you the bill unless you set up autopay again.`,
            replacing: null,
            action: "setUp",
            turnOff: null,
        };
    }
    return {
        kind: "on",
        method: token.method,
        lead: `Autopay on · ${method} `,
        hint: token.hint,
        tail: limit,
        sub: approveLine(token.limitPaise),
        replacing: bill.autopay.replacing ? "Approving a higher limit" : null,
        action: "turnOff",
        turnOff: `Autopay stops now. ${opts.planName} stays, and on ${day} we'll email you a bill to pay. To stop the plan, choose Free.`,
    };
}

// ── Pay now (board 6 frame 2) ──────────────────────────────────────────

export interface PaySheetView {
    billId: string;
    stream: "PLAN" | "ADDONS";
    /** "Bill · 16 Jul to 15 Aug" (board 6). */
    title: string;
    rows: BillRow[];
    pay: string;
    /** Said in the button's place while autopay is collecting this bill (board 3). */
    collecting: string;
    /** "Pay and set up autopay" in one step; null where it can't be. */
    setUp: { stepPaise: number; approve: string; pay: string } | null;
}

/**
 * The bill open to pay now, the plan's first. "Pay and set up autopay" is
 * offered on an India monthly bill (the plan's, not a yearly plan's packs)
 * at or under the top step, with the step that covers it.
 */
export function paySheet(
    next: NextBills,
    opts: { steps: readonly number[]; now: Date },
): PaySheetView | null {
    const bill = payable(next.plan)
        ? next.plan
        : payable(next.addons)
          ? next.addons
          : null;
    if (!bill?.billId) return null;
    const total = billMoney(bill.totals.totalPaise, bill.currency);
    const today = saidOf(opts.now).today;
    const day = (key: string) => dayText(key, today);
    // shortcut: next-bill sends no cycle end, so the span is read off the first line ("Grow, 16 Jul to 15 Aug"); print the API's cycle end once it sends one.
    const span = /, ([^,]+ to [^,]+)$/.exec(
        bill.lines[0]?.description ?? "",
    )?.[1];
    const step =
        bill === next.plan && autopayApplies(bill) && !next.addons
            ? (opts.steps.find((p) => p >= bill.totals.totalPaise) ?? null)
            : null;
    return {
        billId: bill.billId,
        stream: bill === next.plan ? "PLAN" : "ADDONS",
        title: `Bill · ${span ?? day(bill.renewsOn)}`,
        rows: billRows(bill, today),
        pay: `Pay ${total}`,
        collecting:
            tokenRefusal("renewal-in-flight", bill.renewsOn, day)?.error ?? "",
        setUp:
            step === null
                ? null
                : {
                      stepPaise: step,
                      approve: approveLine(step),
                      pay: `Pay ${total} and set up autopay`,
                  },
    };
}

// ── The shell's one banner (board 7) ───────────────────────────────────

export type BannerWhy = "failed" | "billToPay" | "due" | "addonBillToPay";

/** What a plan banner says on Saroh's own bills; null when nothing does. */
export interface TokenBanner {
    why: BannerWhy | "raiseLimit" | "cardExpiring";
    words: string;
    action: "pay" | "setUp";
}

/** The first true banner, in U2's order (closing and plan ending are the shell's). */
export function tokenBanner(
    next: NextBills,
    opts: { planName: string; now: Date },
): TokenBanner | null {
    const notes = tokenNotes(next, opts);
    const first = (kind: PlanNote["kind"]) =>
        notes.find((n) => n.kind === kind);
    const failed = first("paymentFailed");
    if (failed) return { why: "failed", words: failed.lead, action: "pay" };
    const bill = first("billToPay");
    if (bill) {
        return {
            why: next.plan?.standing === "PAYMENT_DUE" ? "due" : "billToPay",
            words: bill.lead,
            action: "pay",
        };
    }
    const packs = first("addonBillToPay");
    if (packs)
        return { why: "addonBillToPay", words: packs.lead, action: "pay" };
    const raise = first("raiseLimit");
    if (raise) return { why: "raiseLimit", words: raise.lead, action: "setUp" };
    const card = first("cardExpiring");
    if (card) return { why: "cardExpiring", words: card.lead, action: "setUp" };
    return null;
}

/** The status line after "You're on ‹plan›": "Monthly · renews 16 Jul". */
export function tokenStatus(
    next: NextBills,
    opts: {
        yearly: boolean;
        paidTo: string | null;
        now: Date;
        ending?: boolean;
    },
): StatusPart[] {
    const s = saidOf(opts.now);
    if (opts.yearly) {
        return [
            { lead: "Yearly" },
            ...(opts.paidTo
                ? [{ lead: `paid to ${instantText(opts.paidTo, s.now)}` }]
                : []),
        ];
    }
    const on = next.plan?.renewsOn;
    return [
        { lead: "Monthly" },
        ...(on && !opts.ending
            ? [{ lead: `renews ${dayText(on, s.today)}` }]
            : []),
    ];
}
