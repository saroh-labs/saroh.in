/**
 * The token checkout's pure rules and views (billing map U7): how a FIRST
 * or CHANGE bill is collected, what kind a change is, and the words the
 * checkout says. `TokenCheckoutService` orchestrates; U16 extends the
 * chooser here.
 */
import { ConflictException, NotFoundException } from "@nestjs/common";
import type { SarohBill, SarohCharge, SarohMandate } from "@saroh/database";

import { dayWords } from "../../../common/words-format";
import type { IstDay } from "../bill-dates";
import { addDays, cycleEndOf, istStartOf } from "../bill-dates";
import type { billingDetailsView } from "../checkout-party";
import { rupees } from "../double-charge";
import type { PeriodBill } from "../period-bill";
import {
    autopayStepFor,
    PeriodBillError,
    periodBillSchema,
} from "../period-bill";
import type { CheckoutHandoff } from "../providers/billing-provider.port";
import { CARD_NEEDS_PHONE } from "../providers/razorpay-tokens";
import type { SarohBillTotals } from "../saroh-invoice-terms";
import { SAROH_TIMEZONE } from "../saroh-invoice-terms";

// ── Pure rules ─────────────────────────────────────────────────────────

export type AutopayChoice = "UPI" | "CARD" | "OFF";

export type TokenChangeKind =
    "NONE" | "TO_FREE" | "NEW" | "UPGRADE" | "CHANGE" | "SCHEDULED" | "YEARLY";

export type CollectReason =
    | null
    | "WITHIN_STEP"
    | "AUTOPAY_OFF"
    | "ABOVE_TOP_STEP"
    | "CHOSEN_OFF"
    /** A yearly plan's bill: paid once, no autopay (U16). */
    | "YEARLY"
    /** Not in rupees (Global): paid once by card, never a token (U16). */
    | "NOT_INR";

export interface CheckoutCollection {
    collectBy: "SETUP" | "ONE_TIME";
    reason: CollectReason;
    method: "UPI" | "CARD" | null;
    stepPaise: number | null;
}

/** A checkout the chooser refuses before anything is made at Razorpay. */
export class CheckoutRefused extends ConflictException {
    constructor(readonly code: "CARD_NEEDS_PHONE") {
        super({ message: CARD_NEEDS_PHONE, details: { reason: code } });
    }
}

/** Not this chooser's bill: a yearly or non-rupee bill is U16's one-time checkout. */
export class HandToOneTime extends Error {
    constructor(readonly reason: "YEARLY" | "NOT_INR") {
        super(`A ${reason} bill is U16's one-time checkout`);
        this.name = "HandToOneTime";
    }
}

/**
 * How a FIRST or CHANGE bill is collected (`freezeBillInTx`'s chooser).
 * First match wins (U7 spec). U15 S9: Razorpay refuses a first payment
 * above the token's maximum, so a setup's step also covers this bill.
 */
export function chooseCheckoutCollection(input: {
    bill: PeriodBill;
    kind: "FIRST" | "CHANGE";
    autopay: AutopayChoice;
    current: { status: string; maxAmountPaise: number } | null;
    hasPhone: boolean;
    /** The catalogue's autopay steps. */
    steps: readonly number[];
}): CheckoutCollection {
    const { bill, kind, autopay, current } = input;
    const oneTime = (reason: CollectReason, stepPaise: number | null = null) =>
        ({ collectBy: "ONE_TIME", reason, method: null, stepPaise }) as const;
    // 1, 1b.
    if (!bill.autopay.eligible) {
        if (
            bill.autopay.reason === "YEARLY" ||
            bill.autopay.reason === "NOT_INR"
        ) {
            throw new HandToOneTime(bill.autopay.reason);
        }
        // ABOVE_TOP_STEP (R37), or a catalogue with no steps: paid once.
        return oneTime(
            bill.autopay.reason === "ABOVE_TOP_STEP"
                ? "ABOVE_TOP_STEP"
                : "AUTOPAY_OFF",
        );
    }
    // 2.
    if (autopay === "OFF") {
        return oneTime(kind === "FIRST" ? "CHOSEN_OFF" : "AUTOPAY_OFF");
    }
    // 3, 4.
    if (kind === "CHANGE") {
        if (current?.status !== "ACTIVE") {
            return oneTime("AUTOPAY_OFF");
        }
        if (
            (bill.autopay.limitStepPaise ?? Infinity) <= current.maxAmountPaise
        ) {
            return oneTime("WITHIN_STEP", current.maxAmountPaise);
        }
    }
    // 5.
    if (autopay === "CARD" && !input.hasPhone) {
        throw new CheckoutRefused("CARD_NEEDS_PHONE");
    }
    // 6, with S9: the step covers this bill's own first payment too.
    const step = autopayStepFor(
        [bill.autopay.limitStepPaise ?? 0, bill.totals.totalPaise],
        null,
        input.steps,
    );
    if (step === null) return oneTime("ABOVE_TOP_STEP");
    return {
        collectBy: "SETUP",
        reason: null,
        method: autopay,
        stepPaise: step,
    };
}

