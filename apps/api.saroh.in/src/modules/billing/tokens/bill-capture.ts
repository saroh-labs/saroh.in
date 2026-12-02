/**
 * A payment Razorpay captured for a Saroh bill (billing map U4), applied
 * once whichever of confirm, webhook or reconcile brings it first. After
 * money nothing is refused (DEC-068): it is applied, refunded as a double
 * charge, or raised in Needs action, never thrown for a business rule.
 * The invoice is written last, in the same transaction.
 *
 * Commission is queued by the caller after its transaction commits, as
 * the old path's callers of `recordInTx` do. Tokens aren't touched here
 * (U9's `token.confirmed` does that).
 */
import { Logger } from "@nestjs/common";
import type { Prisma, SarohBill } from "@saroh/database";
import { validateCatalog } from "@saroh/pricing-catalog";

import { istStartOf, offerEndFor } from "../bill-dates";
import { raiseBillingActionInTx } from "../billing-actions";
import type { DoubleChargeReason } from "../double-charge";
import { recordDoubleChargeInTx } from "../double-charge";
import { holdPayerOffersInTx } from "../offers";
import { periodBillSchema } from "../period-bill";
import type {
    BillingTokenCapability,
    SubscriptionStatus,
} from "../providers/billing-provider.port";
import type {
    PaymentFacts,
    SarohInvoicesService,
} from "../saroh-invoices.service";
import { assertSubscriptionTransition } from "../subscription-state";
import { holdXactLock } from "../xact-lock";
import { typedCouponEndsOn } from "./bill-inputs";
import {
    billingCycleLock,
    expireBillInTx,
    launchOfferTakenInTx,
    reopenOnTimeInTx,
    takesNewOfferInTx,
} from "./bills";

type Tx = Prisma.TransactionClient;

const logger = new Logger("SarohBillCapture");

export interface CapturedPayment {
    providerOrderId: string;
    providerPaymentId: string;
    amountPaise: number;
    currency: string;
    capturedAt: Date;
    /** When the payer paid, by Razorpay's clock (`created_at`); null when it didn't say. Never `capturedAt`. */
    paidAt?: Date | null;
    method: string | null;
    via: "CONFIRM" | "WEBHOOK" | "RECONCILE";
    /** The payment's money facts, for an export invoice (stage 9). */
    facts?: PaymentFacts;
}

export interface CaptureOutcome {
    outcome:
        | "APPLIED"
        | "ALREADY_APPLIED"
        | "REFUND_CLAIMED"
        | "MISMATCH"
        | "UNMATCHED";
    billId?: string;
    invoiceId?: string;
}

const dayColumn = (day: string) => new Date(`${day}T00:00:00.000Z`);

/** The business's locks, in order, before a bill is paid: payer (a hold), billing-cycle, Subscription, bill. */
async function lockForPaymentInTx(
    tx: Tx,
    bill: Pick<SarohBill, "id" | "organizationId" | "holdsOfferId">,
    now: Date,
) {
    if (bill.holdsOfferId) {
        await holdPayerOffersInTx(tx, bill.organizationId, false, now);
    }
    await holdXactLock(tx, billingCycleLock(bill.organizationId));
    await tx.$queryRaw`SELECT "id" FROM "Subscription" WHERE "organizationId" = ${bill.organizationId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "SarohBill" WHERE "id" = ${bill.id} FOR UPDATE`;
}

/** What the business is told about a refunded capture (billing map U9). */
function refundWords(
    bill: Pick<SarohBill, "status" | "voidReason">,
): DoubleChargeReason {
    if (bill.status === "PAID") return "SAME_PERIOD";
    if (
        bill.status === "VOID" &&
        (bill.voidReason === "CHANGE_OPENED" || bill.voidReason === "REFROZEN")
    ) {
        return "BILL_REPLACED";
    }
    return "BILL_ENDED";
}

/**
 * A captured payment's facts and method, read from Razorpay before the
 * capture's transaction (never a provider call inside one), so confirm and
 * reconcile decide its invoice as the webhook's facts do. Throws as the
 * provider does; the caller then waits and asks again.
 */
export async function capturedFactsOf(
    tokens: Pick<BillingTokenCapability, "paymentFacts">,
    organizationId: string,
    providerPaymentId: string,
): Promise<{
    facts: PaymentFacts;
    method: string | null;
    paidAt: Date | null;
}> {
    const { method, createdAt, ...facts } = await tokens.paymentFacts({
        organizationId,
        providerPaymentId,
    });
    return { facts, method, paidAt: createdAt };
}

/**
 * What Razorpay says paid an order, read as the reconcile reads it (the
 * order, then its payment's facts), outside any transaction. Null while
 * nothing has paid it. Throws as the provider does.
 */
