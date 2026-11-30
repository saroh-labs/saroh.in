/**
 * A Saroh bill's and a charge's states, as pure rules (billing map U5).
 * Writers also guard each move with `updateMany where status = 'OPEN'`.
 */
import { BadRequestException } from "@nestjs/common";

import type { BillStatus, ChargeKind, ChargeStatus } from "./values";

const LEGAL_FROM_OPEN: ReadonlySet<string> = new Set<BillStatus>([
    "PAID",
    "VOID",
    "EXPIRED",
    "LAPSED",
]);

/** Only OPEN moves, to PAID, VOID, EXPIRED or LAPSED; anything else throws. */
export function assertBillTransition(from: string, to: string): void {
    if (from !== "OPEN" || !LEGAL_FROM_OPEN.has(to)) {
        throw new BadRequestException(
            `Illegal bill transition "${from}" → "${to}"`,
        );
    }
}

export type BillStanding =
    | "CLOSED"
    | "CHECKOUT_OPEN"
    | "COLLECTING"
    | "BILL_TO_PAY"
    | "PAYMENT_FAILED"
    | "PAYMENT_DUE";

const FAILED_REASONS: ReadonlySet<string> = new Set([
    "FAILED",
    "NOTICE_FAILED",
    "DISPUTE_LOST",
]);

/** What the business sees for one bill; the first rule that matches. */
export function billStanding(
    bill: {
        status: string;
        kind: string;
        collectBy: string;
        payLinkReason: string | null;
        payBy: Date | null;
        dueAt: Date | null;
    },
    now: Date,
): BillStanding {
    if (bill.status !== "OPEN") return "CLOSED";
    if (bill.kind === "FIRST" || bill.kind === "CHANGE") return "CHECKOUT_OPEN";
    if (bill.collectBy === "AUTOPAY" || bill.collectBy === "SETUP") {
        return "COLLECTING";
    }
    if (bill.payLinkReason && FAILED_REASONS.has(bill.payLinkReason)) {
        return "PAYMENT_FAILED";
    }
    return bill.payBy && now.getTime() < bill.payBy.getTime()
        ? "BILL_TO_PAY"
        : "PAYMENT_DUE";
}

const OPEN_STATUSES: ReadonlySet<string> = new Set<ChargeStatus>([
    "CREATED",
    "ORDERED",
    "DEBITING",
    "UNKNOWN",
]);

/**
 * A renewal is being collected: an autopay charge (setup or debit) not yet
 * settled, or any charge the provider is debiting or hasn't answered. An
 * ORDERED one-time or pay-link charge is an open order, not in flight.
 */
export function chargeInFlight(charge: {
    kind: string;
    status: string;
}): boolean {
    if (charge.status === "DEBITING" || charge.status === "UNKNOWN") {
        return true;
    }
    const autopay: ReadonlySet<string> = new Set<ChargeKind>([
        "SETUP",
        "RENEWAL_DEBIT",
    ]);
    return autopay.has(charge.kind) && OPEN_STATUSES.has(charge.status);
}

/**
 * Held "being collected" for the payer's own moves (Pay now, the pay link,
 * Turn off autopay, payment due and lapse): a charge in flight, but not Pay
 * and set up autopay's own SETUP order still open, which the payer may
 * finish, retry or replace. The check job abandons it within a day.
 */
export function heldCollecting(charge: {
    kind: string;
    status: string;
}): boolean {
    const ownSetup =
        charge.kind === "SETUP" &&
        (charge.status === "CREATED" || charge.status === "ORDERED");
    return chargeInFlight(charge) && !ownSetup;
}
