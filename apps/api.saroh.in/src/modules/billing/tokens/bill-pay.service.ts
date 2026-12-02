/**
 * Paying Saroh's bills (billing map U8): Pay now on a bill to pay (signed
 * in, or by its public single-bill link), the bills list, the next bill,
 * and Turn off autopay. Every amount is the frozen bill's; the order is
 * made after its claim commits, never inside a transaction.
 *
 * The public link (R35) is the whole credential: looked up by its hash,
 * it shows the business name, the amount and dates, nothing else, and
 * works only while its bill is OPEN and before `dueAt`.
 */
import {
    BadRequestException,
    ConflictException,
    GoneException,
    HttpException,
    Inject,
    Injectable,
    Logger,
    NotFoundException,
    Optional,
    ServiceUnavailableException,
} from "@nestjs/common";
import type {
    Prisma,
    SarohBill,
    SarohCharge,
    SarohMandate,
} from "@saroh/database";
import { prisma } from "@saroh/database";

import type { OrganizationContext } from "../../../common/types/organization-context";
import { dayWords } from "../../../common/words-format";
import {
    AuditAction,
    AuditOutcome,
    AuditService,
} from "../../audit/audit.service";
import { CommissionQueue } from "../../commission/commission-queue";
import { hashPayToken } from "../../invoices/pay-token";
import { authorize } from "../../organizations/organization-policy";
import type { WindowLimiter } from "../../rate-limits/shared-window";
import { SharedRateLimiter } from "../../rate-limits/shared-window";
import { addDays, istDayOf, istStartOf } from "../bill-dates";
import { BillingCustomers } from "../billing-customer";
import { nonEmpty, readBillingParty } from "../billing-details";
import { periodBillSchema } from "../period-bill";
import type {
    BillingProviderFactory,
    BillingTokenCapability,
} from "../providers/billing-provider.port";
import {
    BILLING_PROVIDER_FACTORY,
    BillingProviderError,
} from "../providers/billing-provider.port";
import { assertSarohKeeps } from "../saroh-bills";
import { SAROH_TIMEZONE } from "../saroh-invoice-terms";
import { SarohInvoicesService } from "../saroh-invoices.service";
import { applyBillCaptureInTx, capturedFactsOf } from "./bill-capture";
import type { BillStanding } from "./bill-state";
import { billStanding, chargeInFlight, heldCollecting } from "./bill-state";
import { emailOnceInTx, renewalAtOf, toPayLinkInTx } from "./bill-to-pay";
import type { NextBills } from "./next-bill";
import { nextBillOf } from "./next-bill";
import { limitPaymentStarts, paymentStartLimiter } from "./payment-starts";
import { CheckoutRefused, plainRefusal } from "./token-checkout-rules";
import { afterBillCaptured, queueCommission } from "./token-confirm";
import { enqueueTokenSettleInTx } from "./token-job-queue";
import { lockSubInTx, openBillsInTx } from "./token-moves";
import {
    currentTokenInTx,
    failPendingSetupInTx,
    markTokenForCancelInTx,
    TOKEN_PROVIDER,
} from "./tokens";
import { billChargeKey } from "./values";

const MINUTE_MS = 60 * 1000;
/** An ORDERED pay-link order this fresh is handed out again. */
const REUSE_ORDER_MS = 30 * MINUTE_MS;
const READS_PER_WINDOW = 30;
const READ_WINDOW_MS = 60_000;
const PAYS_PER_WINDOW = 10;
const PAY_WINDOW_MS = 10 * 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const START_FAILED = "We couldn't start the payment. Try again in a moment.";

const day = (d: Date) => dayWords(d, SAROH_TIMEZONE, { year: true });
const dayColumn = (d: Date) => d.toISOString().slice(0, 10);

/** What opens Razorpay's window on a bill's order. */
export interface PayHandoff {
    provider: string;
    keyId: string;
    orderId: string;
    amountPaise: number;
    currency: string;
    businessName: string;
    billId: string;
    /** Pay and set up autopay: the setup's customer, for Razorpay's window. */
    customerId?: string | null;
    /** Pay and set up autopay: the window opens with `recurring: "1"` (U7). */
    recurring?: boolean;
}

