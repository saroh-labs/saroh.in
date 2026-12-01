/**
 * An operator's one-time credit or charge on a business's next Saroh bill
 * (billing map U10, R11). Orchestration only, on U4/U5's functions: the
 * next bill comes from `nextBillOf`, the line from `periodBill` (the
 * business sees "Credit from Saroh" or "Charge from Saroh"), the bill
 * re-frozen with `refreezeOpenBillsInTx`. The row and its admin ledger
 * entry are written in one transaction.
 *
 * Lock order (README): `billing-cycle` → Subscription → bills →
 * adjustments. The caller has checked the actor and their business.
 */
import { randomUUID } from "node:crypto";

import {
    BadRequestException,
    ConflictException,
    NotFoundException,
} from "@nestjs/common";
import type { Prisma, PrismaClient } from "@saroh/database";

import { moneyWordsMinor } from "../../common/words-format";
import type { IstDay } from "../billing/bill-dates";
import { daysBetween, istDayOf } from "../billing/bill-dates";
import { periodBill } from "../billing/period-bill";
import { billInputsInTx } from "../billing/tokens/bill-inputs";
import { chargeInFlight } from "../billing/tokens/bill-state";
import { refreezeOpenBillsInTx } from "../billing/tokens/bills";
import { collectionOf } from "../billing/tokens/collection";
import type { NextBill } from "../billing/tokens/next-bill";
import { nextBillOf } from "../billing/tokens/next-bill";
import { lockSubInTx } from "../billing/tokens/token-moves";
import { currentTokenInTx } from "../billing/tokens/tokens";
import { AdminAuditOutcome, createAdminAuditData } from "./admin-audit.service";
import { AdminPermission } from "./admin-permissions";

type Tx = Prisma.TransactionClient;

/** A charge saved this close to its bill's renewal waits a cycle when it would pass the token. */
export const NEAR_RENEWAL_DAYS = 7;

export const NOT_ON_TOKENS =
    "This business isn't billed by Saroh's autopay yet, so there's no next bill to add to.";
export const NO_NEXT_BILL =
    "There's no next bill for this business, so there's nothing to add to.";
export const RENEWAL_COLLECTING_LINE =
    "A renewal is being collected; this line is already on it.";

export interface AdjustmentInput {
    actorUserId: string;
    organizationId: string;
    direction: "CREDIT" | "CHARGE";
    amountPaise: number;
    reason: string;
    now: Date;
}

export interface AdjustmentAnswer {
    ok: true;
    adjustmentId: string;
    appliesTo: { billId: string | null; cycleStart: IstDay };
    refrozen: boolean;
    waitsForNextBill: boolean;
}

/** `nextBillOf` on this transaction, so it reads what the locks hold. */
function onTx(tx: Tx): Parameters<typeof nextBillOf>[0] {
    return {
        subscription: tx.subscription,
        sarohBill: tx.sarohBill,
        sarohMandate: tx.sarohMandate,
        $transaction: ((fn: (t: Tx) => unknown) =>
            fn(tx)) as unknown as PrismaClient["$transaction"],
    };
}

/** The bill an adjustment lands on: whichever stream renews first (owner, 29 Nov). */
export async function nextBillInTx(
    tx: Tx,
    organizationId: string,
    now: Date,
): Promise<(NextBill & { stream: "PLAN" | "ADDONS" }) | null> {
    const { plan, addons } = await nextBillOf(onTx(tx), organizationId, now);
    if (addons && (!plan || addons.renewsOn < plan.renewsOn)) {
        return { ...addons, stream: "ADDONS" };
    }
    return plan ? { ...plan, stream: "PLAN" } : null;
}

/** Whether any of the business's charges is being collected (`chargeInFlight`). */
export async function chargeInFlightInTx(
    tx: Tx,
    organizationId: string,
): Promise<boolean> {
    const open = await tx.sarohCharge.findMany({
        where: {
            organizationId,
            status: { in: ["CREATED", "ORDERED", "DEBITING", "UNKNOWN"] },
            bill: { status: "OPEN" },
        },
        select: { kind: true, status: true },
    });
    return open.some(chargeInFlight);
}

