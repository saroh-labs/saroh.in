/**
 * One period's bill, worked out once (billing map U4): "Saroh works out
 * every bill, Razorpay only collects". Pure: no Prisma, no clock, no flags,
 * no env; the same input gives the same bill. `billInputsInTx` gathers the
 * input; `freezeBillInTx` stores the output whole as `SarohBill.bill`, and
 * every reader parses it with `periodBillSchema`. A frozen bill is never
 * worked out again.
 *
 * Prices are before tax; each line's tax and the credits' share of it are
 * `taxSarohBill`'s (U17). Every division rounds half up, once.
 */
import { editionProfile } from "@saroh/edition";
import type { Catalog } from "@saroh/pricing-catalog";
import {
    addonMaxQuantity,
    addonOfferedOn,
    autopayStepsOf,
    offerPlanPaise,
    planStepPaise,
    planYearlySold,
} from "@saroh/pricing-catalog";
import { z } from "zod";

import type { IstDay } from "./bill-dates";
import {
    addDays,
    addMonthsAnchored,
    cycleEndOf,
    daysBetween,
} from "./bill-dates";
import type { SarohBillLineInput, SarohTaxType } from "./saroh-invoice-terms";
import { SAROH_LINE_KINDS, taxSarohBill } from "./saroh-invoice-terms";
import type { BillKind, BillStream } from "./tokens/values";
import { BILL_KINDS, BILL_STREAMS, BILL_TAX_TYPES } from "./tokens/values";

/** Bump only when a field's meaning changes; never migrate a frozen bill. */
export const PERIOD_BILL_VERSION = 1;

export const PERIOD_BILL_ERRORS = [
    "UNKNOWN_PLAN",
    "FREE_PLAN",
    "UNKNOWN_ADDON",
    "ADDON_NOT_ON_PLAN",
    "ADDON_QUANTITY",
    "YEARLY_NOT_SOLD",
    "ADDONS_ON_YEARLY_PLAN_BILL",
    "ADDONS_STREAM_NOT_YEARLY",
    "CREDIT_REQUIRED",
    "CREDIT_NOT_ALLOWED",
    "CREDIT_SUPPLY_MISMATCH",
    "SUPPLY_EDITION_MISMATCH",
    "CURRENCY_MISMATCH",
    "BAD_DATES",
    "INVARIANT",
] as const;
export type PeriodBillErrorCode = (typeof PERIOD_BILL_ERRORS)[number];

/** A programming or catalogue error: checkout maps the catalogue ones to 409. */
export class PeriodBillError extends Error {
    constructor(
        readonly code: PeriodBillErrorCode,
        message?: string,
    ) {
        super(message ? `${code}: ${message}` : code);
        this.name = "PeriodBillError";
    }
}

export interface BillSupply {
    taxType: SarohTaxType;
    placeOfSupply: string | null;
    billToState: string | null;
    billToGstin: string | null;
}

export interface CreditBasis {
    lines: { ref: string; taxablePaise: number }[];
    totalPaise: number;
}

/** The PAID bill whose cycle contains `cycleStart`, credited for its unused days. */
export interface CreditedBill {
    billId: string;
    invoiceId: string;
    invoiceNumber: string;
    stream: BillStream;
    cycle: "month" | "year";
    cycleStart: IstDay;
    cycleEnd: IstDay;
    creditBasis: CreditBasis;
    supply: BillSupply;
}

