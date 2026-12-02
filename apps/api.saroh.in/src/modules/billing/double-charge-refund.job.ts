import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Job } from "@saroh/database";
import { prisma } from "@saroh/database";

import { RAZORPAY_AUTHORISATION_MINIMUM_CENTS } from "../payments/providers/razorpay-mandates";
import { enqueueBillingEmail } from "./billing-email.job";
import {
    addBillingNoteInTx,
    BILLING_NOTE_AUTHOR,
    raiseBillingOpsNoticeInTx,
} from "./billing-ops-notice";
import { recordRefundInTx } from "./billing-refunds";
import type { DoubleChargeRefundPayload } from "./double-charge";
import {
    providerName,
    refundDoneKey,
    REFUNDED_AUDIT_ACTION,
    rupees,
} from "./double-charge";
import type { BillingProviderFactory } from "./providers/billing-provider.port";
import {
    BILLING_PROVIDER_FACTORY,
    BillingProviderError,
} from "./providers/billing-provider.port";

/**
 * `billing.refund.double-charge` (DEC-164): gives a double charge back in
 * full through the provider (`ProviderRefundCapability`; Razorpay reads the
 * payment first and answers with a refund already made, so a repeat never
 * refunds twice). Queued once per payment by `recordDoubleChargeInTx`.
 *
 * - Refunded: a second audit row (a run that finds it does nothing more),
 *   the log `billing_double_charge_refunded`, one `DOUBLE_CHARGE_REFUNDED`
 *   email to the people who manage billing, and a note on the business so
 *   the owner sees it too.
 * - Refused (a 4xx: it would answer the same again): never retried. The
 *   owner gets a note to refund it by hand, quoting the provider's words,
 *   and an ERROR log.
 * - Not answered (a 5xx, the network): retried by the queue with its
 *   backoff, each failure logged at ERROR; the last try leaves the same
 *   note.
 */
@Injectable()
export class DoubleChargeRefundHandler {
    private readonly logger = new Logger(DoubleChargeRefundHandler.name);

    constructor(
        @Inject(BILLING_PROVIDER_FACTORY)
        private readonly providers: BillingProviderFactory,
    ) {}

