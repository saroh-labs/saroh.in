/**
 * A renewal bill paid by link (billing map U8, DEC-210): opened with its
 * email, moved off autopay when a charge can't be made or failed, put in
 * payment due at its renewal instant, lapsed 7 days on (the plan, or a
 * yearly plan's packs, end), and billed again after a lost dispute.
 *
 * Each function locks `billing-cycle` → Subscription → the bill itself
 * (re-entrant: a caller already holding them waits on nothing) and never
 * calls a provider. A charge in flight (`chargeInFlight`) is settled
 * before anything is declared for its bill.
 */
import { Logger } from "@nestjs/common";
import type { Prisma } from "@saroh/database";

import { settleFreeLimitInTx } from "../../organizations/free-business";
import { istStartOf } from "../bill-dates";
import { raiseBillingActionInTx } from "../billing-actions";
import type { TokenBillEmailPayload } from "../billing-email-payload";
import {
    BILLING_EMAIL_NOTICE_KIND,
    enqueueBillingEmail,
} from "../billing-email.job";
import { openMonthDueInTx, paymentDueFrom } from "../payment-due";
import { chargeInFlight, heldCollecting } from "./bill-state";
import {
    ChargeInFlight,
    freezeBillInTx,
    lapseBillInTx,
    refreezeOpenBillsInTx,
    voidBillInTx,
} from "./bills";
import { renewalChooserInTx } from "./renewal-chooser";
import { endTokensInTx, lockSubInTx, openBillsInTx } from "./token-moves";
import type { PayLinkReason } from "./values";

type Tx = Prisma.TransactionClient;

const logger = new Logger("SarohBillToPay");

const dayColumn = (d: Date) => d.toISOString().slice(0, 10);

/** A bill's renewal instant: 00:00 IST on its cycle start. */
export const renewalAtOf = (bill: { cycleStart: Date }) =>
    istStartOf(dayColumn(bill.cycleStart));

/** A once-only claim (`CustomerNotice`); true when this call made it. */
export async function claimOnceInTx(
    tx: Tx,
    organizationId: string,
    eventKey: string,
    kind = BILLING_EMAIL_NOTICE_KIND,
): Promise<boolean> {
    const made = await tx.customerNotice.createMany({
        data: [{ organizationId, eventKey, kind }],
        skipDuplicates: true,
    });
    return made.count > 0;
}

/** Claim `eventKey`, then queue the email; nothing when already claimed. */
export async function emailOnceInTx(
    tx: Tx,
    eventKey: string,
    payload: TokenBillEmailPayload,
): Promise<boolean> {
    if (!(await claimOnceInTx(tx, payload.organizationId, eventKey))) {
        return false;
    }
    await enqueueBillingEmail(tx, payload);
    return true;
}

/** `billing-cycle`, the Subscription, then the bill: returns the bill with its charges. */
async function lockBillInTx(tx: Tx, billId: string) {
    const first = await tx.sarohBill.findUnique({
        where: { id: billId },
        select: { organizationId: true },
    });
    if (!first) return null;
    const sub = await lockSubInTx(tx, first.organizationId);
    await tx.$queryRaw`SELECT "id" FROM "SarohBill" WHERE "id" = ${billId} FOR UPDATE`;
    const bill = await tx.sarohBill.findUniqueOrThrow({
        where: { id: billId },
        include: { charges: true },
    });
    return { sub, bill };
}

/** A PAY_LINK bill just frozen or converted: its `BILL_TO_PAY` `OPENED` email, once. */
export async function openBillToPayInTx(
    tx: Tx,
    billId: string,
    _now: Date,
): Promise<boolean> {
    const bill = await tx.sarohBill.findUnique({ where: { id: billId } });
    if (bill?.status !== "OPEN" || bill.collectBy !== "PAY_LINK") return false;
    return emailOnceInTx(tx, `bill-to-pay:${billId}:OPENED`, {
        kind: "BILL_TO_PAY",
        organizationId: bill.organizationId,
        billId,
        moment: "OPENED",
    });
}

/**
 * An OPEN AUTOPAY bill becomes a bill to pay (`reason`): pay by its
 * renewal instant, 7 days from the later of then and `from` (a failure's
 * time). Its CREATED or ORDERED charge is abandoned (an ORDERED renewal
 * order is left unpaid at Razorpay; the DEBIT claim refuses it). Refused
 * while a charge is DEBITING or UNKNOWN. Returns whether it moved.
 */
