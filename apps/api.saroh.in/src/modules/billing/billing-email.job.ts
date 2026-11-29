import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import type { Job, Prisma } from "@saroh/database";
import { prisma } from "@saroh/database";
import { withGstPaise } from "@saroh/pricing-catalog";

import { appBaseOf } from "../../common/app-url";
import type { EmailOutcome, SarohBillingEmail } from "../../common/email";
import { sendSarohBillingEmail } from "../../common/email";
import { dayWords, moneyWordsMinor } from "../../common/words-format";
import { resolveCapabilities } from "../organizations/organization-policy";
import type { BillingEmailPayload } from "./billing-email-payload";
import {
    isTokenBillEmail,
    parseBillingEmailPayload,
} from "./billing-email-payload";
import type { RenderedEmail } from "./billing-emails";
import {
    autopayEndedEmail,
    customPriceChangeEmail,
    domainEmail,
    doubleChargeRefundedEmail,
    firstMonthEndingEmail,
    invoiceEmail,
    moveDownEmail,
    paymentFailedEmail,
    planEndingEmail,
    priceChangeEmail,
    termEndingEmail,
    trialEndingEmail,
} from "./billing-emails";
import type { DomainPlanService } from "./domain-plan.service";
import { domainPlan } from "./domain-plan.service";
import { paidFirstMonth } from "./offers";
import { MOVE_DOWN_CLAIM_KIND } from "./over-limit";
import { priceChangeOf, priceWords } from "./price-change";
import { composeRenewalReminder } from "./renewal-reminder";
import { renderSarohInvoicePdf } from "./saroh-invoice-paper";
import {
    FIRST_MONTH_KEY,
    SAROH_TIMEZONE,
    TOPUP_KEY,
} from "./saroh-invoice-terms";
import { sarohSeller } from "./saroh-seller";
import { termEndingOf } from "./term-ending";
import { autopayEndedToken, tokenBillEmail } from "./tokens/bill-emails";

type Tx = Prisma.TransactionClient;

/**
 * Saroh's own billing mail to a business (pricing catalogue U17): the
 * invoice for a charge with its PDF, a payment that failed, a first month
 * or a free trial ending (queued by U16), a plan about to renew (#804), a
 * plan that ends on a date (#805), an autopay that runs out (DEC-100,
 * DEC-161), a price change ahead (DEC-161) and a move to a lower plan
 * that pauses things (#801), and the business's own domain stopping with
 * its plan (DEC-139), all queued by the billing sweep. Written on the caller's transaction (the outbox),
 * so the invoice or the failed charge and its email commit together, and a
 * mail provider that is down never undoes either: a send that fails throws,
 * and the queue retries it with backoff.
 *
 * Re-read, then decide. An invoice already emailed (`emailedAt`) is not
 * sent again. A failed payment that has since been paid, a trial that is
 * no longer one, a renewal that no longer charges as told, a plan whose
 * end was moved or taken away, an autopay renewed or moved since, or a
 * price change cancelled or already approved, says
 * nothing. Each kind sends at most once per event,
 * claimed as a `CustomerNotice` once its email has left.
 *
 * Who hears: everyone on the team whose role manages billing
 * (`billing:manage`, the owner alone since 2026-10-11), in one message.
 */
export const BILLING_EMAIL_TYPE = "billing.email";

/** The once-only claim on a billing email (`CustomerNotice.kind`). */
export const BILLING_EMAIL_NOTICE_KIND = "SAROH_BILLING_EMAIL";

export type { BillingEmailPayload };

export async function enqueueBillingEmail(
    tx: Pick<Tx, "job">,
    payload: BillingEmailPayload,
    runAt?: Date,
): Promise<void> {
    await tx.job.create({
        data: {
            type: BILLING_EMAIL_TYPE,
            organizationId: payload.organizationId,
            // Plain JSON: strings, numbers, booleans, nulls and lists of them.
            payload: payload as unknown as Prisma.InputJsonObject,
            ...(runAt ? { runAt } : {}),
        },
    });
}