    readonly handle = async (job: Job): Promise<void> => {
        const p = job.payload as Partial<DoubleChargeRefundPayload> | null;
        const organizationId = job.organizationId;
        if (!p?.provider || !p.providerPaymentId || !organizationId) {
            this.logger.error(`billing_refund_bad_payload job=${job.id}`);
            return;
        }
        const { provider, providerPaymentId } = p;
        const done = await prisma.adminAuditEvent.findUnique({
            where: {
                idempotencyKey: refundDoneKey(provider, providerPaymentId),
            },
            select: { id: true },
        });
        if (done) return;

        const where = providerName(provider);
        const refs = {
            provider,
            payment: providerPaymentId,
            subscription: p.providerSubscriptionId,
        };
        const owed =
            typeof p.amountPaise === "number"
                ? ` (${rupees(p.amountPaise)})`
                : "";
        // Set up autopay's ₹1 check (DEC-064): refunded quietly, never "charged twice".
        const check = p.customerReason === "AUTOPAY_CHECK";
        const checkWords = `the ${rupees(RAZORPAY_AUTHORISATION_MINIMUM_CENTS.UPI ?? 0)} autopay check`;

        // The payment a bill was paid with is never a double charge, whatever queued it.
        const paid =
            (await prisma.sarohInvoice.findFirst({
                where: { providerPaymentId },
                select: { id: true },
            })) ??
            (await prisma.sarohCharge.findFirst({
                where: {
                    providerPaymentId,
                    status: "CAPTURED",
                    bill: { status: "PAID" },
                },
                select: { id: true },
            }));
        if (paid) {
            this.logger.error(
                `billing_double_charge_refund_refused_paid org=${organizationId} payment=${providerPaymentId}`,
            );
            await prisma.$transaction((tx) =>
                raiseBillingOpsNoticeInTx(tx, this.logger, {
                    code: "billing_double_charge_refund_given_up",
                    organizationId,
                    refs,
                    note: `Payment ${providerPaymentId}${owed} in ${where} was queued for a refund but it paid a Saroh bill, so it wasn't refunded. Check it in ${where}; refund it by hand only if it really was charged twice.`,
                }),
            );
            return;
        }

        const refunds = this.providers.get(provider).refunds;
        let refund: { providerRefundId: string; amountPaise: number | null };
        try {
            if (!refunds) {
                throw new BillingProviderError(
                    "REFUSED",
                    `${where} can't refund through Saroh`,
                    `${where} can't refund through Saroh`,
                );
            }
            refund = await refunds.refundPayment({
                providerPaymentId,
                reference: `refund:${providerPaymentId}`,
                organizationId,
                providerSubscriptionId: p.providerSubscriptionId ?? null,
                reason: "double_charge",
            });
        } catch (error) {
            const refused =
                error instanceof BillingProviderError &&
                error.kind === "REFUSED";
            const attempt = job.attempts + 1;
            const last = refused || attempt >= job.maxAttempts;
            const message =
                error instanceof Error ? error.message : "unknown error";
            this.logger.error(
                `billing_double_charge_refund_failed org=${organizationId} payment=${providerPaymentId} attempt=${attempt}/${job.maxAttempts}${refused ? " refused" : ""}: ${message}`,
            );
            if (last) {
                const said =
                    error instanceof BillingProviderError
                        ? (error.said ?? message)
                        : message;
                const why = refused
                    ? `the automatic refund was refused (${said})`
                    : `the automatic refund didn't go through after ${attempt} tries (${message})`;
                await prisma.$transaction((tx) =>
                    raiseBillingOpsNoticeInTx(tx, this.logger, {
                        code: "billing_double_charge_refund_given_up",
                        organizationId,
                        refs,
                        note: check
                            ? `Refund payment ${providerPaymentId} (${checkWords}) in ${where} by hand. Its autopay setup is unaffected.`
                            : `Refund payment ${providerPaymentId}${owed} in ${where} by hand: ${why}. It charged the business twice (${p.reason ?? "charged twice"}). Its autopay has been stopped. Tell the business once it is refunded.`,
                    }),
                );
            }
            if (refused) return;
            throw error;
        }

        const amountPaise = refund.amountPaise ?? p.amountPaise ?? null;
        await prisma.$transaction(async (tx) => {
            // Kept by its id (DEC-166), whether or not this run is the one
            // that tells: the refund webhook moves its status on.
            await recordRefundInTx(tx, this.logger, {
                provider,
                kind: "REFUND",
                providerRefundId: refund.providerRefundId,
                providerPaymentId,
                amountPaise,
                status: "PENDING",
                reason: p.reason ?? "Charged twice",
                source: "AUTO",
                organizationId,
            });
            const written = await tx.adminAuditEvent.createMany({
                data: [
                    {
                        actorUserId: BILLING_NOTE_AUTHOR,
                        permission: "system",
                        action: REFUNDED_AUDIT_ACTION,
                        targetType: "payment",
                        targetId: providerPaymentId,
                        organizationId,
                        reason: check
                            ? "Autopay check refunded (DEC-064)"
                            : (p.reason ?? null),
                        outcome: "SUCCESS",
                        idempotencyKey: refundDoneKey(
                            provider,
                            providerPaymentId,
                        ),
                        metadata: {
                            provider,
                            providerRefundId: refund.providerRefundId,
                            amountPaise,
                        },
                    },
                ],
                skipDuplicates: true,
            });
            if (written.count === 0) return;
            if (check) {
                await addBillingNoteInTx(tx, {
                    organizationId,
                    refs: { ...refs, refund: refund.providerRefundId },
                    note: `Refunded payment ${providerPaymentId} (${checkWords}) in ${where} automatically, refund ${refund.providerRefundId} (DEC-064). Nothing to do.`,
                });
                return;
            }
            await enqueueBillingEmail(tx, {
                kind: "DOUBLE_CHARGE_REFUNDED",
                organizationId,
                providerPaymentId,
                amountPaise,
                // A Saroh bill paid after it was replaced or closed (U9).
                ...(p.customerReason === "BILL_REPLACED" ||
                p.customerReason === "BILL_ENDED"
                    ? { customerReason: p.customerReason }
                    : {}),
            });
            await addBillingNoteInTx(tx, {
                organizationId,
                refs: { ...refs, refund: refund.providerRefundId },
                note: `Refunded payment ${providerPaymentId}${
                    typeof amountPaise === "number"
                        ? ` (${rupees(amountPaise)})`
                        : ""
                } in ${where} automatically, refund ${refund.providerRefundId}: it charged the business twice (${p.reason ?? "charged twice"}). The people who manage its billing have been emailed. Nothing to do.`,
            });
        });
        this.logger.warn(
            `billing_double_charge_refunded org=${organizationId} payment=${providerPaymentId} refund=${refund.providerRefundId}`,
        );
    };
}