export interface PeriodBillInput {
    kind: BillKind;
    stream: BillStream;
    edition: "INDIA" | "GLOBAL";
    catalog: Catalog;
    catalogueVersion: number;
    planId: string;
    /** The plan's cycle; an ADDONS bill is on a yearly plan and is itself monthly. */
    cycle: "month" | "year";
    /** A live `price` override: monthly, before tax. */
    priceOverridePaise: number | null;
    addons: { addonId: string; quantity: number }[];
    offer: { offerId: string; endsOn: IstDay } | null;
    coupon: {
        couponId: string;
        planIds: string[];
        percentOff: number | null;
        discountPaise: number;
        months: number;
        endsOn: IstDay;
    } | null;
    cycleStart: IstDay;
    anchorDay: number;
    credited: CreditedBill | null;
    adjustments: {
        id: string;
        direction: "CREDIT" | "CHARGE";
        amountPaise: number;
        currency: string;
    }[];
    supply: BillSupply;
    sac: string | null;
    names: { plan: string; addons: Record<string, string> };
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const int = z.number().int();
const supplySchema = z.object({
    taxType: z.enum(BILL_TAX_TYPES),
    placeOfSupply: z.string().nullable(),
    billToState: z.string().nullable(),
    billToGstin: z.string().nullable(),
});
const lineSchema = z.object({
    kind: z.enum(SAROH_LINE_KINDS),
    ref: z.string(),
    creditedInvoiceId: z.string().nullable(),
    description: z.string(),
    sac: z.string().nullable(),
    quantity: int,
    unitPaise: int,
    discountPaise: int,
    taxablePaise: int,
    gstRateBps: int,
    cgstPaise: int,
    sgstPaise: int,
    igstPaise: int,
    taxPaise: int,
    amountPaise: int,
});
const totalsSchema = z.object({
    subtotalPaise: int,
    discountPaise: int,
    creditPaise: int,
    taxablePaise: int,
    cgstPaise: int,
    sgstPaise: int,
    igstPaise: int,
    taxPaise: int,
    totalPaise: int,
});

/** How every reader parses `SarohBill.bill`. */
export const periodBillSchema = z.object({
    v: z.literal(PERIOD_BILL_VERSION),
    kind: z.enum(BILL_KINDS),
    stream: z.enum(BILL_STREAMS),
    edition: z.enum(["INDIA", "GLOBAL"]),
    currency: z.string(),
    catalogueVersion: int,
    planId: z.string(),
    cycle: z.enum(["month", "year"]),
    period: z.object({
        cycleStart: day,
        cycleEnd: day,
        anchorDay: int.min(1).max(31),
        cycleDays: int.positive(),
    }),
    lines: z.array(lineSchema),
    totals: totalsSchema,
    creditBasis: z.object({
        lines: z.array(z.object({ ref: z.string(), taxablePaise: int })),
        totalPaise: int,
    }),
    supply: supplySchema,
    applied: z.object({
        offer: z.boolean(),
        addonOffer: z.boolean(),
        coupon: z.boolean(),
        credit: z
            .object({
                unusedDays: int,
                cycleDays: int,
                creditPaise: int,
            })
            .nullable(),
        adjustmentIds: z.array(z.string()),
        deferredAdjustmentIds: z.array(z.string()),
    }),
    next: z.object({
        renewalTotalPaise: int.nullable(),
        postOfferTotalPaise: int.nullable(),
    }),
    autopay: z.object({
        eligible: z.boolean(),
        limitStepPaise: int.nullable(),
        reason: z
            .enum(["NOT_INR", "YEARLY", "NO_STEPS", "ABOVE_TOP_STEP"])
            .nullable(),
    }),
});
export type PeriodBill = z.infer<typeof periodBillSchema>;

/** a / b rounded half up, for whole numbers ≥ 0. */
function divHalfUp(a: number, b: number): number {
    return Math.floor((2 * a + b) / (2 * b));
}

/** The smallest step at or above every amount and the plan's floor; null when none. */
export function autopayStepFor(
    amounts: readonly number[],
    planStepPaise: number | null,
    steps: readonly number[],
): number | null {
    const need = Math.max(planStepPaise ?? 0, ...amounts);
    return steps.find((s) => s >= need) ?? null;
}

const MONTHS = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
];