/** Pay and set up autopay in one step: how, and who Razorpay's token is for. */
interface PaySetup {
    method: "UPI" | "CARD";
    phone: string | null;
    customerId: string;
}

type ChargeWithMandate = SarohCharge & { mandate: SarohMandate | null };

/** A bill as the bills list shows it. */
export interface BillView {
    id: string;
    stream: string;
    kind: string;
    status: string;
    standing: BillStanding;
    collectBy: string;
    payLinkReason: string | null;
    cycleStart: string;
    cycleEnd: string;
    payBy: string | null;
    dueAt: string | null;
    currency: string;
    lines: ReturnType<typeof periodBillSchema.parse>["lines"];
    totals: ReturnType<typeof periodBillSchema.parse>["totals"];
}

/** The public link's page: nothing but these (R35). */
export interface PublicBillView {
    businessName: string;
    cycle: { from: string; to: string };
    totalPaise: number;
    currency: string;
    payBy: string | null;
    dueAt: string | null;
    status: "OPEN" | "COLLECTING" | "PAID" | "CLOSED";
}

const refused = (message: string, reason: string) =>
    new ConflictException({ message, details: { reason } });

const collecting = (bill: { cycleStart: Date }) =>
    refused(
        `Your renewal is being collected. Try again after ${day(istStartOf(addDays(dayColumn(bill.cycleStart), 1)))}.`,
        "renewal-in-flight",
    );

@Injectable()
export class BillPayService {
    private readonly logger = new Logger(BillPayService.name);

    constructor(
        @Inject(BILLING_PROVIDER_FACTORY)
        private readonly providers: BillingProviderFactory,
        private readonly invoices: SarohInvoicesService,
        @Optional() private readonly audit?: AuditService,
        @Optional() private readonly commission?: CommissionQueue,
        @Optional()
        private readonly readLimiter: WindowLimiter = new SharedRateLimiter(
            "saroh-bill-pay-reads",
            READS_PER_WINDOW,
            READ_WINDOW_MS,
        ),
        @Optional()
        private readonly payLimiter: WindowLimiter = new SharedRateLimiter(
            "saroh-bill-pay-orders",
            PAYS_PER_WINDOW,
            PAY_WINDOW_MS,
        ),
        /** Signed-in Pay now, per business (`payment-starts.ts`). */
        @Optional()
        private readonly startLimiter: WindowLimiter = paymentStartLimiter(),
    ) {}

    private tokens(): BillingTokenCapability {
        const tokens = this.providers.get(TOKEN_PROVIDER).tokens;
        if (!tokens) throw new ServiceUnavailableException(START_FAILED);
        return tokens;
    }

    /** The profile's Razorpay customer, which a token belongs to. */
    private async customerId(profileId: string | null): Promise<string> {
        let id: string | null = null;
        try {
            id = await new BillingCustomers(this.providers, this.logger).idFor(
                profileId,
            );
        } catch (error) {
            this.logger.warn(
                `saroh_pay_now_customer_failed profile=${profileId ?? "none"}: ${error instanceof Error ? error.name : "unknown"}`,
            );
        }
        if (!id) throw new ServiceUnavailableException(START_FAILED);
        return id;
    }

    // ── Signed in ──────────────────────────────────────────────────────

    async nextBill(
        ctx: OrganizationContext,
        now = new Date(),
    ): Promise<NextBills> {
        authorize(ctx, "billing:manage");
        return nextBillOf(prisma, ctx.organizationId, now);
    }

    /** OPEN bills, then the last 12 paid or lapsed; only this business's. */
    async bills(
        ctx: OrganizationContext,
        now = new Date(),
    ): Promise<BillView[]> {
        authorize(ctx, "billing:manage");
        const where = { organizationId: ctx.organizationId };
        const [open, closed] = await Promise.all([
            prisma.sarohBill.findMany({
                where: { ...where, status: "OPEN" },
                orderBy: { cycleStart: "desc" },
            }),
            prisma.sarohBill.findMany({
                where: { ...where, status: { in: ["PAID", "LAPSED"] } },
                orderBy: { cycleStart: "desc" },
                take: 12,
            }),
        ]);
        return [...open, ...closed].map((b) => billView(b, now));
    }