export async function toPayLinkInTx(
    tx: Tx,
    billId: string,
    reason: PayLinkReason,
    now: Date,
    from: Date = now,
): Promise<boolean> {
    const locked = await lockBillInTx(tx, billId);
    if (!locked) return false;
    const { bill } = locked;
    if (bill.status !== "OPEN" || bill.collectBy !== "AUTOPAY") return false;
    if (
        bill.charges.some(
            (c) => c.status === "DEBITING" || c.status === "UNKNOWN",
        )
    ) {
        throw new ChargeInFlight(billId);
    }
    const payBy = renewalAtOf(bill);
    const dueAt = paymentDueFrom(from > payBy ? from : payBy);
    await tx.sarohBill.updateMany({
        where: { id: billId, status: "OPEN", collectBy: "AUTOPAY" },
        data: { collectBy: "PAY_LINK", payLinkReason: reason, payBy, dueAt },
    });
    await tx.sarohCharge.updateMany({
        where: { billId, status: { in: ["CREATED", "ORDERED"] } },
        data: { status: "ABANDONED", finalAt: now },
    });
    // Before the renewal, the bill to pay; once it has come, payment due.
    if (now < payBy) await openBillToPayInTx(tx, billId, now);
    else await openPaymentDueInTx(tx, billId, now);
    return true;
}

/** A provider's reason as stored: a short code, never its raw text. */
function failureCode(reason: string): string {
    const code = reason
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, "_");
    return /^[a-z0-9_]{1,60}$/.test(code) ? code : "failed";
}

/**
 * A charge that finally failed: FAILED, and its autopay bill a bill to pay
 * (`FAILED`) due 7 days from the later of the failure and the renewal. A
 * failed one-time, pay-link or setup payment changes no bill (owner rule i).
 */
export async function settleChargeFailureInTx(
    tx: Tx,
    chargeId: string,
    failedAt: Date,
    reason: string,
    // The notice never reached the bank (DEBIT's waits ran out): NOTICE_FAILED.
    payLinkReason: "FAILED" | "NOTICE_FAILED" = "FAILED",
): Promise<boolean> {
    const charge = await tx.sarohCharge.findUnique({
        where: { id: chargeId },
    });
    if (!charge) return false;
    await lockBillInTx(tx, charge.billId);
    const failed = await tx.sarohCharge.updateMany({
        where: {
            id: chargeId,
            status: { in: ["CREATED", "ORDERED", "DEBITING", "UNKNOWN"] },
        },
        data: {
            status: "FAILED",
            finalAt: failedAt,
            failureReason: failureCode(reason),
        },
    });
    if (failed.count === 0) return false;
    await toPayLinkInTx(tx, charge.billId, payLinkReason, failedAt, failedAt);
    return true;
}

/**
 * Payment due opens for an OPEN bill to pay whose renewal has come and
 * whose charge isn't in flight: the plan's stream PAST_DUE until the
 * bill's `dueAt`; a yearly plan's packs `addonPaymentDueUntil` (the plan
 * untouched). The `BILL_TO_PAY` `RENEWAL_DAY` email, once.
 */
export async function openPaymentDueInTx(
    tx: Tx,
    billId: string,
    now: Date,
): Promise<boolean> {
    const locked = await lockBillInTx(tx, billId);
    if (!locked) return false;
    const { sub, bill } = locked;
    if (
        bill.status !== "OPEN" ||
        bill.collectBy !== "PAY_LINK" ||
        !bill.payBy ||
        !bill.dueAt ||
        now < bill.payBy ||
        bill.charges.some(heldCollecting)
    ) {
        return false;
    }
    if (bill.stream === "PLAN") {
        if (sub.status === "PAST_DUE" && sub.paymentDueUntil) return false;
        await openMonthDueInTx(
            tx,
            {
                id: sub.id,
                organizationId: sub.organizationId,
                currentPeriodEnd: sub.currentPeriodEnd ?? bill.payBy,
            },
            { until: bill.dueAt, notify: false },
        );
    } else {
        if (sub.addonPaymentDueUntil) return false;
        await tx.subscription.update({
            where: { id: sub.id },
            data: { addonPaymentDueUntil: bill.dueAt },
        });
    }
    await emailOnceInTx(tx, `bill-to-pay:${billId}:RENEWAL_DAY`, {
        kind: "BILL_TO_PAY",
        organizationId: bill.organizationId,
        billId,
        moment: "RENEWAL_DAY",
    });
    logger.log(
        `saroh_payment_due_opened org=${bill.organizationId} bill=${billId} reason=${(bill.payLinkReason ?? "").toLowerCase()}`,
    );
    return true;
}