export async function capturedOrderOf(
    tokens: Pick<BillingTokenCapability, "findCharge" | "paymentFacts">,
    order: {
        organizationId: string;
        providerOrderId: string;
        /** Saroh's, for an order whose currency Razorpay didn't say. */
        currency: string;
        method: string | null;
    },
    now: Date,
    via: CapturedPayment["via"],
): Promise<CapturedPayment | null> {
    const found = await tokens.findCharge({
        organizationId: order.organizationId,
        providerOrderId: order.providerOrderId,
    });
    const paymentId = found.providerPaymentId;
    const amountPaise = found.amountPaise;
    if (
        found.status !== "SUCCEEDED" ||
        !paymentId ||
        typeof amountPaise !== "number"
    ) {
        return null;
    }
    const read = await capturedFactsOf(tokens, order.organizationId, paymentId);
    return {
        providerOrderId: order.providerOrderId,
        providerPaymentId: paymentId,
        amountPaise,
        currency: found.currency ?? order.currency,
        capturedAt: now,
        paidAt: read.paidAt,
        method: read.method ?? order.method,
        via,
        facts: read.facts,
    };
}

/** Apply one captured payment to the bill its order was made for. */
export async function applyBillCaptureInTx(
    tx: Tx,
    payment: CapturedPayment,
    invoices: SarohInvoicesService,
): Promise<CaptureOutcome> {
    // 1. No locks: which bill.
    const found = await tx.sarohCharge.findUnique({
        where: { providerOrderId: payment.providerOrderId },
        select: {
            id: true,
            bill: {
                select: { id: true, organizationId: true, holdsOfferId: true },
            },
        },
    });
    if (!found) return { outcome: "UNMATCHED" };

    // 2.
    await lockForPaymentInTx(tx, found.bill, payment.capturedAt);
    await tx.$queryRaw`SELECT "id" FROM "SarohCharge" WHERE "id" = ${found.id} FOR UPDATE`;
    const bill = await tx.sarohBill.findUniqueOrThrow({
        where: { id: found.bill.id },
        include: {
            charges: true,
            sarohInvoice: { select: { id: true, providerPaymentId: true } },
        },
    });
    const charge = await tx.sarohCharge.findUniqueOrThrow({
        where: { id: found.id },
    });
    const captured = {
        status: "CAPTURED",
        providerPaymentId: payment.providerPaymentId,
        method: payment.method,
        finalAt: payment.capturedAt,
    };

    // 3. Already paid by this payment: fill what is missing, nothing else.
    if (bill.status === "PAID") {
        const paidBy =
            bill.sarohInvoice?.providerPaymentId ===
                payment.providerPaymentId ||
            bill.charges.some(
                (c) =>
                    c.status === "CAPTURED" &&
                    c.providerPaymentId === payment.providerPaymentId,
            );
        if (paidBy) {
            if (!charge.providerPaymentId) {
                await tx.sarohCharge.update({
                    where: { id: charge.id },
                    data: captured,
                });
            }
            if (bill.sarohInvoice && !bill.sarohInvoice.providerPaymentId) {
                await tx.sarohInvoice.update({
                    where: { id: bill.sarohInvoice.id },
                    data: { providerPaymentId: payment.providerPaymentId },
                });
            }
            // Applied earlier without the payment's facts (confirm, reconcile): a refusal the
            // facts now show is still raised, so the order of deliveries changes no one's view.
            if (payment.facts) {
                await invoices.refuseBillPaymentInTx(tx, bill, {
                    providerPaymentId: payment.providerPaymentId,
                    facts: payment.facts,
                });
            }
            return {
                outcome: "ALREADY_APPLIED",
                billId: bill.id,
                invoiceId: bill.invoiceId ?? undefined,
            };
        }
    }
    // A checkout is judged by when the payer paid (Razorpay's clock), never by when Saroh
    // got to it: paid after it ran out → ended (it can't take the offer late); paid in time
    // → applied, even once the sweep ended it (`reopenOnTimeInTx`). Unknown → applied as before.
    if (payment.paidAt) {
        if (
            bill.status === "EXPIRED" &&
            (await reopenOnTimeInTx(tx, bill, payment.paidAt))
        ) {
            bill.status = "OPEN";
        } else if (
            bill.status === "OPEN" &&
            (await expireBillInTx(tx, bill.id, payment.paidAt))
        ) {
            bill.status = "EXPIRED";
        }
    }
    // A FIRST bill stops holding the offer once its window passes (`openBillHolds`), unswept or
    // not: taken since by another business of the payer → ended and refunded, never a second offer.
    if (
        bill.status === "OPEN" &&
        bill.kind === "FIRST" &&
        bill.expiresAt &&
        bill.expiresAt <= payment.capturedAt &&
        (await takesNewOfferInTx(tx, bill)) &&
        (await launchOfferTakenInTx(
            tx,
            bill.organizationId,
            payment.capturedAt,
            {
                othersOnly: true,
            },
        )) &&
        (await expireBillInTx(tx, bill.id, payment.capturedAt))
    ) {
        bill.status = "EXPIRED";
    }
    if (bill.status !== "OPEN") {
        // A charge already holding a captured payment keeps it: that one may be what paid the bill.
        if (charge.status !== "CAPTURED") {
            await tx.sarohCharge.update({
                where: { id: charge.id },
                data: captured,
            });
        }
        await recordDoubleChargeInTx(tx, logger, {
            organizationId: bill.organizationId,
            provider: "RAZORPAY",
            // The token path has no provider subscription: the order is what the payment was for.
            providerSubscriptionId: payment.providerOrderId,
            providerPaymentId: payment.providerPaymentId,
            amountPaise: payment.amountPaise,
            reason: `a payment for Saroh bill ${bill.id}, which is ${bill.status.toLowerCase()}`,
            customerReason: refundWords(bill),
        });
        return { outcome: "REFUND_CLAIMED", billId: bill.id };
    }
    if (
        payment.amountPaise !== bill.totalPaise ||
        payment.currency !== bill.currency
    ) {
        await tx.sarohCharge.update({
            where: { id: charge.id },
            data: captured,
        });
        await raiseBillingActionInTx(tx, {
            organizationId: bill.organizationId,
            code: "saroh_bill_amount_mismatch",
            refs: {
                bill: bill.id,
                payment: payment.providerPaymentId,
                order: payment.providerOrderId,
            },
            note: `Razorpay captured a payment for bill ${bill.id} that isn't the bill's amount or currency. The bill stays open and no invoice was written: check the payment in Razorpay, then refund it or invoice it by hand.`,
            dedupeKey: `saroh_bill_amount_mismatch:bill:${bill.id}:payment:${payment.providerPaymentId}`,
        });
        logger.error(
            `saroh_bill_amount_mismatch bill=${bill.id} payment=${payment.providerPaymentId} order=${payment.providerOrderId}`,
        );
        return { outcome: "MISMATCH", billId: bill.id };
    }

    // The invoice would be refused (another currency, an Indian card on an export, export
    // settings unset): asked before any write, so the plan isn't moved for a bill left open.
    if (
        await invoices.refuseBillPaymentInTx(tx, bill, {
            providerPaymentId: payment.providerPaymentId,
            facts: payment.facts,
        })
    ) {
        await tx.sarohCharge.update({
            where: { id: charge.id },
            data: captured,
        });
        logger.error(
            `saroh_bill_invoice_refused bill=${bill.id} payment=${payment.providerPaymentId} order=${payment.providerOrderId} via=${payment.via.toLowerCase()}`,
        );
        return { outcome: "MISMATCH", billId: bill.id };
    }

    // 4. Applied.
    await tx.sarohCharge.update({ where: { id: charge.id }, data: captured });
    const invoiceId = await applyPaidInTx(
        tx,
        bill,
        payment.capturedAt,
        invoices,
        {
            providerPaymentId: payment.providerPaymentId,
            providerAmountPaise: payment.amountPaise,
            facts: payment.facts,
        },
    );
    return {
        outcome: "APPLIED",
        billId: bill.id,
        invoiceId: invoiceId ?? undefined,
    };
}

