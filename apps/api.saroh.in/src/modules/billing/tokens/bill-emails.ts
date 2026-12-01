/**
 * The token path's billing mail, re-read when sent (billing map U8): each
 * kind finds its bill, token or subscription and says nothing once the
 * moment has passed (`"paid_since"`, as `billing-email.job.ts` does). A
 * bill-to-pay email mints the bill's public pay link as it goes (DEC-110:
 * a link is minted when sent and the one before stops); the token is only
 * ever in the email.
 */
import type { SarohBill } from "@saroh/database";
import { prisma } from "@saroh/database";

import { appBaseOf } from "../../../common/app-url";
import { dayWords, moneyWordsMinor } from "../../../common/words-format";
import { mintPayToken } from "../../invoices/pay-token";
import {
    addDays,
    addMonthsAnchored,
    istDayOf,
    istStartOf,
} from "../bill-dates";
import type { TokenBillEmailPayload } from "../billing-email-payload";
import type { RenderedEmail } from "../billing-emails";
import type { BillToPayVariant } from "../billing-emails-tokens";
import {
    addonsLapsedEmail,
    autopayEndedTokenEmail,
    autopayOffEmail,
    billDueSoonEmail,
    billToPayDueEmail,
    billToPayOpenedEmail,
    cardExpiringEmail,
    offerEndingEmail,
    paymentDueReminderEmail,
} from "../billing-emails-tokens";
import { periodBillSchema } from "../period-bill";
import { SAROH_TIMEZONE } from "../saroh-invoice-terms";

const day = (d: Date) => dayWords(d, SAROH_TIMEZONE, { year: true });
const dayColumn = (d: Date) => d.toISOString().slice(0, 10);

/** "₹127.45" in rupees; "USD 22.00" in dollars (no GST words). */
export function billAmount(paise: number, currency: string): string {
    return currency === "INR"
        ? moneyWordsMinor(paise, "INR")
        : `${currency} ${(paise / 100).toFixed(2)}`;
}

/** The workspace's Plan and billing. */
export const planUrlOf = async (organizationId: string) =>
    `${await appBaseOf(organizationId)}/settings/billing`;

/** A fresh public link for an OPEN bill; null when it isn't OPEN any more. */
async function mintLink(bill: SarohBill): Promise<string | null> {
    const { token, tokenHash } = mintPayToken();
    const set = await prisma.sarohBill.updateMany({
        where: { id: bill.id, status: "OPEN" },
        data: { payLinkHash: tokenHash },
    });
    if (set.count === 0) return null;
    return `${await appBaseOf(bill.organizationId)}/pay/${token}`;
}

function variantOf(bill: SarohBill): BillToPayVariant {
    if (bill.stream === "ADDONS") return "ADDONS";
    if (bill.payLinkReason === "ABOVE_TOKEN") return "ABOVE_TOKEN";
    if (
        bill.payLinkReason === "FAILED" ||
        bill.payLinkReason === "NOTICE_FAILED"
    ) {
        return "AUTOPAY_FAILED";
    }
    return "NO_AUTOPAY";
}

async function openPayLinkBill(organizationId: string, billId: string) {
    return prisma.sarohBill.findFirst({
        where: { id: billId, organizationId },
        include: {
            plan: { select: { name: true } },
            organization: { select: { name: true } },
            subscription: { select: { currentPeriodEnd: true } },
        },
    });
}

