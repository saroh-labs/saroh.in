/**
 * An operator's autopay and pay-link actions on a business billed by
 * Saroh's own bills (billing map U10): Cancel autopay (the plan goes on,
 * the next renewal is a bill to pay) and Send pay link (a fresh link for
 * an open bill). Orchestration on U7/U8/U9's functions; each writes its
 * admin ledger row in the same transaction. No provider call here: U9's
 * `billing.token.cancel` job cancels the token at Razorpay after commit.
 *
 * Lock order (README): `billing-cycle` → Subscription → bills → mandates.
 * The caller has checked the actor and their business.
 */
import { ConflictException, HttpException, HttpStatus } from "@nestjs/common";
import type { Prisma } from "@saroh/database";

import { enqueueBillingEmail } from "../billing/billing-email.job";
import { toPayLinkInTx } from "../billing/tokens/bill-to-pay";
import { lockSubInTx, openBillsInTx } from "../billing/tokens/token-moves";
import {
    currentTokenInTx,
    failPendingSetupInTx,
    markTokenForCancelInTx,
} from "../billing/tokens/tokens";
import { AdminAuditOutcome, createAdminAuditData } from "./admin-audit.service";
import { chargeInFlightInTx } from "./admin-bill-adjustments";
import { AdminPermission } from "./admin-permissions";

type Tx = Prisma.TransactionClient;

export const COLLECTING_NOTHING_TO_SEND =
    "A renewal is being collected by autopay; there's nothing to send.";
export const COLLECTING_TRY_LATER =
    "A renewal is being collected by autopay. Try again once it has gone through.";

/**
 * Cancel autopay on tokens (switch point 8, admin half): the current token
 * is marked for cancel (`STAFF`, U9 cancels it at Razorpay), a setup in
 * progress fails, an autopay renewal bill becomes a bill to pay
 * (`AUTOPAY_OFF`), and the business is told its plan continues. The plan
 * does not move to Free.
 */
export async function endTokenAutopayInTx(
    tx: Tx,
    input: {
        actorUserId: string;
        organizationId: string;
        subscriptionId: string;
        planName: string;
        reason: string;
        now: Date;
    },
): Promise<{ ok: true; changed: boolean; effectiveAt: null }> {
    const { organizationId, now } = input;
    await lockSubInTx(tx, organizationId);
    const { current, pending } = await currentTokenInTx(tx, organizationId);
    if (!current && !pending) {
        return { ok: true, changed: false, effectiveAt: null };
    }
    if (await chargeInFlightInTx(tx, organizationId)) {
        throw new ConflictException(COLLECTING_TRY_LATER);
    }
    if (current) {
        await markTokenForCancelInTx(tx, current.id, "STAFF", now);
    }
    if (pending) {
        await failPendingSetupInTx(tx, pending.id, "setup_abandoned", now);
    }
    for (const bill of await openBillsInTx(tx, organizationId)) {
        if (bill.kind === "RENEWAL" && bill.collectBy === "AUTOPAY") {
            await toPayLinkInTx(tx, bill.id, "AUTOPAY_OFF", now);
        }
    }
    const token = current ?? pending;
    await tx.adminAuditEvent.create({
        data: createAdminAuditData({
            actorUserId: input.actorUserId,
            permission: AdminPermission.SarohBillingAct,
            action: "billing.autopay.ended",
            targetType: "subscription",
            targetId: input.subscriptionId,
            organizationId,
            reason: input.reason,
            outcome: AdminAuditOutcome.Success,
            metadata: {
                collection: "TOKENS",
                mandateId: token?.id ?? null,
                displayHint: token?.displayHint ?? null,
            },
        }),
    });
    await enqueueBillingEmail(tx, {
        kind: "AUTOPAY_ENDED",
        organizationId,
        subscriptionId: input.subscriptionId,
        planName: input.planName,
        endsAt: now.toISOString(),
        collection: "TOKENS",
    });
    return { ok: true, changed: true, effectiveAt: null };
}

export const NO_BILL_TO_PAY = "There's no bill to pay for this business.";
export const LINK_SENT_RECENTLY =
    "A link for this bill was sent less than an hour ago.";

const HOUR_MS = 60 * 60 * 1000;

/**
 * Send pay link: U8's bill-to-pay email for an OPEN bill paid by link,
 * again. The email mints a fresh single-bill link and replaces the bill's
 * hash, so the older link stops working (one live link per bill, owner 29
 * Nov); `payBy` and `dueAt` never change. At most once an hour per bill.
 */
export async function sendPayLinkInTx(
    tx: Tx,
    input: { actorUserId: string; billId: string; reason: string; now: Date },
): Promise<{ ok: true; sentAt: string }> {
    const { billId, now } = input;
    const first = await tx.sarohBill.findUnique({
        where: { id: billId },
        select: { organizationId: true },
    });
    if (!first) throw new ConflictException(NO_BILL_TO_PAY);
    const { organizationId } = first;
    await lockSubInTx(tx, organizationId);
    await tx.$queryRaw`SELECT "id" FROM "SarohBill" WHERE "id" = ${billId} FOR UPDATE`;
    const bill = await tx.sarohBill.findUniqueOrThrow({
        where: { id: billId },
    });
    // 1–2.
    if (bill.status !== "OPEN" || bill.collectBy !== "PAY_LINK") {
        throw new ConflictException(NO_BILL_TO_PAY);
    }
    if (await chargeInFlightInTx(tx, organizationId)) {
        throw new ConflictException(COLLECTING_NOTHING_TO_SEND);
    }
    // 3.
    const recent = await tx.adminAuditEvent.count({
        where: {
            action: "billing.paylink.sent",
            targetType: "saroh_bill",
            targetId: billId,
            createdAt: { gt: new Date(now.getTime() - HOUR_MS) },
        },
    });
    if (recent > 0) {
        throw new HttpException(
            { message: LINK_SENT_RECENTLY },
            HttpStatus.TOO_MANY_REQUESTS,
        );
    }
    // 4. U8's email, as it would say it now; a new `stage` so the job sends it again.
    const due = bill.payBy !== null && now >= bill.payBy;
    await enqueueBillingEmail(tx, {
        kind: "BILL_TO_PAY",
        organizationId,
        billId,
        moment: due ? "RENEWAL_DAY" : "OPENED",
        stage: now.getTime(),
    });
    // 5.
    await tx.adminAuditEvent.create({
        data: createAdminAuditData({
            actorUserId: input.actorUserId,
            permission: AdminPermission.SarohBillingAct,
            action: "billing.paylink.sent",
            targetType: "saroh_bill",
            targetId: billId,
            organizationId,
            reason: input.reason,
            outcome: AdminAuditOutcome.Success,
            metadata: { billId, dueAt: bill.dueAt?.toISOString() ?? null },
        }),
    });
    return { ok: true, sentAt: now.toISOString() };
}
