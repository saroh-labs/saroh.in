/**
 * The token path's changes that charge nothing (billing map U7): a
 * downgrade or a removal at the cycle start, a move to Free, Ask AI's
 * packs granted and taken back, a switch of billing profile, a profile's
 * edit. (Closing and a profile switch are in `business-closing.ts` and
 * `profile-switch.ts`, beside the old path, so neither imports the other.) Each runs on its caller's transaction
 * under `billing-cycle` → Subscription → bills → mandates; none calls
 * Razorpay (a token marked for cancel is cancelled by U9's job).
 */
import { Logger } from "@nestjs/common";
import type { Prisma } from "@saroh/database";
import { outsideOrgContext, prisma, runInOrgContext } from "@saroh/database";

import { settleFreeLimitInTx } from "../../organizations/free-business";
import type { IstDay } from "../bill-dates";
import { istDayOf } from "../bill-dates";
import { holdXactLock } from "../xact-lock";
import { chargeInFlight } from "./bill-state";
import {
    billingCycleLock,
    refreezeOpenBillsInTx,
    RenewalInFlight,
    voidBillInTx,
} from "./bills";
import { renewalChooserInTx } from "./renewal-chooser";
import type { TokenCancelReason } from "./tokens";
import {
    currentTokenInTx,
    failPendingSetupInTx,
    markTokenForCancelInTx,
} from "./tokens";

type Tx = Prisma.TransactionClient;

const logger = new Logger("TokenMoves");

/** `billing-cycle`, then the Subscription row; returns the row. */
export async function lockSubInTx(tx: Tx, organizationId: string) {
    await holdXactLock(tx, billingCycleLock(organizationId));
    await tx.$queryRaw`SELECT "id" FROM "Subscription" WHERE "organizationId" = ${organizationId} FOR UPDATE`;
    return tx.subscription.findUniqueOrThrow({
        where: { organizationId },
        include: { addons: true },
    });
}

/** The business's OPEN bills with their charges. */
export const openBillsInTx = (tx: Tx, organizationId: string) =>
    tx.sarohBill.findMany({
        where: { organizationId, status: "OPEN" },
        include: { charges: true },
        orderBy: { createdAt: "asc" },
    });

/**
 * The plan's renewal bill whose charge is with Razorpay: a change at the
 * cycle start can't touch it, so it lands on the cycle after (board 13).
 */
export function collectingRenewal<
    B extends {
        kind: string;
        stream: string;
        charges: { kind: string; status: string }[];
    },
>(open: B[]): B | undefined {
    return open.find(
        (b) =>
            b.kind === "RENEWAL" &&
            b.stream === "PLAN" &&
            b.charges.some(chargeInFlight),
    );
}

/** Autopay ends for this business: the current token marked, a setup failed. */
export async function endTokensInTx(
    tx: Tx,
    organizationId: string,
    reason: TokenCancelReason,
    now: Date,
): Promise<number> {
    const { current, pending } = await currentTokenInTx(tx, organizationId);
    if (pending) {
        await failPendingSetupInTx(tx, pending.id, "setup_abandoned", now);
    }
    return current &&
        (await markTokenForCancelInTx(tx, current.id, reason, now))
        ? 1
        : 0;
}

/**
 * A downgrade (`planRowId`, the cheaper plan's live row) or a removal
 * (`addonId`, `quantity` below what is held; equal clears a removal
 * asked earlier), at the cycle start (R3). The OPEN renewal bill with no
 * charge is re-frozen so it already shows the lower bill; the token is
 * kept (R15). Returns the cycle start it lands on: the renewal's, or the
 * one after when that renewal's charge is already with Razorpay.
 */
export async function scheduleChangeInTx(
    tx: Tx,
    organizationId: string,
    change: { planRowId: string } | { addonId: string; quantity: number },
    now: Date,
): Promise<IstDay | null> {
    const sub = await lockSubInTx(tx, organizationId);
    if ("planRowId" in change) {
        await tx.subscription.update({
            where: { id: sub.id },
            data: {
                pendingPlanId: change.planRowId,
                pendingFrom: sub.currentPeriodEnd,
            },
        });
    } else {
        const held = sub.addons.find((a) => a.addonId === change.addonId);
        if (held) {
            await tx.subscriptionAddon.update({
                where: { id: held.id },
                data: {
                    pendingQuantity:
                        change.quantity === held.quantity
                            ? null
                            : change.quantity,
                },
            });
        }
    }
    // Collected as a renewal is (U8): a year-end merge may be autopay now.
    await refreezeOpenBillsInTx(
        tx,
        organizationId,
        now,
        await renewalChooserInTx(tx, organizationId, now),
    );
    const collecting = collectingRenewal(
        await openBillsInTx(tx, organizationId),
    );
    if (collecting) return istDayOf(collecting.cycleEnd);
    return sub.currentPeriodEnd ? istDayOf(sub.currentPeriodEnd) : null;
}

/**
 * A move waiting for the cycle end called off by choosing the plan held
 * again (U16 Y4: back to the yearly plan): the OPEN renewal bill with no
 * charge is frozen again without it. Once that bill's charge is with
 * Razorpay the move stands (`RenewalInFlight`).
 */
export async function cancelPendingInTx(
    tx: Tx,
    organizationId: string,
    now: Date,
): Promise<void> {
    const sub = await lockSubInTx(tx, organizationId);
    const collecting = collectingRenewal(
        await openBillsInTx(tx, organizationId),
    );
    if (collecting) {
        throw new RenewalInFlight(istDayOf(collecting.cycleStart));
    }
    await tx.subscription.update({
        where: { id: sub.id },
        data: {
            pendingPlanId: null,
            pendingFrom: null,
            // A move to Free called off too; its token stays ended (R30), so the
            // next bill is one to pay until autopay is set up again.
            cancelAtPeriodEnd: false,
            freeChosenAt: null,
        },
    });
    // Back to the yearly bill to pay, as the renewal freeze would choose (U8).
    await refreezeOpenBillsInTx(
        tx,
        organizationId,
        now,
        await renewalChooserInTx(tx, organizationId, now),
    );
}