/** The once-only key the job claims after sending, and the words (or why not). */
export function tokenBillEmail(
    p: TokenBillEmailPayload,
    now: Date,
): { eventKey: string; compose: () => Promise<RenderedEmail | string> } {
    switch (p.kind) {
        case "BILL_TO_PAY":
            return {
                eventKey: `saroh-billing:bill-to-pay:${p.billId}:${p.moment}${p.stage ? `:${p.stage}` : ""}`,
                compose: () => billToPay(p, now),
            };
        case "PAYMENT_DUE_REMINDER":
            return {
                eventKey: `saroh-billing:payment-due-reminder:${p.billId}`,
                compose: () => dueReminder(p, now),
            };
        case "ADDONS_LAPSED":
            return {
                eventKey: `saroh-billing:addons-lapsed:${p.billId}`,
                compose: () => addonsLapsed(p),
            };
        case "CARD_EXPIRING":
            return {
                eventKey: `saroh-billing:card-expiring:${p.mandateId}:${p.renewsAt}`,
                compose: () => cardExpiring(p),
            };
        case "OFFER_ENDING":
            return {
                eventKey: `saroh-billing:offer-ending:${p.subscriptionId}:${p.stream}:${p.offerId}`,
                compose: () => offerEnding(p, now),
            };
        case "AUTOPAY_OFF":
            return {
                eventKey: `saroh-billing:autopay-off:${p.mandateId}`,
                compose: () => autopayOff(p),
            };
    }
}

async function billToPay(
    p: Extract<TokenBillEmailPayload, { kind: "BILL_TO_PAY" }>,
    now: Date,
): Promise<RenderedEmail | string> {
    const bill = await openPayLinkBill(p.organizationId, p.billId);
    if (bill?.status !== "OPEN") return "paid_since";
    if (bill.collectBy !== "PAY_LINK" || !bill.dueAt || !bill.payBy) {
        return "not_pay_link";
    }
    if (p.moment === "RENEWAL_DAY" && now < bill.payBy) return "not_due_yet";
    if (p.moment === "REMINDER" && now >= bill.payBy) return "renewal_came";
    const payUrl = await mintLink(bill);
    if (!payUrl) return "paid_since";
    const words = {
        businessName: bill.organization.name,
        planName: bill.plan.name,
        amount: billAmount(bill.totalPaise, bill.currency),
        inr: bill.currency === "INR",
        payUrl,
    };
    if (p.moment === "REMINDER") {
        return billDueSoonEmail({ ...words, payBy: day(bill.payBy) });
    }
    if (p.moment === "RENEWAL_DAY") {
        return billToPayDueEmail({
            ...words,
            dueAt: day(bill.dueAt),
            addons: bill.stream === "ADDONS",
            disputedCycle:
                bill.payLinkReason === "DISPUTE_LOST"
                    ? `${day(istStartOf(dayColumn(bill.cycleStart)))} to ${day(istStartOf(addDays(dayColumn(bill.cycleEnd), -1)))}`
                    : null,
        });
    }
    const variant = variantOf(bill);
    const token =
        variant === "ABOVE_TOKEN"
            ? await prisma.sarohMandate.findFirst({
                  where: { organizationId: p.organizationId, isCurrent: true },
                  select: { maxAmountPaise: true },
              })
            : null;
    return billToPayOpenedEmail({
        ...words,
        variant,
        reason: bill.payLinkReason ?? "",
        cycle:
            bill.stream === "PLAN" && bill.cycle === "year" ? "year" : "month",
        payBy: day(bill.payBy),
        dueAt: day(bill.dueAt),
        limit: token ? billAmount(token.maxAmountPaise, "INR") : null,
        offerEnded:
            bill.payLinkReason === "YEARLY" && (await offerYearEnded(bill)),
        yearEnd: bill.subscription.currentPeriodEnd
            ? day(
                  istStartOf(
                      addDays(istDayOf(bill.subscription.currentPeriodEnd), -1),
                  ),
              )
            : null,
        planUrl: await planUrlOf(p.organizationId),
    });
}

/**
 * A yearly renewal at full price right after a year paid at an offer price
 * (a discount that wasn't a typed coupon): the first renewal after the
 * offer year, the only one whose price went up because of it.
 */
async function offerYearEnded(bill: {
    id: string;
    organizationId: string;
    subscriptionId: string;
    cycleStart: Date;
    discountPaise: number;
}): Promise<boolean> {
    if (bill.discountPaise > 0) return false;
    const before = await prisma.sarohBill.findFirst({
        where: {
            organizationId: bill.organizationId,
            subscriptionId: bill.subscriptionId,
            id: { not: bill.id },
            stream: "PLAN",
            cycle: "year",
            status: "PAID",
            cycleEnd: bill.cycleStart,
        },
        orderBy: { paidAt: "desc" },
        select: { discountPaise: true, couponId: true },
    });
    return !!before && before.discountPaise > 0 && before.couponId === null;
}