/** A bill whose total is 0: paid with no charge and no payment. Throws on any other. */
export async function applyFreeBillInTx(
    tx: Tx,
    billId: string,
    now: Date,
    invoices: SarohInvoicesService,
): Promise<string | null> {
    const first = await tx.sarohBill.findUniqueOrThrow({
        where: { id: billId },
        select: { id: true, organizationId: true, holdsOfferId: true },
    });
    await lockForPaymentInTx(tx, first, now);
    const bill = await tx.sarohBill.findUniqueOrThrow({
        where: { id: billId },
    });
    if (bill.totalPaise !== 0) {
        throw new Error(`Bill ${bill.id} has a total to pay; it isn't free`);
    }
    if (bill.status !== "OPEN") return bill.invoiceId;
    return applyPaidInTx(tx, bill, now, invoices, { providerPaymentId: null });
}

/** The writes of a paid bill, the invoice last. */
async function applyPaidInTx(
    tx: Tx,
    bill: SarohBill,
    now: Date,
    invoices: SarohInvoicesService,
    payment: {
        providerPaymentId: string | null;
        providerAmountPaise?: number;
        facts?: PaymentFacts;
    },
): Promise<string | null> {
    const frozen = periodBillSchema.parse(bill.bill);
    const { cycleStart, cycleEnd, anchorDay } = frozen.period;

    // The offer hold becomes the stamp, once.
    if (bill.holdsOfferId) {
        const version = await tx.pricingCatalogVersion.findUniqueOrThrow({
            where: { version: bill.catalogueVersion },
            select: { catalog: true },
        });
        const parsed = validateCatalog(version.catalog);
        const months = parsed.ok ? parsed.catalog.offer?.months : undefined;
        if (months) {
            await tx.subscription.updateMany({
                where: { id: bill.subscriptionId, offerId: null },
                data: {
                    offerId: bill.holdsOfferId,
                    offerEndsAt: dayColumn(offerEndFor(cycleStart, months)),
                    offerStampedAt: now,
                },
            });
        }
    }

    // A typed coupon, stamped once, with what it took off this bill (0 when the offer won the cycle).
    if (bill.couponId) {
        const coupon = await tx.pricingCoupon.findUniqueOrThrow({
            where: { id: bill.couponId },
            select: { months: true },
        });
        const plan = frozen.lines.find((l) => l.ref === "plan");
        await tx.pricingCouponRedemption.createMany({
            data: [
                {
                    couponId: bill.couponId,
                    organizationId: bill.organizationId,
                    subscriptionId: bill.subscriptionId,
                    discountPaise: frozen.applied.coupon
                        ? (plan?.discountPaise ?? 0)
                        : 0,
                    endsAt: dayColumn(
                        typedCouponEndsOn(
                            {
                                cycleStart,
                                cycle: frozen.cycle,
                                stream: frozen.stream,
                                anchorDay,
                            },
                            coupon.months,
                        ),
                    ),
                },
            ],
            skipDuplicates: true,
        });
    }

    await tx.sarohBillAdjustment.updateMany({
        where: { billId: bill.id, consumedAt: null, cancelledAt: null },
        data: { consumedAt: now },
    });

    // The subscription: on tokens, active, and on this bill's cycle.
    const sub = await tx.subscription.findUniqueOrThrow({
        where: { id: bill.subscriptionId },
        select: {
            status: true,
            collection: true,
            currentPeriodEnd: true,
            addonPeriodEnd: true,
        },
    });
    // A REBILL of an older cycle (a lost dispute, U9) never moves the paid-to date back.
    const paidTo = (was: Date | null) => {
        const end = istStartOf(cycleEnd);
        return bill.kind === "REBILL" && was && was > end ? was : end;
    };
    const from = sub.status as SubscriptionStatus;
    // A payment taken is the one way back from CANCELLED (DEC-164); never refused after money.
    if (from !== "CANCELLED") assertSubscriptionTransition(from, "ACTIVE");
    const checkout = bill.kind === "FIRST" || bill.kind === "CHANGE";
    const yearlyPlan = bill.stream === "PLAN" && bill.cycle === "year";
    const data: Prisma.SubscriptionUncheckedUpdateInput = {
        collection: sub.collection ?? "TOKENS",
        provider: "RAZORPAY",
        status: "ACTIVE",
    };
    if (bill.stream === "PLAN") {
        Object.assign(data, {
            currentPeriodEnd: paidTo(sub.currentPeriodEnd),
            anchorDay,
            paymentDueUntil: null,
        });
        if (checkout) {
            Object.assign(data, {
                planId: bill.planId,
                billingCycle: bill.cycle,
                pendingPlanId: null,
                pendingFrom: null,
                cancelAtPeriodEnd: false,
                freeChosenAt: null,
            });
        }
    } else {
        Object.assign(data, {
            addonPeriodEnd: paidTo(sub.addonPeriodEnd),
            addonAnchorDay: anchorDay,
            addonPaymentDueUntil: null,
        });
    }
    await tx.subscription.update({ where: { id: bill.subscriptionId }, data });

    // A checkout's holdings become the business's; a yearly plan's packs stay for their own cycle.
    if (checkout && !yearlyPlan) {
        const held = frozen.lines.filter(
            (l) => l.kind === "CHARGE" && l.ref !== "plan",
        );
        await tx.subscriptionAddon.deleteMany({
            where: {
                subscriptionId: bill.subscriptionId,
                addonId: { notIn: held.map((l) => l.ref) },
            },
        });
        for (const l of held) {
            await tx.subscriptionAddon.upsert({
                where: {
                    subscriptionId_addonId: {
                        subscriptionId: bill.subscriptionId,
                        addonId: l.ref,
                    },
                },
                create: {
                    organizationId: bill.organizationId,
                    subscriptionId: bill.subscriptionId,
                    addonId: l.ref,
                    quantity: l.quantity,
                },
                update: { quantity: l.quantity, pendingQuantity: null },
            });
        }
    }

    return invoices.invoiceFromBillInTx(tx, bill.id, {
        providerPaymentId: payment.providerPaymentId,
        providerAmountPaise: payment.providerAmountPaise ?? null,
        paidAt: now,
        facts: payment.facts,
    });
}
