/**
 * Saroh's billing tokens as rows (billing map U7): which one renewals
 * charge, and the two writes that let one go. Neither calls Razorpay: a
 * token marked for cancel is cancelled there by U9's job, queued here.
 *
 * Lock order: a caller holding `billing-cycle` and the Subscription row
 * takes mandates last (README).
 */
import type { Prisma, SarohMandate } from "@saroh/database";

import { FeatureFlagService } from "../../feature-flags/feature-flags.service";
import { FlagKey } from "../../feature-flags/flags";
import type {
    BillingProviderFactory,
    ProviderToken,
} from "../providers/billing-provider.port";
import { collectionOf, newCheckoutCollection } from "./collection";
import { enqueueTokenCancelInTx } from "./token-job-queue";

type Tx = Prisma.TransactionClient;

/** Saroh's own billing on tokens is Razorpay's (DEC-283): the catalogue's billing provider. */
export const TOKEN_PROVIDER = "RAZORPAY";

export type TokenCancelReason =
    | "REPLACED"
    | "CUSTOMER"
    | "STAFF"
    | "PLAN_ENDED"
    | "PROVIDER"
    | "PROFILE_SWITCHED"
    | "ABOVE_TOP_STEP"
    | "BUSINESS_CLOSED";

export type SetupFailure =
    | "setup_replaced"
    | "setup_refused"
    | "setup_abandoned"
    // U9: never confirmed within a day of its setup.
    | "setup_expired";

/** The token renewals charge (`isCurrent`), and a setup in progress (PENDING), each or null. */
export async function currentTokenInTx(
    tx: Tx,
    organizationId: string,
): Promise<{ current: SarohMandate | null; pending: SarohMandate | null }> {
    const rows = await tx.sarohMandate.findMany({
        where: {
            organizationId,
            OR: [{ isCurrent: true }, { status: "PENDING" }],
        },
        orderBy: { id: "asc" },
    });
    return {
        current: rows.find((m) => m.isCurrent) ?? null,
        pending: rows.find((m) => m.status === "PENDING") ?? null,
    };
}

/**
 * Saroh stops using a live token: no longer current, cancel requested.
 * Guarded, so a second call (or a token already ending) marks nothing.
 * Returns whether it marked.
 */
export async function markTokenForCancelInTx(
    tx: Tx,
    mandateId: string,
    reason: TokenCancelReason,
    now: Date,
): Promise<boolean> {
    const marked = await tx.sarohMandate.updateMany({
        where: {
            id: mandateId,
            cancelRequestedAt: null,
            status: { in: ["ACTIVE", "PAUSED"] },
        },
        data: {
            isCurrent: false,
            cancelRequestedAt: now,
            cancelReason: reason,
        },
    });
    if (marked.count === 0) return false;
    // U9's job cancels it at Razorpay, after this transaction commits.
    await enqueueTokenCancelInTx(tx, mandateId);
    return true;
}

/**
 * A Razorpay read of a live token applied to its row (billing map U8),
 * when newer than the last event applied: ACTIVE ↔ PAUSED, CANCELLED
 * (terminal, no longer current), the expiry and the masked hint. Never
 * moves a CANCELLED or FAILED row, never touches a PENDING one (U9
 * confirms and rejects setups). Locks the mandate only when `isCurrent`
 * changes. Returns whether it wrote.
 */
export async function noteTokenReadInTx(
    tx: Tx,
    mandateId: string,
    read: ProviderToken,
    readAt: Date,
): Promise<boolean> {
    const row = await tx.sarohMandate.findUnique({ where: { id: mandateId } });
    if (!row || (row.status !== "ACTIVE" && row.status !== "PAUSED")) {
        return false;
    }
    if (row.providerEventAt && readAt <= row.providerEventAt) return false;
    const data: Prisma.SarohMandateUpdateManyMutationInput = {
        providerEventAt: readAt,
        ...(read.expiresAt ? { expiresAt: read.expiresAt } : {}),
        ...(read.displayHint ? { displayHint: read.displayHint } : {}),
    };
    if (read.status === "ACTIVE" && row.status === "PAUSED") {
        data.status = "ACTIVE";
        data.pausedAt = null;
    } else if (read.status === "PAUSED" && row.status === "ACTIVE") {
        data.status = "PAUSED";
        data.pausedAt = readAt;
    } else if (read.status === "CANCELLED") {
        if (row.isCurrent) {
            await tx.$queryRaw`SELECT "id" FROM "SarohMandate" WHERE "id" = ${mandateId} FOR UPDATE`;
        }
        Object.assign(data, {
            status: "CANCELLED",
            isCurrent: false,
            cancelledAt: row.cancelledAt ?? readAt,
            cancelConfirmedAt: readAt,
            cancelReason: row.cancelReason ?? "PROVIDER",
        });
    }
    const wrote = await tx.sarohMandate.updateMany({
        where: { id: mandateId, status: row.status },
        data,
    });
    return wrote.count > 0;
}

/** A setup that will never be confirmed: PENDING → FAILED. Returns whether it moved. */
export async function failPendingSetupInTx(
    tx: Tx,
    mandateId: string,
    failureReason: SetupFailure,
    now: Date,
): Promise<boolean> {
    const failed = await tx.sarohMandate.updateMany({
        where: { id: mandateId, status: "PENDING" },
        data: { status: "FAILED", failedAt: now, failureReason },
    });
    if (failed.count > 0) await abandonPayLinkSetupInTx(tx, mandateId, now);
    return failed.count > 0;
}

/**
 * A setup that failed on a bill to pay (Pay and set up autopay, U8): its
 * SETUP charge, never paid, is let go, so the bill isn't held "being
 * collected" and can be paid by link again. A checkout's own SETUP charge
 * is left to the checkout. A payment that lands later is still applied.
 */
export async function abandonPayLinkSetupInTx(
    tx: Tx,
    mandateId: string,
    now: Date,
): Promise<number> {
    const { count } = await tx.sarohCharge.updateMany({
        where: {
            mandateId,
            kind: "SETUP",
            status: { in: ["CREATED", "ORDERED"] },
            bill: { collectBy: "PAY_LINK", status: "OPEN" },
        },
        data: { status: "ABANDONED", finalAt: now },
    });
    return count;
}

/**
 * Whether this business's next checkout is on tokens (billing map U7):
 * `SAROH_BILLING_TOKENS` for it, the catalogue's billing provider able to
 * hold tokens, and no live provider subscription. A business already on
 * `TOKENS` answers true with the flag off, so turning it off never strands
 * one mid-path. The switch points call it; nothing else does.
 */
export async function tokensForNewCheckout(
    db: Pick<Prisma.TransactionClient, "subscription">,
    organizationId: string,
    providers: BillingProviderFactory,
    flags: Pick<FeatureFlagService, "isEnabled"> = new FeatureFlagService(),
): Promise<boolean> {
    const sub = await db.subscription.findUnique({
        where: { organizationId },
        select: {
            status: true,
            collection: true,
            providerSubscriptionId: true,
        },
    });
    if (sub?.status !== "CANCELLED" && collectionOf(sub) === "TOKENS") {
        return true;
    }
    let providerHasTokens = false;
    try {
        providerHasTokens = Boolean(providers.get(TOKEN_PROVIDER).tokens);
    } catch {
        // No such provider configured here: no token path.
    }
    return (
        newCheckoutCollection({
            flagOn: await flags.isEnabled(
                FlagKey.SAROH_BILLING_TOKENS,
                organizationId,
            ),
            providerHasTokens,
            sub,
        }) === "TOKENS"
    );
}