async function dueReminder(
    p: Extract<TokenBillEmailPayload, { kind: "PAYMENT_DUE_REMINDER" }>,
    now: Date,
): Promise<RenderedEmail | string> {
    const bill = await openPayLinkBill(p.organizationId, p.billId);
    if (bill?.status !== "OPEN") return "paid_since";
    if (bill.collectBy !== "PAY_LINK" || !bill.dueAt || !bill.payBy) {
        return "not_pay_link";
    }
    if (now < bill.payBy || now >= bill.dueAt) return "not_in_payment_due";
    const payUrl = await mintLink(bill);
    if (!payUrl) return "paid_since";
    return paymentDueReminderEmail({
        businessName: bill.organization.name,
        planName: bill.plan.name,
        amount: billAmount(bill.totalPaise, bill.currency),
        inr: bill.currency === "INR",
        payUrl,
        dueAt: day(bill.dueAt),
        addons: bill.stream === "ADDONS",
    });
}

async function addonsLapsed(
    p: Extract<TokenBillEmailPayload, { kind: "ADDONS_LAPSED" }>,
): Promise<RenderedEmail | string> {
    const bill = await openPayLinkBill(p.organizationId, p.billId);
    if (bill?.status !== "LAPSED" || !bill.dueAt) return "not_lapsed";
    return addonsLapsedEmail({
        businessName: bill.organization.name,
        planName: bill.plan.name,
        dueAt: day(bill.dueAt),
        planUrl: await planUrlOf(p.organizationId),
    });
}

async function cardExpiring(
    p: Extract<TokenBillEmailPayload, { kind: "CARD_EXPIRING" }>,
): Promise<RenderedEmail | string> {
    const mandate = await prisma.sarohMandate.findFirst({
        where: { id: p.mandateId, organizationId: p.organizationId },
        include: { organization: { select: { name: true } } },
    });
    const renewsAt = new Date(p.renewsAt);
    if (
        !mandate?.isCurrent ||
        !mandate.expiresAt ||
        mandate.expiresAt > renewsAt
    ) {
        return "token_changed";
    }
    const last4 = /(\d{4})$/.exec(mandate.displayHint ?? "")?.[1] ?? null;
    return cardExpiringEmail({
        businessName: mandate.organization.name,
        planName: await planNameOf(p.organizationId),
        last4,
        renewsOn: day(renewsAt),
        planUrl: await planUrlOf(p.organizationId),
    });
}

async function planNameOf(organizationId: string): Promise<string> {
    const sub = await prisma.subscription.findUnique({
        where: { organizationId },
        select: { plan: { select: { name: true } } },
    });
    return sub?.plan.name ?? "your plan";
}

async function offerEnding(
    p: Extract<TokenBillEmailPayload, { kind: "OFFER_ENDING" }>,
    now: Date,
): Promise<RenderedEmail | string> {
    const sub = await prisma.subscription.findFirst({
        where: { id: p.subscriptionId, organizationId: p.organizationId },
        include: {
            plan: { select: { name: true } },
            organization: { select: { name: true } },
        },
    });
    if (sub?.offerId !== p.offerId || !sub.offerEndsAt) return "offer_changed";
    // The latest bill of the stream says what the first full-price cycle costs.
    const last = await prisma.sarohBill.findFirst({
        where: {
            subscriptionId: sub.id,
            stream: p.stream,
            status: { in: ["OPEN", "PAID"] },
        },
        orderBy: { cycleStart: "desc" },
    });
    if (!last) return "no_bill";
    const pb = periodBillSchema.parse(last.bill);
    const full = firstFullCycleStart(
        p.stream === "PLAN" ? sub.currentPeriodEnd : sub.addonPeriodEnd,
        p.stream === "PLAN" ? sub.anchorDay : sub.addonAnchorDay,
        dayColumn(sub.offerEndsAt),
    );
    const total = pb.next.postOfferTotalPaise ?? pb.next.renewalTotalPaise;
    if (!full || total === null || istStartOf(full) <= now) {
        return "offer_changed";
    }
    const token = await prisma.sarohMandate.findFirst({
        where: {
            organizationId: p.organizationId,
            isCurrent: true,
            status: "ACTIVE",
        },
        select: { maxAmountPaise: true },
    });
    return offerEndingEmail({
        businessName: sub.organization.name,
        planName: sub.plan.name,
        endsOn: day(istStartOf(addDays(dayColumn(sub.offerEndsAt), -1))),
        firstFullDay: day(istStartOf(full)),
        postOfferAmount: billAmount(total, last.currency),
        inr: last.currency === "INR",
        addons: p.stream === "ADDONS",
        collect: !token
            ? "LINK"
            : token.maxAmountPaise >= total
              ? "AUTOPAY"
              : "ABOVE_TOKEN",
        planUrl: await planUrlOf(p.organizationId),
    });
}