/** A yearly plan with a monthly plan waiting at its year's end (U4 rule 1c). */
async function mergePendingInTx(
    tx: Tx,
    sub: { billingCycle: string; pendingPlanId: string | null },
): Promise<boolean> {
    if (sub.billingCycle !== "year" || !sub.pendingPlanId) return false;
    const pending = await tx.plan.findUnique({
        where: { id: sub.pendingPlanId },
        select: { interval: true },
    });
    return pending?.interval === "month";
}

/**
 * An OPEN bill to pay past its `dueAt`, no charge in flight: LAPSED, its
 * adjustments released; the plan ends (the plan's stream) or the packs end
 * (a yearly plan's add-on stream). Returns whether it lapsed.
 */
export async function lapseDueBillInTx(
    tx: Tx,
    billId: string,
    now: Date,
): Promise<boolean> {
    const locked = await lockBillInTx(tx, billId);
    if (!locked) return false;
    const { sub, bill } = locked;
    if (
        bill.status !== "OPEN" ||
        bill.collectBy !== "PAY_LINK" ||
        !bill.dueAt ||
        bill.dueAt > now ||
        bill.charges.some(heldCollecting) ||
        // A payment taken and left open in Needs action never ends the plan.
        bill.charges.some((c) => c.status === "CAPTURED")
    ) {
        return false;
    }
    const orgId = bill.organizationId;
    const merge = bill.stream === "ADDONS" && (await mergePendingInTx(tx, sub));
    const merged = merge
        ? (await openBillsInTx(tx, orgId)).find(
              (b) => b.kind === "RENEWAL" && b.stream === "PLAN",
          )
        : undefined;
    if (!(await lapseBillInTx(tx, billId, now))) return false;
    logger.log(
        `saroh_payment_due_lapsed org=${orgId} bill=${billId} reason=${(bill.payLinkReason ?? "").toLowerCase()}`,
    );
    if (bill.stream === "PLAN") {
        await planEndsInTx(tx, sub.id, orgId, now, bill.dueAt);
        return true;
    }
    if (merged?.charges.some(chargeInFlight)) {
        // The merged bill is being collected with the packs in it: they stay to the year's end.
        await tx.subscription.update({
            where: { id: sub.id },
            data: { addonPaymentDueUntil: null },
        });
        return true;
    }
    await packsEndInTx(tx, sub.id, orgId, now, billId);
    if (merged) {
        await refreezeOpenBillsInTx(
            tx,
            orgId,
            now,
            await renewalChooserInTx(tx, orgId, now),
        );
    }
    return true;
}

/**
 * The plan ends (an unpaid renewal, or Free chosen at the cycle's end):
 * CANCELLED (read as Free), its packs and add-on cycle gone, an open
 * renewal bill void, autopay ended. A lapse tells the business
 * (`PAYMENT_FAILED` final); Free chosen was told when chosen.
 */
export async function planEndsInTx(
    tx: Tx,
    subscriptionId: string,
    organizationId: string,
    now: Date,
    lapsedDueAt: Date | null,
): Promise<void> {
    for (const b of await openBillsInTx(tx, organizationId)) {
        if (
            (b.kind === "RENEWAL" || b.kind === "REBILL") &&
            !b.charges.some(chargeInFlight)
        ) {
            await voidBillInTx(tx, b.id, "PLAN_ENDED", now);
        }
    }
    await tx.subscriptionAddon.deleteMany({ where: { subscriptionId } });
    await tx.subscription.update({
        where: { id: subscriptionId },
        data: {
            status: "CANCELLED",
            paymentDueUntil: null,
            addonAnchorDay: null,
            addonPeriodEnd: null,
            addonPaymentDueUntil: null,
            pendingPlanId: null,
            pendingFrom: null,
            cancelAtPeriodEnd: false,
        },
    });
    // On Free now: past the one-Free rule it pauses (DEC-227); over Free's limits, DEC-114.
    await settleFreeLimitInTx(tx, organizationId);
    await endTokensInTx(tx, organizationId, "PLAN_ENDED", now);
    if (lapsedDueAt) {
        await enqueueBillingEmail(tx, {
            kind: "PAYMENT_FAILED",
            organizationId,
            subscriptionId,
            eventKey: `due:${subscriptionId}:${lapsedDueAt.toISOString()}`,
            final: true,
        });
    }
}

