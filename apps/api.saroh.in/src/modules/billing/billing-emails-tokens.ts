/**
 * The words of Saroh's token-path billing mail (billing map U8): a bill to
 * pay and its reminders, a payment due, packs that stopped, a card about
 * to expire, an offer price ending, autopay turned off, and the token
 * variants of the renewal reminder and of autopay ended. Pure; every value
 * escaped by `wrap`. A punctual payer by link never reads "failed" or "due".
 * Amounts are the frozen total: GST included in rupees, "USD n" with no
 * GST words in dollars.
 */
import type { RenderedEmail } from "./billing-emails";
import { wrapEmail } from "./billing-emails";

/** Why a bill is paid by link, as the email chooses its words. */
export type BillToPayVariant =
    "NO_AUTOPAY" | "ABOVE_TOKEN" | "AUTOPAY_FAILED" | "ADDONS";

export interface BillWords {
    businessName: string;
    planName: string;
    /** "₹127.45" or "USD 22.00". */
    amount: string;
    /** Whether `amount` is in rupees (GST words) or dollars (none). */
    inr: boolean;
    payUrl: string;
}

const gst = (w: Pick<BillWords, "inr">) => (w.inr ? ", GST included" : "");
const payButton = (w: BillWords) => ({
    label: `Pay ${w.amount}`,
    href: w.payUrl,
});

/** `BILL_TO_PAY` `OPENED`: the bill is ready, before its renewal. */
export function billToPayOpenedEmail(
    w: BillWords & {
        variant: BillToPayVariant;
        /** The pay-link reason, for the NO_AUTOPAY and AUTOPAY_FAILED lines. */
        reason: string;
        cycle: "month" | "year";
        payBy: string;
        dueAt: string;
        /** ABOVE_TOKEN: the token's limit. */
        limit?: string | null;
        /** ADDONS: the yearly plan's last day. */
        yearEnd?: string | null;
        /**
         * YEARLY: the year just paid was at an offer price and this one
         * isn't (the first renewal after it): say why the price went up.
         */
        offerEnded?: boolean;
        planUrl: string;
    },
): RenderedEmail {
    if (w.variant === "ABOVE_TOKEN") {
        return {
            subject: `Approve a higher autopay limit for ${w.businessName}`,
            html: wrapEmail(
                "Approve a higher autopay limit",
                [
                    `${w.businessName}'s next bill is ${w.amount}, more than the ${w.limit ?? "limit"} a month you approved for autopay. Set up autopay again with a higher limit before ${w.payBy}, or pay this bill by link.`,
                ],
                [{ label: "Set up autopay", href: w.planUrl }, payButton(w)],
            ),
        };
    }
    if (w.variant === "AUTOPAY_FAILED") {
        const first =
            w.reason === "NOTICE_FAILED"
                ? "This month's autopay couldn't run."
                : `Your autopay couldn't pay ${w.businessName}'s ${w.planName} bill of ${w.amount}.`;
        return {
            subject: `Autopay for ${w.businessName} didn't go through`,
            html: wrapEmail(
                "Autopay didn't go through",
                [
                    first,
                    `Pay by ${w.dueAt} to keep ${w.planName}. You can pay with UPI, card or netbanking.`,
                ],
                [payButton(w)],
            ),
        };
    }
    if (w.variant === "ADDONS") {
        return {
            subject: `${w.businessName}'s packs bill is ready`,
            html: wrapEmail(
                "Your packs bill is ready",
                [
                    `Your packs on ${w.planName} yearly renew on ${w.payBy} for ${w.amount}. Pay by then to keep them. ${w.planName} yearly itself is paid to ${w.yearEnd ?? "the end of its year"}.`,
                ],
                [payButton(w)],
            ),
        };
    }
    const extra: Record<string, string> = {
        ...(w.offerEnded
            ? {
                  YEARLY: "Your offer price was for the first year, so year 2 is at the regular yearly price.",
              }
            : {}),
        ABOVE_TOP_STEP:
            "Bills above the autopay limit banks allow are paid by link each month.",
        KILL_SWITCH:
            "This month we're collecting by link instead of autopay. Your autopay stays set up.",
    };
    return {
        subject: `${w.businessName}'s bill for ${w.planName} is ready`,
        html: wrapEmail(
            "Your bill is ready",
            [
                `${w.businessName}'s next ${w.cycle} of ${w.planName} is ${w.amount}${gst(w)}. Pay by ${w.payBy} to keep going without a break. You can forward this link to whoever pays. It shows only the amount and your business name.`,
                ...(extra[w.reason] ? [extra[w.reason]] : []),
            ],
            [payButton(w)],
        ),
    };
}

/** `BILL_TO_PAY` `RENEWAL_DAY`: the renewal came and the bill is unpaid. */
export function billToPayDueEmail(
    w: BillWords & {
        dueAt: string;
        addons: boolean;
        /** DISPUTE_LOST (a REBILL): the cycle the bank took back. */
        disputedCycle?: string | null;
    },
): RenderedEmail {
    const lines = w.disputedCycle
        ? [
              `Your bank took back the payment for ${w.disputedCycle} after a dispute, so this bill is due again.`,
          ]
        : [];
    lines.push(
        w.addons
            ? `The ${w.amount} bill for ${w.businessName}'s packs hasn't been paid yet. Pay by ${w.dueAt} to keep them. If it isn't paid by then, your packs stop; ${w.planName} yearly stays.`
            : `The ${w.amount} bill for ${w.businessName}'s ${w.planName} hasn't been paid yet. Pay by ${w.dueAt} to keep ${w.planName}. If it isn't paid by then, ${w.businessName} moves to the Free plan. Nothing you made is lost.`,
    );
    return {
        subject: `${w.businessName}'s ${w.planName} payment is due`,
        html: wrapEmail("Your payment is due", lines, [payButton(w)]),
    };
}

