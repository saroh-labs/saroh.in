/**
 * Set up autopay's ₹1 check captured (billing map U16, DEC-064). Beside
 * `token-confirm.ts`, which re-exports it; U9's webhook and reconcile call
 * it too, for a captured payment on a setup order with no bill.
 */
import { Logger } from "@nestjs/common";
import type { Prisma } from "@saroh/database";

import { RAZORPAY_AUTHORISATION_MINIMUM_CENTS } from "../../payments/providers/razorpay-mandates";
import { raiseBillingActionInTx } from "../billing-actions";
import { recordDoubleChargeInTx } from "../double-charge";
import { TOKEN_PROVIDER } from "./tokens";

const logger = new Logger("TokenCheck");

/**
 * A payment captured on Set up autopay's ₹1 check (U16; also U9's webhook
 * and reconcile for a setup order with no bill): noted once on its token
 * row and claimed for its refund once (DEC-064), whatever its amount. No
 * bill, no subscription write: the mandate is the only row locked.
 */
export async function applyMandateCheckCaptureInTx(
    tx: Prisma.TransactionClient,
    payment: {
        providerOrderId: string;
        providerPaymentId: string;
        amountPaise: number;
        currency: string;
    },
): Promise<"REFUND_CLAIMED" | "UNMATCHED"> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "SarohMandate" WHERE "provider" = ${TOKEN_PROVIDER} AND "setupOrderId" = ${payment.providerOrderId} FOR UPDATE`;
    const mandate = rows[0]
        ? await tx.sarohMandate.findUnique({ where: { id: rows[0].id } })
        : null;
    if (!mandate || mandate.setupBillId) return "UNMATCHED";
    const expected =
        RAZORPAY_AUTHORISATION_MINIMUM_CENTS[mandate.method as "UPI" | "CARD"];
    if (payment.amountPaise !== expected || payment.currency !== "INR") {
        await raiseBillingActionInTx(tx, {
            organizationId: mandate.organizationId,
            code: "saroh_bill_amount_mismatch",
            refs: {
                mandate: mandate.id,
                payment: payment.providerPaymentId,
                order: payment.providerOrderId,
            },
            note: `Razorpay captured a payment on autopay check ${mandate.id} that isn't the check's amount or currency. It is refunded in full anyway; check the payment in Razorpay.`,
            dedupeKey: `saroh_bill_amount_mismatch:mandate:${mandate.id}:payment:${payment.providerPaymentId}`,
        });
        logger.error(
            `saroh_bill_amount_mismatch mandate=${mandate.id} payment=${payment.providerPaymentId} order=${payment.providerOrderId}`,
        );
    }
    await tx.sarohMandate.updateMany({
        where: { id: mandate.id, setupCheckPaymentId: null },
        data: { setupCheckPaymentId: payment.providerPaymentId },
    });
    await recordDoubleChargeInTx(tx, logger, {
        organizationId: mandate.organizationId,
        provider: TOKEN_PROVIDER,
        providerSubscriptionId: payment.providerOrderId,
        providerPaymentId: payment.providerPaymentId,
        amountPaise: payment.amountPaise,
        reason: "Autopay check (DEC-064)",
        customerReason: "AUTOPAY_CHECK",
    });
    return "REFUND_CLAIMED";
}