/** DI token: the sender, for a test to watch every send. */
export const SAROH_BILLING_SENDER = Symbol("SAROH_BILLING_SENDER");
export type SarohBillingSender = (
    email: SarohBillingEmail,
) => Promise<EmailOutcome>;

/** The emails of everyone in the business who manages its billing. */
export async function billingRecipients(
    organizationId: string,
): Promise<string[]> {
    const [members, roles] = await Promise.all([
        prisma.membership.findMany({
            where: { organizationId },
            select: {
                role: true,
                extraActions: true,
                user: { select: { email: true } },
            },
            orderBy: { userId: "asc" },
        }),
        prisma.organizationRole.findMany({
            where: { organizationId },
            select: { key: true, actions: true },
        }),
    ]);
    const to = members
        .filter((m) =>
            resolveCapabilities(
                m.role,
                roles.find((r) => r.key === m.role)?.actions ?? null,
                m.extraActions,
            ).has("billing:manage"),
        )
        .map((m) => m.user.email.trim())
        .filter((e) => e !== "");
    return [...new Set(to)];
}

const money = (paise: number) => moneyWordsMinor(paise, "INR");
const day = (d: Date) => dayWords(d, SAROH_TIMEZONE, { year: true });
/** The year in India's zone: the end of "14 Oct 2026". */
const year = (d: Date) => day(d).slice(-4);

/** "14 Oct to 13 Nov 2026"; the year on both ends only when they differ. */
export function periodWords(start: Date, end: Date): string {
    const from =
        year(start) === year(end)
            ? dayWords(start, SAROH_TIMEZONE, { year: false })
            : day(start);
    return `${from} to ${day(end)}`;
}

@Injectable()
export class BillingEmailHandler {
    private readonly logger = new Logger(BillingEmailHandler.name);

    constructor(
        @Optional()
        @Inject(SAROH_BILLING_SENDER)
        private readonly send: SarohBillingSender = sendSarohBillingEmail,
        @Optional()
        private readonly domains: DomainPlanService = domainPlan,
    ) {}

    readonly handle = async (job: Job): Promise<void> => {
        const p = parseBillingEmailPayload(job.payload);
        if (!p) {
            this.logger.error(`billing_email_bad_payload job=${job.id}`);
            return;
        }
        if (p.kind === "INVOICE") return this.invoice(job, p);
        if (isTokenBillEmail(p)) {
            // The token path's mail (billing map U8), re-read when sent.
            const { eventKey, compose } = tokenBillEmail(p, new Date());
            return this.once(job, p.organizationId, eventKey, compose);
        }
        if (p.kind === "PLAN_ENDING") return this.planEnding(job, p);
        if (p.kind === "TERM_ENDING") return this.termEnding(job, p);
        if (p.kind === "PRICE_CHANGE") return this.priceChange(job, p);
        if (p.kind === "MOVE_DOWN") return this.moveDown(job, p);
        if (p.kind === "DOMAIN") return this.domain(job, p);
        if (p.kind === "DOUBLE_CHARGE_REFUNDED") {
            const key = `saroh-billing:refunded:${p.providerPaymentId}`;
            return this.once(job, p.organizationId, key, async () => {
                const org = await prisma.organization.findUnique({
                    where: { id: p.organizationId },
                    select: { name: true },
                });
                return doubleChargeRefundedEmail({
                    businessName: org?.name ?? "your business",
                    amount:
                        p.amountPaise !== null ? money(p.amountPaise) : null,
                    reason: p.customerReason,
                });
            });
        }
        if (p.kind === "AUTOPAY_ENDED") {
            const key = `saroh-billing:autopay-ended:${p.subscriptionId}:${p.endsAt}`;
            return this.once(job, p.organizationId, key, async () => {
                // On tokens the plan continues, by a bill to pay (U10 sends it).
                if (p.collection === "TOKENS") return autopayEndedToken(p);
                const org = await prisma.organization.findUnique({
                    where: { id: p.organizationId },
                    select: { name: true },
                });
                return autopayEndedEmail({
                    businessName: org?.name ?? "your business",
                    planName: p.planName,
                    endsOn: day(new Date(p.endsAt)),
                });
            });
        }
        if (p.kind === "RENEWAL") {
            // 3 days before an autopay charge (#804), re-read as the sweep
            // read it (`renewal-reminder.ts`).
            const key = `saroh-billing:renewal:${p.subscriptionId}:${p.renewsAt}`;
            return this.once(job, p.organizationId, key, async () =>
                composeRenewalReminder(
                    prisma,
                    p,
                    new Date(),
                    `${await appBaseOf(p.organizationId)}/settings/billing`,
                ),
            );
        }
        return this.notice(job, p);
    };

