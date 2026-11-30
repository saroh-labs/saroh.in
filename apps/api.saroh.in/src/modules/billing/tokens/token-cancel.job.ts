/**
 * The two token chains (billing map U9):
 *
 * - `billing.token.cancel`: a token Saroh marked (`markTokenForCancelInTx`)
 *   is cancelled at Razorpay, then confirmed on its row. Refused or
 *   unanswered, it is asked again on `billing.provider.cancel`'s delays;
 *   an operator is told at try 8 and again at 14, when it stops.
 * - `billing.token.expire`: a PENDING setup is read at its expiry (and a
 *   minute after its token is linked): confirmed, rejected, or failed
 *   `setup_expired` once a day has passed unconfirmed. The old token stays
 *   current until a new one is confirmed (KTD).
 *
 * Razorpay is asked between transactions; each write is its own.
 * `SAROH_BILLING_TOKENS` is never read: a business already on tokens keeps
 * its chains with the flag off.
 */
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Job } from "@saroh/database";
import { prisma } from "@saroh/database";

import { raiseBillingActionInTx } from "../billing-actions";
import {
    CANCEL_ALERT_AFTER,
    CANCEL_GIVE_UP_AFTER,
    CANCEL_RETRY_DELAYS_MS,
} from "../provider-cancel.job";
import type {
    BillingProviderFactory,
    BillingTokenCapability,
    ProviderToken,
} from "../providers/billing-provider.port";
import {
    BILLING_PROVIDER_FACTORY,
    BillingProviderError,
} from "../providers/billing-provider.port";
import { holdXactLock } from "../xact-lock";
import { applyTokenEventInTx } from "./token-events";
import type { TokenJobPayload } from "./token-job-queue";
import {
    BILLING_TOKEN_CANCEL_TYPE,
    BILLING_TOKEN_EXPIRE_TYPE,
    enqueueTokenCancelInTx,
    enqueueTokenSettleInTx,
    tokenJobQueued,
} from "./token-job-queue";
import { failPendingSetupInTx, TOKEN_PROVIDER } from "./tokens";

export {
    BILLING_TOKEN_CANCEL_TYPE,
    BILLING_TOKEN_EXPIRE_TYPE,
    enqueueTokenCancelInTx,
    enqueueTokenSettleInTx,
} from "./token-job-queue";

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** A settle read that can't be answered is asked again this soon. */
const SETTLE_RETRY_MS = 15 * MINUTE_MS;
const CATCH_UP_LOCK = "job-chain:billing.token.catch-up";

const errorName = (e: unknown) => (e instanceof Error ? e.name : "unknown");

function payloadOf(job: Job): TokenJobPayload | null {
    const p = job.payload as Partial<TokenJobPayload> | null;
    if (!p || typeof p.mandateId !== "string") return null;
    return {
        mandateId: p.mandateId,
        tries: typeof p.tries === "number" ? p.tries : 0,
    };
}

function tokensOf(providers: BillingProviderFactory): BillingTokenCapability {
    const tokens = providers.get(TOKEN_PROVIDER).tokens;
    if (!tokens) throw new Error("Saroh's billing provider holds no tokens");
    return tokens;
}

@Injectable()
export class TokenCancelHandler {
    private readonly logger = new Logger(TokenCancelHandler.name);

    constructor(
        @Inject(BILLING_PROVIDER_FACTORY)
        private readonly providers: BillingProviderFactory,
    ) {}

    readonly handle = async (job: Job): Promise<void> => {
        const p = payloadOf(job);
        if (!p) {
            this.logger.error(`saroh_token_cancel_bad_payload job=${job.id}`);
            return;
        }
        await this.cancel(p.mandateId, new Date(), p.tries ?? 0);
    };

    /** One try at cancelling a marked token. */
    async cancel(mandateId: string, now: Date, tries = 0): Promise<void> {
        const m = await prisma.sarohMandate.findUnique({
            where: { id: mandateId },
        });
        if (!m?.cancelRequestedAt || m.cancelledAt) return;
        if (m.providerTokenId && m.providerCustomerId) {
            try {
                // Read first at Razorpay: "already cancelled" is success (U6).
                await tokensOf(this.providers).cancelToken({
                    organizationId: m.organizationId,
                    providerCustomerId: m.providerCustomerId,
                    providerTokenId: m.providerTokenId,
                });
            } catch (error) {
                if (!(error instanceof BillingProviderError)) throw error;
                this.logger.warn(
                    `saroh_token_cancel_failed token=${mandateId} kind=${error.kind} try=${tries + 1}`,
                );
                await this.again(m, tries + 1);
                return;
            }
        }
        // A setup never linked to a token is only ended here.
        await prisma.sarohMandate.updateMany({
            where: { id: mandateId, cancelledAt: null },
            data: {
                status: "CANCELLED",
                isCurrent: false,
                cancelledAt: now,
                cancelConfirmedAt: now,
            },
        });
        this.logger.log(
            `saroh_token_cancelled token=${mandateId} org=${m.organizationId}`,
        );
    }