/** `PAYMENT_DUE_REMINDER`: about 2 days before `dueAt`. */
export function paymentDueReminderEmail(
    w: BillWords & { dueAt: string; addons: boolean },
): RenderedEmail {
    const then = w.addons
        ? "the packs stop"
        : `${w.businessName} moves to the Free plan`;
    return {
        subject: `2 days left to keep ${w.planName}`,
        html: wrapEmail(
            "2 days left to pay",
            [
                `${w.businessName}'s ${w.amount} bill is still unpaid. Pay by ${w.dueAt} or ${then}.`,
            ],
            [payButton(w)],
        ),
    };
}

/** `RENEWAL` token variant for a bill to pay (T-3): never a "failed" word. */
export function billDueSoonEmail(
    w: BillWords & { payBy: string },
): RenderedEmail {
    return {
        subject: `Pay ${w.businessName}'s bill by ${w.payBy}`,
        html: wrapEmail(
            "Your bill is ready",
            [
                `Your ${w.amount} bill for ${w.planName} is ready. Pay it by ${w.payBy}, any time before then.`,
            ],
            [payButton(w)],
        ),
    };
}

/** `ADDONS_LAPSED`: the packs bill wasn't paid; the yearly plan stays. */
export function addonsLapsedEmail(w: {
    businessName: string;
    planName: string;
    dueAt: string;
    planUrl: string;
}): RenderedEmail {
    return {
        subject: `${w.businessName}'s packs have stopped`,
        html: wrapEmail(
            "Your packs have stopped",
            [
                `The packs bill wasn't paid by ${w.dueAt}, so the packs have stopped. ${w.planName} yearly stays as it is. Buy packs again in Plan and billing whenever you need them.`,
            ],
            [{ label: "Open Plan and billing", href: w.planUrl }],
        ),
    };
}

/** `CARD_EXPIRING` (R18b): 14 days before the renewal. */
export function cardExpiringEmail(w: {
    businessName: string;
    planName: string;
    last4: string | null;
    renewsOn: string;
    planUrl: string;
}): RenderedEmail {
    const card = w.last4 ? `The card ending ${w.last4}` : "The card";
    return {
        subject: `The card for ${w.businessName}'s autopay expires soon`,
        html: wrapEmail(
            "Your autopay card expires soon",
            [
                `${card} expires before ${w.renewsOn}, when ${w.planName} renews. Set up autopay again with a card or UPI, or we'll email you the bill to pay.`,
            ],
            [{ label: "Set up autopay", href: w.planUrl }],
        ),
    };
}

/** `OFFER_ENDING` (R29): about 7 days before the first full-price cycle. */
export function offerEndingEmail(w: {
    businessName: string;
    planName: string;
    endsOn: string;
    firstFullDay: string;
    /** "₹131.00": the cycle's total after the offer. */
    postOfferAmount: string;
    inr: boolean;
    addons: boolean;
    /** How that cycle is collected. */
    collect: "AUTOPAY" | "ABOVE_TOKEN" | "LINK";
    planUrl: string;
}): RenderedEmail {
    const how =
        w.collect === "AUTOPAY"
            ? "Your autopay pays it. Nothing to do."
            : w.collect === "ABOVE_TOKEN"
              ? "That's above your autopay limit, so set up autopay again or pay by link."
              : null;
    const lines = w.addons
        ? [
              `${w.businessName} has had the launch offer price on its packs on ${w.planName}. Packs return to their regular price from ${w.firstFullDay}: ${w.postOfferAmount} a month${gst(w)}.`,
          ]
        : [
              `${w.businessName} has had the launch offer price on ${w.planName}. From ${w.firstFullDay}, ${w.planName} is ${w.postOfferAmount} a month${gst(w)}.`,
          ];
    if (how) lines.push(how);
    return {
        subject: `${w.businessName}'s offer price ends on ${w.endsOn}`,
        html: wrapEmail("Your offer price is ending", lines, [
            { label: "Open Plan and billing", href: w.planUrl },
        ]),
    };
}

/** `AUTOPAY_OFF`: the business turned autopay off; the plan stays. */
export function autopayOffEmail(w: {
    businessName: string;
    planName: string;
    lastDay: string;
    renewsOn: string;
    planUrl: string;
}): RenderedEmail {
    return {
        subject: `Autopay is off for ${w.businessName}`,
        html: wrapEmail(
            "Autopay is off",
            [
                `You turned off autopay for ${w.planName}. ${w.planName} stays until ${w.lastDay}. On ${w.renewsOn} we'll email you a bill to pay. To stop the plan instead, choose Free in Plan and billing.`,
            ],
            [{ label: "Open Plan and billing", href: w.planUrl }],
        ),
    };
}

/** `AUTOPAY_ENDED` token variant (U10 sends): staff stopped autopay; the plan continues. */
export function autopayEndedTokenEmail(w: {
    businessName: string;
    planName: string;
    renewsOn: string;
    cycle: "month" | "year";
}): RenderedEmail {
    return {
        subject: `We've stopped autopay for ${w.businessName}`,
        html: wrapEmail("Your autopay has been stopped", [
            `We've stopped the autopay for ${w.businessName}'s ${w.planName} plan. Your plan continues. From ${w.renewsOn} you'll get a bill to pay each ${w.cycle}.`,
        ]),
    };
}