    private async invoice(
        job: Job,
        p: Extract<BillingEmailPayload, { kind: "INVOICE" }>,
    ): Promise<void> {
        const invoice = await prisma.sarohInvoice.findFirst({
            where: { id: p.invoiceId, organizationId: p.organizationId },
            include: { lines: true },
        });
        if (!invoice) return this.skip(job, "invoice_gone");
        if (invoice.emailedAt) return this.skip(job, "already_sent");
        const org = await prisma.organization.findUnique({
            where: { id: p.organizationId },
            select: { name: true },
        });
        const words = invoiceEmail({
            businessName: org?.name ?? "your business",
            number: invoice.number,
            planName: invoice.planName,
            total: moneyWordsMinor(invoice.totalPaise, invoice.currency),
            period:
                invoice.periodStart && invoice.periodEnd
                    ? periodWords(invoice.periodStart, invoice.periodEnd)
                    : null,
            firstMonth: invoice.chargeKey.startsWith(FIRST_MONTH_KEY),
            topup: invoice.chargeKey.startsWith(TOPUP_KEY),
        });
        const { file, fileName } = await renderSarohInvoicePdf(invoice);
        // Sent to the billing profile's email too (DEC-167, R4): the
        // address on the invoice, beside the business's billing people.
        const sent = await this.deliver(
            job,
            p.organizationId,
            words,
            [{ filename: fileName, content: file }],
            invoice.billingProfileId ? invoice.billToEmail : null,
        );
        if (!sent) return;
        await prisma.sarohInvoice.updateMany({
            where: { id: invoice.id, emailedAt: null },
            data: { emailedAt: new Date() },
        });
    }

    /**
     * A notice sent at most once per event: already claimed says nothing;
     * `compose` re-reads and returns the words, or why it says nothing;
     * the claim is written once the email has left.
     */
    private async once(
        job: Job,
        organizationId: string,
        eventKey: string,
        compose: () => Promise<RenderedEmail | string>,
    ): Promise<void> {
        const told = await prisma.customerNotice.findUnique({
            where: { organizationId_eventKey: { organizationId, eventKey } },
            select: { id: true },
        });
        if (told) return this.skip(job, "already_sent");
        const words = await compose();
        if (typeof words === "string") return this.skip(job, words);
        if (!(await this.deliver(job, organizationId, words))) return;
        await prisma.customerNotice.createMany({
            data: [
                { organizationId, eventKey, kind: BILLING_EMAIL_NOTICE_KIND },
            ],
            skipDuplicates: true,
        });
    }