    /** Pay now on a bill to pay: the order, then the window's handoff. */
    async payBill(
        ctx: OrganizationContext,
        billId: string,
        input: { setUpAutopay?: boolean; method?: "UPI" | "CARD" },
        now = new Date(),
    ): Promise<PayHandoff> {
        authorize(ctx, "billing:manage");
        await limitPaymentStarts(this.startLimiter, ctx.organizationId, now);
        await assertSarohKeeps(ctx, now);
        if (!input.setUpAutopay) {
            return this.startPay(ctx.organizationId, billId, now);
        }
        if (!input.method) {
            throw new BadRequestException("Choose UPI or Card for autopay.");
        }
        // Checked before anything is asked of Razorpay, and again under the locks.
        const found = await prisma.sarohBill.findFirst({
            where: { id: billId, organizationId: ctx.organizationId },
        });
        if (!found) throw new NotFoundException("There's no such bill.");
        const party = await readBillingParty(
            prisma,
            ctx.organizationId,
            found.billingProfileId,
        );
        const phone = nonEmpty(party.profile?.phone);
        assertSetupFits(found, input.method, phone !== null);
        const customerId = await this.customerId(party.profile?.id ?? null);
        return this.startPay(ctx.organizationId, billId, now, {
            method: input.method,
            phone,
            customerId,
        });
    }

    /** Turn off autopay: the token ends, an autopay renewal bill becomes a bill to pay. */
    async turnOffAutopay(
        ctx: OrganizationContext,
        now = new Date(),
    ): Promise<{ ok: true }> {
        authorize(ctx, "billing:manage");
        await assertSarohKeeps(ctx, now);
        const mandateId = await prisma.$transaction(async (tx) => {
            await lockSubInTx(tx, ctx.organizationId);
            const open = await openBillsInTx(tx, ctx.organizationId);
            const busy = open.find(
                (b) => b.kind === "RENEWAL" && b.charges.some(heldCollecting),
            );
            if (busy) throw collecting(busy);
            const { current } = await currentTokenInTx(tx, ctx.organizationId);
            if (!current)
                throw refused("Autopay is already off.", "autopay-off");
            await markTokenForCancelInTx(tx, current.id, "CUSTOMER", now);
            for (const b of open) {
                if (b.kind === "RENEWAL" && b.collectBy === "AUTOPAY") {
                    await toPayLinkInTx(tx, b.id, "AUTOPAY_OFF", now);
                }
            }
            await emailOnceInTx(tx, `autopay-off:${current.id}`, {
                kind: "AUTOPAY_OFF",
                organizationId: ctx.organizationId,
                mandateId: current.id,
            });
            return current.id;
        });
        await this.audit?.record({
            action: AuditAction.BillingAutopayOff,
            actorUserId: ctx.userId,
            organizationId: ctx.organizationId,
            targetType: "saroh_mandate",
            targetId: mandateId,
            outcome: AuditOutcome.Success,
            metadata: {},
        });
        return { ok: true };
    }

    // ── The public link ────────────────────────────────────────────────

    private async billByToken(
        token: string,
        now: Date,
    ): Promise<SarohBill & { charges: SarohCharge[] }> {
        const bill = await prisma.sarohBill.findUnique({
            where: { payLinkHash: hashPayToken(token) },
            include: { charges: true },
        });
        // Every miss looks the same: unknown, retired and long-closed links alike.
        if (!bill || payLinkRetired(bill, now)) {
            throw new NotFoundException("This link has ended.");
        }
        return bill;
    }

    async publicView(
        token: string,
        callerHash: string | undefined,
        now = new Date(),
    ): Promise<PublicBillView> {
        if (!(await this.readLimiter.take(callerHash ?? hashPayToken(token)))) {
            throw tooMany();
        }
        const bill = await this.billByToken(token, now);
        const org = await prisma.organization.findUniqueOrThrow({
            where: { id: bill.organizationId },
            select: { name: true },
        });
        const status: PublicBillView["status"] =
            bill.status === "PAID"
                ? "PAID"
                : bill.status !== "OPEN" || !bill.dueAt || now >= bill.dueAt
                  ? "CLOSED"
                  : bill.charges.some(heldCollecting)
                    ? "COLLECTING"
                    : "OPEN";
        return {
            businessName: org.name,
            cycle: {
                from: dayColumn(bill.cycleStart),
                to: addDays(dayColumn(bill.cycleEnd), -1),
            },
            totalPaise: bill.totalPaise,
            currency: bill.currency,
            payBy: bill.payBy?.toISOString() ?? null,
            dueAt: bill.dueAt?.toISOString() ?? null,
            status,
        };
    }

