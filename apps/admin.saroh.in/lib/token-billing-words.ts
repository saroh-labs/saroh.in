import { editionProfile, moneyLocaleOf } from "@saroh/edition";
import { moneySign } from "@saroh/ui/lib/money";

/**
 * A business's Billing tab on Saroh's own bills (billing map U10, board 8):
 * what `GET /admin/billing/organizations/:id/tokens` sends and how the
 * console says it. Client-safe: no server imports. Admin may say "token";
 * the business never sees these words. Amounts come in minor units.
 */

export interface AdminTokenToken {
    id: string;
    status: string;
    method: string;
    displayHint: string | null;
    maxAmountPaise: number;
    /** The mandate's own: what its limit is in. */
    currency: string;
    expiresAt: string | null;
    /** Shortened by the API: first 6 + last 4. */
    providerTokenId: string | null;
    cancelRequestedAt: string | null;
    cancelReason: string | null;
}

export interface BillLine {
    kind: string;
    ref: string;
    description: string;
    taxablePaise: number;
}

export interface AdminNextBill {
    billId: string | null;
    frozen: boolean;
    frozenAt: string | null;
    renewsOn: string;
    lines: BillLine[];
    totals: { taxPaise: number; totalPaise: number };
    currency: string;
    /** AUTOPAY | PAY_LINK | …, or AUTOPAY_EXPECTED / PAY_LINK_EXPECTED on a preview. */
    collectBy: string;
    payLinkReason: string | null;
    payBy: string | null;
    dueAt: string | null;
    autopay: { state: string; canCharge: boolean; replacing: boolean };
}

export interface AdminTokenBilling {
    collection: "TOKENS" | "SUBSCRIPTIONS" | null;
    subscriptionId: string | null;
    plan: {
        name: string;
        cycle: "month" | "year";
        anchorDay: number | null;
        renewsAt: string | null;
        status: string;
        pendingPlanName: string | null;
        pendingFrom: string | null;
    } | null;
    addonCycle: {
        anchorDay: number | null;
        renewsAt: string | null;
        paymentDueUntil: string | null;
    } | null;
    offer: {
        offerId: string;
        /** The offer's last day. */
        endsOn: string | null;
        stampedAt: string | null;
    } | null;
    refusedBy: "SAME_OWNER" | "SAME_BILLING_PERSON" | "SAME_GSTIN" | null;
    nextBill: { plan: AdminNextBill | null; addons: AdminNextBill | null };
    autopay: {
        state: { state: string; canCharge: boolean; replacing: boolean } | null;
        current: AdminTokenToken | null;
        pending: AdminTokenToken | null;
        lastEnded: {
            cancelReason: string | null;
            cancelRequestedAt: string | null;
        } | null;
    };
    lastCharge: {
        kind: string;
        status: string;
        providerOrderId: string | null;
        providerPaymentId: string | null;
        notificationStatus: string | null;
        debitAfter: string | null;
        failureReason: string | null;
        createdAt: string;
        inFlight: boolean;
    } | null;
    bills: {
        id: string;
        kind: string;
        stream: string;
        cycleStart: string;
        cycleEnd: string;
        status: string;
        voidReason: string | null;
        collectBy: string;
        totalPaise: number;
        currency: string;
        invoiceId: string | null;
        invoiceNumber: string | null;
    }[];
    adjustments: {
        id: string;
        direction: string;
        amountPaise: number;
        currency: string;
        reason: string;
        createdBy: string | null;
        createdAt: string;
        billId: string | null;
        billCycleStart: string | null;
        invoiceNumber: string | null;
        consumedAt: string | null;
        cancelledAt: string | null;
    }[];
    hints: { suggestYearly: boolean };
    payLinkBillId: string | null;
    canAct: {
        sendPayLink: boolean;
        adjust: boolean;
        cancelAutopay: boolean;
        reasonIfNot: string | null;
    };
}

// ── Words ────────────────────────────────────────────────────────────────

/** Board 8's labels (signed off 29 Nov: "Saroh tokens", not U10's draft). */
export function collectionWords(c: AdminTokenBilling["collection"]): string {
    if (c === "TOKENS") return "Saroh tokens";
    if (c === "SUBSCRIPTIONS") return "Razorpay Subscriptions";
    return "never paid";
}

