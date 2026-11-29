/**
 * The two token chains' job types and their enqueue functions (billing map
 * U9), on their own so `tokens.ts` and `token-events.ts` can queue them
 * without importing the handlers (`token-cancel.job.ts`, which imports
 * both). Payloads carry `{ mandateId }` only; each job carries the
 * business's `organizationId` (Job RLS).
 */
import type { Prisma } from "@saroh/database";

type Tx = Pick<Prisma.TransactionClient, "job" | "sarohMandate">;

/** Cancel a token Saroh marked at Razorpay, then confirm it. */
export const BILLING_TOKEN_CANCEL_TYPE = "billing.token.cancel";
/** Read a PENDING setup's token and settle it, or fail it past its expiry. */
export const BILLING_TOKEN_EXPIRE_TYPE = "billing.token.expire";

export interface TokenJobPayload {
    mandateId: string;
    /** The cancel chain's refused tries so far (absent: none). */
    tries?: number;
}

/** The business a mandate is of, for the job's `organizationId` (Job RLS). */
async function orgOf(tx: Tx, mandateId: string): Promise<string | null> {
    const m = await tx.sarohMandate.findUnique({
        where: { id: mandateId },
        select: { organizationId: true },
    });
    return m?.organizationId ?? null;
}

/** Queue the cancel of a marked token, on the caller's transaction. */
export async function enqueueTokenCancelInTx(
    tx: Tx,
    mandateId: string,
    runAt?: Date,
    tries?: number,
): Promise<void> {
    const organizationId = await orgOf(tx, mandateId);
    if (!organizationId) return;
    await tx.job.create({
        data: {
            type: BILLING_TOKEN_CANCEL_TYPE,
            organizationId,
            payload: { mandateId, ...(tries ? { tries } : {}) },
            ...(runAt ? { runAt } : {}),
        },
    });
}

/** Queue a setup's settle read at `runAt`, on the caller's transaction. */
export async function enqueueTokenSettleInTx(
    tx: Tx,
    mandateId: string,
    runAt: Date,
): Promise<void> {
    const organizationId = await orgOf(tx, mandateId);
    if (!organizationId) return;
    await tx.job.create({
        data: {
            type: BILLING_TOKEN_EXPIRE_TYPE,
            organizationId,
            payload: { mandateId },
            runAt,
        },
    });
}

/** Whether a job of `type` for the mandate is waiting or running. */
export async function tokenJobQueued(
    tx: Pick<Prisma.TransactionClient, "job">,
    type: string,
    mandateId: string,
): Promise<boolean> {
    const n = await tx.job.count({
        where: {
            type,
            status: { in: ["PENDING", "PROCESSING"] },
            payload: { path: ["mandateId"], equals: mandateId },
        },
    });
    return n > 0;
}