    async publicOrder(
        token: string,
        callerHash: string | undefined,
        now = new Date(),
    ): Promise<PayHandoff> {
        if (!(await this.payLimiter.take(callerHash ?? hashPayToken(token)))) {
            throw tooMany();
        }
        const bill = await this.billByToken(token, now);
        if (bill.status !== "OPEN" || !bill.dueAt || now >= bill.dueAt) {
            throw new GoneException("This link has ended.");
        }
        return this.startPay(bill.organizationId, bill.id, now);
    }

    async publicConfirm(
        token: string,
        body: {
            razorpay_payment_id: string;
            razorpay_order_id: string;
            razorpay_signature: string;
        },
        callerHash: string | undefined,
        now = new Date(),
    ): Promise<{ status: "PAID" | "WAITING" | "FAILED" }> {
        if (!(await this.payLimiter.take(callerHash ?? hashPayToken(token)))) {
            throw tooMany();
        }
        const bill = await this.billByToken(token, now);
        // Only this bill's own order: another bill's is refused.
        const charge = bill.charges.find(
            (c) => c.providerOrderId === body.razorpay_order_id,
        );
        if (!charge?.providerOrderId) {
            throw refused("That payment isn't for this bill.", "other-order");
        }
        const tokens = this.tokens();
        const ok = await tokens.verifyReturn({
            providerOrderId: charge.providerOrderId,
            providerPaymentId: body.razorpay_payment_id,
            signature: body.razorpay_signature,
        });
        if (!ok)
            throw new BadRequestException("We couldn't check that payment.");
        let found;
        try {
            found = await tokens.findCharge({
                organizationId: bill.organizationId,
                providerOrderId: charge.providerOrderId,
            });
        } catch {
            return { status: "WAITING" };
        }
        if (found.status === "FAILED") return { status: "FAILED" };
        if (
            found.status !== "SUCCEEDED" ||
            found.providerPaymentId !== body.razorpay_payment_id ||
            typeof found.amountPaise !== "number"
        ) {
            return { status: "WAITING" };
        }
        const providerOrderId = charge.providerOrderId;
        const amountPaise = found.amountPaise;
        // The payment's facts, outside the transaction, as the webhook brings them.
        let read: Awaited<ReturnType<typeof capturedFactsOf>>;
        try {
            read = await capturedFactsOf(
                tokens,
                bill.organizationId,
                body.razorpay_payment_id,
            );
        } catch {
            return { status: "WAITING" };
        }
        const applied = await prisma.$transaction((tx) =>
            applyBillCaptureInTx(
                tx,
                {
                    providerOrderId,
                    providerPaymentId: body.razorpay_payment_id,
                    amountPaise,
                    currency: found.currency ?? bill.currency,
                    capturedAt: now,
                    paidAt: read.paidAt,
                    method: read.method,
                    via: "CONFIRM",
                    facts: read.facts,
                },
                this.invoices,
            ),
        );
        if (applied.outcome === "APPLIED" && applied.invoiceId) {
            await queueCommission(this.commission, applied.invoiceId);
            this.logger.log(
                `saroh_payment_due_paid org=${bill.organizationId} bill=${bill.id} reason=${(bill.payLinkReason ?? "").toLowerCase()}`,
            );
        }
        if (
            applied.outcome === "APPLIED" ||
            applied.outcome === "ALREADY_APPLIED"
        ) {
            await afterBillCaptured(bill.id, now);
            return { status: "PAID" };
        }
        return {
            status: applied.outcome === "REFUND_CLAIMED" ? "FAILED" : "WAITING",
        };
    }

