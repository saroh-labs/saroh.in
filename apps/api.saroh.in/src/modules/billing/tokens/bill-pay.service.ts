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
import type { SarohBill, SarohCharge } from "@saroh/database";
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
import { addDays, istStartOf } from "../bill-dates";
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
import { applyBillCaptureInTx } from "./bill-capture";
import type { BillStanding } from "./bill-state";
import { billStanding, chargeInFlight } from "./bill-state";
import { emailOnceInTx, renewalAtOf, toPayLinkInTx } from "./bill-to-pay";
import type { NextBills } from "./next-bill";
import { nextBillOf } from "./next-bill";
import { afterBillCaptured, queueCommission } from "./token-confirm";
import { lockSubInTx, openBillsInTx } from "./token-moves";
import {
    currentTokenInTx,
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
}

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
        `Your renewal is being collected; try again after ${day(istStartOf(addDays(dayColumn(bill.cycleStart), 1)))}.`,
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
    ) {}

    private tokens(): BillingTokenCapability {
        const tokens = this.providers.get(TOKEN_PROVIDER).tokens;
        if (!tokens) {
            throw new ServiceUnavailableException(
                "We couldn't start the payment. Try again in a moment.",
            );
        }
        return tokens;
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
        await assertSarohKeeps(ctx, now);
        if (input.setUpAutopay) {
            // shortcut: paying and setting up autopay in one step waits for U9's setup expiry,
            // so an abandoned setup can't hold the bill "being collected"; set it up after paying.
            throw refused(
                "Pay this bill now, then set up autopay in Plan and billing.",
                "set-up-autopay-after",
            );
        }
        return this.startPay(ctx.organizationId, billId, now);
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
                (b) => b.kind === "RENEWAL" && b.charges.some(chargeInFlight),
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
    ): Promise<SarohBill & { charges: SarohCharge[] }> {
        const bill = await prisma.sarohBill.findUnique({
            where: { payLinkHash: hashPayToken(token) },
            include: { charges: true },
        });
        // Every miss looks the same: unknown and retired links alike.
        if (!bill) throw new NotFoundException("This link has ended.");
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
        const bill = await this.billByToken(token);
        const org = await prisma.organization.findUniqueOrThrow({
            where: { id: bill.organizationId },
            select: { name: true },
        });
        const status: PublicBillView["status"] =
            bill.status === "PAID"
                ? "PAID"
                : bill.status !== "OPEN" || !bill.dueAt || now >= bill.dueAt
                  ? "CLOSED"
                  : bill.charges.some(chargeInFlight)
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
        const bill = await this.billByToken(token);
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
        const bill = await this.billByToken(token);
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
        const applied = await prisma.$transaction((tx) =>
            applyBillCaptureInTx(
                tx,
                {
                    providerOrderId,
                    providerPaymentId: body.razorpay_payment_id,
                    amountPaise,
                    currency: found.currency ?? bill.currency,
                    capturedAt: now,
                    method: null,
                    via: "CONFIRM",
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
     * Under `billing-cycle` → Subscription → bill → charges: the bill is an
     * OPEN bill to pay, no charge in flight, not past `dueAt`. A fresh
     * order of its own is handed out again; else a new pay-link charge,
     * its order made after commit. Pay now never moves `dueAt`.
     */
    private async startPay(
        organizationId: string,
        billId: string,
        now: Date,
    ): Promise<PayHandoff> {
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
                include: { charges: true },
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
            if (bill.charges.some(chargeInFlight)) throw collecting(bill);
            if (!bill.dueAt || now >= bill.dueAt) {
                throw refused(
                    "This bill can't be paid any more.",
                    "past-due-date",
                );
            }
            const live = bill.charges.find(
                (c) =>
                    c.kind === "PAY_LINK" &&
                    (c.status === "ORDERED" || c.status === "CREATED"),
            );
            if (
                live?.status === "ORDERED" &&
                live.providerOrderId &&
                // The order's real age: Razorpay's clock, not the caller's "now".
                Date.now() - live.updatedAt.getTime() < REUSE_ORDER_MS
            ) {
                return { bill, charge: live };
            }
            if (live?.status === "CREATED") return { bill, charge: live };
            if (live) {
                await tx.sarohCharge.update({
                    where: { id: live.id },
                    data: { status: "ABANDONED", finalAt: now },
                });
            }
            const attempt =
                Math.max(0, ...bill.charges.map((c) => c.attempt)) + 1;
            const charge = await tx.sarohCharge.create({
                data: {
                    organizationId,
                    billId,
                    kind: "PAY_LINK",
                    key: billChargeKey(billId, attempt),
                    attempt,
                    amountPaise: bill.totalPaise,
                    currency: bill.currency,
                },
            });
            return { bill, charge };
        });
        let { charge } = claim;
        const { bill } = claim;
        if (!charge.providerOrderId) {
            let orderId: string;
            try {
                orderId = (
                    await this.tokens().createBillOrder({
                        organizationId,
                        billId,
                        attempt: charge.attempt,
                        amountPaise: bill.totalPaise,
                        currency: bill.currency,
                    })
                ).providerOrderId;
            } catch (error) {
                if (!(error instanceof BillingProviderError)) throw error;
                this.logger.warn(
                    `saroh_pay_now_order_failed org=${organizationId} bill=${billId} kind=${error.kind}`,
                );
                // UNKNOWN: the charge stays CREATED; the next try asks by the same receipt.
                if (error.kind === "REFUSED") {
                    await prisma.sarohCharge.updateMany({
                        where: { id: charge.id, status: "CREATED" },
                        data: {
                            status: "FAILED",
                            finalAt: now,
                            failureReason: "provider_refused",
                        },
                    });
                }
                throw new ServiceUnavailableException(
                    "We couldn't start the payment. Try again in a moment.",
                );
            }
            charge = await prisma.$transaction(async (tx) => {
                await tx.sarohCharge.updateMany({
                    where: { id: charge.id, status: "CREATED" },
                    data: { status: "ORDERED", providerOrderId: orderId },
                });
                return tx.sarohCharge.findUniqueOrThrow({
                    where: { id: charge.id },
                });
            });
        }
        const keyId = this.providers.get(TOKEN_PROVIDER).publicKey?.() ?? null;
        if (!keyId || !charge.providerOrderId) {
            throw new ServiceUnavailableException(
                "We couldn't start the payment. Try again in a moment.",
            );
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
        };
    }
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
