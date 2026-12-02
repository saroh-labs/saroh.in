/**
 * `billing.renewal.charge` (billing map U8): one autopay renewal charge,
 * step by step. PREPARE makes the order (and the bank's notice) at T-2,
 * DEBIT asks for the money at the renewal instant, LOOK reads what came
 * of it. Each step is a claim (one transaction, `billing-cycle` →
 * Subscription → bill → charge), the Razorpay call between transactions,
 * then an outcome (one transaction). The charges flag is read per business
 * before any call; a charge already claimed is left to LOOK.
 *
 * U9's webhook and reconcile settle a charge through `lookChargeOnce`, so
 * the first of webhook, LOOK and reconcile wins and the rest find it done.
 */
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import type { Job, Prisma, SarohMandate } from "@saroh/database";
import { prisma } from "@saroh/database";

import { CommissionQueue } from "../../commission/commission-queue";
import { FeatureFlagService } from "../../feature-flags/feature-flags.service";
import {
    DEBIT_RETRY_MS,
    DEBIT_TRIES,
    LOOK_AFTER_MS,
    LOOK_RETRY_MS,
    LOOK_TRIES,
    PREPARE_RETRY_MS,
    PREPARE_TRIES,
} from "../../subscriptions/charge-job";
import { raiseBillingActionInTx } from "../billing-actions";
import type {
    BillingProviderFactory,
    BillingTokenCapability,
    TokenMethod,
} from "../providers/billing-provider.port";
import {
    BILLING_PROVIDER_FACTORY,
    BillingProviderError,
} from "../providers/billing-provider.port";
import { BillingTokenError } from "../providers/razorpay-tokens";
import { SarohInvoicesService } from "../saroh-invoices.service";
import { applyBillCaptureInTx, capturedFactsOf } from "./bill-capture";
import {
    renewalAtOf,
    settleChargeFailureInTx,
    toPayLinkInTx,
} from "./bill-to-pay";
import { tokenChargesOn } from "./renewal-chooser";
import { afterBillCapturedOrRaise, queueCommission } from "./token-confirm";
import { lockSubInTx } from "./token-moves";
import { TOKEN_PROVIDER } from "./tokens";
import type { PayLinkReason } from "./values";

type Tx = Prisma.TransactionClient;

export const BILLING_RENEWAL_CHARGE_TYPE = "billing.renewal.charge";

const HOUR_MS = 60 * 60 * 1000;

/** The renewal charge is written this long before the renewal instant (T-2, t14). */
export const CHARGE_LEAD_MS = 48 * HOUR_MS;
/**
 * PREPARE gives up this long before the renewal instant (the repo's
 * `PRE_DEBIT_LEAD_HOURS`), so a UPI debit at renewal is at least that long
 * after its notice.
 */
export const PREPARE_CUTOFF_MS = 26 * HOUR_MS;
/**
 * When the debit is asked (owner, 29 Nov, README (j)): at the renewal
 * instant, inside the token's own cycle. U15 may switch it to
 * `AFTER_NOTICE` once Razorpay is seen to accept a debit in the cycle
 * before; then the T-3 words say "from ‹day›".
 */
export const TOKEN_DEBIT_AT: "RENEWAL" | "AFTER_NOTICE" = "RENEWAL";
/**
 * Whether Razorpay retries a failed debit itself (README (g)): a failure
 * before the renewal instant is then not final. All off until U15 settles
 * it in Live.
 */
export const TOKEN_RAZORPAY_RETRIES: Record<TokenMethod, boolean> = {
    UPI: false,
    CARD: false,
};

/**
 * A debit Razorpay holds no payment for this long after the renewal (all
 * of DEBIT's waits, then a day) was never taken: the bill goes to a pay link.
 */
export const DEBIT_UNANSWERED_MS = DEBIT_TRIES * DEBIT_RETRY_MS + 24 * HOUR_MS;

export type RenewalChargeStep = "PREPARE" | "DEBIT" | "LOOK";

export interface RenewalChargePayload {
    chargeId: string;
    step: RenewalChargeStep;
    /** How many times this step has already found "not yet" or no answer. */
    tries?: number;
}

/** What a LOOK found: settled one way, or nothing yet (or nothing to look at). */
export type LookOutcome = "CAPTURED" | "FAILED" | "WAITING" | "NONE";

const STEPS: readonly string[] = ["PREPARE", "DEBIT", "LOOK"];