    // ── Pay now's core ─────────────────────────────────────────────────

    /**
     * Under `billing-cycle` → Subscription → bill → charges → mandates: the
     * bill is an OPEN bill to pay, no charge in flight, not past `dueAt`. A
     * fresh order of its own is handed out again; else a new charge, its
     * order made after commit. Pay now never moves `dueAt`.
     *
     * With `setup` (Pay and set up autopay, U8 `PayBillDto`): the charge is
     * a SETUP whose first payment is the bill's total, on a new token for up
     * to the bill's autopay step, confirmed by U7's SETUP path. A live order
     * of the other kind is let go: the payer changed their mind.
     */
    private async startPay(
        organizationId: string,
        billId: string,
        now: Date,
        setup?: PaySetup,
    ): Promise<PayHandoff> {
        const wants = setup ? "SETUP" : "PAY_LINK";
        const claim = await prisma.$transaction(async (tx) => {
            const found = await tx.sarohBill.findFirst({
                where: { id: billId, organizationId },
                select: { id: true },
            });
            if (!found) throw new NotFoundException("There's no such bill.");
            await lockSubInTx(tx, organizationId);
            await tx.$queryRaw`SELECT "id" FROM "SarohBill" WHERE "id" = ${billId} FOR UPDATE`;
            const bill = await tx.sarohBill.findUniqueOrThrow({
                where: { id: billId },
                include: { charges: { include: { mandate: true } } },
            });
            if (bill.status !== "OPEN") {
                throw refused(
                    "This bill is already paid or closed.",
                    "bill-closed",
                );
            }
            if (bill.collectBy === "AUTOPAY") {
                if (bill.charges.some(chargeInFlight)) throw collecting(bill);
                throw refused(
                    `Your autopay pays this bill on ${day(renewalAtOf(bill))}.`,
                    "autopay-pays",
                );
            }
            if (bill.collectBy !== "PAY_LINK") {
                throw refused(
                    "Finish this checkout in Plan and billing.",
                    "checkout-bill",
                );
            }
            if (bill.charges.some(heldCollecting)) throw collecting(bill);
            if (!bill.dueAt || now >= bill.dueAt) {
                throw refused(
                    "This bill can't be paid any more.",
                    "past-due-date",
                );
            }
            if (setup)
                assertSetupFits(bill, setup.method, setup.phone !== null);
            const live = bill.charges.find(
                (c) =>
                    (c.kind === "PAY_LINK" || c.kind === "SETUP") &&
                    (c.status === "ORDERED" || c.status === "CREATED"),
            );
            const same =
                live?.kind === wants &&
                (wants === "PAY_LINK" ||
                    (live.mandate?.status === "PENDING" &&
                        live.mandate.method === setup?.method));
            if (
                same &&
                live.status === "ORDERED" &&
                live.providerOrderId &&
                // The order's age, on the clock it was ordered by (`updatedAt` is written with `now`).
                now.getTime() - live.updatedAt.getTime() < REUSE_ORDER_MS
            ) {
                return { bill, charge: live };
            }
            if (same && live.status === "CREATED") {
                return { bill, charge: live };
            }
            if (live) {
                await tx.sarohCharge.update({
                    where: { id: live.id },
                    data: { status: "ABANDONED", finalAt: now },
                });
                if (live.mandateId) {
                    await failPendingSetupInTx(
                        tx,
                        live.mandateId,
                        "setup_replaced",
                        now,
                    );
                }
            }
            const attempt =
                Math.max(0, ...bill.charges.map((c) => c.attempt)) + 1;
            const mandate = setup
                ? await this.setupTokenInTx(tx, bill, setup, now)
                : null;
            const charge = await tx.sarohCharge.create({
                data: {
                    organizationId,
                    billId,
                    kind: wants,
                    key: billChargeKey(billId, attempt),
                    attempt,
                    amountPaise: bill.totalPaise,
                    currency: bill.currency,
                    mandateId: mandate?.id ?? null,
                },
                include: { mandate: true },
            });
            return { bill, charge };
        });
        let charge: ChargeWithMandate = claim.charge;
        const { bill } = claim;
        if (!charge.providerOrderId) {
            charge = await this.orderFor(
                organizationId,
                bill,
                charge,
                setup,
                now,
            );
        }
        const keyId = this.providers.get(TOKEN_PROVIDER).publicKey?.() ?? null;
        if (!keyId || !charge.providerOrderId) {
            throw new ServiceUnavailableException(START_FAILED);
        }
        const org = await prisma.organization.findUniqueOrThrow({
            where: { id: organizationId },
            select: { name: true },
        });
        return {
            provider: TOKEN_PROVIDER,
            keyId,
            orderId: charge.providerOrderId,
            amountPaise: bill.totalPaise,
            currency: bill.currency,
            businessName: org.name,
            billId,
            ...(charge.kind === "SETUP"
                ? {
                      customerId: charge.mandate?.providerCustomerId ?? null,
                      recurring: true,
                  }
                : {}),
        };
    }

