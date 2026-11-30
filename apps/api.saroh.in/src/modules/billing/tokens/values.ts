/**
 * The values Saroh billing on tokens stores (billing map U5). Each list is
 * the CHECK of the same column in migration
 * `20270301110000_saroh_billing_tokens`; `values.spec.ts` holds them equal.
 */

export const MANDATE_METHODS = ["UPI", "CARD"] as const;
export const MANDATE_STATUSES = [
    "PENDING",
    "ACTIVE",
    "PAUSED",
    "CANCELLED",
    "FAILED",
] as const;
export const MANDATE_CANCEL_REASONS = [
    "REPLACED",
    "CUSTOMER",
    "STAFF",
    "PLAN_ENDED",
    "PROVIDER",
    "PROFILE_SWITCHED",
    "ABOVE_TOP_STEP",
    "BUSINESS_CLOSED",
] as const;

export const BILL_STREAMS = ["PLAN", "ADDONS"] as const;
export const BILL_KINDS = ["FIRST", "CHANGE", "RENEWAL", "REBILL"] as const;
export const BILL_STATUSES = [
    "OPEN",
    "PAID",
    "VOID",
    "EXPIRED",
    "LAPSED",
] as const;
export const BILL_COLLECT_BY = [
    "AUTOPAY",
    "SETUP",
    "ONE_TIME",
    "PAY_LINK",
] as const;
export const PAY_LINK_REASONS = [
    "FAILED",
    "NOTICE_FAILED",
    "AUTOPAY_OFF",
    "ABOVE_TOKEN",
    "ABOVE_TOP_STEP",
    "GLOBAL",
    "YEARLY",
    "KILL_SWITCH",
    "DISPUTE_LOST",
] as const;
export const BILL_VOID_REASONS = [
    "CHANGE_OPENED",
    "REFROZEN",
    "PLAN_ENDED",
] as const;
export const BILL_CYCLES = ["month", "year"] as const;
export const BILL_TAX_TYPES = ["INTRA", "INTER", "EXPORT"] as const;

export const CHARGE_KINDS = [
    "SETUP",
    "RENEWAL_DEBIT",
    "ONE_TIME",
    "PAY_LINK",
] as const;
export const CHARGE_STATUSES = [
    "CREATED",
    "ORDERED",
    "DEBITING",
    "CAPTURED",
    "FAILED",
    "UNKNOWN",
    "ABANDONED",
] as const;
export const NOTIFICATION_STATUSES = [
    "PENDING",
    "DELIVERED",
    "FAILED",
    "NOT_NEEDED",
] as const;

export const ADJUSTMENT_DIRECTIONS = ["CREDIT", "CHARGE"] as const;

/** `Subscription.collection`; null means the business never paid. */
export const COLLECTIONS = ["SUBSCRIPTIONS", "TOKENS"] as const;

export type MandateStatus = (typeof MANDATE_STATUSES)[number];
export type BillStream = (typeof BILL_STREAMS)[number];
export type BillKind = (typeof BILL_KINDS)[number];
export type BillStatus = (typeof BILL_STATUSES)[number];
export type BillCollectBy = (typeof BILL_COLLECT_BY)[number];
export type PayLinkReason = (typeof PAY_LINK_REASONS)[number];
export type ChargeKind = (typeof CHARGE_KINDS)[number];
export type ChargeStatus = (typeof CHARGE_STATUSES)[number];
export type Collection = (typeof COLLECTIONS)[number];

/**
 * A charge's idempotency key and the provider's `receipt`: one per bill and
 * attempt. Never the merchant invoices' `inv_` prefix.
 */
export function billChargeKey(billId: string, attempt: number): string {
    if (!billId || !Number.isInteger(attempt) || attempt < 1) {
        throw new Error("billChargeKey needs a bill id and an attempt >= 1");
    }
    return `sb_${billId}_${attempt}`;
}
