import { editionProfile } from "@saroh/edition";
import { GST_PERCENT, gstPaise } from "@saroh/pricing-catalog";

import type { TaxType } from "../invoices/gst";
import { placeOfSupply, taxTypeFor } from "../invoices/gst";
import { stateCode } from "../invoices/gst-states";
import { financialYear } from "../invoices/numbering";

/**
 * The pure rules of Saroh's own invoices (pricing catalogue U17): what each
 * line's GST is, how the tax splits, where the supply is, and how a number
 * reads. The service writes what these say; the specs pin them.
 *
 * Saroh's prices are before GST (KTD-18): each line's GST is worked out on
 * the line's amount after its discount, rounded half-up to the paisa once
 * (`gstPaise`, the same rule the provider plan's amount was made with), and
 * added to it. Within Saroh's state it splits CGST + SGST, the odd paisa to
 * CGST as the business's own invoices do (`invoices/gst.ts`); across
 * states it is IGST.
 */

/**
 * What was charged: the checkout kinds, a renewal, a messaging top-up, a
 * month's add-on bought on its own order (stage 9), a plan change and an
 * add-on's own cycle (U17, written from U4).
 */
export const SAROH_INVOICE_SOURCES = [
    "NEW",
    "UPGRADE",
    "SCHEDULED",
    "RENEWAL",
    "TOPUP",
    "ADDON",
    "CHANGE",
    "ADDON_CYCLE",
] as const;
export type SarohInvoiceSource = (typeof SAROH_INVOICE_SOURCES)[number];

/** Saroh's GST rate on its plans, in basis points. */
export const SAROH_GST_RATE_BPS = GST_PERCENT * 100;

/**
 * The zone Saroh's own financial year and paper dates are kept in: Saroh's
 * India billing, not a business's zone, so India's on purpose.
 */
export const SAROH_TIMEZONE = editionProfile("INDIA").defaultZone;

export interface SarohLineInput {
    description: string;
    sac: string | null;
    quantity?: number;
    /** Before GST, per unit, in paise. */
    unitPaise: number;
    /** Off this line, before GST (a coupon, U16), in paise. */
    discountPaise?: number;
}

export interface SarohLine {
    description: string;
    sac: string | null;
    quantity: number;
    unitPaise: number;
    discountPaise: number;
    taxablePaise: number;
    gstRateBps: number;
    cgstPaise: number;
    sgstPaise: number;
    igstPaise: number;
    taxPaise: number;
    amountPaise: number;
}

export interface SarohTotals {
    subtotalPaise: number;
    discountPaise: number;
    taxablePaise: number;
    cgstPaise: number;
    sgstPaise: number;
    igstPaise: number;
    taxPaise: number;
    totalPaise: number;
}

const whole = (n: number | undefined): number =>
    typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0;

/**
 * How Saroh's invoice is taxed: GST within India (CGST + SGST, or IGST), or
 * an export of services to a business abroad, with none (stage 9, KTD6).
 */
export type SarohTaxType = TaxType | "EXPORT";

/** One line's GST: on its amount after discount, rounded once, then split. */
export function taxSarohLine(
    input: SarohLineInput,
    taxType: SarohTaxType,
): SarohLine {
    const quantity = Math.max(1, whole(input.quantity) || 1);
    const unitPaise = whole(input.unitPaise);
    const gross = quantity * unitPaise;
    const discountPaise = Math.min(gross, whole(input.discountPaise));
    const taxablePaise = gross - discountPaise;
    // An export carries no tax (stage 9, KTD6: under Saroh's LUT).
    const taxPaise = taxType === "EXPORT" ? 0 : gstPaise(taxablePaise);
    const sgst = taxType === "INTRA" ? Math.floor(taxPaise / 2) : 0;
    return {
        description: input.description,
        sac: input.sac,
        quantity,
        unitPaise,
        discountPaise,
        taxablePaise,
        gstRateBps: taxType === "EXPORT" ? 0 : SAROH_GST_RATE_BPS,
        cgstPaise: taxType === "INTRA" ? taxPaise - sgst : 0,
        sgstPaise: sgst,
        igstPaise: taxType === "INTER" ? taxPaise : 0,
        taxPaise,
        amountPaise: taxablePaise + taxPaise,
    };
}

/** Every line taxed, and the invoice's sums from them (never re-rounded). */
export function taxSarohLines(
    inputs: readonly SarohLineInput[],
    taxType: SarohTaxType,
): { lines: SarohLine[]; totals: SarohTotals } {
    const lines = inputs.map((l) => taxSarohLine(l, taxType));
    const sum = (pick: (l: SarohLine) => number) =>
        lines.reduce((s, l) => s + pick(l), 0);
    return {
        lines,
        totals: {
            subtotalPaise: sum((l) => l.quantity * l.unitPaise),
            discountPaise: sum((l) => l.discountPaise),
            taxablePaise: sum((l) => l.taxablePaise),
            cgstPaise: sum((l) => l.cgstPaise),
            sgstPaise: sum((l) => l.sgstPaise),
            igstPaise: sum((l) => l.igstPaise),
            taxPaise: sum((l) => l.taxPaise),
            totalPaise: sum((l) => l.amountPaise),
        },
    };
}