/**
 * A yearly plan's packs that no add-on bill paid for (U16 Y3b) dropped at
 * once: nothing was charged for them, so nothing waits for a cycle end.
 */
export async function dropUnbilledAddonsInTx(
    tx: Tx,
    organizationId: string,
): Promise<void> {
    const sub = await lockSubInTx(tx, organizationId);
    await tx.subscriptionAddon.deleteMany({
        where: { subscriptionId: sub.id },
    });
}

/**
 * To Free (R30): the plan runs to its cycle end, then Free; nothing more
 * is charged, so the OPEN renewal bill is voided and autopay ends at once.
 * In payment due, Free now and the open bill cancelled. A renewal being
 * collected is refused (choose again after it settles).
 */
export async function toFreeInTx(
    tx: Tx,
    organizationId: string,
    freeRowId: string,
    now: Date,
): Promise<IstDay> {
    const sub = await lockSubInTx(tx, organizationId);
    const open = await openBillsInTx(tx, organizationId);
    const collecting = open.find(
        (b) =>
            b.kind !== "FIRST" &&
            b.kind !== "CHANGE" &&
            b.charges.some(chargeInFlight),
    );
    if (collecting) {
        throw new RenewalInFlight(istDayOf(collecting.cycleStart));
    }
    await endTokensInTx(tx, organizationId, "CUSTOMER", now);
    for (const b of open) {
        if (b.kind === "RENEWAL" || b.kind === "REBILL") {
            await voidBillInTx(tx, b.id, "PLAN_ENDED", now);
        }
    }
    if (sub.status === "PAST_DUE" || !sub.currentPeriodEnd) {
        // A business on tokens has no provider add-on charges to drop.
        await tx.subscriptionAddon.deleteMany({
            where: { subscriptionId: sub.id },
        });
        await tx.subscription.update({
            where: { id: sub.id },
            data: {
                planId: freeRowId,
                billingCycle: "month",
                status: "ACTIVE",
                paymentDueUntil: null,
                currentPeriodEnd: null,
                cancelAtPeriodEnd: false,
                freeChosenAt: null,
                pendingPlanId: null,
                pendingFrom: null,
            },
        });
        await settleFreeLimitInTx(tx, organizationId);
        return istDayOf(now);
    }
    await tx.subscription.update({
        where: { id: sub.id },
        data: {
            cancelAtPeriodEnd: true,
            pendingPlanId: freeRowId,
            pendingFrom: sub.currentPeriodEnd,
            // Chosen here, not a term run out (DEC-100): the FREE_CHOSEN email.
            freeChosenAt: now,
        },
    });
    return istDayOf(sub.currentPeriodEnd);
}

/** Ask AI's packs granted (DEC-220) on a monthly plan: held now, billed from the next renewal. */
export async function grantAddonInTx(
    tx: Tx,
    organizationId: string,
    addonId: string,
    more: number,
    now: Date,
): Promise<void> {
    const sub = await lockSubInTx(tx, organizationId);
    const held = sub.addons.find((a) => a.addonId === addonId);
    if (held) {
        await tx.subscriptionAddon.update({
            where: { id: held.id },
            data: { quantity: held.quantity + more },
        });
    } else {
        await tx.subscriptionAddon.create({
            data: {
                organizationId,
                subscriptionId: sub.id,
                addonId,
                quantity: more,
            },
        });
    }
    await refreezeOpenBillsInTx(tx, organizationId, now);
}

/** Saroh takes `less` back at the cycle end, as an owner's removal. */
export async function takeBackAddonInTx(
    tx: Tx,
    organizationId: string,
    addonId: string,
    less: number,
    now: Date,
): Promise<void> {
    const sub = await lockSubInTx(tx, organizationId);
    const held = sub.addons.find((a) => a.addonId === addonId);
    if (!held) return;
    await tx.subscriptionAddon.update({
        where: { id: held.id },
        data: { pendingQuantity: Math.max(0, held.quantity - less) },
    });
    await refreezeOpenBillsInTx(tx, organizationId, now);
}

/**
 * A profile's state or GSTIN edited (switch point 10): each business's
 * OPEN renewal bill billed to it is frozen again with the new supply. A
 * CHANGE bill keeps the credited bill's supply (R4). A failure is logged
 * and left: the invoice writer issues as frozen and raises
 * `saroh_bill_supply_changed`.
 */
export async function refreezeBillsOfProfile(
    billingProfileId: string,
    now: Date,
): Promise<void> {
    const bills = await outsideOrgContext(() =>
        prisma.sarohBill.findMany({
            where: { billingProfileId, status: "OPEN", kind: "RENEWAL" },
            select: { id: true, organizationId: true },
        }),
    );
    const seen = new Set<string>();
    for (const bill of bills) {
        if (seen.has(bill.organizationId)) continue;
        seen.add(bill.organizationId);
        try {
            await runInOrgContext(bill.organizationId, () =>
                prisma.$transaction((tx) =>
                    refreezeOpenBillsInTx(tx, bill.organizationId, now),
                ),
            );
        } catch (error) {
            logger.error(
                `saroh_bill_refreeze_failed org=${bill.organizationId} bill=${bill.id}: ${error instanceof Error ? error.name : "unknown"}`,
            );
        }
    }
}