    /**
     * Pay and set up autopay's token row, PENDING until U9's
     * `token.confirmed`. A setup still open for another open bill (a
     * checkout) is finished first; any other one is replaced.
     */
    private async setupTokenInTx(
        tx: Prisma.TransactionClient,
        bill: SarohBill,
        setup: PaySetup,
        now: Date,
    ): Promise<SarohMandate> {
        const { pending } = await currentTokenInTx(tx, bill.organizationId);
        if (pending) {
            const other = pending.setupBillId
                ? await tx.sarohBill.findUnique({
                      where: { id: pending.setupBillId },
                      select: { status: true },
                  })
                : null;
            if (other?.status === "OPEN") {
                throw refused(
                    "Finish the payment you started first.",
                    "checkout-open",
                );
            }
            await failPendingSetupInTx(tx, pending.id, "setup_replaced", now);
        }
        const pb = periodBillSchema.parse(bill.bill);
        const mandate = await tx.sarohMandate.create({
            data: {
                organizationId: bill.organizationId,
                billingProfileId: bill.billingProfileId,
                provider: TOKEN_PROVIDER,
                providerCustomerId: setup.customerId,
                method: setup.method,
                maxAmountPaise: pb.autopay.limitStepPaise ?? 0,
                currency: "INR",
                frequency: "MONTHLY",
                startAt: istStartOf(istDayOf(bill.cycleEnd)),
                setupBillId: bill.id,
                setupExpiresAt: new Date(now.getTime() + DAY_MS),
            },
        });
        await enqueueTokenSettleInTx(tx, mandate.id, mandate.setupExpiresAt);
        return mandate;
    }

    /** The charge's order (no transaction), then the charge ORDERED. */
    private async orderFor(
        organizationId: string,
        bill: SarohBill,
        charge: ChargeWithMandate,
        setup: PaySetup | undefined,
        now: Date,
    ): Promise<ChargeWithMandate> {
        const { mandate } = charge;
        let orderId: string;
        try {
            orderId =
                charge.kind === "SETUP" && mandate
                    ? (
                          await this.tokens().createSetup({
                              organizationId,
                              purpose: {
                                  billId: bill.id,
                                  attempt: charge.attempt,
                              },
                              method: mandate.method as "UPI" | "CARD",
                              providerCustomerId:
                                  mandate.providerCustomerId ?? "",
                              customerPhone: setup?.phone ?? null,
                              // S9 (U15): Razorpay refuses a first payment above the token's max.
                              firstAmountPaise: bill.totalPaise,
                              maxAmountPaise: mandate.maxAmountPaise,
                              startAt: mandate.startAt,
                              description: "Saroh bill",
                          })
                      ).setupOrderId
                    : (
                          await this.tokens().createBillOrder({
                              organizationId,
                              billId: bill.id,
                              attempt: charge.attempt,
                              amountPaise: bill.totalPaise,
                              currency: bill.currency,
                          })
                      ).providerOrderId;
        } catch (error) {
            if (!(error instanceof BillingProviderError)) throw error;
            this.logger.warn(
                `saroh_pay_now_order_failed org=${organizationId} bill=${bill.id} kind=${error.kind}`,
            );
            // UNKNOWN: the charge stays CREATED; the next try asks by the same receipt.
            if (error.kind === "REFUSED") {
                await prisma.$transaction(async (tx) => {
                    await tx.sarohCharge.updateMany({
                        where: { id: charge.id, status: "CREATED" },
                        data: {
                            status: "FAILED",
                            finalAt: now,
                            failureReason: "provider_refused",
                        },
                    });
                    if (mandate) {
                        await failPendingSetupInTx(
                            tx,
                            mandate.id,
                            "setup_refused",
                            now,
                        );
                    }
                });
                const said = mandate ? plainRefusal(error.message) : null;
                if (said) throw refused(said, "provider-refused");
            }
            throw new ServiceUnavailableException(START_FAILED);
        }
        return prisma.$transaction(async (tx) => {
            await tx.sarohCharge.updateMany({
                where: { id: charge.id, status: "CREATED" },
                data: {
                    status: "ORDERED",
                    providerOrderId: orderId,
                    updatedAt: now,
                },
            });
            if (mandate) {
                await tx.sarohMandate.updateMany({
                    where: { id: mandate.id, setupOrderId: null },
                    data: { setupOrderId: orderId },
                });
            }
            return tx.sarohCharge.findUniqueOrThrow({
                where: { id: charge.id },
                include: { mandate: true },
            });
        });
    }
}