/**
 * "16 Jun to 15 Jul", "30 Dec to 29 Jan 2027"; `bothYears`: "1 Apr 2030 to
 * 31 Mar 2031" (a yearly plan). A year only when the span crosses one (the
 * boards). `end` exclusive, so the last day printed is the day before.
 */
function spanWords(from: IstDay, end: IstDay, bothYears = false): string {
    const last = addDays(end, -1);
    const crosses = from.slice(0, 4) !== last.slice(0, 4);
    const words = (d: IstDay, year: boolean) =>
        `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}${year ? ` ${d.slice(0, 4)}` : ""}`;
    return `${words(from, crosses && bothYears)} to ${words(last, crosses)}`;
}

/**
 * A coupon's discount on the plan line, as checkout's quote works it
 * (`checkout-quote.ts` `couponDiscount`, which the token path may not
 * import): a month's off a monthly charge; `months` months' worth off a
 * yearly one; never above the charge.
 */
function couponOffPaise(
    coupon: NonNullable<PeriodBillInput["coupon"]>,
    chargePaise: number,
    monthlyPaise: number,
    cycle: "month" | "year",
): number {
    const month = coupon.percentOff
        ? Math.floor((monthlyPaise * coupon.percentOff + 50) / 100)
        : coupon.discountPaise;
    const off = cycle === "year" ? month * coupon.months : month;
    return Math.max(0, Math.min(off, chargePaise));
}

/** Whole months of a coupon's window still ahead of `from` (a CHANGE bill must not hand back months already used). */
function couponMonthsLeft(from: IstDay, endsOn: IstDay, anchorDay: number) {
    let n = 0;
    while (addMonthsAnchored(from, n, anchorDay) < endsOn) n++;
    return n;
}

interface Charged {
    period: PeriodBill["period"];
    inputs: SarohBillLineInput[];
    applied: { offer: boolean; addonOffer: boolean; coupon: boolean };
}

