/**
 * `billing.renewal.warnings` (billing map U8): once a day at 09:00 IST,
 * what a business on tokens should hear before its renewal:
 *
 * 1. **Card expiring** (R18b): the current card token, read from Razorpay
 *    (the stored expiry is never trusted, GAP-30), expires before a
 *    renewal at most 14 days away.
 * 2. **Offer ending** (R29): the first full-price cycle starts within 7
 *    days, per stream (a monthly plan, a yearly plan's packs; a yearly
 *    plan's own bill says year 2's price itself).
 * 3. **Payment due reminder** (GAP-21): a bill to pay in payment due with
 *    at most 2 days left.
 *
 * Each email is claimed once (`CustomerNotice`) as it is queued. One
 * waiting run at a time (`job-chain:billing.renewal.warnings`); the chain
 * starts only once a business is on tokens.
 */
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Job } from "@saroh/database";
import { prisma } from "@saroh/database";

import { istDayOf, istStartOf } from "../bill-dates";
import type { BillingProviderFactory } from "../providers/billing-provider.port";
import { BILLING_PROVIDER_FACTORY } from "../providers/billing-provider.port";
import { firstFullCycleStart } from "./bill-emails";
import { emailOnceInTx } from "./bill-to-pay";
import { noteTokenReadInTx, TOKEN_PROVIDER } from "./tokens";

export const BILLING_RENEWAL_WARNINGS_TYPE = "billing.renewal.warnings";
export const RENEWAL_WARNINGS_EVERY_MS = 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
export const CARD_EXPIRING_DAYS = 14;
export const OFFER_ENDING_DAYS = 7;
export const PAYMENT_DUE_REMINDER_DAYS = 2;
const CHAIN_LOCK = `job-chain:${BILLING_RENEWAL_WARNINGS_TYPE}`;
const errorName = (e: unknown) => (e instanceof Error ? e.name : "unknown");

/** The next 09:00 IST after `now`. */
export function nextWarningsRun(now: Date): Date {
    const today = new Date(
        istStartOf(istDayOf(now)).getTime() + 9 * 60 * 60 * 1000,
    );
    return today > now ? today : new Date(today.getTime() + DAY_MS);
}

export interface WarningsReport {
    cards: number;
    offers: number;
    reminders: number;
}

@Injectable()
export class RenewalWarningsHandler {
    private readonly logger = new Logger(RenewalWarningsHandler.name);

    constructor(
        @Inject(BILLING_PROVIDER_FACTORY)
        private readonly providers: BillingProviderFactory,
    ) {}

    readonly handle = async (_job: Job): Promise<void> => {
        const now = new Date();
        try {
            const r = await this.run(now);
            this.logger.log(
                `saroh_renewal_warnings cards=${r.cards} offers=${r.offers} reminders=${r.reminders}`,
            );
        } catch (error) {
            this.logger.error(
                `saroh_renewal_warnings failed: ${errorName(error)}`,
            );
        }
        if (!(await this.schedule(nextWarningsRun(now)))) {
            throw new Error(
                "Could not schedule the next renewal warnings; retrying",
            );
        }
    };

    async run(now: Date): Promise<WarningsReport> {
        return {
            cards: await this.cardsExpiring(now),
            offers: await this.offersEnding(now),
            reminders: await this.dueReminders(now),
        };
    }

    async cardsExpiring(now: Date): Promise<number> {
        const tokens = this.providers.get(TOKEN_PROVIDER).tokens;
        const cards = await prisma.sarohMandate.findMany({
            where: {
                isCurrent: true,
                method: "CARD",
                organization: { subscription: { collection: "TOKENS" } },
            },
        });
        let told = 0;
        for (const card of cards) {
            try {
                const sub = await prisma.subscription.findUnique({
                    where: { organizationId: card.organizationId },
                });
                const renewal =
                    sub?.billingCycle === "year"
                        ? sub.addonPeriodEnd
                        : sub?.currentPeriodEnd;
                if (
                    !renewal ||
                    renewal <= now ||
                    renewal.getTime() - now.getTime() >
                        CARD_EXPIRING_DAYS * DAY_MS
                ) {
                    continue;
                }
                const read =
                    tokens && card.providerTokenId
                        ? await tokens
                              .getToken({
                                  organizationId: card.organizationId,
                                  providerCustomerId:
                                      card.providerCustomerId ?? "",
                                  providerTokenId: card.providerTokenId,
                                  setupOrderId: card.setupOrderId,
                              })
                              .catch(() => null)
                        : null;
                const sent = await prisma.$transaction(async (tx) => {
                    if (read) await noteTokenReadInTx(tx, card.id, read, now);
                    const fresh = await tx.sarohMandate.findUniqueOrThrow({
                        where: { id: card.id },
                    });
                    if (
                        !fresh.isCurrent ||
                        !fresh.expiresAt ||
                        fresh.expiresAt > renewal
                    ) {
                        return false;
                    }
                    const renewsAt = renewal.toISOString();
                    return emailOnceInTx(
                        tx,
                        `card-expiring:${card.id}:${renewsAt}`,
                        {
                            kind: "CARD_EXPIRING",
                            organizationId: card.organizationId,
                            mandateId: card.id,
                            renewsAt,
                        },
                    );
                });
                if (sent) told += 1;
            } catch (error) {
                this.logger.error(
                    `saroh_renewal_warning_failed step=card id=${card.id}: ${errorName(error)}`,
                );
            }
        }
        return told;
    }