/**
 * Pay and set up autopay fits this bill (U8 `PayBillDto`): rupees, a
 * monthly bill, its autopay step covering its own total (U15 S9: Razorpay
 * refuses a first payment above the token's max), and a phone for a card.
 */
export function assertSetupFits(
    bill: Pick<SarohBill, "bill" | "currency" | "totalPaise">,
    method: "UPI" | "CARD",
    hasPhone: boolean,
): void {
    const pb = periodBillSchema.parse(bill.bill);
    if (bill.currency !== "INR" || pb.autopay.reason === "NOT_INR") {
        throw refused(
            "Autopay is for rupee bills. Pay this one now.",
            "not-inr",
        );
    }
    if (pb.cycle !== "month" || pb.autopay.reason === "YEARLY") {
        throw refused(
            "Yearly plans are paid once a year, so there's nothing for autopay to pay.",
            "yearly",
        );
    }
    const step = pb.autopay.limitStepPaise;
    if (!pb.autopay.eligible || step === null || bill.totalPaise > step) {
        throw refused(
            "This bill is more than autopay can take. Pay it now, and we'll email you a bill to pay each month.",
            "above-top-step",
        );
    }
    if (method === "CARD" && !hasPhone) {
        throw new CheckoutRefused("CARD_NEEDS_PHONE");
    }
}

/** How long a closed bill's link still answers ("This bill is paid."). */
export const PAY_LINK_AFTER_CLOSE_MS = 7 * DAY_MS;

/**
 * A pay link stops naming the business, the amount and the dates a week
 * after its bill was paid or closed (security review, 30 Nov 2026): it
 * answers as an unknown link does. EXPIRED has no stamp of its own, so its
 * last update stands in.
 */
export function payLinkRetired(
    bill: Pick<
        SarohBill,
        "status" | "paidAt" | "voidedAt" | "lapsedAt" | "updatedAt"
    >,
    now: Date,
): boolean {
    if (bill.status === "OPEN") return false;
    const closed =
        bill.paidAt ?? bill.voidedAt ?? bill.lapsedAt ?? bill.updatedAt;
    return now.getTime() - closed.getTime() > PAY_LINK_AFTER_CLOSE_MS;
}

function tooMany(): HttpException {
    return new HttpException(
        "Too many requests for this link. Try again shortly.",
        429,
    );
}

function billView(b: SarohBill, now: Date): BillView {
    const pb = periodBillSchema.parse(b.bill);
    return {
        id: b.id,
        stream: b.stream,
        kind: b.kind,
        status: b.status,
        standing: billStanding(b, now),
        collectBy: b.collectBy,
        payLinkReason: b.payLinkReason,
        cycleStart: pb.period.cycleStart,
        cycleEnd: pb.period.cycleEnd,
        payBy: b.payBy?.toISOString() ?? null,
        dueAt: b.dueAt?.toISOString() ?? null,
        currency: b.currency,
        lines: pb.lines,
        totals: pb.totals,
    };
}