/**
 * The first anchored cycle start on or after the offer's end (exclusive
 * end): the stream's next renewal, stepped a month at a time.
 */
export function firstFullCycleStart(
    renewal: Date | null,
    anchorDay: number | null,
    offerEndsOn: string,
): string | null {
    if (!renewal || !anchorDay) return null;
    let start = istDayOf(renewal);
    while (start < offerEndsOn) start = addMonthsAnchored(start, 1, anchorDay);
    return start;
}

async function autopayOff(
    p: Extract<TokenBillEmailPayload, { kind: "AUTOPAY_OFF" }>,
): Promise<RenderedEmail | string> {
    const mandate = await prisma.sarohMandate.findFirst({
        where: { id: p.mandateId, organizationId: p.organizationId },
        select: { cancelReason: true },
    });
    if (mandate?.cancelReason !== "CUSTOMER") return "token_changed";
    const sub = await prisma.subscription.findUnique({
        where: { organizationId: p.organizationId },
        include: {
            plan: { select: { name: true } },
            organization: { select: { name: true } },
        },
    });
    if (!sub?.currentPeriodEnd) return "no_renewal";
    const renewsOn = istDayOf(sub.currentPeriodEnd);
    return autopayOffEmail({
        businessName: sub.organization.name,
        planName: sub.plan.name,
        lastDay: day(istStartOf(addDays(renewsOn, -1))),
        renewsOn: day(sub.currentPeriodEnd),
        planUrl: await planUrlOf(p.organizationId),
    });
}

/** `AUTOPAY_ENDED` with `collection: "TOKENS"` (U10 sends it): the plan continues. */
export async function autopayEndedToken(p: {
    organizationId: string;
    planName: string;
}): Promise<RenderedEmail | string> {
    const sub = await prisma.subscription.findUnique({
        where: { organizationId: p.organizationId },
        select: {
            currentPeriodEnd: true,
            billingCycle: true,
            organization: { select: { name: true } },
        },
    });
    if (!sub?.currentPeriodEnd) return "no_renewal";
    return autopayEndedTokenEmail({
        businessName: sub.organization.name,
        planName: p.planName,
        renewsOn: day(sub.currentPeriodEnd),
        cycle: sub.billingCycle === "year" ? "year" : "month",
    });
}

/** The `RENEWAL` token variant for a bill to pay (T-3), with a link to pay. */
export async function billDueSoon(
    billId: string,
): Promise<RenderedEmail | string> {
    const bill = await prisma.sarohBill.findUnique({
        where: { id: billId },
        include: {
            plan: { select: { name: true } },
            organization: { select: { name: true } },
        },
    });
    if (bill?.status !== "OPEN" || !bill.payBy) return "paid_since";
    return billDueSoonEmail({
        businessName: bill.organization.name,
        planName: bill.plan.name,
        amount: billAmount(bill.totalPaise, bill.currency),
        inr: bill.currency === "INR",
        payBy: day(bill.payBy),
        payUrl: `${await planUrlOf(bill.organizationId)}#pay`,
    });
}