function payloadOf(payload: unknown): RenewalChargePayload | null {
    if (typeof payload !== "object" || payload === null) return null;
    const p = payload as Record<string, unknown>;
    if (typeof p.chargeId !== "string" || !STEPS.includes(String(p.step))) {
        return null;
    }
    return {
        chargeId: p.chargeId,
        step: p.step as RenewalChargeStep,
        tries: typeof p.tries === "number" ? p.tries : 0,
    };
}

/** Queue a step of a charge, on the caller's transaction. */
export async function enqueueRenewalChargeInTx(
    tx: Pick<Tx, "job">,
    charge: { id: string; organizationId: string },
    step: RenewalChargeStep,
    runAt: Date,
    tries = 0,
): Promise<void> {
    await tx.job.create({
        data: {
            type: BILLING_RENEWAL_CHARGE_TYPE,
            organizationId: charge.organizationId,
            payload: { chargeId: charge.id, step, tries },
            runAt,
        },
    });
}

/** Why the token can't take `amountPaise`, or null when it can. */
export function tokenRefusal(
    mandate: Pick<
        SarohMandate,
        "isCurrent" | "status" | "maxAmountPaise"
    > | null,
    amountPaise: number,
): "AUTOPAY_OFF" | "ABOVE_TOKEN" | null {
    if (!mandate?.isCurrent || mandate.status !== "ACTIVE") {
        return "AUTOPAY_OFF";
    }
    return mandate.maxAmountPaise < amountPaise ? "ABOVE_TOKEN" : null;
}

/** The charge with its bill and token, under `billing-cycle` → Subscription → bill → charge. */
async function lockChargeInTx(tx: Tx, chargeId: string) {
    const first = await tx.sarohCharge.findUnique({
        where: { id: chargeId },
        select: { organizationId: true, billId: true },
    });
    if (!first) return null;
    const sub = await lockSubInTx(tx, first.organizationId);
    await tx.$queryRaw`SELECT "id" FROM "SarohBill" WHERE "id" = ${first.billId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "SarohCharge" WHERE "id" = ${chargeId} FOR UPDATE`;
    const charge = await tx.sarohCharge.findUniqueOrThrow({
        where: { id: chargeId },
        include: { bill: true, mandate: true },
    });
    return { sub, charge };
}

const DEBIT_REFUSAL_LINK: Partial<Record<string, PayLinkReason>> = {
    not_current: "AUTOPAY_OFF",
    not_active: "AUTOPAY_OFF",
    above_max: "ABOVE_TOKEN",
    flag_off: "KILL_SWITCH",
    cycle_moved: "AUTOPAY_OFF",
};

@Injectable()
export class RenewalChargeHandler {
    private readonly logger = new Logger(RenewalChargeHandler.name);

    constructor(
        @Inject(BILLING_PROVIDER_FACTORY)
        private readonly providers: BillingProviderFactory,
        private readonly invoices: SarohInvoicesService,
        @Optional() private readonly commission?: CommissionQueue,
        @Optional()
        private readonly flags: FeatureFlagService = new FeatureFlagService(),
    ) {}

    readonly handle = async (job: Job): Promise<void> => {
        const p = payloadOf(job.payload);
        if (!p) {
            this.logger.error(`saroh_renewal_charge_bad_payload job=${job.id}`);
            return;
        }
        const now = new Date();
        if (p.step === "PREPARE") await this.prepare(p.chargeId, now, p.tries);
        else if (p.step === "DEBIT") await this.debit(p.chargeId, now, p.tries);
        else await this.look(p.chargeId, now, p.tries);
    };

    private tokens(): BillingTokenCapability {
        const tokens = this.providers.get(TOKEN_PROVIDER).tokens;
        if (!tokens)
            throw new Error("Saroh's billing provider holds no tokens");
        return tokens;
    }

