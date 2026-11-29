/**
 * How a frozen renewal bill is collected (billing map U8): by autopay on
 * the current token, or as a bill to pay with a link and 7 days. Pure:
 * the caller reads the token (from Razorpay at the freeze) and the
 * charges flag first. The sweep, U9's `token.confirmed` re-freeze and a
 * pending change's re-freeze all choose through it.
 */
import { paymentDueFrom } from "../payment-due";
import type { PeriodBill } from "../period-bill";
import type { AutopayState } from "./autopay-state";
import type { CollectionChoice } from "./bills";

export interface RenewalCollectionInput {
    bill: PeriodBill;
    autopay: AutopayState;
    /** `SAROH_BILLING_TOKEN_CHARGES` for the business. */
    chargesOn: boolean;
    currentMandateId: string | null;
    /** The renewal instant: 00:00 IST on the bill's cycle start. */
    renewalAt: Date;
}

/** The first rule that matches (U8 spec, the table of `chooseRenewalCollection`). */
export function chooseRenewalCollection(
    input: RenewalCollectionInput,
): CollectionChoice {
    const { bill, autopay, chargesOn, currentMandateId, renewalAt } = input;
    const byLink = (
        payLinkReason: NonNullable<CollectionChoice["payLinkReason"]>,
    ): CollectionChoice => ({
        collectBy: "PAY_LINK",
        payLinkReason,
        payBy: renewalAt,
        dueAt: paymentDueFrom(renewalAt),
    });
    switch (bill.autopay.reason) {
        case "NOT_INR":
            return byLink("GLOBAL");
        case "YEARLY":
            return byLink("YEARLY");
        case "ABOVE_TOP_STEP":
            return byLink("ABOVE_TOP_STEP");
        case "NO_STEPS":
            return byLink("AUTOPAY_OFF");
        default:
            break;
    }
    if (autopay.state === "ON" && !chargesOn) return byLink("KILL_SWITCH");
    if (autopay.state === "ON" && currentMandateId) {
        return {
            collectBy: "AUTOPAY",
            mandateId: currentMandateId,
            payBy: null,
            dueAt: null,
            deferCharge: true,
        };
    }
    if (autopay.state === "BELOW_BILL") return byLink("ABOVE_TOKEN");
    return byLink("AUTOPAY_OFF");
}