    private notice(
        job: Job,
        p: Extract<
            BillingEmailPayload,
            { kind: "PAYMENT_FAILED" | "TRIAL_ENDING" }
        >,
    ): Promise<void> {
        const eventKey =
            p.kind === "PAYMENT_FAILED"
                ? `saroh-billing:payment-failed:${p.eventKey}`
                : `saroh-billing:trial-ending:${p.subscriptionId}:${p.endsAt}`;
        return this.once(job, p.organizationId, eventKey, async () => {
            const sub = await prisma.subscription.findFirst({
                where: {
                    id: p.subscriptionId,
                    organizationId: p.organizationId,
                },
                select: {
                    status: true,
                    currentPeriodEnd: true,
                    cancelAtPeriodEnd: true,
                    provider: true,
                    providerSubscriptionId: true,
                    paymentDueUntil: true,
                    plan: { select: { name: true, priceCents: true } },
                    organization: { select: { name: true } },
                },
            });
            if (!sub) return "subscription_gone";
            const businessName = sub.organization.name;
            if (p.kind === "PAYMENT_FAILED") {
                // Paid since (a retry went through): nothing to say.
                if (sub.status === "ACTIVE" && !p.final) return "paid_since";
                const base = await appBaseOf(p.organizationId);
                return paymentFailedEmail({
                    businessName,
                    planName: sub.plan.name,
                    final: p.final,
                    monthDue: p.monthDue === true,
                    dueBy: sub.paymentDueUntil
                        ? day(sub.paymentDueUntil)
                        : null,
                    payUrl: p.final
                        ? `${base}/settings/billing`
                        : `${base}/settings/billing#pay-due`,
                });
            }
            const endsAt = new Date(p.endsAt);
            if (
                sub.status !== "TRIALING" ||
                sub.currentPeriodEnd?.getTime() !== endsAt.getTime()
            ) {
                return "not_trialing";
            }
            // Leaving at the month's end (DEC-159): no charge follows, and
            // the move-down notice says where it lands.
            if (sub.cancelAtPeriodEnd) return "leaving";
            // What the first charge will be: the plan, less a coupon the
            // trial's checkout carries (U16).
            const checkout =
                sub.provider && sub.providerSubscriptionId
                    ? await prisma.billingCheckout.findUnique({
                          where: {
                              provider_providerSubscriptionId: {
                                  provider: sub.provider,
                                  providerSubscriptionId:
                                      sub.providerSubscriptionId,
                              },
                          },
                          select: {
                              discountPaise: true,
                              discountCharges: true,
                          },
                      })
                    : null;
            const off =
                checkout && checkout.discountCharges > 0
                    ? checkout.discountPaise
                    : 0;
            const input = {
                businessName,
                planName: sub.plan.name,
                endsOn: day(endsAt),
                total: money(
                    withGstPaise(Math.max(0, sub.plan.priceCents - off)),
                ),
            };
            // DEC-093's nominal first month, or a free trial still running.
            return (await paidFirstMonth(prisma, p.organizationId))
                ? firstMonthEndingEmail(input)
                : trialEndingEmail(input);
        });
    }

    /**
     * A plan's end, 30, 7 or 1 days ahead. Re-read: an override taken away,
     * moved to another end, or no longer the one the business reads (a
     * newer one replaced it) says nothing; the sweep tells the new end.
     */
    private planEnding(
        job: Job,
        p: Extract<BillingEmailPayload, { kind: "PLAN_ENDING" }>,
    ): Promise<void> {
        const eventKey = `saroh-billing:plan-ending:${p.overrideId}:${p.endsAt}:${p.stage}`;
        return this.once(job, p.organizationId, eventKey, async () => {
            // The plan override the business reads now (newest live, as
            // `newestPlanOverride`): still this one, with the same end.
            const now = new Date();
            const override = await prisma.entitlementOverride.findFirst({
                where: {
                    organizationId: p.organizationId,
                    kind: "plan",
                    revokedAt: null,
                    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
                },
                orderBy: { createdAt: "desc" },
                select: {
                    id: true,
                    expiresAt: true,
                    organization: { select: { name: true } },
                },
            });
            if (
                override?.id !== p.overrideId ||
                override.expiresAt?.toISOString() !== p.endsAt
            ) {
                return "plan_end_changed";
            }
            return planEndingEmail({
                businessName: override.organization.name,
                planName: p.planName,
                nextPlanName: p.nextPlanName,
                endsOn: p.endsOn,
                pauses: p.pauses,
                domain: p.domain,
            });
        });
    }