/** Add a credit or charge (spec "Add credit or charge" steps 2–7). */
export async function addAdjustmentInTx(
    tx: Tx,
    input: AdjustmentInput,
): Promise<AdjustmentAnswer> {
    const { organizationId, direction, amountPaise, now } = input;
    // 2.
    const sub = await lockSubInTx(tx, organizationId);
    if (collectionOf(sub) !== "TOKENS" || sub.status === "CANCELLED") {
        throw new ConflictException(NOT_ON_TOKENS);
    }
    const next = await nextBillInTx(tx, organizationId, now);
    if (!next) throw new ConflictException(NO_NEXT_BILL);
    // 3. The edition's money is the bill's.
    const currency = next.currency;

    // 4. A credit never passes the next bill's total before credits.
    if (direction === "CREDIT") {
        const cap = next.totals.subtotalPaise - next.totals.discountPaise;
        const waiting = await tx.sarohBillAdjustment.aggregate({
            where: {
                organizationId,
                direction: "CREDIT",
                consumedAt: null,
                cancelledAt: null,
            },
            _sum: { amountPaise: true },
        });
        if ((waiting._sum.amountPaise ?? 0) + amountPaise > cap) {
            throw new BadRequestException(
                `A credit can't be more than the next bill (${moneyWordsMinor(cap, currency)}).`,
            );
        }
    }

    // 5. A charge close to renewal that would pass the token waits a cycle.
    const notBeforeCycleStart =
        direction === "CHARGE"
            ? await chargeWaitsUntil(tx, organizationId, next, amountPaise, now)
            : null;

    // 6. The ledger is append-only, so the row's id is chosen first.
    const adjustmentId = randomUUID();
    const audit = await tx.adminAuditEvent.create({
        data: createAdminAuditData({
            actorUserId: input.actorUserId,
            permission: AdminPermission.SarohBillingAct,
            action: "billing.adjustment.added",
            targetType: "saroh_bill_adjustment",
            targetId: adjustmentId,
            organizationId,
            reason: input.reason,
            outcome: AdminAuditOutcome.Success,
            metadata: {
                before: null,
                after: { direction, amountPaise, notBeforeCycleStart },
            },
        }),
        select: { id: true },
    });
    const row = await tx.sarohBillAdjustment.create({
        data: {
            id: adjustmentId,
            organizationId,
            direction,
            amountPaise,
            currency,
            reason: input.reason,
            createdByUserId: input.actorUserId,
            auditEventId: audit.id,
            notBeforeCycleStart: notBeforeCycleStart
                ? new Date(`${notBeforeCycleStart}T00:00:00.000Z`)
                : null,
        },
        select: { id: true },
    });

    // 7. The open renewal bill carries it now, unless it is being collected.
    const openBill = next.billId
        ? await tx.sarohBill.findUnique({
              where: { id: next.billId },
              include: { charges: true },
          })
        : null;
    const collecting = openBill?.charges.some(chargeInFlight) ?? false;
    let refrozen = false;
    if (openBill && !collecting && !notBeforeCycleStart) {
        refrozen =
            (await refreezeOpenBillsInTx(tx, organizationId, now)).length > 0;
    }
    const claimed = await tx.sarohBillAdjustment.findUniqueOrThrow({
        where: { id: row.id },
        select: { billId: true },
    });
    return {
        ok: true,
        adjustmentId: row.id,
        appliesTo: {
            billId: claimed.billId,
            cycleStart: notBeforeCycleStart ?? next.renewsOn,
        },
        refrozen,
        waitsForNextBill: collecting || notBeforeCycleStart !== null,
    };
}