/** The plan and add-on lines of one cycle (rules 1–3), validated. */
function charges(input: PeriodBillInput): Charged {
    const { catalog } = input;
    const plan = catalog.plans.find((p) => p.id === input.planId);
    if (!plan) throw new PeriodBillError("UNKNOWN_PLAN", input.planId);
    if (input.kind !== "REBILL" && plan.pricePaise === 0) {
        throw new PeriodBillError("FREE_PLAN", input.planId);
    }
    const addonStream = input.stream === "ADDONS";
    if (addonStream && input.cycle !== "year") {
        throw new PeriodBillError("ADDONS_STREAM_NOT_YEARLY");
    }
    const held = input.addons.filter((a) => a.quantity > 0);
    const yearlyPlanBill = !addonStream && input.cycle === "year";
    if (yearlyPlanBill && held.length > 0) {
        throw new PeriodBillError("ADDONS_ON_YEARLY_PLAN_BILL");
    }
    if (yearlyPlanBill && !planYearlySold(catalog, plan.id)) {
        throw new PeriodBillError("YEARLY_NOT_SOLD", plan.id);
    }

    const credited = input.credited;
    // Rule 1a: a dearer yearly plan inside a paid year keeps the year's end.
    const yearInYear =
        input.kind === "CHANGE" && yearlyPlanBill && credited?.cycle === "year";
    const billCycle = addonStream ? "month" : input.cycle;
    let cycleEnd: IstDay;
    let cycleDays: number;
    let creditedDays = 0;
    try {
        cycleEnd = yearInYear
            ? credited.cycleEnd
            : cycleEndOf(input.cycleStart, billCycle, input.anchorDay);
        cycleDays = daysBetween(input.cycleStart, cycleEnd);
        if (credited) {
            creditedDays = daysBetween(credited.cycleStart, credited.cycleEnd);
        }
    } catch (error) {
        throw new PeriodBillError(
            "BAD_DATES",
            error instanceof Error ? error.message : undefined,
        );
    }
    if (cycleDays <= 0) throw new PeriodBillError("BAD_DATES");
    if (
        credited &&
        (creditedDays <= 0 ||
            input.cycleStart < credited.cycleStart ||
            input.cycleStart >= credited.cycleEnd)
    ) {
        throw new PeriodBillError(
            "BAD_DATES",
            "the credited cycle doesn't contain the cycle start",
        );
    }

    const prorate = (paise: number) =>
        yearInYear ? divHalfUp(paise * cycleDays, creditedDays) : paise;
    const span = spanWords(input.cycleStart, cycleEnd);
    const noDeal = input.priceOverridePaise !== null;
    const offerLive =
        input.offer !== null && input.cycleStart < input.offer.endsOn;
    const inputs: SarohBillLineInput[] = [];
    const applied = { offer: false, addonOffer: false, coupon: false };

    if (!addonStream) {
        const monthly = input.priceOverridePaise ?? plan.pricePaise;
        const full =
            input.cycle === "year" ? monthly * catalog.yearly.paid : monthly;
        const unitPaise = prorate(full);
        let discountPaise = 0;
        if (!noDeal) {
            // Rule 2: a typed coupon and the launch offer never stack; the larger wins, a tie the offer.
            const offerPrice = offerLive
                ? offerPlanPaise(catalog, plan.id, input.cycle)
                : null;
            const offerOff =
                offerPrice === null
                    ? null
                    : prorate(Math.max(0, full - offerPrice));
            const coupon = input.coupon;
            const couponOff =
                coupon &&
                input.cycleStart < coupon.endsOn &&
                coupon.planIds.includes(plan.id)
                    ? prorate(
                          couponOffPaise(
                              {
                                  ...coupon,
                                  months: Math.min(
                                      coupon.months,
                                      couponMonthsLeft(
                                          input.cycleStart,
                                          coupon.endsOn,
                                          input.anchorDay,
                                      ),
                                  ),
                              },
                              full,
                              monthly,
                              input.cycle,
                          ),
                      )
                    : null;
            if (
                offerOff !== null &&
                (couponOff === null || offerOff >= couponOff)
            ) {
                discountPaise = offerOff;
                applied.offer = offerOff > 0;
            } else if (couponOff !== null) {
                discountPaise = couponOff;
                applied.coupon = couponOff > 0;
            }
        }
        inputs.push({
            kind: "CHARGE",
            ref: "plan",
            description:
                input.cycle === "year"
                    ? `${input.names.plan} yearly, ${spanWords(input.cycleStart, cycleEnd, true)}`
                    : `${input.names.plan}, ${span}`,
            sac: input.sac,
            quantity: 1,
            unitPaise,
            discountPaise,
        });
    }

    const percent =
        offerLive && !noDeal ? (catalog.offer?.addonPercentOff ?? 0) : 0;
    const byId = new Map(held.map((a) => [a.addonId, a.quantity]));
    for (const a of held) {
        const addon = catalog.addons.find((x) => x.id === a.addonId);
        if (!addon) throw new PeriodBillError("UNKNOWN_ADDON", a.addonId);
        if (!addonOfferedOn(addon, plan.id)) {
            throw new PeriodBillError("ADDON_NOT_ON_PLAN", a.addonId);
        }
        if (
            !Number.isInteger(a.quantity) ||
            a.quantity > addonMaxQuantity(addon)
        ) {
            throw new PeriodBillError("ADDON_QUANTITY", a.addonId);
        }
    }
    // In catalogue order.
    for (const addon of catalog.addons) {
        const quantity = byId.get(addon.id);
        if (!quantity) continue;
        const discountPaise = divHalfUp(
            quantity * addon.pricePaise * percent,
            100,
        );
        if (discountPaise > 0) applied.addonOffer = true;
        inputs.push({
            kind: "CHARGE",
            ref: addon.id,
            description: `${input.names.addons[addon.id] ?? addon.name} × ${quantity}, ${span}`,
            sac: input.sac,
            quantity,
            unitPaise: addon.pricePaise,
            discountPaise,
        });
    }
    return {
        period: {
            cycleStart: input.cycleStart,
            cycleEnd,
            anchorDay: input.anchorDay,
            cycleDays,
        },
        inputs,
        applied,
    };
}