/**
 * A line's kind (U17). CHARGE and ADJUSTMENT_CHARGE are charges; CREDIT
 * (unused days of an earlier invoice) and ADJUSTMENT_CREDIT (an admin's)
 * take money off, and are stored negative.
 */
export const SAROH_LINE_KINDS = [
    "CHARGE",
    "CREDIT",
    "ADJUSTMENT_CREDIT",
    "ADJUSTMENT_CHARGE",
] as const;
export type SarohLineKind = (typeof SAROH_LINE_KINDS)[number];

const CREDIT_KINDS: ReadonlySet<SarohLineKind> = new Set([
    "CREDIT",
    "ADJUSTMENT_CREDIT",
]);

/** Whether a line of `kind` takes money off the bill. */
export const isCreditKind = (kind: string): boolean =>
    CREDIT_KINDS.has(kind as SarohLineKind);

export interface SarohBillLineInput {
    kind: SarohLineKind;
    /** "plan", an add-on id, "credit" or an adjustment id; carried through. */
    ref: string;
    description: string;
    sac: string | null;
    /** Charge kinds only; a credit is 1. */
    quantity?: number;
    /** Before GST, in paise: a magnitude, so a credit's is given positive. */
    unitPaise: number;
    /** Charge kinds only. */
    discountPaise?: number;
    /** CREDIT only: the invoice it credits. */
    creditedInvoiceId?: string | null;
}

/** A credit-kind line comes out negative in every amount. */
export interface SarohBillLine extends SarohLine {
    kind: SarohLineKind;
    ref: string;
    creditedInvoiceId: string | null;
}

export interface SarohBillTotals extends SarohTotals {
    /** The credit lines' taxable value, as a positive number. */
    creditPaise: number;
}

function paise(n: number | undefined, what: string): number {
    if (!(typeof n === "number" && Number.isSafeInteger(n) && n >= 0)) {
        throw new RangeError(
            `${what} must be a whole number of paise, 0 or more`,
        );
    }
    return n;
}

/** A credit's tax of `taxPaise` (≥ 0), split on its magnitude, negated. */
function creditLine(
    input: SarohBillLineInput,
    magnitude: number,
    taxPaise: number,
    taxType: SarohTaxType,
): SarohBillLine {
    const sgst = taxType === "INTRA" ? Math.floor(taxPaise / 2) : 0;
    const neg = (n: number) => (n === 0 ? 0 : -n);
    return {
        kind: input.kind,
        ref: input.ref,
        creditedInvoiceId: input.creditedInvoiceId ?? null,
        description: input.description,
        sac: input.sac,
        quantity: 1,
        unitPaise: -magnitude,
        discountPaise: 0,
        taxablePaise: -magnitude,
        gstRateBps: taxType === "EXPORT" ? 0 : SAROH_GST_RATE_BPS,
        cgstPaise: neg(taxType === "INTRA" ? taxPaise - sgst : 0),
        sgstPaise: neg(sgst),
        igstPaise: neg(taxType === "INTER" ? taxPaise : 0),
        taxPaise: neg(taxPaise),
        amountPaise: neg(magnitude + taxPaise),
    };
}

/**
 * The bill the token path writes (U17): charge lines taxed as
 * `taxSarohLine` taxes them, and GST on the net when there are credits
 * (R4): the bill's tax is `gstPaise(charges − credits)`, and the credits
 * carry the difference from the charges' tax, in order, the last taking
 * what is left. Never above the charges' tax. Pure; throws on a bad input
 * rather than reading it as 0.
 */
