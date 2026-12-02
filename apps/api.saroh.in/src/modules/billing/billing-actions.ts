import type { Prisma } from "@saroh/database";

type Tx = Pick<Prisma.TransactionClient, "billingAction">;

/**
 * Every code a billing action is raised with (DEC-166), in one list, so a
 * new one can't be raised without being named here first: the raise
 * functions take only these. Admin › Billing › Needs action says each in
 * words (`apps/admin.saroh.in/lib/billing-action-words.ts`, whose test
 * reads this list and fails on a code it has no words for).
 */
export const BILLING_ACTION_CODES = [
    "billing_double_charge_refund_owed",
    "billing_double_charge_refund_given_up",
    "billing_provider_cancel_stuck",
    "billing_provider_cancel_given_up",
    "billing_webhook_unmatched",
    "billing_reconcile_payment_unmatched",
    "saroh_invoice_amount_mismatch",
    "billing_credit_note_may_be_needed",
    "billing_refund_failed",
    "billing_dispute_open",
    "billing_customer_refused",
    "billing_payment_notes_given_up",
    "billing_profile_owner_left",
    "billing_profile_gone",
    // Saroh's export invoices (stage 9, KTD5, KTD6): a payment in another
    // currency than its plan's, a Global plan paid with a card issued in
    // India, and an export invoice the API's settings can't issue yet.
    "billing_payment_currency_mismatch",
    "billing_export_domestic_card",
    "saroh_export_invoice_unset",
    // Commission (DEC-169, admin console U21): a payment's line the job
    // couldn't write after its tries, and a refund after the line was paid.
    "commission_line_failed",
    "commission_refund_after_payout",
    // A merchant's payment webhook that failed after all its tries.
    "merchant_webhook_failed",
    // A coupon's Razorpay Offer refused at checkout (the automatic coupon
    // fell back to the full price), or charging another amount than Saroh
    // invoiced (review 18 Nov 2026, F1 and F7). Not one business's: one row
    // per coupon and Offer.
    "billing_coupon_offer_refused",
    "billing_coupon_offer_mismatch",
    // Saroh's own bills (billing map U4): a capture whose amount or currency
    // isn't the frozen bill's (the bill stays open, no invoice), and a bill
    // invoiced, or a credit dropped, after the payer's GSTIN or state moved.
    "saroh_bill_amount_mismatch",
    "saroh_bill_supply_changed",
    // Saroh's renewals (billing map U8): a debit Razorpay never answered,
    // and a year-end merged bill collected without its packs' credit.
    "saroh_charge_outcome_unknown",
    "saroh_merge_credit_missed",
    // Review fixes (30 Nov): a renewal step's job lost and queued again, and
    // a paid bill whose follow-up (the autopay rules) failed after capture.
    "saroh_charge_step_requeued",
    "saroh_after_capture_failed",
    // Saroh's webhooks and tokens (billing map U9): notes naming another
    // bill, an old token Razorpay won't cancel, a dispute lost in part.
    "saroh_bill_order_mismatch",
    "saroh_token_cancel_stuck",
    "saroh_token_cancel_given_up",
    "saroh_dispute_lost_partial",
    // Saroh's daily money check (billing map U14): money taken with no
    // invoice, an invoice with no money, a renewal with no bill, two
    // current tokens, and a gap in an invoice series.
    "saroh_captured_without_invoice",
    "saroh_invoice_without_capture",
    "saroh_renewal_missing",
    "saroh_two_current_tokens",
    "saroh_invoice_series_gap",
] as const;

export type BillingActionCode = (typeof BILLING_ACTION_CODES)[number];

/** Ids an operator follows a billing action by; empty values are left out. */
export type BillingActionRefs = Record<string, string | null | undefined>;

/**
 * Something about Saroh's billing an operator must act on by hand (DEC-166),
 * as a row Admin › Billing › Needs action lists across businesses until it
 * is marked resolved: `BillingAction`. Written on the caller's transaction,
 * so it stands or falls with the change that found it. Every billing ops
 * notice writes one (`billing-ops-notice.ts`); the daily reconcile, an
 * unmatched webhook and a refund on an invoice write their own.
 *
 * `dedupeKey` makes a raise that repeats (the reconcile runs daily, a
 * provider redelivers) one row: a second raise with the same key writes
 * nothing, resolved or not. Without one, every raise is its own row.
 *
 * Never a credential or a card detail: ids and Saroh's own words only.
 * Returns whether a row was written.
 */
export async function raiseBillingActionInTx(
    tx: Tx,
    input: {
        organizationId: string | null;
        /** The log code, e.g. `billing_double_charge_refund_given_up`. */
        code: BillingActionCode;
        refs: BillingActionRefs;
        /** What happened and what to do. */
        note: string;
        dedupeKey?: string | null;
    },
): Promise<boolean> {
    const written = await tx.billingAction.createMany({
        data: [
            {
                organizationId: input.organizationId,
                code: input.code,
                refs: cleanRefs(input.refs),
                note: input.note,
                dedupeKey: input.dedupeKey ?? null,
            },
        ],
        skipDuplicates: true,
    });
    return written.count > 0;
}

/** The refs with nothing empty, as stored and shown. */
export function cleanRefs(refs: BillingActionRefs): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(refs)) {
        if (value) out[key] = value;
    }
    return out;
}
