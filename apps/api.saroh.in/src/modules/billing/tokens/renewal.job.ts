/**
 * `billing.renewal.sweep` (billing map U8): every hour, each business on
 * tokens (`collection = 'TOKENS'`, in every query) renews by autopay or by
 * a bill to pay. Steps, in this order, so a cycle start is applied before
 * a lapse and a charge is settled before anything is declared:
 *
 * 0. **Checkouts that ran out**: an OPEN FIRST or CHANGE bill past its
 *    `expiresAt` EXPIRED; a yearly plan's packs that no add-on bill ever
 *    paid for end with it (U16 Rules for U8). Packs kept by a move to a
 *    yearly plan (Y3) that no add-on bill was ever made for end once the
 *    move's checkout window has closed.
 * 1. **Cycle start**: a pending plan or removal frozen into the bill of a
 *    cycle that has begun goes live (the year-end merge too); Free chosen
 *    for the cycle's end ends the plan.
 * 2. **Stuck charges**: lines and Needs action only.
 * 3. **Lapse**: a bill to pay past `dueAt` (`lapseDueBillInTx`).
 * 4. **Payment due**: a bill to pay whose renewal has come.
 * 5. **Charge at T-2**: the CREATED autopay charge and its PREPARE.
 * 6. **Freeze**: the next bill, 7 days ahead (a yearly plan's 30).
 * 7. **Reminders**: 3 days before a renewal; a yearly bill by link 7 and
 *    1 days before the year ends.
 *
 * Batches of 200, one transaction per business; one that fails is logged
 * and never stops the rest. One waiting run at a time (advisory lock
 * `job-chain:billing.renewal.sweep`); the chain starts only once a
 * business is on tokens, so nothing runs before the switch is on.
 */
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import type { Job, Prisma } from "@saroh/database";
import { prisma } from "@saroh/database";

import {
    AuditAction,
    AuditOutcome,
    AuditService,
} from "../../audit/audit.service";
import { FeatureFlagService } from "../../feature-flags/feature-flags.service";
import { addDays, istDayOf } from "../bill-dates";
import { raiseBillingActionInTx } from "../billing-actions";
import { enqueueBillingEmail } from "../billing-email.job";
import { periodBillSchema } from "../period-bill";
import { planEndingStage } from "../plan-ending";
import type { BillingProviderFactory } from "../providers/billing-provider.port";
import { BILLING_PROVIDER_FACTORY } from "../providers/billing-provider.port";
import {
    RENEWAL_REMINDER_NOTICE_KIND,
    renewalReminderEventKey,
} from "../renewal-reminder";
import { SarohInvoicesService } from "../saroh-invoices.service";
import { applyFreeBillInTx } from "./bill-capture";
import { reconcileBillOnce } from "./bill-reconcile";
import {
    claimOnceInTx,
    emailOnceInTx,
    lapseDueBillInTx,
    openBillToPayInTx,
    openPaymentDueInTx,
    packsEndInTx,
    planEndsInTx,
    renewalAtOf,
    toPayLinkInTx,
} from "./bill-to-pay";
import { expireBillInTx, freezeBillInTx } from "./bills";
import {
    CHARGE_LEAD_MS,
    enqueueRenewalChargeInTx,
    outcomeUnknownInTx,
    RenewalChargeHandler,
    tokenRefusal,
} from "./renewal-charge.job";
import { renewalChooserInTx, tokenChargesOn } from "./renewal-chooser";
import { lockSubInTx } from "./token-moves";
import {
    currentTokenInTx,
    markTokenForCancelInTx,
    noteTokenReadInTx,
    TOKEN_PROVIDER,
} from "./tokens";
import { billChargeKey } from "./values";

type Tx = Prisma.TransactionClient;