/**
 * How any FIRST or CHANGE bill is collected (U16): a yearly plan's bill and
 * a bill not in rupees are paid once, whatever `autopay` asked (rows Y1–Y3,
 * G1–G3); every other bill, a yearly plan's add-on cycle included, is U7's
 * chooser (rows A1, A2, M1).
 */
export function chooseOneTimeCollection(
    input: Parameters<typeof chooseCheckoutCollection>[0],
): CheckoutCollection {
    const { reason } = input.bill.autopay;
    if (reason === "YEARLY" || reason === "NOT_INR") {
        return { collectBy: "ONE_TIME", reason, method: null, stepPaise: null };
    }
    return chooseCheckoutCollection(input);
}

export interface HeldAddon {
    addonId: string;
    quantity: number;
}

/** What a change is, from what the business is on and what it asks for. */
export function changeKind(
    sub: {
        /** Paid and not cancelled. */
        paid: boolean;
        planId: string | null;
        pricePaise: number;
        cycle: "month" | "year";
        addons: HeldAddon[];
    } | null,
    target: {
        planId: string;
        pricePaise: number;
        cycle: "month" | "year";
        addons: HeldAddon[];
    },
): TokenChangeKind {
    if (!sub?.paid) {
        if (target.pricePaise === 0) return "NONE";
        return target.cycle === "year" ? "YEARLY" : "NEW";
    }
    if (target.pricePaise === 0) return "TO_FREE";
    if (sub.cycle === "year") {
        // Yearly → monthly (Y4) and a cheaper yearly plan (Y5) wait for the year's end.
        if (target.cycle === "month") return "SCHEDULED";
        if (target.planId === sub.planId) return "NONE";
        return target.pricePaise < sub.pricePaise ? "SCHEDULED" : "YEARLY";
    }
    if (target.cycle === "year") return "YEARLY";
    const held = new Map(sub.addons.map((a) => [a.addonId, a.quantity]));
    const asked = new Map(target.addons.map((a) => [a.addonId, a.quantity]));
    const ids = new Set([...held.keys(), ...asked.keys()]);
    let more = false;
    let fewer = false;
    for (const id of ids) {
        const a = asked.get(id) ?? 0;
        const h = held.get(id) ?? 0;
        if (a > h) more = true;
        if (a < h) fewer = true;
    }
    if (target.planId === sub.planId) {
        if (more) return "CHANGE";
        return fewer ? "SCHEDULED" : "NONE";
    }
    if (target.pricePaise < sub.pricePaise && !more) return "SCHEDULED";
    // A dearer plan, or a mix: one CHANGE bill with the new holdings.
    return "UPGRADE";
}

// ── Views ──────────────────────────────────────────────────────────────

/** `GET …/billing/change-plan` on TOKENS. */
export interface TokenQuoteView {
    collection: "TOKENS";
    kind: TokenChangeKind;
    plan: { id: string; name: string; version: number };
    cycle: "month" | "year";
    bill: {
        lines: {
            kind: string;
            ref: string;
            description: string;
            quantity: number;
            unitPaise: number;
            discountPaise: number;
            taxablePaise: number;
            gstRateBps: number;
            amountPaise: number;
        }[];
        totals: SarohBillTotals;
        cycleStart: IstDay;
        cycleLast: IstDay;
    } | null;
    next: {
        renewalOn: IstDay;
        renewalTotalPaise: number | null;
        postOfferFrom: IstDay | null;
        postOfferTotalPaise: number | null;
    } | null;
    collect: {
        by: "SETUP" | "ONE_TIME";
        stepPaise: number | null;
        reason: CollectReason;
        /** Why it can't go ahead as asked (a rule's refusal), in words. */
        problem: string | null;
        /**
         * Paid once only because the bank hasn't confirmed autopay yet
         * (board 11): never "Autopay stays off" then.
         */
        settingUp: boolean;
    } | null;
    offer: { applied: boolean; endsOn: IstDay | null; refusal: string | null };
    coupon: { code: string; applied: boolean; why: string | null } | null;
    effectiveOn: IstDay | null;
    /** DEC-114's list for a downgrade (R33). */
    pausesOnMove: string[];
    /** The one line the checkout says about this change (COPY). */
    message: string | null;
    /**
     * Board 13: a move down asked while the next bill is already being
     * collected waits one cycle more, said in its own note.
     */
    notice: string | null;
    /**
     * The second payment of this visit (U16 Y3): a monthly plan's packs
     * move to their own monthly bill, quoted here, paid straight after.
     */
    then: TokenQuoteView | null;
    billingDetails: ReturnType<typeof billingDetailsView>["billingDetails"];
    registeredAddress: boolean;
}