    /**
     * A price change ahead (DEC-161), sent with its inbox notice at least
     * 30 days before the new price was to start. Re-read
     * (`priceChangeOf`): a move cancelled, replaced or applied, or a new
     * amount already approved, says nothing.
     */
    private priceChange(
        job: Job,
        p: Extract<BillingEmailPayload, { kind: "PRICE_CHANGE" }>,
    ): Promise<void> {
        if ("variant" in p) return this.customPriceChange(job, p);
        const eventKey = `saroh-billing:price-change:${p.subscriptionId}:${p.pendingFrom}`;
        return this.once(job, p.organizationId, eventKey, async () => {
            const change = await priceChangeOf(prisma, p);
            if (change?.organizationId !== p.organizationId) {
                return "price_change_gone";
            }
            const org = await prisma.organization.findUnique({
                where: { id: p.organizationId },
                select: { name: true },
            });
            return priceChangeEmail({
                businessName: org?.name ?? "your business",
                planName: change.planName,
                changesOn: day(change.pendingFrom),
                now: priceWords(
                    change.fromPaise,
                    change.interval,
                    change.currency,
                ),
                next: priceWords(
                    change.toPaise,
                    change.interval,
                    change.currency,
                ),
                url: `${await appBaseOf(p.organizationId)}/settings/billing`,
            });
        });
    }

    /**
     * A custom price rising on Saroh's own bills (billing map U10). Re-read:
     * an override revoked, replaced or moved since says nothing.
     */
    private customPriceChange(
        job: Job,
        p: Extract<BillingEmailPayload, { variant: "custom" }>,
    ): Promise<void> {
        const eventKey = `saroh-billing:price-change:custom:${p.overrideId}:${p.startsAt}`;
        return this.once(job, p.organizationId, eventKey, async () => {
            const row = await prisma.entitlementOverride.findFirst({
                where: {
                    id: p.overrideId,
                    organizationId: p.organizationId,
                    kind: "price",
                    revokedAt: null,
                },
                select: { value: true, startsAt: true },
            });
            if (
                row?.value == null ||
                row.startsAt?.toISOString() !== p.startsAt
            ) {
                return "price_change_gone";
            }
            const sub = await prisma.subscription.findUnique({
                where: { organizationId: p.organizationId },
                select: { plan: { select: { name: true, currency: true } } },
            });
            const currency = sub?.plan.currency ?? "INR";
            const amount = moneyWordsMinor(row.value, currency);
            return customPriceChangeEmail({
                planName: sub?.plan.name ?? "your",
                changesOn: day(row.startsAt),
                price: currency === "INR" ? `${amount} + GST` : amount,
                aboveToken: p.aboveToken,
            });
        });
    }

    /**
     * An autopay running out (or a year paid ending), 30, 7 or 1 days ahead
     * (DEC-100, DEC-161). Re-read with the sweep's own rule
     * (`termEndingOf`): the next autopay or another plan approved since, a
     * move to Free that takes over first, or an end that moved says
     * nothing. The price is the plan's on the live catalogue now.
     */
    private termEnding(
        job: Job,
        p: Extract<BillingEmailPayload, { kind: "TERM_ENDING" }>,
    ): Promise<void> {
        const eventKey = `saroh-billing:term-ending:${p.subscriptionId}:${p.endsAt}:${p.stage}`;
        return this.once(job, p.organizationId, eventKey, async () => {
            const ending = await termEndingOf(
                prisma,
                p.subscriptionId,
                new Date(),
            );
            if (
                ending?.organizationId !== p.organizationId ||
                ending.term.endsAt.toISOString() !== p.endsAt
            ) {
                return "term_end_changed";
            }
            const org = await prisma.organization.findUnique({
                where: { id: p.organizationId },
                select: { name: true },
            });
            return termEndingEmail({
                businessName: org?.name ?? "your business",
                planName: ending.planName,
                endsOn: day(ending.term.endsAt),
                payment: ending.term.payment,
                charges: ending.term.charges,
                price:
                    ending.nextPricePaise === null
                        ? null
                        : money(ending.nextPricePaise),
                payUrl: `${await appBaseOf(p.organizationId)}/settings/billing#change-plan`,
                chosenFree: ending.chosenFree,
                pauses: p.pauses,
                domain: p.domain,
            });
        });
    }