/** A RENEWAL with the same holdings, offer, coupon and override at `start`: its total. */
function renewalTotal(input: PeriodBillInput, start: IstDay): number {
    const { inputs } = charges({
        ...input,
        kind: "RENEWAL",
        cycleStart: start,
        credited: null,
        adjustments: [],
    });
    return taxSarohBill(inputs, input.supply.taxType).totals.totalPaise;
}

/** The bill for one period of one stream. Throws `PeriodBillError`. */
export function periodBill(input: PeriodBillInput): PeriodBill {
    const { catalog, credited, supply } = input;
    // An edition whose plans carry no tax bills as an export, and only it.
    const untaxed = editionProfile(input.edition).sarohPlanMoney.tax === "none";
    if (untaxed !== (supply.taxType === "EXPORT")) {
        throw new PeriodBillError("SUPPLY_EDITION_MISMATCH");
    }
    const currency = catalog.currency;
    if (input.adjustments.some((a) => a.currency !== currency)) {
        throw new PeriodBillError("CURRENCY_MISMATCH");
    }
    // Rule 1c: the year-end merge is the one RENEWAL that may credit (an ADDONS bill).
    const merge =
        input.kind === "RENEWAL" &&
        input.stream === "PLAN" &&
        input.cycle === "month";
    if (input.kind === "CHANGE" && !credited) {
        throw new PeriodBillError("CREDIT_REQUIRED");
    }
    if (
        credited &&
        !(
            (input.kind === "CHANGE" && credited.stream === input.stream) ||
            (merge && credited.stream === "ADDONS")
        )
    ) {
        throw new PeriodBillError("CREDIT_NOT_ALLOWED");
    }
    if (
        credited &&
        (
            ["taxType", "placeOfSupply", "billToState", "billToGstin"] as const
        ).some((k) => credited.supply[k] !== supply[k])
    ) {
        throw new PeriodBillError("CREDIT_SUPPLY_MISMATCH");
    }

    const { period, inputs, applied } = charges(input);
    const basisLines = taxSarohBill(inputs, supply.taxType).lines.map((l) => ({
        ref: l.ref,
        taxablePaise: l.taxablePaise,
    }));
    const creditBasis: CreditBasis = {
        lines: basisLines,
        totalPaise: basisLines.reduce((s, l) => s + l.taxablePaise, 0),
    };

    // Rule 4: admin charges.
    for (const a of input.adjustments) {
        if (a.direction !== "CHARGE") continue;
        inputs.push({
            kind: "ADJUSTMENT_CHARGE",
            ref: a.id,
            description: "Charge from Saroh",
            sac: input.sac,
            quantity: 1,
            unitPaise: a.amountPaise,
        });
    }
    const chargeTaxable = taxSarohBill(inputs, supply.taxType).totals
        .taxablePaise;

    // Rule 5: credit for the credited cycle's unused days, capped at what is charged.
    let left = chargeTaxable;
    let credit: PeriodBill["applied"]["credit"] = null;
    if (credited) {
        const unusedDays = daysBetween(input.cycleStart, credited.cycleEnd);
        const cycleDays = daysBetween(credited.cycleStart, credited.cycleEnd);
        const creditPaise = Math.min(
            left,
            divHalfUp(credited.creditBasis.totalPaise * unusedDays, cycleDays),
        );
        credit = { unusedDays, cycleDays, creditPaise };
        if (creditPaise > 0) {
            left -= creditPaise;
            inputs.push({
                kind: "CREDIT",
                ref: "credit",
                description: `Credit for unused days, ${spanWords(input.cycleStart, credited.cycleEnd)} (invoice ${credited.invoiceNumber})`,
                sac: input.sac,
                quantity: 1,
                unitPaise: creditPaise,
                creditedInvoiceId: credited.invoiceId,
            });
        }
    }

    // Rule 6: admin credits, oldest first, whole or deferred to the next bill.
    const adjustmentIds: string[] = [];
    const deferredAdjustmentIds: string[] = [];
    for (const a of input.adjustments) {
        if (a.direction === "CHARGE") {
            adjustmentIds.push(a.id);
            continue;
        }
        if (a.amountPaise > 0 && a.amountPaise <= left) {
            left -= a.amountPaise;
            adjustmentIds.push(a.id);
            inputs.push({
                kind: "ADJUSTMENT_CREDIT",
                ref: a.id,
                description: "Credit from Saroh",
                sac: input.sac,
                quantity: 1,
                unitPaise: a.amountPaise,
            });
        } else {
            deferredAdjustmentIds.push(a.id);
        }
    }

    // Rule 7.
    const { lines, totals } = taxSarohBill(inputs, supply.taxType);

    // Rule 8: what the next bills come to, and the autopay step that covers them.
    const yearlyPlanBill = input.stream === "PLAN" && input.cycle === "year";
    const renewalTotalPaise = yearlyPlanBill
        ? null
        : renewalTotal(input, period.cycleEnd);
    let postOfferTotalPaise: number | null = null;
    if (
        !yearlyPlanBill &&
        input.offer &&
        input.cycleStart < input.offer.endsOn
    ) {
        let start = period.cycleEnd;
        while (start < input.offer.endsOn) {
            start = cycleEndOf(start, "month", input.anchorDay);
        }
        postOfferTotalPaise = renewalTotal(input, start);
    }
    const autopay = ((): PeriodBill["autopay"] => {
        if (currency !== "INR") {
            return { eligible: false, limitStepPaise: null, reason: "NOT_INR" };
        }
        if (yearlyPlanBill) {
            return { eligible: false, limitStepPaise: null, reason: "YEARLY" };
        }
        const steps = autopayStepsOf(catalog);
        if (steps.length === 0) {
            return {
                eligible: false,
                limitStepPaise: null,
                reason: "NO_STEPS",
            };
        }
        const amounts = [renewalTotalPaise, postOfferTotalPaise].filter(
            (n): n is number => n !== null,
        );
        if (input.kind === "RENEWAL" || input.kind === "REBILL") {
            amounts.push(totals.totalPaise);
        }
        const step = autopayStepFor(
            amounts,
            planStepPaise(catalog, input.planId),
            steps,
        );
        return step === null
            ? {
                  eligible: false,
                  limitStepPaise: null,
                  reason: "ABOVE_TOP_STEP",
              }
            : { eligible: true, limitStepPaise: step, reason: null };
    })();

    // Rule 9.
    const sum = (pick: (l: (typeof lines)[number]) => number) =>
        lines.reduce((s, l) => s + pick(l), 0);
    if (
        totals.totalPaise < 0 ||
        totals.creditPaise > chargeTaxable ||
        sum((l) => l.amountPaise) !== totals.totalPaise ||
        sum((l) => l.taxablePaise) !== totals.taxablePaise ||
        totals.taxablePaise !==
            totals.subtotalPaise - totals.discountPaise - totals.creditPaise
    ) {
        throw new PeriodBillError("INVARIANT");
    }

    return {
        v: PERIOD_BILL_VERSION,
        kind: input.kind,
        stream: input.stream,
        edition: input.edition,
        currency,
        catalogueVersion: input.catalogueVersion,
        planId: input.planId,
        cycle: input.stream === "ADDONS" ? "month" : input.cycle,
        period,
        lines,
        totals,
        creditBasis,
        supply,
        applied: {
            ...applied,
            credit,
            adjustmentIds,
            deferredAdjustmentIds,
        },
        next: { renewalTotalPaise, postOfferTotalPaise },
        autopay,
    };
}