/** `POST …/billing/change-plan` and the add-ons `PUT` on TOKENS. */
export interface TokenChangeResult {
    kind: TokenChangeKind;
    quote: TokenQuoteView;
    billId: string | null;
    effectiveOn: IstDay | null;
    handoff: CheckoutHandoff | null;
}

// ── Words (COPY) ───────────────────────────────────────────────────────

export const OFFER_REFUSED =
    "The launch offer has already been used on an account linked to you or your GSTIN, so this plan is at the regular price.";
/** Global has no GSTIN (the app's `offerRefused`). */
export const OFFER_REFUSED_GLOBAL =
    "The launch offer has already been used on an account linked to you, so this plan is at the regular price.";
export const COUPON_FIRST_ONLY = "Coupons apply to a first paid plan.";
export const START_FAILED =
    "We couldn't start the payment. Try again in a minute.";

export const day = (d: IstDay) =>
    dayWords(istStartOf(d), SAROH_TIMEZONE, { year: true });

export function collectWords(
    c: CheckoutCollection,
    pb: PeriodBill,
    topStepPaise: number | null,
): string {
    switch (c.reason) {
        case "WITHIN_STEP":
            return `Your autopay continues. From ${day(pb.period.cycleEnd)} it pays ${rupees(pb.next.renewalTotalPaise ?? 0)} a month.`;
        case "ABOVE_TOP_STEP":
            return `This takes your monthly bill above ${rupees(topStepPaise ?? 0)}, the most autopay can take. Pay ${rupees(pb.totals.totalPaise)} now; after that we'll email you a bill to pay each month.`;
        case "AUTOPAY_OFF":
            return "Autopay is off, so this is a one-time payment. Your next bill comes by email.";
        case "CHOSEN_OFF":
            return "We'll email you a bill to pay each month, by UPI, card or netbanking.";
        default:
            return pb.kind === "CHANGE"
                ? `This raises your autopay limit to ${rupees(c.stepPaise ?? 0)}. You'll approve it with this payment.`
                : `You approve up to ${rupees(c.stepPaise ?? 0)} a month. We only ever charge your bill.`;
    }
}

/**
 * The first anchored cycle start at or after the offer's end; null when
 * the bill is the same after it.
 */
export function postOfferFrom(
    pb: PeriodBill,
    offerEndsOn: IstDay | null,
): IstDay | null {
    if (!offerEndsOn || pb.next.postOfferTotalPaise === null) return null;
    // An offer that leaves this bill as it is has no "after" to announce.
    if (pb.next.postOfferTotalPaise === pb.next.renewalTotalPaise) return null;
    let start = pb.period.cycleEnd;
    while (start < offerEndsOn) {
        start = cycleEndOf(start, "month", pb.period.anchorDay);
    }
    return start;
}

const CATALOGUE_ERRORS = new Set([
    "UNKNOWN_PLAN",
    "FREE_PLAN",
    "UNKNOWN_ADDON",
    "ADDON_NOT_ON_PLAN",
    "ADDON_QUANTITY",
    "YEARLY_NOT_SOLD",
]);

/** A catalogue error is the business's 409; any other is a bug (500). */
export function priced<T>(fn: () => T): T {
    try {
        return fn();
    } catch (error) {
        if (
            error instanceof PeriodBillError &&
            CATALOGUE_ERRORS.has(error.code)
        ) {
            if (error.code === "YEARLY_NOT_SOLD") throw yearlyNotSold();
            throw new ConflictException({
                message: "That can't be bought on your plan.",
                details: { reason: error.code },
            });
        }
        throw error;
    }
}