export function taxSarohBill(
    inputs: readonly SarohBillLineInput[],
    taxType: SarohTaxType,
): { lines: SarohBillLine[]; totals: SarohBillTotals } {
    // In display order; the credits' slots are filled once the charges' tax is known.
    const out: SarohBillLine[] = [];
    const credits: {
        i: number;
        input: SarohBillLineInput;
        magnitude: number;
    }[] = [];
    inputs.forEach((input, i) => {
        const unitPaise = paise(input.unitPaise, "A line's amount");
        const discountPaise = paise(
            input.discountPaise ?? 0,
            "A line's discount",
        );
        if (input.creditedInvoiceId != null && input.kind !== "CREDIT") {
            throw new RangeError("Only a CREDIT line credits an invoice");
        }
        if (isCreditKind(input.kind)) {
            if ((input.quantity ?? 1) !== 1 || discountPaise !== 0) {
                throw new RangeError(
                    "A credit is one line of quantity 1, with no discount",
                );
            }
            if (unitPaise === 0) throw new RangeError("A credit is above 0");
            credits.push({ i, input, magnitude: unitPaise });
            return;
        }
        const quantity = paise(input.quantity ?? 1, "A line's quantity");
        if (quantity < 1)
            throw new RangeError("A line's quantity is 1 or more");
        if (discountPaise > quantity * unitPaise) {
            throw new RangeError("A line's discount is above its amount");
        }
        out[i] = {
            ...taxSarohLine(
                { ...input, quantity, unitPaise, discountPaise },
                taxType,
            ),
            kind: input.kind,
            ref: input.ref,
            creditedInvoiceId: null,
        };
    });

    const chargeLines = out.filter(Boolean); // holes skipped: charges only
    const chargeTaxable = chargeLines.reduce((s, l) => s + l.taxablePaise, 0);
    const chargeTax = chargeLines.reduce((s, l) => s + l.taxPaise, 0);
    const credit = credits.reduce((s, c) => s + c.magnitude, 0);
    if (credit > chargeTaxable) {
        throw new RangeError("The credits are above what is charged");
    }
    if (credits.length > 0) {
        const tax = taxType === "EXPORT" ? 0 : gstPaise(chargeTaxable - credit);
        // A residual above 0 is a paisa of rounding: the bill never pays more tax than its charges.
        let left = Math.max(0, chargeTax - tax);
        credits.forEach((c, n) => {
            const take =
                n === credits.length - 1
                    ? left
                    : Math.min(gstPaise(c.magnitude), left);
            left -= take;
            out[c.i] = creditLine(c.input, c.magnitude, take, taxType);
        });
    }

    const lines = out;
    const sum = (pick: (l: SarohBillLine) => number) =>
        lines.reduce((s, l) => s + pick(l), 0);
    const charged = lines.filter((l) => !isCreditKind(l.kind));
    return {
        lines,
        totals: {
            subtotalPaise: charged.reduce(
                (s, l) => s + l.quantity * l.unitPaise,
                0,
            ),
            discountPaise: charged.reduce((s, l) => s + l.discountPaise, 0),
            creditPaise: credit,
            taxablePaise: sum((l) => l.taxablePaise),
            cgstPaise: sum((l) => l.cgstPaise),
            sgstPaise: sum((l) => l.sgstPaise),
            igstPaise: sum((l) => l.igstPaise),
            taxPaise: sum((l) => l.taxPaise),
            totalPaise: sum((l) => l.amountPaise),
        },
    };
}

/**
 * Where the supply is, and so which GST: the state given at checkout, else
 * the state of the GSTIN given there or on the business's profile, else the
 * profile's state, else Saroh's own (a business that has told Saroh
 * nothing is taken to be local). Same state as Saroh → CGST + SGST.
 */
export function sarohSupply(input: {
    billToState: string | null;
    billToGstin: string | null;
    profileState: string | null;
    sellerState: string | null;
}): { placeOfSupply: string | null; taxType: TaxType } {
    const pos = placeOfSupply({
        billToState:
            stateCode(input.billToState) ??
            stateCode(input.billToGstin?.slice(0, 2)),
        deliveryState: input.profileState,
        businessState: input.sellerState,
    });
    return { placeOfSupply: pos, taxType: taxTypeFor(pos, input.sellerState) };
}

/**
 * The series a number at `at` counts in: prefix and India's financial year
 * (April–March, `Asia/Kolkata`), so the count runs the whole year and never
 * starts again inside it (DEC-162). "SA/26-27" is April 2026 to March 2027.
 */
export function sarohSeries(prefix: string, at: Date): string {
    return `${prefix}/${financialYear(at, SAROH_TIMEZONE)}`;
}

/** The longest invoice number GST allows (CGST Rule 46(b)). */
export const MAX_INVOICE_NUMBER_LENGTH = 16;

/**
 * SA/26-27 and 1 → "SA/26-27/0001". The counter has at least four digits
 * and grows past them; with a prefix of up to three characters a year has
 * room for 999,999 numbers (9,999,999 with two) before one would pass the
 * limit, and none is ever written that does.
 */
export function sarohInvoiceNumber(series: string, n: number): string {
    const number = `${series}/${String(n).padStart(4, "0")}`;
    if (number.length > MAX_INVOICE_NUMBER_LENGTH) {
        throw new Error(
            `Saroh invoice number ${number} is longer than ${MAX_INVOICE_NUMBER_LENGTH} characters`,
        );
    }
    return number;
}

/** The charge key of a nominal first month (DEC-093), before its checkout. */
export const FIRST_MONTH_KEY = "first-month:";

/** A messaging top-up's invoice key (#1241): `topup:<top-up id>`. */
export const TOPUP_KEY = "topup:";

/** Paise as the paper's rupees string: 12345 → "123.45". */
export function paiseToRupees(paise: number): string {
    const sign = paise < 0 ? "-" : "";
    const abs = Math.abs(Math.trunc(paise));
    return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/**
 * The window of period ends that count as one period: half a cycle either
 * side. Razorpay sends `activated` and `charged` for the same payment; the
 * second names the same period end (or, when the first named none and one
 * was worked out, nearly the same) and must not be invoiced again. A real
 * renewal's end is a whole cycle on, outside it.
 */
export function samePeriodWindow(
    end: Date,
    cycle: string,
): { gte: Date; lte: Date } {
    const half =
        cycle === "year" ? 180 * 24 * 60 * 60 * 1000 : 14 * 24 * 60 * 60 * 1000;
    return {
        gte: new Date(end.getTime() - half),
        lte: new Date(end.getTime() + half),
    };
}