    /** PREPARE: the order and its notice, for a CREATED charge on an OPEN autopay bill. */
    async prepare(chargeId: string, now: Date, tries = 0): Promise<void> {
        const claim = await prisma.$transaction(async (tx) => {
            const locked = await lockChargeInTx(tx, chargeId);
            if (locked?.charge.status !== "CREATED") return null;
            const { charge } = locked;
            const { bill, mandate } = charge;
            if (bill.status !== "OPEN" || bill.collectBy !== "AUTOPAY") {
                await tx.sarohCharge.updateMany({
                    where: { id: chargeId, status: "CREATED" },
                    data: { status: "ABANDONED", finalAt: now },
                });
                return null;
            }
            const renewalAt = renewalAtOf(bill);
            if (
                !(await tokenChargesOn(tx, charge.organizationId, this.flags))
            ) {
                await toPayLinkInTx(tx, bill.id, "KILL_SWITCH", now);
                return null;
            }
            const refusal = tokenRefusal(mandate, charge.amountPaise);
            if (refusal || !mandate?.providerTokenId) {
                await toPayLinkInTx(tx, bill.id, refusal ?? "AUTOPAY_OFF", now);
                return null;
            }
            if (now.getTime() > renewalAt.getTime() - PREPARE_CUTOFF_MS) {
                await toPayLinkInTx(tx, bill.id, "FAILED", now);
                this.logger.warn(
                    `saroh_charge_stuck step=PREPARE charge=${chargeId} method=${mandate.method.toLowerCase()}`,
                );
                return null;
            }
            return { charge, mandate, renewalAt };
        });
        if (!claim) return;
        const { charge, mandate, renewalAt } = claim;
        const debitAt = TOKEN_DEBIT_AT === "RENEWAL" ? renewalAt : now;
        let prepared;
        try {
            prepared = await this.tokens().prepareCharge({
                organizationId: charge.organizationId,
                billId: charge.billId,
                attempt: charge.attempt,
                providerTokenId: mandate.providerTokenId ?? "",
                providerCustomerId: mandate.providerCustomerId ?? "",
                method: mandate.method as TokenMethod,
                amountPaise: charge.amountPaise,
                maxAmountPaise: mandate.maxAmountPaise,
                debitAt,
            });
        } catch (error) {
            await this.prepareFailed(charge, error, now, tries);
            return;
        }
        await prisma.$transaction(async (tx) => {
            await lockChargeInTx(tx, chargeId);
            const ordered = await tx.sarohCharge.updateMany({
                where: { id: chargeId, status: "CREATED" },
                data: {
                    status: "ORDERED",
                    providerOrderId: prepared.providerOrderId,
                    notificationStatus: prepared.notificationStatus,
                    debitAfter: prepared.debitAfter,
                    method: mandate.method,
                },
            });
            if (ordered.count === 0) return;
            const at =
                prepared.debitAfter > debitAt ? prepared.debitAfter : debitAt;
            await enqueueRenewalChargeInTx(tx, charge, "DEBIT", at);
        });
        if (prepared.debitAfter > renewalAt) {
            const by = Math.ceil(
                (prepared.debitAfter.getTime() - renewalAt.getTime()) / HOUR_MS,
            );
            this.logger.warn(
                `saroh_charge_debit_after_renewal charge=${chargeId} by=${by}`,
            );
        }
    }

    private async prepareFailed(
        charge: { id: string; organizationId: string; billId: string },
        error: unknown,
        now: Date,
        tries: number,
    ): Promise<void> {
        const kind =
            error instanceof BillingProviderError ? error.kind : "UNKNOWN";
        this.logger.warn(
            `saroh_charge_prepare_failed charge=${charge.id} kind=${kind}`,
        );
        if (error instanceof BillingTokenError && error.aboveLimit) {
            await prisma.$transaction((tx) =>
                toPayLinkInTx(tx, charge.billId, "ABOVE_TOKEN", now),
            );
            return;
        }
        if (kind === "REFUSED") {
            await prisma.$transaction((tx) =>
                settleChargeFailureInTx(tx, charge.id, now, "prepare_refused"),
            );
            return;
        }
        if (tries + 1 < PREPARE_TRIES) {
            // The same receipt finds the order a lost answer made.
            await prisma.$transaction((tx) =>
                enqueueRenewalChargeInTx(
                    tx,
                    charge,
                    "PREPARE",
                    new Date(now.getTime() + PREPARE_RETRY_MS),
                    tries + 1,
                ),
            );
            return;
        }
        // No answer after every try: nothing was debited (no DEBIT was asked), so the bill goes by link.
        this.logger.warn(`saroh_charge_stuck step=PREPARE charge=${charge.id}`);
        await prisma.$transaction((tx) =>
            settleChargeFailureInTx(tx, charge.id, now, "prepare_unanswered"),
        );
    }