/** A plan with no yearly price (`yearlyOff`, or yearly off in the catalogue). */
export function yearlyNotSold(): NotFoundException {
    return new NotFoundException({
        message: "This plan isn't sold yearly.",
        details: { reason: "YEARLY_NOT_SOLD" },
    });
}

/** Razorpay refused an order in dollars: international cards are off (test mode). */
export function globalCardsOff(): ConflictException {
    return new ConflictException({
        message:
            "Card payments in dollars aren't switched on yet, so this plan can't be bought right now. Nothing was charged.",
        details: { reason: "GLOBAL_CARDS_OFF" },
    });
}

const ordinal = (n: number) =>
    `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;

/**
 * The one line a bill paid once says (U16 COPY): yearly, from Free (Y1), a
 * monthly plan (Y3) or a yearly one (Y2); Global; or a yearly plan's packs
 * (A1). Null when U7's `collectWords` says it.
 */
export function oneTimeWords(
    c: CheckoutCollection,
    pb: PeriodBill,
    from: "NONE" | "month" | "year",
    /** Y3: the packs' own bill after this one. */
    packsNowPaise: number | null = null,
): string | null {
    const last = day(addDays(pb.period.cycleEnd, -1));
    if (c.reason === "NOT_INR") {
        return pb.stream === "PLAN" && pb.cycle === "year"
            ? "Paid once for the year, by card."
            : "Each month we email you a bill to pay by card.";
    }
    if (c.reason === "YEARLY") {
        if (from === "month") {
            const packs =
                packsNowPaise === null
                    ? ""
                    : ` Your packs move to their own monthly bill, from today: ${rupees(packsNowPaise)} now.`;
            return `You're credited for ${pb.applied.credit?.unusedDays ?? 0} unused days of this month. Your year runs ${day(pb.period.cycleStart)} to ${last}. Autopay ends: yearly plans are paid once.${packs}`;
        }
        if (from === "year") {
            return `Paid once, for the rest of your year to ${last}. Your year's end doesn't move.`;
        }
        // Rule f: year 2 is the price that will apply, a custom price included.
        const plan = pb.lines.find((l) => l.ref === "plan");
        const year2 =
            pb.applied.offer && plan
                ? ` Year 2 is ${rupees(plan.unitPaise)} + GST.`
                : "";
        return `Paid once for the year, by UPI, card or netbanking. No autopay. Paid to ${last}.${year2}`;
    }
    if (pb.stream !== "ADDONS" || c.reason === "ABOVE_TOP_STEP") return null;
    const head = `Packs on a yearly plan are billed monthly, from today. ${rupees(pb.totals.totalPaise)} now, then`;
    return c.collectBy === "SETUP" || c.reason === "WITHIN_STEP"
        ? `${head} ${rupees(pb.next.renewalTotalPaise ?? 0)} every ${ordinal(pb.period.anchorDay)} by autopay.`
        : `${head} we'll email you a bill each month.`;
}

/** The adapter's own words for a local refusal, when it has them (U6 copy). */
export function plainRefusal(message: string): string | null {
    if (message.startsWith("A phone number is needed")) return CARD_NEEDS_PHONE;
    if (message.startsWith("Autopay takes rupees only"))
        return "Autopay takes rupees only.";
    return null;
}

export function sameHoldings(pb: PeriodBill, addons: HeldAddon[]): boolean {
    const key = (list: HeldAddon[]) =>
        list
            .filter((a) => a.quantity > 0)
            .map((a) => `${a.addonId}:${a.quantity}`)
            .sort()
            .join(",");
    const frozen = pb.lines
        .filter((l) => l.kind === "CHARGE" && l.ref !== "plan")
        .map((l) => ({ addonId: l.ref, quantity: l.quantity }));
    return key(frozen) === key(addons);
}

/** The open bill is collected the way this request would collect it. */
export function sameCollection(
    bill: SarohBill,
    charge: SarohCharge & { mandate: SarohMandate | null },
    ask: {
        kind: "FIRST" | "CHANGE";
        autopay: AutopayChoice;
        current: SarohMandate | null;
        hasPhone: boolean;
        steps: number[];
    },
): boolean {
    try {
        const c = chooseOneTimeCollection({
            bill: periodBillSchema.parse(bill.bill),
            ...ask,
        });
        return (
            c.collectBy === bill.collectBy &&
            (c.collectBy !== "SETUP" || charge.mandate?.method === c.method)
        );
    } catch {
        return false;
    }
}