const BILL_KIND: Record<string, string> = {
    FIRST: "First",
    CHANGE: "Change",
    RENEWAL: "Renewal",
    REBILL: "Billed again",
};

export const billKindWords = (kind: string) => BILL_KIND[kind] ?? kind;

/** A bill's status: VOID reads by why it was voided. */
export function billStatusWords(status: string, voidReason: string | null) {
    switch (status) {
        case "OPEN":
            return "Open";
        case "PAID":
            return "Paid";
        case "VOID":
            return voidReason === "PLAN_ENDED" ? "Cancelled" : "Replaced";
        case "EXPIRED":
            return "Not paid";
        case "LAPSED":
            return "Lapsed";
        default:
            return status;
    }
}

export type Tone = "success" | "info" | "warning" | "error" | "neutral";

export function billStatusTone(status: string): Tone {
    if (status === "PAID") return "success";
    if (status === "OPEN") return "info";
    if (status === "LAPSED") return "error";
    return "neutral";
}

const PAY_LINK_REASON: Record<string, string> = {
    FAILED: "Autopay failed",
    NOTICE_FAILED: "Pre-debit notice failed",
    AUTOPAY_OFF: "Autopay off",
    ABOVE_TOKEN: "Above autopay limit",
    ABOVE_TOP_STEP: "Above the RBI limit",
    GLOBAL: "Global (card)",
    YEARLY: "Yearly plan",
    KILL_SWITCH: "Renewal charges stopped",
    DISPUTE_LOST: "Dispute lost",
};

export const payLinkReasonWords = (reason: string) =>
    PAY_LINK_REASON[reason] ?? reason;

const REFUSAL: Record<NonNullable<AdminTokenBilling["refusedBy"]>, string> = {
    SAME_OWNER: "Refused: same owner",
    SAME_BILLING_PERSON: "Refused: same billing person",
    SAME_GSTIN: "Refused: same GSTIN",
};

export const refusalWords = (
    rule: NonNullable<AdminTokenBilling["refusedBy"]>,
) => REFUSAL[rule];

const MANDATE_STATUS: Partial<Record<string, { label: string; tone: Tone }>> = {
    ACTIVE: { label: "On", tone: "success" },
    PAUSED: { label: "Paused", tone: "warning" },
    PENDING: { label: "Setting up", tone: "info" },
    CANCELLED: { label: "Off", tone: "neutral" },
    FAILED: { label: "Off", tone: "neutral" },
};

export const mandateStatusWords = (status: string) =>
    MANDATE_STATUS[status] ?? { label: status, tone: "neutral" };

const CHARGE_STATUS: Partial<Record<string, { label: string; tone: Tone }>> = {
    CREATED: { label: "Collecting", tone: "info" },
    ORDERED: { label: "Collecting", tone: "info" },
    DEBITING: { label: "Collecting", tone: "info" },
    UNKNOWN: { label: "No answer yet", tone: "warning" },
    CAPTURED: { label: "Paid", tone: "success" },
    FAILED: { label: "Failed", tone: "error" },
    ABANDONED: { label: "Dropped", tone: "neutral" },
};

export const chargeStatusWords = (status: string) =>
    CHARGE_STATUS[status] ?? { label: status, tone: "neutral" };

const NOTICE: Record<string, string> = {
    DELIVERED: "notice sent",
    PENDING: "notice pending",
    FAILED: "notice failed",
    NOT_NEEDED: "no notice needed",
};

export const noticeWords = (status: string | null) =>
    status ? (NOTICE[status] ?? status) : null;

/** Who ended the last token, for "turned off … on ‹date›". */
export function endedByWords(reason: string | null): string {
    switch (reason) {
        case "CUSTOMER":
            return "turned off by the business";
        case "STAFF":
            return "cancelled by Saroh";
        case "PROVIDER":
            return "cancelled at the bank or UPI app";
        case "ABOVE_TOP_STEP":
            return "ended: bills above the RBI limit";
        default:
            return "ended";
    }
}

export type AdjustmentState = "Waiting" | "On bill" | "Used" | "Withdrawn";

export function adjustmentState(a: {
    billId: string | null;
    consumedAt: string | null;
    cancelledAt: string | null;
}): AdjustmentState {
    if (a.cancelledAt) return "Withdrawn";
    if (a.consumedAt) return "Used";
    return a.billId ? "On bill" : "Waiting";
}