/**
 * PLAN U8's rule: a charge saved within 7 days of its bill's renewal that
 * would take that bill above the current token's limit is not billed
 * before the cycle after. Priced by `periodBill` with the charge added.
 */
async function chargeWaitsUntil(
    tx: Tx,
    organizationId: string,
    next: NextBill & { stream: "PLAN" | "ADDONS" },
    amountPaise: number,
    now: Date,
): Promise<IstDay | null> {
    if (daysBetween(istDayOf(now), next.renewsOn) > NEAR_RENEWAL_DAYS) {
        return null;
    }
    const { current } = await currentTokenInTx(tx, organizationId);
    if (!current) return null;
    const { input } = await billInputsInTx(tx, {
        organizationId,
        kind: "RENEWAL",
        stream: next.stream,
        now,
    });
    // The bill as frozen holds its claimed adjustments; the input lacks them.
    const claimed = next.billId
        ? await tx.sarohBillAdjustment.findMany({
              where: { billId: next.billId, cancelledAt: null },
          })
        : [];
    const pb = periodBill({
        ...input,
        adjustments: [
            ...input.adjustments,
            ...claimed.map((a) => ({
                id: a.id,
                direction: a.direction as "CREDIT" | "CHARGE",
                amountPaise: a.amountPaise,
                currency: a.currency,
            })),
            {
                id: "new",
                direction: "CHARGE",
                amountPaise,
                currency: next.currency,
            },
        ],
    });
    return pb.totals.totalPaise > current.maxAmountPaise
        ? pb.period.cycleEnd
        : null;
}

/** Withdraw an adjustment before a paid bill used it. */
export async function cancelAdjustmentInTx(
    tx: Tx,
    input: {
        actorUserId: string;
        adjustmentId: string;
        reason: string;
        now: Date;
    },
): Promise<{ ok: true; changed: boolean }> {
    const first = await tx.sarohBillAdjustment.findUnique({
        where: { id: input.adjustmentId },
        select: { organizationId: true },
    });
    if (!first) throw new NotFoundException("Adjustment not found");
    const { organizationId } = first;
    await lockSubInTx(tx, organizationId);
    await tx.$queryRaw`SELECT "id" FROM "SarohBillAdjustment" WHERE "id" = ${input.adjustmentId} FOR UPDATE`;
    const adj = await tx.sarohBillAdjustment.findUniqueOrThrow({
        where: { id: input.adjustmentId },
        include: { bill: { include: { charges: true } } },
    });
    if (adj.cancelledAt) return { ok: true, changed: false };
    if (adj.consumedAt) {
        const invoice = adj.billId
            ? await tx.sarohInvoice.findFirst({
                  where: { billId: adj.billId },
                  select: { number: true },
              })
            : null;
        const what = adj.direction === "CREDIT" ? "credit" : "charge";
        throw new ConflictException(
            `This ${what} was already used on invoice ${invoice?.number ?? "issued for its bill"}.`,
        );
    }
    const open = adj.bill?.status === "OPEN" ? adj.bill : null;
    if (open?.charges.some(chargeInFlight)) {
        throw new ConflictException(RENEWAL_COLLECTING_LINE);
    }
    await tx.sarohBillAdjustment.update({
        where: { id: adj.id },
        data: { cancelledAt: input.now, cancelledByUserId: input.actorUserId },
    });
    if (open) await refreezeOpenBillsInTx(tx, organizationId, input.now);
    await tx.adminAuditEvent.create({
        data: createAdminAuditData({
            actorUserId: input.actorUserId,
            permission: AdminPermission.SarohBillingAct,
            action: "billing.adjustment.cancelled",
            targetType: "saroh_bill_adjustment",
            targetId: adj.id,
            organizationId,
            reason: input.reason,
            outcome: AdminAuditOutcome.Success,
            metadata: {
                before: {
                    direction: adj.direction,
                    amountPaise: adj.amountPaise,
                    billId: adj.billId,
                },
                after: null,
            },
        }),
    });
    return { ok: true, changed: true };
}