    /** DEBIT: claimed once by one guarded UPDATE, then asked of Razorpay. */
    async debit(chargeId: string, now: Date, tries = 0): Promise<void> {
        const claim = await prisma.$transaction(async (tx) => {
            const locked = await lockChargeInTx(tx, chargeId);
            if (locked?.charge.status !== "ORDERED") return null;
            const { sub, charge } = locked;
            const { bill, mandate } = charge;
            if (
                !(await tokenChargesOn(tx, charge.organizationId, this.flags))
            ) {
                await this.refuseInTx(tx, charge, "flag_off", now);
                return null;
            }
            if (charge.debitAfter && charge.debitAfter > now) {
                await enqueueRenewalChargeInTx(
                    tx,
                    charge,
                    "DEBIT",
                    charge.debitAfter,
                    tries,
                );
                return null;
            }
            const renewalAt = renewalAtOf(bill);
            const renews =
                bill.stream === "PLAN"
                    ? sub.currentPeriodEnd
                    : sub.addonPeriodEnd;
            if (renews?.getTime() !== renewalAt.getTime()) {
                await this.refuseInTx(tx, charge, "cycle_moved", now);
                return null;
            }
            const claimed = await tx.$executeRaw`
                UPDATE "SarohCharge" c SET "status" = 'DEBITING', "updatedAt" = ${now}
                 WHERE c."id" = ${chargeId}
                   AND c."status" = 'ORDERED'
                   AND c."debitAfter" <= ${now}
                   AND EXISTS (SELECT 1 FROM "SarohBill" b
                                WHERE b."id" = c."billId" AND b."status" = 'OPEN'
                                  AND b."collectBy" = 'AUTOPAY'
                                  AND b."cycleStart" = ${bill.cycleStart})
                   AND EXISTS (SELECT 1 FROM "SarohMandate" m
                                WHERE m."id" = c."mandateId" AND m."isCurrent"
                                  AND m."status" = 'ACTIVE'
                                  AND m."maxAmountPaise" >= c."amountPaise")`;
            if (claimed === 0) {
                const reason =
                    bill.status !== "OPEN" || bill.collectBy !== "AUTOPAY"
                        ? "bill_closed"
                        : !mandate?.isCurrent
                          ? "not_current"
                          : mandate.status !== "ACTIVE"
                            ? "not_active"
                            : "above_max";
                await this.refuseInTx(tx, charge, reason, now);
                return null;
            }
            if (!mandate) return null;
            return { charge, mandate, renewalAt };
        });
        if (!claim) return;
        const { charge, mandate, renewalAt } = claim;
        let result;
        try {
            result = await this.tokens().charge({
                organizationId: charge.organizationId,
                billId: charge.billId,
                attempt: charge.attempt,
                providerOrderId: charge.providerOrderId ?? "",
                providerTokenId: mandate.providerTokenId ?? "",
                providerCustomerId: mandate.providerCustomerId ?? "",
                amountPaise: charge.amountPaise,
                maxAmountPaise: mandate.maxAmountPaise,
            });
        } catch (error) {
            await this.debitThrew(charge, error, now);
            return;
        }
        await prisma.$transaction(async (tx) => {
            await lockChargeInTx(tx, chargeId);
            if (result.providerPaymentId) {
                await tx.sarohCharge.updateMany({
                    where: { id: chargeId, status: "DEBITING" },
                    data: { providerPaymentId: result.providerPaymentId },
                });
            }
            switch (result.status) {
                case "SUCCEEDED":
                    await enqueueRenewalChargeInTx(tx, charge, "LOOK", now);
                    return;
                case "PENDING":
                    await enqueueRenewalChargeInTx(
                        tx,
                        charge,
                        "LOOK",
                        new Date(now.getTime() + LOOK_AFTER_MS),
                    );
                    return;
                case "FAILED":
                    if (this.retried(mandate.method, now, renewalAt)) {
                        await enqueueRenewalChargeInTx(
                            tx,
                            charge,
                            "LOOK",
                            renewalAt,
                        );
                        return;
                    }
                    await settleChargeFailureInTx(
                        tx,
                        chargeId,
                        now,
                        "debit_failed",
                    );
                    return;
                case "NOT_YET":
                    await tx.sarohCharge.updateMany({
                        where: { id: chargeId, status: "DEBITING" },
                        data: { status: "ORDERED" },
                    });
                    if (tries + 1 < DEBIT_TRIES) {
                        await enqueueRenewalChargeInTx(
                            tx,
                            charge,
                            "DEBIT",
                            new Date(now.getTime() + DEBIT_RETRY_MS),
                            tries + 1,
                        );
                        return;
                    }
                    // The bank's notice never cleared the debit in all that time.
                    await settleChargeFailureInTx(
                        tx,
                        chargeId,
                        now,
                        "notice_not_cleared",
                        "NOTICE_FAILED",
                    );
            }
        });
    }