    /**
     * A move to a lower plan that pauses things (#801): what the sweep
     * listed, sent once. Re-read: once its grace claim is gone (the
     * business moved back up, or is no longer over), it says nothing.
     */
    private moveDown(
        job: Job,
        p: Extract<BillingEmailPayload, { kind: "MOVE_DOWN" }>,
    ): Promise<void> {
        const eventKey = `saroh-billing:${p.eventKey}`;
        return this.once(job, p.organizationId, eventKey, async () => {
            const claim = await prisma.customerNotice.findUnique({
                where: {
                    organizationId_eventKey: {
                        organizationId: p.organizationId,
                        eventKey: p.graceKey,
                    },
                },
                select: { kind: true },
            });
            if (claim?.kind !== MOVE_DOWN_CLAIM_KIND) return "moved_up_since";
            const org = await prisma.organization.findUnique({
                where: { id: p.organizationId },
                select: { name: true },
            });
            return moveDownEmail({
                businessName: org?.name ?? "your business",
                mode: p.mode,
                planName: p.planName,
                nextPlanName: p.nextPlanName,
                movesOn: p.movesOn,
                pausesOn: p.pausesOn,
                lines: p.lines,
                domain: p.domain,
                url: `${await appBaseOf(p.organizationId)}/settings/billing#change-plan`,
            });
        });
    }

    /**
     * The domain's own notice (DEC-139), sent once. Re-read: a business
     * whose domain no longer stands where the notice said (it chose a plan
     * with a domain, or the end moved) hears nothing.
     */
    private domain(
        job: Job,
        p: Extract<BillingEmailPayload, { kind: "DOMAIN" }>,
    ): Promise<void> {
        const eventKey = `saroh-billing:${p.eventKey}`;
        return this.once(job, p.organizationId, eventKey, async () => {
            const plan = await this.domains.stateOf(p.organizationId);
            const stands =
                p.mode === "ending"
                    ? plan.state === "ending"
                    : p.mode === "ended"
                      ? plan.state === "grace"
                      : plan.state === "paused";
            if (!stands) return "domain_plan_changed";
            const org = await prisma.organization.findUnique({
                where: { id: p.organizationId },
                select: { name: true },
            });
            return domainEmail({
                businessName: org?.name ?? "your business",
                mode: p.mode,
                domain: {
                    hostnames: p.hostnames,
                    stopsOn: p.stopsOn,
                    address: p.address,
                },
                url: `${await appBaseOf(p.organizationId)}/settings/billing#change-plan`,
            });
        });
    }

    /**
     * Send to the business's billing people (and `also`, an invoice's
     * billing profile email). True once it left; a failure
     * throws so the queue retries; no recipient or no mail set up is logged
     * and ends the job (nothing a retry would change).
     */
    private async deliver(
        job: Job,
        organizationId: string,
        words: RenderedEmail,
        attachments?: SarohBillingEmail["attachments"],
        also?: string | null,
    ): Promise<boolean> {
        const [people, business] = await Promise.all([
            billingRecipients(organizationId),
            prisma.organization.findUnique({
                where: { id: organizationId },
                select: { edition: true },
            }),
        ]);
        const extra = also?.trim().toLowerCase();
        const to =
            extra && !people.some((e) => e.toLowerCase() === extra)
                ? [...people, extra]
                : people;
        if (to.length === 0) {
            this.skip(job, "no_recipient");
            return false;
        }
        const outcome = await this.send({
            to,
            subject: words.subject,
            html: words.html,
            replyTo: sarohSeller().email,
            ...(attachments ? { attachments } : {}),
            // From the business's edition's sender (KTD6).
            ...(business ? { edition: business.edition } : {}),
        });
        if (outcome === "failed") {
            throw new Error(`billing_email_send_failed job=${job.id}`);
        }
        if (outcome === "not-configured") {
            this.logger.warn(
                `billing_email_not_configured job=${job.id} org=${organizationId}`,
            );
            return false;
        }
        return true;
    }

    private skip(job: Job, reason: string): void {
        this.logger.log(`billing_email_skipped job=${job.id} reason=${reason}`);
    }
}