    async offersEnding(now: Date): Promise<number> {
        const subs = await prisma.subscription.findMany({
            where: {
                collection: "TOKENS",
                status: { not: "CANCELLED" },
                offerId: { not: null },
                offerEndsAt: { not: null },
            },
        });
        let told = 0;
        for (const sub of subs) {
            const streams: ["PLAN" | "ADDONS", Date | null, number | null][] = [
                ...(sub.billingCycle === "month"
                    ? [
                          ["PLAN", sub.currentPeriodEnd, sub.anchorDay] as [
                              "PLAN",
                              Date | null,
                              number | null,
                          ],
                      ]
                    : []),
                ["ADDONS", sub.addonPeriodEnd, sub.addonAnchorDay],
            ];
            for (const [stream, renewal, anchor] of streams) {
                if (!sub.offerId || !sub.offerEndsAt) continue;
                const full = firstFullCycleStart(
                    renewal,
                    anchor,
                    sub.offerEndsAt.toISOString().slice(0, 10),
                );
                if (!full) continue;
                const at = istStartOf(full).getTime() - now.getTime();
                if (at <= 0 || at > OFFER_ENDING_DAYS * DAY_MS) continue;
                try {
                    const offerId = sub.offerId;
                    const sent = await prisma.$transaction((tx) =>
                        emailOnceInTx(
                            tx,
                            `offer-ending:${sub.id}:${stream}:${offerId}`,
                            {
                                kind: "OFFER_ENDING",
                                organizationId: sub.organizationId,
                                subscriptionId: sub.id,
                                stream,
                                offerId,
                            },
                        ),
                    );
                    if (sent) told += 1;
                } catch (error) {
                    this.logger.error(
                        `saroh_renewal_warning_failed step=offer id=${sub.id}: ${errorName(error)}`,
                    );
                }
            }
        }
        return told;
    }

    async dueReminders(now: Date): Promise<number> {
        const bills = await prisma.sarohBill.findMany({
            where: {
                status: "OPEN",
                collectBy: "PAY_LINK",
                payBy: { lte: now },
                dueAt: {
                    gt: now,
                    lte: new Date(
                        now.getTime() + PAYMENT_DUE_REMINDER_DAYS * DAY_MS,
                    ),
                },
                subscription: { collection: "TOKENS" },
            },
            select: { id: true, organizationId: true },
        });
        let told = 0;
        for (const bill of bills) {
            try {
                const sent = await prisma.$transaction((tx) =>
                    emailOnceInTx(tx, `payment-due-reminder:${bill.id}`, {
                        kind: "PAYMENT_DUE_REMINDER",
                        organizationId: bill.organizationId,
                        billId: bill.id,
                    }),
                );
                if (sent) told += 1;
            } catch (error) {
                this.logger.error(
                    `saroh_renewal_warning_failed step=due id=${bill.id}: ${errorName(error)}`,
                );
            }
        }
        return told;
    }

    /** Enqueue the next run unless one is waiting. Never throws. */
    async schedule(runAt: Date): Promise<boolean> {
        try {
            await prisma.$transaction(async (tx) => {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${CHAIN_LOCK}))`;
                const waiting = await tx.job.count({
                    where: {
                        type: BILLING_RENEWAL_WARNINGS_TYPE,
                        status: "PENDING",
                    },
                });
                if (waiting > 0) return;
                await tx.job.create({
                    data: {
                        type: BILLING_RENEWAL_WARNINGS_TYPE,
                        payload: {},
                        runAt,
                    },
                });
            });
            return true;
        } catch (error) {
            this.logger.error(
                `Could not schedule the renewal warnings: ${errorName(error)}`,
            );
            return false;
        }
    }

    /** Start the chain once a business is on tokens, when nothing is waiting or running. */
    async ensureScheduled(now: Date = new Date()): Promise<void> {
        try {
            if (
                (await prisma.subscription.count({
                    where: { collection: "TOKENS" },
                    take: 1,
                })) === 0
            ) {
                return;
            }
            const live = await prisma.job.count({
                where: {
                    type: BILLING_RENEWAL_WARNINGS_TYPE,
                    status: { in: ["PENDING", "PROCESSING"] },
                },
            });
            if (live > 0) return;
            await this.schedule(nextWarningsRun(now));
        } catch (error) {
            this.logger.error(
                `Could not check the renewal warnings chain: ${errorName(error)}`,
            );
        }
    }
}