/** "1,604.80" with the currency's sign (bills), in the currency's grouping. */
export function billMoney(minor: number, currency: string): string {
    const sign = minor < 0 ? "-" : "";
    const abs = Math.abs(Math.trunc(minor));
    const whole = new Intl.NumberFormat(moneyLocaleOf(currency)).format(
        Math.floor(abs / 100),
    );
    const symbol = moneySign(currency);
    return `${sign}${symbol}${whole}.${String(abs % 100).padStart(2, "0")}`;
}

/** The same in running text: no paise when whole. */
export function textMoney(minor: number, currency: string): string {
    const full = billMoney(minor, currency);
    return full.endsWith(".00") ? full.slice(0, -3) : full;
}

// Saroh's bills are cut on India's days on both editions (`bill-dates.ts`).
const BILL_ZONE = editionProfile("INDIA").defaultZone;
// Day first, as every console date is ("16 Jul 2030").
const DATE_LOCALE = "en-GB";
const DAY = new Intl.DateTimeFormat(DATE_LOCALE, {
    day: "numeric",
    month: "short",
    timeZone: BILL_ZONE,
});
const DAY_YEAR = new Intl.DateTimeFormat(DATE_LOCALE, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: BILL_ZONE,
});
const TIME = new Intl.DateTimeFormat(DATE_LOCALE, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: BILL_ZONE,
});

const yearOf = (d: Date) =>
    Number(
        new Intl.DateTimeFormat(DATE_LOCALE, {
            year: "numeric",
            timeZone: BILL_ZONE,
        }).format(d),
    );

/** "16 Jul", with the year only when it isn't this year (U2 house rule). */
export function shortDay(
    value: string | null | undefined,
    now: Date = new Date(),
): string {
    if (!value) return "—";
    // An IST day ("2030-07-16") is that day; an instant is read in India.
    const d = /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? new Date(`${value}T00:00:00+05:30`)
        : new Date(value);
    return (yearOf(d) === yearOf(now) ? DAY : DAY_YEAR).format(d);
}

/** "9 Jul, 06:00" in India. */
export function shortDayTime(
    value: string | null | undefined,
    now: Date = new Date(),
): string {
    if (!value) return "—";
    return `${shortDay(value, now)}, ${TIME.format(new Date(value))}`;
}

/** The IST day `n` days from an IST day. */
export function addDays(day: string, n: number): string {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}

/** "16 Jun to 15 Jul": the stored end is exclusive, the words print the last day. */
export function cycleWords(start: string, endExclusive: string, now?: Date) {
    return `${shortDay(start, now)} to ${shortDay(addDays(endExclusive, -1), now)}`;
}

/** The muted line under a next bill (board 8). */
export function nextBillFoot(
    bill: AdminNextBill,
    cycle: "month" | "year",
    now?: Date,
): string {
    const renews = shortDay(bill.renewsOn, now);
    const byLink =
        bill.collectBy === "PAY_LINK" || bill.collectBy === "PAY_LINK_EXPECTED";
    const how = byLink
        ? [
              "pay link",
              bill.payLinkReason
                  ? `reason: ${payLinkReasonWords(bill.payLinkReason)}`
                  : null,
              `pay by ${bill.payBy ? shortDay(bill.payBy, now) : renews}`,
          ]
        : bill.frozen
          ? ["collect by autopay", `charged on ${renews}`]
          : [`collect by autopay on ${renews}`];
    if (bill.frozen) {
        return [`frozen at ${shortDayTime(bill.frozenAt, now)}`, ...how]
            .filter(Boolean)
            .join(" · ");
    }
    // The sweep freezes a monthly renewal 7 days ahead, a yearly one 30.
    const freezes = shortDay(
        addDays(bill.renewsOn, cycle === "year" ? -30 : -7),
        now,
    );
    return ["not frozen yet: a preview", `freezes ${freezes}`, ...how]
        .filter(Boolean)
        .join(" · ");
}

export const ADD_ADJUSTMENT_HELP =
    "The business sees 'Credit from Saroh' or 'Charge from Saroh' on its next bill.";
export const SUGGEST_YEARLY =
    "Bills are above the RBI limit; a yearly plan pays once. Tell the business if it helps.";
export const CANCEL_AUTOPAY_EFFECT =
    "Autopay stops now. The plan continues, and the next renewal is a bill to pay by link. The business is emailed.";