    /** Ask again later; tell an operator at try 8 and stop at 14. */
    private async again(
        m: { id: string; organizationId: string },
        tries: number,
    ): Promise<void> {
        await prisma.$transaction(async (tx) => {
            if (
                tries === CANCEL_ALERT_AFTER ||
                tries === CANCEL_GIVE_UP_AFTER
            ) {
                const code =
                    tries === CANCEL_GIVE_UP_AFTER
                        ? "saroh_token_cancel_given_up"
                        : "saroh_token_cancel_stuck";
                await raiseBillingActionInTx(tx, {
                    organizationId: m.organizationId,
                    code,
                    refs: { token: m.id, tries: String(tries) },
                    note: "The old autopay won't cancel at Razorpay. Cancel the token in the Razorpay dashboard (Customers → Tokens). Until then a second autopay exists; Saroh never charges it (it is not the current one).",
                    dedupeKey: `${code}:token:${m.id}`,
                });
                this.logger.error(`${code} token=${m.id} tries=${tries}`);
            }
            if (tries >= CANCEL_GIVE_UP_AFTER) return;
            const delay =
                CANCEL_RETRY_DELAYS_MS[
                    Math.min(tries - 1, CANCEL_RETRY_DELAYS_MS.length - 1)
                ] ?? 0;
            await enqueueTokenCancelInTx(
                tx,
                m.id,
                new Date(Date.now() + delay),
                tries,
            );
        });
    }
}

@Injectable()
export class TokenSettleHandler {
    private readonly logger = new Logger(TokenSettleHandler.name);

    constructor(
        @Inject(BILLING_PROVIDER_FACTORY)
        private readonly providers: BillingProviderFactory,
    ) {}

    readonly handle = async (job: Job): Promise<void> => {
        const p = payloadOf(job);
        if (!p) {
            this.logger.error(`saroh_token_settle_bad_payload job=${job.id}`);
            return;
        }
        await this.settle(p.mandateId, new Date());
    };

    /** Read a PENDING setup's token and settle it, or fail it past its day. */
    async settle(mandateId: string, now: Date): Promise<void> {
        const m = await prisma.sarohMandate.findUnique({
            where: { id: mandateId },
        });
        if (m?.status !== "PENDING") return;
        let read: ProviderToken | null = null;
        if (m.providerCustomerId) {
            try {
                read = await tokensOf(this.providers).getToken({
                    organizationId: m.organizationId,
                    providerCustomerId: m.providerCustomerId,
                    providerTokenId: m.providerTokenId,
                    setupOrderId: m.setupOrderId,
                });
            } catch (error) {
                if (!(error instanceof BillingProviderError)) throw error;
                // Unanswered: asked again, until a day past its expiry.
                if (now.getTime() < m.setupExpiresAt.getTime() + DAY_MS) {
                    await prisma.$transaction((tx) =>
                        enqueueTokenSettleInTx(
                            tx,
                            mandateId,
                            new Date(now.getTime() + SETTLE_RETRY_MS),
                        ),
                    );
                    return;
                }
            }
        }
        if (read && read.status !== "PENDING") {
            const change = read;
            await prisma.$transaction(async (tx) => {
                if (change.providerTokenId && !m.providerTokenId) {
                    const taken = await tx.sarohMandate.findFirst({
                        where: {
                            provider: m.provider,
                            providerTokenId: change.providerTokenId,
                        },
                        select: { id: true },
                    });
                    if (!taken) {
                        await tx.sarohMandate.updateMany({
                            where: { id: mandateId, providerTokenId: null },
                            data: { providerTokenId: change.providerTokenId },
                        });
                    }
                }
                await applyTokenEventInTx(tx, mandateId, change, now, now);
            });
            return;
        }
        if (now >= m.setupExpiresAt) {
            const failed = await prisma.$transaction((tx) =>
                failPendingSetupInTx(tx, mandateId, "setup_expired", now),
            );
            if (failed) {
                this.logger.warn(
                    `saroh_token_unconfirmed_off mandate=${mandateId} org=${m.organizationId}`,
                );
            }
            return;
        }
        await prisma.$transaction((tx) =>
            enqueueTokenSettleInTx(tx, mandateId, m.setupExpiresAt),
        );
    }
}

/**
 * Once on boot, one instance at a time: every PENDING setup with no settle
 * job gets one, and every token marked for cancel (before this unit
 * shipped, or whose chain was lost) with no cancel job gets one.
 */
export async function catchUpTokenJobs(
    now: Date,
    logger: Pick<Logger, "log" | "error"> = new Logger("TokenJobsCatchUp"),
): Promise<{ settles: number; cancels: number }> {
    const done = { settles: 0, cancels: 0 };
    try {
        await prisma.$transaction(async (tx) => {
            await holdXactLock(tx, CATCH_UP_LOCK);
            const pending = await tx.sarohMandate.findMany({
                where: { status: "PENDING" },
                select: { id: true, setupExpiresAt: true },
            });
            for (const m of pending) {
                if (await tokenJobQueued(tx, BILLING_TOKEN_EXPIRE_TYPE, m.id)) {
                    continue;
                }
                await enqueueTokenSettleInTx(
                    tx,
                    m.id,
                    m.setupExpiresAt > now ? m.setupExpiresAt : now,
                );
                done.settles += 1;
            }
            const marked = await tx.sarohMandate.findMany({
                where: { cancelRequestedAt: { not: null }, cancelledAt: null },
                select: { id: true },
            });
            for (const m of marked) {
                if (await tokenJobQueued(tx, BILLING_TOKEN_CANCEL_TYPE, m.id)) {
                    continue;
                }
                await enqueueTokenCancelInTx(tx, m.id);
                done.cancels += 1;
            }
        });
        logger.log(
            `saroh_token_jobs_catch_up settles=${done.settles} cancels=${done.cancels}`,
        );
    } catch (error) {
        logger.error(`saroh_token_jobs_catch_up failed: ${errorName(error)}`);
    }
    return done;
}