    /** A refused DEBIT claim: the charge abandoned, its bill (if still autopay) a bill to pay. */
    private async refuseInTx(
        tx: Tx,
        charge: { id: string; billId: string },
        reason: string,
        now: Date,
    ): Promise<void> {
        this.logger.log(
            `saroh_charge_claim_refused charge=${charge.id} reason=${reason}`,
        );
        await tx.sarohCharge.updateMany({
            where: { id: charge.id, status: "ORDERED" },
            data: { status: "ABANDONED", finalAt: now },
        });
        const link = DEBIT_REFUSAL_LINK[reason];
        if (link) await toPayLinkInTx(tx, charge.billId, link, now);
    }

    private async debitThrew(
        charge: { id: string; organizationId: string; billId: string },
        error: unknown,
        now: Date,
    ): Promise<void> {
        const refused =
            error instanceof BillingProviderError && error.kind === "REFUSED";
        this.logger.warn(
            `saroh_charge_debit_failed charge=${charge.id} kind=${refused ? "REFUSED" : "UNKNOWN"}`,
        );
        await prisma.$transaction(async (tx) => {
            await lockChargeInTx(tx, charge.id);
            if (!refused) {
                // No answer: the debit may have been taken. LOOK finds out.
                await tx.sarohCharge.updateMany({
                    where: { id: charge.id, status: "DEBITING" },
                    data: { status: "UNKNOWN" },
                });
                await enqueueRenewalChargeInTx(
                    tx,
                    charge,
                    "LOOK",
                    new Date(now.getTime() + LOOK_RETRY_MS),
                );
                return;
            }
            // Refused before any money moved.
            const above =
                error instanceof BillingTokenError && error.aboveLimit;
            if (above) {
                await tx.sarohCharge.updateMany({
                    where: { id: charge.id, status: "DEBITING" },
                    data: {
                        status: "FAILED",
                        finalAt: now,
                        failureReason: "above_limit",
                    },
                });
                await toPayLinkInTx(tx, charge.billId, "ABOVE_TOKEN", now);
                return;
            }
            await settleChargeFailureInTx(tx, charge.id, now, "debit_refused");
        });
    }

    /** Razorpay retries a failed debit itself before the renewal instant (U15). */
    private retried(method: string, now: Date, renewalAt: Date): boolean {
        return (
            TOKEN_RAZORPAY_RETRIES[method as TokenMethod] === true &&
            now < renewalAt
        );
    }

    /** LOOK, rescheduled: again later while nothing is known, Needs action after the last. */
    async look(chargeId: string, now: Date, tries = 0): Promise<LookOutcome> {
        // The last LOOK settles an order with no payment at all (a debit never taken).
        const outcome = await this.lookChargeOnce(
            chargeId,
            now,
            tries + 1 >= LOOK_TRIES,
        );
        if (outcome !== "WAITING") return outcome;
        const charge = await prisma.sarohCharge.findUnique({
            where: { id: chargeId },
            include: { bill: true },
        });
        if (!charge) return "NONE";
        const renewalAt = renewalAtOf(charge.bill);
        const retrying = this.retried(charge.method ?? "", now, renewalAt);
        if (!retrying && tries + 1 >= LOOK_TRIES) {
            this.logger.error(
                `saroh_charge_stuck step=LOOK charge=${chargeId}`,
            );
            await prisma.$transaction((tx) => outcomeUnknownInTx(tx, charge));
            return outcome;
        }
        await prisma.$transaction((tx) =>
            enqueueRenewalChargeInTx(
                tx,
                charge,
                "LOOK",
                retrying ? renewalAt : new Date(now.getTime() + LOOK_RETRY_MS),
                tries + 1,
            ),
        );
        return outcome;
    }