export const BILLING_RENEWAL_SWEEP_TYPE = "billing.renewal.sweep";
export const RENEWAL_SWEEP_EVERY_MS = 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** A renewal bill is frozen this long ahead (a yearly plan's 30 days). */
export const FREEZE_LEAD_MS = 7 * DAY_MS;
export const YEARLY_FREEZE_LEAD_MS = 30 * DAY_MS;
/** A yearly plan's packs cycle starting this close to a year-end merge isn't billed. */
export const MERGE_SKIP_DAYS = 7;
const REMINDER_DAYS = 3;
/** Yearly bills by link: told 7 and 1 days ahead (30 is the bill's own email at the freeze). */
const YEARLY_REMINDER_STAGES = [7, 1];
/**
 * U15's G2 (Live only): whether Razorpay refuses an order made on a token
 * cycle's last day. Until it is checked, PREPARE is never moved earlier.
 */
export const PREPARE_TIMING: { aDayEarlierOnTokenCycleEnd: boolean } = {
    aDayEarlierOnTokenCycleEnd: false,
};

const BATCH = 200;
const CHAIN_LOCK = `job-chain:${BILLING_RENEWAL_SWEEP_TYPE}`;
const SWEEP_ACTOR = "system:billing-renewals";

const dayColumn = (day: string) => new Date(`${day}T00:00:00.000Z`);
const errorName = (e: unknown) => (e instanceof Error ? e.name : "unknown");

export interface RenewalSweepReport {
    picked: number;
    billed: number;
    charged: number;
    payLink: number;
    skipped: number;
}

interface Scope {
    organizationId?: string;
}

@Injectable()
export class RenewalSweepHandler {
    private readonly logger = new Logger(RenewalSweepHandler.name);

    constructor(
        @Inject(BILLING_PROVIDER_FACTORY)
        private readonly providers: BillingProviderFactory,
        private readonly invoices: SarohInvoicesService,
        @Optional() private readonly audit?: AuditService,
        @Optional()
        private readonly flags: FeatureFlagService = new FeatureFlagService(),
    ) {}

    readonly handle = async (_job: Job): Promise<void> => {
        const now = new Date();
        try {
            await this.sweep(now);
        } catch (error) {
            this.logger.error(
                `saroh_renewal_sweep failed before it finished: ${errorName(error)}`,
            );
        }
        if (
            !(await this.schedule(
                new Date(now.getTime() + RENEWAL_SWEEP_EVERY_MS),
            ))
        ) {
            throw new Error(
                "Could not schedule the next renewal sweep; retrying this one",
            );
        }
    };

    sweep(now: Date): Promise<RenewalSweepReport> {
        return this.run(now, {});
    }

    /** Steps 1-7 (and 0) for one business, as of `now` (U13's dev tool). */
    sweepOne(organizationId: string, now: Date): Promise<RenewalSweepReport> {
        return this.run(now, { organizationId });
    }

    private async run(now: Date, scope: Scope): Promise<RenewalSweepReport> {
        const started = Date.now();
        const report: RenewalSweepReport = {
            picked: 0,
            billed: 0,
            charged: 0,
            payLink: 0,
            skipped: 0,
        };
        await this.expireCheckouts(now, scope);
        await this.unbilledPacks(now, scope);
        await this.cycleStarts(now, scope);
        await this.stuckCharges(now, scope);
        await this.lapses(now, scope);
        await this.paymentsDue(now, scope);
        report.charged = await this.charges(now, scope, report);
        await this.freezes(now, scope, report);
        await this.reminders(now, scope);
        this.logger.log(
            `saroh_renewal_sweep picked=${report.picked} billed=${report.billed} charged=${report.charged} payLink=${report.payLink} skipped=${report.skipped} ms=${Date.now() - started}`,
        );
        return report;
    }

    /** `where` on Subscription: on tokens, and the one business when scoped. */
    private subWhere(scope: Scope): Prisma.SubscriptionWhereInput {
        return {
            collection: "TOKENS",
            ...(scope.organizationId
                ? { organizationId: scope.organizationId }
                : {}),
        };
    }

    /** Each id once, in batches, each in its own transaction; one that fails is logged. */
    private async each(
        step: string,
        read: (notIn: string[]) => Promise<{ id: string }[]>,
        work: (id: string) => Promise<unknown>,
    ): Promise<number> {
        const tried = new Set<string>();
        let done = 0;
        for (;;) {
            const rows = await read([...tried]);
            if (rows.length === 0) break;
            for (const { id } of rows) {
                tried.add(id);
                try {
                    if (await work(id)) done += 1;
                } catch (error) {
                    this.logger.error(
                        `saroh_renewal_step_failed step=${step} id=${id}: ${errorName(error)}`,
                    );
                }
            }
            if (rows.length < BATCH) break;
        }
        return done;
    }

    private billRows(
        where: Prisma.SarohBillWhereInput,
        scope: Scope,
        notIn: string[],
        subscription: Prisma.SubscriptionWhereInput = this.subWhere(scope),
    ) {
        return prisma.sarohBill.findMany({
            where: {
                ...where,
                subscription,
                ...(notIn.length ? { id: { notIn } } : {}),
            },
            select: { id: true },
            orderBy: { id: "asc" },
            take: BATCH,
        });
    }

    // ── 0. Checkouts that ran out ──────────────────────────────────────

    async expireCheckouts(now: Date, scope: Scope): Promise<number> {
        return this.each(
            "expire",
            (notIn) =>
                this.billRows(
                    {
                        status: "OPEN",
                        kind: { in: ["FIRST", "CHANGE"] },
                        expiresAt: { lte: now },
                    },
                    scope,
                    notIn,
                    // A first checkout's business isn't on tokens until it pays: any collection.
                    scope.organizationId
                        ? { organizationId: scope.organizationId }
                        : {},
                ),
            (billId) =>
                prisma.$transaction(async (tx) => {
                    const bill = await tx.sarohBill.findUniqueOrThrow({
                        where: { id: billId },
                    });
                    const sub = await lockSubInTx(tx, bill.organizationId);
                    if (!(await expireBillInTx(tx, billId, now))) return false;
                    // Y3/Y1: packs held on a yearly plan that no add-on bill paid for.
                    if (
                        bill.stream === "ADDONS" &&
                        sub.billingCycle === "year" &&
                        !(await tx.sarohBill.findFirst({
                            where: {
                                subscriptionId: sub.id,
                                stream: "ADDONS",
                                status: "PAID",
                                cycleStart: { lte: dayColumn(istDayOf(now)) },
                                cycleEnd: { gt: dayColumn(istDayOf(now)) },
                            },
                            select: { id: true },
                        }))
                    ) {
                        await packsEndInTx(
                            tx,
                            sub.id,
                            sub.organizationId,
                            now,
                            null,
                        );
                    }
                    return true;
                }),
        );
    }

    /**
     * Y3: a move to a yearly plan keeps the packs held, to be paid by their
     * own add-on bill. If that bill was never made, the packs end once the
     * move's checkout window (its bill's `expiresAt`) has closed.
     */
    async unbilledPacks(now: Date, scope: Scope): Promise<number> {
        return this.each(
            "unbilled_packs",
            (notIn) =>
                prisma.subscription.findMany({
                    where: {
                        ...this.subWhere(scope),
                        status: { not: "CANCELLED" },
                        billingCycle: "year",
                        addonPeriodEnd: null,
                        addons: { some: {} },
                        ...(notIn.length ? { id: { notIn } } : {}),
                    },
                    select: { id: true },
                    orderBy: { id: "asc" },
                    take: BATCH,
                }),
            (subscriptionId) =>
                prisma.$transaction(async (tx) => {
                    const { organizationId } =
                        await tx.subscription.findUniqueOrThrow({
                            where: { id: subscriptionId },
                            select: { organizationId: true },
                        });
                    const sub = await lockSubInTx(tx, organizationId);
                    if (sub.billingCycle !== "year" || sub.addonPeriodEnd) {
                        return false;
                    }
                    const waiting = await tx.sarohBill.findFirst({
                        where: {
                            subscriptionId,
                            OR: [
                                { stream: "ADDONS", status: "OPEN" },
                                {
                                    kind: { in: ["FIRST", "CHANGE"] },
                                    status: { in: ["OPEN", "PAID"] },
                                    expiresAt: { gt: now },
                                },
                            ],
                        },
                        select: { id: true },
                    });
                    if (waiting) return false;
                    await packsEndInTx(tx, sub.id, organizationId, now, null);
                    this.logger.log(
                        `saroh_unbilled_packs_ended org=${organizationId}`,
                    );
                    return true;
                }),
        );
    }

    // ── 1. Cycle start ─────────────────────────────────────────────────

    async cycleStarts(now: Date, scope: Scope): Promise<number> {
        return this.each(
            "cycle_start",
            (notIn) =>
                prisma.subscription.findMany({
                    where: {
                        ...this.subWhere(scope),
                        status: { not: "CANCELLED" },
                        OR: [
                            { pendingPlanId: { not: null } },
                            { cancelAtPeriodEnd: true },
                            {
                                addons: {
                                    some: { pendingQuantity: { not: null } },
                                },
                            },
                            { addonPeriodEnd: { lte: now } },
                        ],
                        ...(notIn.length ? { id: { notIn } } : {}),
                    },
                    select: { id: true },
                    orderBy: { id: "asc" },
                    take: BATCH,
                }),
            async (subscriptionId) => {
                const ended = await prisma.$transaction((tx) =>
                    this.cycleStartInTx(tx, subscriptionId, now),
                );
                await this.auditEnded(ended);
                return ended !== null;
            },
        );
    }

    /** One subscription's cycle start; the add-ons it dropped, or null when nothing applied. */
    private async cycleStartInTx(
        tx: Tx,
        subscriptionId: string,
        now: Date,
    ): Promise<{
        organizationId: string;
        subscriptionId: string;
        addons: { addonId: string; quantity: number }[];
    } | null> {
        const { organizationId } = await tx.subscription.findUniqueOrThrow({
            where: { id: subscriptionId },
            select: { organizationId: true },
        });
        const sub = await lockSubInTx(tx, organizationId);
        const out = {
            organizationId,
            subscriptionId,
            addons: [] as { addonId: string; quantity: number }[],
        };
        // Free chosen for the cycle's end: the plan ends, with nothing more to say.
        if (sub.cancelAtPeriodEnd) {
            if (!sub.currentPeriodEnd || sub.currentPeriodEnd > now)
                return null;
            await planEndsInTx(tx, sub.id, organizationId, now, null);
            return out;
        }
        const today = dayColumn(istDayOf(now));
        const latest = (stream: "PLAN" | "ADDONS") =>
            tx.sarohBill.findFirst({
                where: {
                    subscriptionId,
                    stream,
                    kind: "RENEWAL",
                    status: { in: ["OPEN", "PAID"] },
                    cycleStart: { lte: today },
                },
                orderBy: { cycleStart: "desc" },
            });
        const planBill = await latest("PLAN");
        const addonBill = await latest("ADDONS");
        let applied = false;
        const holdingsOf = (bill: { bill: Prisma.JsonValue }) =>
            periodBillSchema
                .parse(bill.bill)
                .lines.filter((l) => l.kind === "CHARGE" && l.ref !== "plan")
                .map((l) => ({ addonId: l.ref, quantity: l.quantity }));

        // A pending plan frozen into the bill of the cycle that has begun.
        if (sub.pendingPlanId && planBill?.planId === sub.pendingPlanId) {
            const merge =
                sub.billingCycle === "year" && planBill.cycle === "month";
            await tx.subscription.update({
                where: { id: sub.id },
                data: {
                    planId: sub.pendingPlanId,
                    billingCycle: planBill.cycle,
                    pendingPlanId: null,
                    pendingFrom: null,
                    // The year-end merge: the packs' own cycle ends; its token renews the plan now.
                    ...(merge
                        ? {
                              addonAnchorDay: null,
                              addonPeriodEnd: null,
                              addonPaymentDueUntil: null,
                          }
                        : {}),
                },
            });
            if (planBill.cycle === "month") {
                out.addons.push(
                    ...(await this.setHoldingsInTx(
                        tx,
                        sub.id,
                        organizationId,
                        sub.addons,
                        holdingsOf(planBill),
                    )),
                );
            }
            applied = true;
        }

        // Removals frozen into the packs' bill of the cycle that has begun.
        const yearly = sub.billingCycle === "year" && !applied;
        const packsBill = yearly ? addonBill : planBill;
        if (packsBill) {
            const frozen = holdingsOf(packsBill);
            for (const a of sub.addons) {
                if (
                    a.pendingQuantity === null ||
                    packsBill.createdAt < a.updatedAt
                )
                    continue;
                const q =
                    frozen.find((h) => h.addonId === a.addonId)?.quantity ?? 0;
                if (q !== a.pendingQuantity) continue;
                if (q === 0) {
                    await tx.subscriptionAddon.delete({ where: { id: a.id } });
                    out.addons.push({
                        addonId: a.addonId,
                        quantity: a.quantity,
                    });
                } else {
                    await tx.subscriptionAddon.update({
                        where: { id: a.id },
                        data: { quantity: q, pendingQuantity: null },
                    });
                }
                applied = true;
            }
        }

        // A yearly plan's packs all removed: their cycle ends at its renewal.
        if (
            yearly &&
            sub.addonPeriodEnd &&
            sub.addonPeriodEnd <= now &&
            !(await tx.subscriptionAddon.findFirst({
                where: {
                    subscriptionId,
                    OR: [
                        { pendingQuantity: { gt: 0 } },
                        { pendingQuantity: null, quantity: { gt: 0 } },
                    ],
                },
            }))
        ) {
            await packsEndInTx(tx, sub.id, organizationId, now, null);
            applied = true;
        }
        return applied ? out : null;
    }

    /** The business holds exactly `held` (a monthly bill's add-on lines); returns what it dropped. */
    private async setHoldingsInTx(
        tx: Tx,
        subscriptionId: string,
        organizationId: string,
        before: { id: string; addonId: string; quantity: number }[],
        held: { addonId: string; quantity: number }[],
    ) {
        const dropped = before.filter(
            (a) => !held.some((h) => h.addonId === a.addonId),
        );
        await tx.subscriptionAddon.deleteMany({
            where: {
                subscriptionId,
                addonId: { notIn: held.map((h) => h.addonId) },
            },
        });
        for (const h of held) {
            await tx.subscriptionAddon.upsert({
                where: {
                    subscriptionId_addonId: {
                        subscriptionId,
                        addonId: h.addonId,
                    },
                },
                create: {
                    organizationId,
                    subscriptionId,
                    addonId: h.addonId,
                    quantity: h.quantity,
                },
                update: { quantity: h.quantity, pendingQuantity: null },
            });
        }
        return dropped.map((a) => ({
            addonId: a.addonId,
            quantity: a.quantity,
        }));
    }

    /** Packs that ended with a plan change, in the audit log as the old sweep records them. */
    private async auditEnded(
        ended: {
            organizationId: string;
            subscriptionId: string;
            addons: { addonId: string; quantity: number }[];
        } | null,
    ): Promise<void> {
        if (!this.audit || !ended) return;
        for (const addon of ended.addons) {
            await this.audit.record({
                action: AuditAction.PlanAddonChange,
                actorUserId: SWEEP_ACTOR,
                organizationId: ended.organizationId,
                targetType: "subscription",
                targetId: ended.subscriptionId,
                outcome: AuditOutcome.Success,
                metadata: {
                    addonId: addon.addonId,
                    from: addon.quantity,
                    to: 0,
                    reason: "plan-change",
                },
            });
        }
    }

    // ── 2. Stuck charges ───────────────────────────────────────────────

    async stuckCharges(now: Date, scope: Scope): Promise<void> {
        const charges = await prisma.sarohCharge.findMany({
            where: {
                kind: "RENEWAL_DEBIT",
                status: { in: ["CREATED", "ORDERED", "DEBITING", "UNKNOWN"] },
                bill: { subscription: this.subWhere(scope) },
            },
            include: { bill: { select: { cycleStart: true } } },
            take: 1000,
        });
        for (const c of charges) {
            try {
                await this.stuckCharge(c, now);
            } catch (error) {
                this.logger.error(
                    `saroh_renewal_step_failed step=stuck id=${c.id}: ${errorName(error)}`,
                );
            }
        }
    }

    /** Whether a step of this charge is waiting in the queue. */
    private async stepQueued(chargeId: string): Promise<boolean> {
        const n = await prisma.job.count({
            where: {
                type: "billing.renewal.charge",
                status: { in: ["PENDING", "PROCESSING"] },
                payload: { path: ["chargeId"], equals: chargeId },
            },
        });
        return n > 0;
    }

    /**
     * A CREATED or ORDERED charge whose PREPARE or DEBIT job was lost (dead-
     * lettered, or claimed by a build without the handler): queued again.
     * The step re-checks the cutoff and sends a pay link when it's too late.
     */
    private async requeueLostStep(
        c: {
            id: string;
            organizationId: string;
            billId: string;
            status: string;
            debitAfter: Date | null;
            createdAt: Date;
            updatedAt: Date;
            bill: { cycleStart: Date };
        },
        now: Date,
    ): Promise<boolean> {
        const renewalAt = renewalAtOf(c.bill);
        const step = c.status === "CREATED" ? "PREPARE" : "DEBIT";
        // Not yet due: a CREATED charge before T-2, an ORDERED one before its debit.
        const dueAt =
            step === "PREPARE"
                ? renewalAt.getTime() - CHARGE_LEAD_MS
                : Math.max(renewalAt.getTime(), c.debitAfter?.getTime() ?? 0);
        const settledFor = c.updatedAt.getTime() + HOUR_MS < now.getTime();
        if (dueAt + HOUR_MS > now.getTime() || !settledFor) return false;
        if (await this.stepQueued(c.id)) return false;
        this.logger.error(
            `saroh_charge_stuck step=${step} charge=${c.id} requeued=true`,
        );
        await prisma.$transaction(async (tx) => {
            await enqueueRenewalChargeInTx(tx, c, step, now);
            await raiseBillingActionInTx(tx, {
                organizationId: c.organizationId,
                code: "saroh_charge_step_requeued",
                refs: { charge: c.id, bill: c.billId },
                note: `The ${step} step of bill ${c.billId}'s autopay charge was lost, so Saroh queued it again. If it's too late to charge, the bill goes out as a pay link by itself. Never charge by hand.`,
                dedupeKey: `saroh_charge_step_requeued:charge:${c.id}:${step}`,
            });
        });
        return true;
    }

    private async stuckCharge(
        c: Awaited<ReturnType<typeof prisma.sarohCharge.findMany>>[number] & {
            bill: { cycleStart: Date };
        },
        now: Date,
    ): Promise<void> {
        const method = (c.method ?? "").toLowerCase();
        if (c.status === "CREATED") {
            await this.requeueLostStep(c, now);
            return;
        }
        if (c.status === "ORDERED") {
            if (await this.requeueLostStep(c, now)) return;
            if (
                c.debitAfter &&
                c.debitAfter.getTime() + HOUR_MS < now.getTime()
            ) {
                this.logger.warn(
                    `saroh_charge_stuck step=PREPARE charge=${c.id} method=${method}`,
                );
            }
            if (
                c.notificationStatus === "PENDING" &&
                c.createdAt.getTime() + 24 * HOUR_MS < now.getTime()
            ) {
                this.logger.warn(`saroh_charge_notice_late charge=${c.id}`);
            }
            return;
        }
        const since = c.debitAfter ?? c.updatedAt;
        if (since.getTime() + 24 * HOUR_MS < now.getTime() && c.lastLookupAt) {
            this.logger.error(`saroh_charge_stuck step=LOOK charge=${c.id}`);
            await prisma.$transaction((tx) => outcomeUnknownInTx(tx, c));
            return;
        }
        if (c.updatedAt.getTime() + HOUR_MS < now.getTime()) {
            const looking = await prisma.job.count({
                where: {
                    type: "billing.renewal.charge",
                    status: { in: ["PENDING", "PROCESSING"] },
                    payload: { path: ["chargeId"], equals: c.id },
                },
            });
            if (looking === 0) {
                this.logger.error(
                    `saroh_charge_stuck step=DEBIT charge=${c.id}`,
                );
                // A LOOK settles it, a debit never taken included (`DEBIT_UNANSWERED_MS`).
                await prisma.$transaction(async (tx) => {
                    await enqueueRenewalChargeInTx(tx, c, "LOOK", now);
                    await outcomeUnknownInTx(tx, c);
                });
            }
        }
    }

    // ── 3. Lapse ───────────────────────────────────────────────────────

    async lapses(now: Date, scope: Scope): Promise<number> {
        return this.each(
            "lapse",
            (notIn) =>
                this.billRows(
                    {
                        status: "OPEN",
                        collectBy: "PAY_LINK",
                        dueAt: { lte: now },
                    },
                    scope,
                    notIn,
                ),
            async (billId) => {
                await this.settleOrdered(billId, now);
                return prisma.$transaction((tx) =>
                    lapseDueBillInTx(tx, billId, now),
                );
            },
        );
    }

    /**
     * Before a bill lapses or opens its payment due (U9): a one-time,
     * pay-link or Pay now setup order still ORDERED is asked about, so a payer who paid while
     * the webhook was lost is never told "due". Never throws.
     */
    private async settleOrdered(billId: string, now: Date): Promise<void> {
        const ordered = await prisma.sarohCharge.count({
            where: {
                billId,
                status: "ORDERED",
                // SETUP: Pay and set up autopay's own order no longer holds the bill.
                kind: { in: ["ONE_TIME", "PAY_LINK", "SETUP"] },
            },
        });
        if (ordered === 0) return;
        try {
            const tokens = this.providers.get(TOKEN_PROVIDER).tokens;
            if (!tokens) return;
            const charges = new RenewalChargeHandler(
                this.providers,
                this.invoices,
            );
            await reconcileBillOnce(billId, now, {
                tokens,
                invoices: this.invoices,
                look: (chargeId, at) => charges.lookChargeOnce(chargeId, at),
            });
        } catch (error) {
            this.logger.warn(
                `saroh_renewal_step_failed step=reconcile id=${billId}: ${errorName(error)}`,
            );
        }
    }

    // ── 4. Payment due ─────────────────────────────────────────────────

    async paymentsDue(now: Date, scope: Scope): Promise<number> {
        const open = (where: Prisma.SarohBillWhereInput) => (notIn: string[]) =>
            this.billRows(
                {
                    status: "OPEN",
                    collectBy: "PAY_LINK",
                    payBy: { lte: now },
                    dueAt: { gt: now },
                    ...where,
                },
                scope,
                notIn,
            );
        const work = async (billId: string) => {
            await this.settleOrdered(billId, now);
            return prisma.$transaction((tx) =>
                openPaymentDueInTx(tx, billId, now),
            );
        };
        return (
            (await this.each(
                "payment_due",
                open({
                    stream: "PLAN",
                    subscription: { paymentDueUntil: null },
                }),
                work,
            )) +
            (await this.each(
                "payment_due",
                open({
                    stream: "ADDONS",
                    subscription: { addonPaymentDueUntil: null },
                }),
                work,
            ))
        );
    }

    // ── 5. Charge at T-2 ───────────────────────────────────────────────

    async charges(
        now: Date,
        scope: Scope,
        report: RenewalSweepReport,
    ): Promise<number> {
        const by = dayColumn(
            istDayOf(new Date(now.getTime() + CHARGE_LEAD_MS + DAY_MS)),
        );
        return this.each(
            "charge",
            (notIn) =>
                this.billRows(
                    {
                        status: "OPEN",
                        kind: "RENEWAL",
                        collectBy: "AUTOPAY",
                        cycleStart: { lte: by },
                        charges: {
                            none: {
                                status: {
                                    in: [
                                        "CREATED",
                                        "ORDERED",
                                        "DEBITING",
                                        "UNKNOWN",
                                        "CAPTURED",
                                    ],
                                },
                            },
                        },
                    },
                    scope,
                    notIn,
                ),
            (billId) =>
                prisma.$transaction(async (tx) => {
                    const made = await this.chargeInTx(tx, billId, now);
                    if (made === "LINK") report.payLink += 1;
                    return made === "CHARGED";
                }),
        );
    }

    private async chargeInTx(
        tx: Tx,
        billId: string,
        now: Date,
    ): Promise<"CHARGED" | "LINK" | null> {
        const first = await tx.sarohBill.findUniqueOrThrow({
            where: { id: billId },
        });
        await lockSubInTx(tx, first.organizationId);
        await tx.$queryRaw`SELECT "id" FROM "SarohBill" WHERE "id" = ${billId} FOR UPDATE`;
        const bill = await tx.sarohBill.findUniqueOrThrow({
            where: { id: billId },
            include: { charges: true },
        });
        if (bill.status !== "OPEN" || bill.collectBy !== "AUTOPAY") return null;
        if (
            bill.charges.some((c) =>
                [
                    "CREATED",
                    "ORDERED",
                    "DEBITING",
                    "UNKNOWN",
                    "CAPTURED",
                ].includes(c.status),
            )
        ) {
            return null;
        }
        const { current } = await currentTokenInTx(tx, bill.organizationId);
        const lead =
            PREPARE_TIMING.aDayEarlierOnTokenCycleEnd &&
            onTokenCycleEnd(current?.startAt ?? null, renewalAtOf(bill))
                ? CHARGE_LEAD_MS + DAY_MS
                : CHARGE_LEAD_MS;
        if (renewalAtOf(bill).getTime() - lead > now.getTime()) return null;
        if (!(await tokenChargesOn(tx, bill.organizationId, this.flags))) {
            await toPayLinkInTx(tx, billId, "KILL_SWITCH", now);
            return "LINK";
        }
        const refusal = tokenRefusal(current, bill.totalPaise);
        if (refusal || !current) {
            await toPayLinkInTx(tx, billId, refusal ?? "AUTOPAY_OFF", now);
            return "LINK";
        }
        const attempt = Math.max(0, ...bill.charges.map((c) => c.attempt)) + 1;
        const charge = await tx.sarohCharge.create({
            data: {
                organizationId: bill.organizationId,
                billId,
                mandateId: current.id,
                kind: "RENEWAL_DEBIT",
                key: billChargeKey(billId, attempt),
                attempt,
                amountPaise: bill.totalPaise,
                currency: bill.currency,
            },
        });
        await enqueueRenewalChargeInTx(tx, charge, "PREPARE", now);
        return "CHARGED";
    }

    // ── 6. Freeze ──────────────────────────────────────────────────────

    async freezes(
        now: Date,
        scope: Scope,
        report: RenewalSweepReport,
    ): Promise<void> {
        const horizon = new Date(now.getTime() + YEARLY_FREEZE_LEAD_MS);
        const base = {
            ...this.subWhere(scope),
            status: { in: ["ACTIVE", "PAST_DUE"] },
            cancelAtPeriodEnd: false,
        };
        const plans = await prisma.subscription.findMany({
            where: { ...base, currentPeriodEnd: { not: null, lte: horizon } },
            include: {
                pendingPlan: { select: { interval: true, priceCents: true } },
            },
        });
        const packs = await prisma.subscription.findMany({
            where: {
                ...base,
                billingCycle: "year",
                addonPeriodEnd: {
                    not: null,
                    lte: new Date(now.getTime() + FREEZE_LEAD_MS),
                },
                addons: {
                    some: {
                        OR: [
                            { pendingQuantity: { gt: 0 } },
                            { pendingQuantity: null, quantity: { gt: 0 } },
                        ],
                    },
                },
            },
            include: {
                pendingPlan: { select: { interval: true, priceCents: true } },
            },
        });
        type Row = (typeof plans)[number];
        const due: { sub: Row; stream: "PLAN" | "ADDONS"; renewal: Date }[] =
            [];
        for (const sub of plans) {
            const renewal = sub.currentPeriodEnd;
            if (!renewal) continue;
            if (sub.pendingPlan?.priceCents === 0) continue;
            const merge =
                sub.billingCycle === "year" &&
                sub.pendingPlan?.interval === "month";
            const lead =
                sub.billingCycle === "year" && !merge
                    ? YEARLY_FREEZE_LEAD_MS
                    : FREEZE_LEAD_MS;
            if (renewal.getTime() - lead <= now.getTime())
                due.push({ sub, stream: "PLAN", renewal });
        }
        for (const sub of packs) {
            const renewal = sub.addonPeriodEnd;
            if (!renewal) continue;
            const merge = sub.pendingPlan?.interval === "month";
            // The last packs cycle before a year-end merge: the merged bill takes the packs.
            if (
                merge &&
                sub.currentPeriodEnd &&
                istDayOf(renewal) >=
                    addDays(istDayOf(sub.currentPeriodEnd), -MERGE_SKIP_DAYS)
            ) {
                report.skipped += 1;
                continue;
            }
            due.push({ sub, stream: "ADDONS", renewal });
        }
        for (const { sub, stream, renewal } of due) {
            const frozen = await prisma.sarohBill.findFirst({
                where: {
                    organizationId: sub.organizationId,
                    stream,
                    kind: "RENEWAL",
                    status: { in: ["OPEN", "PAID"] },
                    cycleStart: dayColumn(istDayOf(renewal)),
                },
                select: { id: true },
            });
            if (frozen) continue;
            report.picked += 1;
            try {
                await this.freezeOne(sub.organizationId, stream, now, report);
            } catch (error) {
                this.logger.error(
                    `saroh_renewal_step_failed step=freeze id=${sub.id}: ${errorName(error)}`,
                );
            }
        }
    }

    private async freezeOne(
        organizationId: string,
        stream: "PLAN" | "ADDONS",
        now: Date,
        report: RenewalSweepReport,
    ): Promise<void> {
        // (a) No lock: the token renewals charge. (b) Read it from Razorpay.
        const { current } = await currentTokenInTx(prisma, organizationId);
        const tokens = this.providers.get(TOKEN_PROVIDER).tokens;
        let read = null;
        if (current?.providerTokenId && tokens) {
            try {
                read = await tokens.getToken({
                    organizationId,
                    providerCustomerId: current.providerCustomerId ?? "",
                    providerTokenId: current.providerTokenId,
                    setupOrderId: current.setupOrderId,
                });
            } catch {
                // UNKNOWN or REFUSED: the stored row stands (the adapter logs it).
            }
        }
        // (c) One transaction: billing-cycle → Subscription → token → bill.
        await prisma.$transaction(async (tx) => {
            await lockSubInTx(tx, organizationId);
            if (current && read)
                await noteTokenReadInTx(tx, current.id, read, now);
            const made = await freezeBillInTx(
                tx,
                { organizationId, kind: "RENEWAL", stream, now },
                await renewalChooserInTx(tx, organizationId, now, this.flags),
            );
            if (made.status === "EXISTS") {
                report.skipped += 1;
                return;
            }
            report.billed += 1;
            if (made.bill.totalPaise === 0) {
                await applyFreeBillInTx(tx, made.bill.id, now, this.invoices);
                return;
            }
            if (made.bill.collectBy === "PAY_LINK") {
                report.payLink += 1;
                await openBillToPayInTx(tx, made.bill.id, now);
            }
            const after = await currentTokenInTx(tx, organizationId);
            if (
                made.periodBill.autopay.reason === "ABOVE_TOP_STEP" &&
                after.current
            ) {
                // Owner, 29 Nov (a): a bill past the top step ends the token.
                await markTokenForCancelInTx(
                    tx,
                    after.current.id,
                    "ABOVE_TOP_STEP",
                    now,
                );
            }
        });
    }

    // ── 7. Reminders ───────────────────────────────────────────────────

    async reminders(now: Date, scope: Scope): Promise<number> {
        const until = dayColumn(
            istDayOf(
                new Date(now.getTime() + YEARLY_REMINDER_STAGES[0] * DAY_MS),
            ),
        );
        const bills = await prisma.sarohBill.findMany({
            where: {
                status: "OPEN",
                kind: "RENEWAL",
                collectBy: { in: ["AUTOPAY", "PAY_LINK"] },
                cycleStart: { gte: dayColumn(istDayOf(now)), lte: until },
                subscription: this.subWhere(scope),
            },
        });
        let told = 0;
        for (const bill of bills) {
            const renewsAt = renewalAtOf(bill);
            if (renewsAt <= now) continue;
            try {
                const yearly = bill.stream === "PLAN" && bill.cycle === "year";
                if (yearly) {
                    const stage = planEndingStage(renewsAt, now);
                    if (
                        bill.collectBy !== "PAY_LINK" ||
                        !stage ||
                        !YEARLY_REMINDER_STAGES.includes(stage)
                    )
                        continue;
                    const sent = await prisma.$transaction((tx) =>
                        emailOnceInTx(
                            tx,
                            `bill-to-pay:${bill.id}:REMINDER:${stage}`,
                            {
                                kind: "BILL_TO_PAY",
                                organizationId: bill.organizationId,
                                billId: bill.id,
                                moment: "REMINDER",
                                stage,
                            },
                        ),
                    );
                    if (sent) told += 1;
                    continue;
                }
                if (renewsAt.getTime() - now.getTime() > REMINDER_DAYS * DAY_MS)
                    continue;
                const sent = await prisma.$transaction(async (tx) => {
                    const eventKey = renewalReminderEventKey(
                        bill.subscriptionId,
                        renewsAt,
                    );
                    if (
                        !(await claimOnceInTx(
                            tx,
                            bill.organizationId,
                            eventKey,
                            RENEWAL_REMINDER_NOTICE_KIND,
                        ))
                    ) {
                        return false;
                    }
                    await enqueueBillingEmail(tx, {
                        kind: "RENEWAL",
                        organizationId: bill.organizationId,
                        subscriptionId: bill.subscriptionId,
                        renewsAt: renewsAt.toISOString(),
                        billId: bill.id,
                    });
                    return true;
                });
                if (sent) told += 1;
            } catch (error) {
                this.logger.error(
                    `saroh_renewal_step_failed step=remind id=${bill.id}: ${errorName(error)}`,
                );
            }
        }
        return told;
    }

    // ── The chain ──────────────────────────────────────────────────────

    /** Enqueue the next run unless one is waiting. Never throws. */
    async schedule(runAt: Date): Promise<boolean> {
        try {
            await prisma.$transaction(async (tx) => {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${CHAIN_LOCK}))`;
                const waiting = await tx.job.count({
                    where: {
                        type: BILLING_RENEWAL_SWEEP_TYPE,
                        status: "PENDING",
                    },
                });
                if (waiting > 0) return;
                await tx.job.create({
                    data: {
                        type: BILLING_RENEWAL_SWEEP_TYPE,
                        payload: {},
                        runAt,
                    },
                });
            });
            return true;
        } catch (error) {
            this.logger.error(
                `Could not schedule the next renewal sweep: ${errorName(error)}`,
            );
            return false;
        }
    }

    /**
     * Start the chain when nothing is waiting or running, but only once a
     * business is on tokens: before the switch, nothing is scheduled.
     */
    async ensureScheduled(now: Date = new Date()): Promise<void> {
        try {
            const onTokens = await prisma.subscription.count({
                where: { collection: "TOKENS" },
                take: 1,
            });
            if (onTokens === 0) return;
            const live = await prisma.job.count({
                where: {
                    type: BILLING_RENEWAL_SWEEP_TYPE,
                    status: { in: ["PENDING", "PROCESSING"] },
                },
            });
            if (live > 0) return;
            await this.schedule(now);
        } catch (error) {
            this.logger.error(
                `Could not check the renewal sweep chain: ${errorName(error)}`,
            );
        }
    }
}

/** Whether T-2 falls on the last day of a token's monthly cycle (U15 G2). */
function onTokenCycleEnd(tokenStart: Date | null, renewalAt: Date): boolean {
    if (!tokenStart) return false;
    const anchor = Number(istDayOf(tokenStart).slice(8, 10));
    const t2 = istDayOf(new Date(renewalAt.getTime() - CHARGE_LEAD_MS));
    const next = addDays(t2, 1);
    return (
        Number(next.slice(8, 10)) === anchor ||
        (anchor > 28 && next.slice(8, 10) === "01")
    );
}