/**
 * A yearly plan's packs end (their bill lapsed, or never paid after a
 * move to yearly): no packs held, the add-on cycle gone, its token ended;
 * the yearly plan stays. `billId`: the lapsed bill, for `ADDONS_LAPSED`.
 */
export async function packsEndInTx(
    tx: Tx,
    subscriptionId: string,
    organizationId: string,
    now: Date,
    billId: string | null,
): Promise<void> {
    await tx.subscriptionAddon.deleteMany({ where: { subscriptionId } });
    await tx.subscription.update({
        where: { id: subscriptionId },
        data: {
            addonAnchorDay: null,
            addonPeriodEnd: null,
            addonPaymentDueUntil: null,
        },
    });
    await endTokensInTx(tx, organizationId, "PLAN_ENDED", now);
    if (billId) {
        await emailOnceInTx(tx, `addons-lapsed:${billId}`, {
            kind: "ADDONS_LAPSED",
            organizationId,
            billId,
        });
    }
}

/**
 * A lost dispute on a paid bill (R31; U9 calls it): the same bill again as
 * a REBILL to pay at once, payment due from now. Null when one is open.
 */
export async function rebillLostDisputeInTx(
    tx: Tx,
    paidBillId: string,
    now: Date,
): Promise<string | null> {
    const locked = await lockBillInTx(tx, paidBillId);
    if (!locked) return null;
    const { bill } = locked;
    if (bill.status !== "PAID") return null;
    const open = await tx.sarohBill.findFirst({
        where: {
            organizationId: bill.organizationId,
            kind: "REBILL",
            status: "OPEN",
            stream: bill.stream,
            cycleStart: bill.cycleStart,
        },
        select: { id: true },
    });
    if (open) return null;
    const made = await freezeBillInTx(
        tx,
        {
            organizationId: bill.organizationId,
            kind: "REBILL",
            stream: bill.stream as "PLAN" | "ADDONS",
            rebillOf: bill.id,
            now,
        },
        () => ({
            collectBy: "PAY_LINK",
            payLinkReason: "DISPUTE_LOST",
            payBy: now,
            dueAt: paymentDueFrom(now),
        }),
    );
    await openPaymentDueInTx(tx, made.bill.id, now);
    return made.bill.id;
}

/**
 * After an add-on bill is paid while the year-end merged bill is open
 * (U8 "Year-end merge" step 3): re-frozen so it carries the packs' credit;
 * with its charge already in flight, an operator adds the credit by hand.
 */
export async function mergeAfterAddonPaidInTx(
    tx: Tx,
    addonBill: {
        id: string;
        organizationId: string;
        stream: string;
        cycleStart: Date;
        cycleEnd: Date;
        totalPaise: number;
    },
    now: Date,
): Promise<void> {
    if (addonBill.stream !== "ADDONS") return;
    const sub = await lockSubInTx(tx, addonBill.organizationId);
    if (!(await mergePendingInTx(tx, sub))) return;
    const merged = (await openBillsInTx(tx, addonBill.organizationId)).find(
        (b) => b.kind === "RENEWAL" && b.stream === "PLAN",
    );
    if (
        !merged ||
        merged.creditedBillId === addonBill.id ||
        addonBill.cycleStart > merged.cycleStart ||
        addonBill.cycleEnd <= merged.cycleStart
    ) {
        return;
    }
    if (!merged.charges.some(chargeInFlight)) {
        await refreezeOpenBillsInTx(
            tx,
            addonBill.organizationId,
            now,
            await renewalChooserInTx(tx, addonBill.organizationId, now),
        );
        return;
    }
    await raiseBillingActionInTx(tx, {
        organizationId: addonBill.organizationId,
        code: "saroh_merge_credit_missed",
        refs: { bill: merged.id, addonBill: addonBill.id },
        note: `Packs bill ${addonBill.id} was paid after the first monthly bill ${merged.id} was already being collected, so that bill has no credit for the packs' unused days. Add a one-time credit for them (the packs bill was ${(addonBill.totalPaise / 100).toFixed(2)} ${merged.currency}).`,
        dedupeKey: `saroh_merge_credit_missed:bill:${addonBill.id}`,
    });
}