    /**
     * LOOK's body, not rescheduled (U9's webhook and reconcile call it): a
     * DEBITING or UNKNOWN charge read from Razorpay and settled when it
     * says so. A capture is applied as any other (U4); a failure is final
     * unless Razorpay retries it before the renewal instant. An order with
     * no payment at all is a debit never taken once `lastLook` or
     * `DEBIT_UNANSWERED_MS` past the renewal: FAILED, and a pay link.
     */
    async lookChargeOnce(
        chargeId: string,
        now: Date,
        lastLook = false,
    ): Promise<LookOutcome> {
        const charge = await prisma.$transaction(async (tx) => {
            const locked = await lockChargeInTx(tx, chargeId);
            if (
                locked?.charge.status !== "DEBITING" &&
                locked?.charge.status !== "UNKNOWN"
            ) {
                return null;
            }
            await tx.sarohCharge.update({
                where: { id: chargeId },
                data: { lastLookupAt: now },
            });
            return locked.charge;
        });
        if (!charge?.providerOrderId) return "NONE";
        let found;
        try {
            found = await this.tokens().findCharge({
                organizationId: charge.organizationId,
                providerOrderId: charge.providerOrderId,
            });
        } catch {
            return "WAITING";
        }
        if (
            found.status === "SUCCEEDED" &&
            found.providerPaymentId &&
            typeof found.amountPaise === "number"
        ) {
            const providerOrderId = charge.providerOrderId;
            const providerPaymentId = found.providerPaymentId;
            const amountPaise = found.amountPaise;
            // The payment's facts, outside the transaction, as the webhook brings them.
            let read: Awaited<ReturnType<typeof capturedFactsOf>>;
            try {
                read = await capturedFactsOf(
                    this.tokens(),
                    charge.organizationId,
                    providerPaymentId,
                );
            } catch {
                return "WAITING";
            }
            const applied = await prisma.$transaction((tx) =>
                applyBillCaptureInTx(
                    tx,
                    {
                        providerOrderId,
                        providerPaymentId,
                        amountPaise,
                        currency: found.currency ?? charge.currency,
                        capturedAt: now,
                        paidAt: read.paidAt,
                        method: read.method ?? charge.method,
                        via: "RECONCILE",
                        facts: read.facts,
                    },
                    this.invoices,
                ),
            );
            if (applied.outcome === "APPLIED" && applied.invoiceId) {
                await queueCommission(this.commission, applied.invoiceId);
            }
            if (
                applied.outcome === "APPLIED" ||
                applied.outcome === "ALREADY_APPLIED"
            ) {
                await afterBillCapturedOrRaise(charge.billId, now);
            }
            return "CAPTURED";
        }
        if (found.status === "FAILED") {
            const renewalAt = renewalAtOf(charge.bill);
            if (this.retried(charge.method ?? "", now, renewalAt)) {
                return "WAITING";
            }
            await prisma.$transaction((tx) =>
                settleChargeFailureInTx(tx, chargeId, now, "debit_failed"),
            );
            return "FAILED";
        }
        if (
            found.status === "NONE" &&
            (lastLook ||
                now.getTime() - renewalAtOf(charge.bill).getTime() >=
                    DEBIT_UNANSWERED_MS)
        ) {
            this.logger.warn(
                `saroh_charge_debit_unanswered charge=${chargeId}`,
            );
            const settled = await prisma.$transaction((tx) =>
                settleChargeFailureInTx(tx, chargeId, now, "debit_unanswered"),
            );
            return settled ? "FAILED" : "NONE";
        }
        return "WAITING";
    }
}

/** A charge Razorpay never answered: one Needs-action row per charge. */
export async function outcomeUnknownInTx(
    tx: Tx,
    charge: {
        id: string;
        organizationId: string;
        billId: string;
        providerOrderId: string | null;
        amountPaise: number;
        currency: string;
    },
): Promise<boolean> {
    return raiseBillingActionInTx(tx, {
        organizationId: charge.organizationId,
        code: "saroh_charge_outcome_unknown",
        refs: {
            charge: charge.id,
            bill: charge.billId,
            order: charge.providerOrderId,
        },
        note: `Saroh asked Razorpay to charge bill ${charge.billId} (${(charge.amountPaise / 100).toFixed(2)} ${charge.currency}) and never heard back. Check the payment in Razorpay. Captured: Check again, or reconcile invoices it next run. Failed: nothing to do; the bill and pay link go out. No payment at all: nothing to do; a few days after the renewal Saroh treats the debit as not taken and sends the pay link. Never charge by hand.`,
        dedupeKey: `saroh_charge_outcome_unknown:charge:${charge.id}`,
    });
}
