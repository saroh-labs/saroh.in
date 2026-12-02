/**
 * Issue the invoice Saroh refused to write for a payment it took (owner,
 * 1 Dec 2026: "make sure the invoices are sent"), once the reason is gone:
 * the export settings set since. The charge a Needs-action row names (its
 * refs: `chargeKey`, `providerPaymentId`) is invoiced by the path that
 * refused it, never by a second builder:
 *
 * - a plan paid once by order (`BillingCheckout`, `ONE_TIME_PAYMENT`):
 *   `invoiceCheckoutChargeInTx`, as `completeCheckout` called it;
 * - a Saroh bill (`bill:<id>`): its capture applied by
 *   `applyBillCaptureInTx`, as the reconcile applies one, the invoice last.
 *
 * The payment's amount, currency and card origin are read from Razorpay
 * again (`capturedOrderOf`), never taken from the caller, and must be the
 * payment the row names. Refused, with staff's words, by the same rule as
 * the invoice itself (`refusalInTx`). Once per charge: a charge already
 * invoiced answers with its invoice and asks Razorpay nothing.
 */
import { ConflictException, ServiceUnavailableException } from "@nestjs/common";
import type { BillingCheckout, Prisma } from "@saroh/database";
import { prisma } from "@saroh/database";

import type { BillingActionCode } from "./billing-actions";
import { isOneTime } from "./billing-term";
import type {
    BillingProviderFactory,
    ParsedBillingEvent,
} from "./providers/billing-provider.port";
import { BillingProviderError } from "./providers/billing-provider.port";
import type { SarohInvoicesService } from "./saroh-invoices.service";
import type { CapturedPayment } from "./tokens/bill-capture";
import { applyBillCaptureInTx, capturedOrderOf } from "./tokens/bill-capture";
import { afterBillCapturedOrRaise } from "./tokens/token-confirm";

type Tx = Prisma.TransactionClient;

/**
 * The Needs-action codes Issue the invoice is offered on. Not an Indian
 * card on a Global plan (`billing_export_domestic_card`): that needs the
 * CA, not a setting. Not a payment in another currency: refunded or
 * invoiced by hand.
 */
export const ISSUABLE_CODES: readonly BillingActionCode[] = [
    "saroh_export_invoice_unset",
];

export const NOT_ISSUABLE =
    "This payment can't be invoiced from here: it isn't a plan paid by order or a Saroh bill. Invoice it by hand.";
export const NOT_PAID =
    "Razorpay doesn't show this payment as captured for its order, so there's nothing to invoice.";
export const OTHER_PAYMENT =
    "Razorpay says another payment paid this order. Check the order in Razorpay.";
export const PROVIDER_DOWN = "Razorpay didn't answer. Try again in a minute.";
export const BILL_ENDED =
    "This bill has ended or been replaced since, so this payment is owed back, not invoiced. Refund it in Razorpay.";
export const ALREADY_RESOLVED =
    "This row was marked resolved without an invoice, so there's nothing to issue from it. If the payment is still owed one, invoice it by hand.";
export const PART_REFUNDED =
    "Some of this payment has been refunded or disputed, so Saroh can't invoice it in full. Invoice what was kept by hand.";
export const NOT_WRITTEN =
    "Saroh still couldn't write this invoice. Check what Saroh recorded on the row.";

/** Why it is refused still, in staff's words (`refusalInTx`'s codes). */
export const STILL_REFUSED: Partial<Record<BillingActionCode, string>> = {
    saroh_export_invoice_unset:
        "The export invoice settings still aren't set: set SAROH_INVOICE_PREFIX_GLOBAL and SAROH_EXPORT_LUT on the API, then try again.",
    billing_payment_currency_mismatch:
        "Razorpay says this payment was in another currency from the plan's, so Saroh can't invoice it. Refund it or invoice it by hand.",
    billing_export_domestic_card:
        "Razorpay says this Global plan was paid with a card issued in India, so it isn't an export. Ask the CA how to bill it.",
};

type Target =
    | {
          kind: "bill";
          billId: string;
          providerOrderId: string;
          currency: string;
          method: string | null;
      }
    | {
          kind: "checkout";
          checkout: BillingCheckout;
          source: "NEW" | "UPGRADE" | "SCHEDULED";
          /** The period paid, from the charge's own key (NEW, SCHEDULED). */
          periodEnd: Date | null;
      };

export interface IssuedInvoice {
    invoiceId: string;
    number: string;
    /** Invoiced before this call: nothing was written. */
    already: boolean;
}

/**
 * Write the invoice for the charge `refs` names, then `inTx` (the caller's
 * ledger row and resolution) on the same transaction. The caller has
 * checked the actor and their business.
 */
export async function issueRefusedInvoice(
    deps: {
        providers: BillingProviderFactory;
        invoices: SarohInvoicesService;
    },
    input: {
        organizationId: string;
        refs: Record<string, string>;
        now: Date;
        /** The row is resolved already: answered with its invoice, never a new one. */
        resolved?: boolean;
    },
    inTx: (tx: Tx, invoice: IssuedInvoice) => Promise<void>,
): Promise<IssuedInvoice> {
    const { organizationId, refs, now } = input;
    const chargeKey = refs.chargeKey;
    const paymentId = refs.providerPaymentId;
    if (!chargeKey || !paymentId) throw new ConflictException(NOT_ISSUABLE);

    const done = await prisma.sarohInvoice.findUnique({
        where: { chargeKey },
        select: { id: true, number: true, organizationId: true },
    });
    if (done) {
        if (done.organizationId !== organizationId) {
            throw new ConflictException(NOT_ISSUABLE);
        }
        const issued = {
            invoiceId: done.id,
            number: done.number,
            already: true,
        };
        await prisma.$transaction((tx) => inTx(tx, issued));
        return issued;
    }
    if (input.resolved) throw new ConflictException(ALREADY_RESOLVED);
    // shortcut: refunds Saroh has recorded only, and refused rather than invoiced net (no credit-note path here); read Razorpay's amount_refunded if one slips by.
    const refunded = await prisma.billingRefund.count({
        where: {
            providerPaymentId: paymentId,
            NOT: [
                { kind: "REFUND", status: "FAILED" },
                { kind: "DISPUTE", status: "WON" },
            ],
        },
    });
    if (refunded > 0) throw new ConflictException(PART_REFUNDED);

    const target = await targetOf(organizationId, chargeKey, paymentId);
    const payment = await paymentOf(
        deps.providers,
        organizationId,
        target,
        now,
    );
    if (payment.providerPaymentId !== paymentId) {
        throw new ConflictException(OTHER_PAYMENT);
    }

    const issued = await prisma.$transaction(async (tx) => {
        const one =
            target.kind === "bill"
                ? await issueBillInTx(tx, deps.invoices, target, payment)
                : await issueCheckoutInTx(
                      tx,
                      deps.invoices,
                      target,
                      chargeKey,
                      payment,
                      now,
                  );
        await inTx(tx, one);
        return one;
    });
    // The token rules after a capture, as the reconcile runs them.
    if (target.kind === "bill") {
        await afterBillCapturedOrRaise(target.billId, now);
    }
    return issued;
}

/** The checkout or bill a charge key names, in this business; refused when it is neither. */
async function targetOf(
    organizationId: string,
    chargeKey: string,
    paymentId: string,
): Promise<Target> {
    if (chargeKey.startsWith("bill:")) {
        const billId = chargeKey.slice("bill:".length);
        const charge = await prisma.sarohCharge.findFirst({
            where: { billId, organizationId, providerPaymentId: paymentId },
            select: { providerOrderId: true, currency: true, method: true },
        });
        if (!charge?.providerOrderId) throw new ConflictException(NOT_ISSUABLE);
        return {
            kind: "bill",
            billId,
            providerOrderId: charge.providerOrderId,
            currency: charge.currency,
            method: charge.method,
        };
    }

    let checkout: BillingCheckout | null = null;
    let periodEnd: Date | null = null;
    if (chargeKey.startsWith("upgrade:")) {
        checkout = await prisma.billingCheckout.findUnique({
            where: { id: chargeKey.slice("upgrade:".length) },
        });
    } else if (chargeKey.startsWith("period:")) {
        // `period:<provider>:<ref>:<ISO end>` (`periodKey`); the end has colons of its own.
        const [, provider, ref] = chargeKey.split(":");
        checkout =
            provider && ref
                ? await prisma.billingCheckout.findUnique({
                      where: {
                          provider_providerSubscriptionId: {
                              provider,
                              providerSubscriptionId: ref,
                          },
                      },
                  })
                : null;
        const end = new Date(chargeKey.split(":").slice(3).join(":"));
        periodEnd = Number.isNaN(end.getTime()) ? null : end;
    }
    const source: "NEW" | "UPGRADE" | "SCHEDULED" | null = !checkout
        ? null
        : chargeKey.startsWith("upgrade:")
          ? checkout.kind === "UPGRADE"
              ? "UPGRADE"
              : null
          : checkout.kind === "NEW" || checkout.kind === "SCHEDULED"
            ? checkout.kind
            : null;
    if (
        !checkout ||
        !source ||
        checkout.organizationId !== organizationId ||
        // An autopay's charges come back as its renewals; only a plan paid once is rebuilt here.
        !isOneTime(checkout) ||
        (checkout.status !== "COMPLETED" && checkout.status !== "SCHEDULED") ||
        (source !== "UPGRADE" && !periodEnd)
    ) {
        throw new ConflictException(NOT_ISSUABLE);
    }
    return { kind: "checkout", checkout, source, periodEnd };
}

/** Razorpay's word on the order's payment, outside the transaction. */
async function paymentOf(
    providers: BillingProviderFactory,
    organizationId: string,
    target: Target,
    now: Date,
): Promise<CapturedPayment> {
    const provider =
        target.kind === "bill" ? "RAZORPAY" : target.checkout.provider;
    const tokens = providers.get(provider).tokens;
    if (!tokens) throw new ConflictException(NOT_ISSUABLE);
    let payment: CapturedPayment | null;
    try {
        payment = await capturedOrderOf(
            tokens,
            target.kind === "bill"
                ? {
                      organizationId,
                      providerOrderId: target.providerOrderId,
                      currency: target.currency,
                      method: target.method,
                  }
                : {
                      organizationId,
                      // A plan paid once: its provider subscription is the order.
                      providerOrderId: target.checkout.providerSubscriptionId,
                      // Unread on this path: the invoice reads the payment's facts.
                      currency: "",
                      method: null,
                  },
            now,
            "RECONCILE",
        );
    } catch (error) {
        if (error instanceof BillingProviderError) {
            throw new ServiceUnavailableException(PROVIDER_DOWN);
        }
        throw error;
    }
    if (!payment) throw new ConflictException(NOT_PAID);
    return payment;
}

function refusedWords(code: BillingActionCode): ConflictException {
    return new ConflictException(STILL_REFUSED[code] ?? NOT_WRITTEN);
}

async function issueCheckoutInTx(
    tx: Tx,
    invoices: SarohInvoicesService,
    target: Extract<Target, { kind: "checkout" }>,
    chargeKey: string,
    payment: CapturedPayment,
    now: Date,
): Promise<IssuedInvoice> {
    const org = target.checkout.organizationId;
    // The lock every billing write takes first; a second click waits, then finds it.
    await tx.$queryRaw`SELECT "id" FROM "Subscription" WHERE "organizationId" = ${org} FOR UPDATE`;
    const existing = await tx.sarohInvoice.findUnique({
        where: { chargeKey },
        select: { id: true, number: true },
    });
    if (existing) {
        return {
            invoiceId: existing.id,
            number: existing.number,
            already: true,
        };
    }
    const refused = await invoices.refusalInTx(tx, org, payment.facts);
    if (refused) throw refusedWords(refused);
    const checkout = await tx.billingCheckout.findUniqueOrThrow({
        where: { id: target.checkout.id },
    });
    const facts = payment.facts;
    const event: ParsedBillingEvent = {
        type: "admin.invoice.issue",
        providerEventId: `issue:${payment.providerPaymentId}`,
        providerSubscriptionId: checkout.providerSubscriptionId,
        status: "ACTIVE",
        phase: "charged",
        eventAt: null,
        providerPaymentId: payment.providerPaymentId,
        paymentAmountPaise: payment.amountPaise,
        paymentCurrency: facts?.currency ?? null,
        paymentInternational: facts?.international ?? null,
        paymentBaseAmount: facts?.baseAmount ?? null,
        paymentBaseCurrency: facts?.baseCurrency ?? null,
        providerCustomerId: null,
    };
    const id = await invoices.invoiceCheckoutChargeInTx(tx, {
        checkout,
        event,
        now,
        source: target.source,
        periodEnd: target.periodEnd,
        fromPlanName:
            target.source === "UPGRADE"
                ? await planBeforeInTx(tx, checkout)
                : null,
    });
    const written = id
        ? await tx.sarohInvoice.findUnique({
              where: { id },
              select: { id: true, number: true, chargeKey: true },
          })
        : null;
    // The charge rebuilt must be the one the row names.
    if (written?.chargeKey !== chargeKey) {
        throw new ConflictException(NOT_WRITTEN);
    }
    return { invoiceId: written.id, number: written.number, already: false };
}

/**
 * The plan an upgrade moved up from, for its line: the business's checkout
 * completed before it. shortcut: a plan reached another way (an override,
 * Saroh's bills) isn't seen, and the line then says "Rest of this period"
 * without it; read the subscription's history if that matters.
 */
async function planBeforeInTx(
    tx: Tx,
    checkout: BillingCheckout,
): Promise<string | null> {
    if (!checkout.completedAt) return null;
    const before = await tx.billingCheckout.findFirst({
        where: {
            organizationId: checkout.organizationId,
            status: "COMPLETED",
            id: { not: checkout.id },
            completedAt: { lt: checkout.completedAt },
        },
        orderBy: { completedAt: "desc" },
        select: { plan: { select: { name: true } } },
    });
    return before?.plan.name ?? null;
}

async function issueBillInTx(
    tx: Tx,
    invoices: SarohInvoicesService,
    target: Extract<Target, { kind: "bill" }>,
    payment: CapturedPayment,
): Promise<IssuedInvoice> {
    const bill = await tx.sarohBill.findUniqueOrThrow({
        where: { id: target.billId },
        select: { organizationId: true, currency: true, taxType: true },
    });
    const refused = await invoices.refusalInTx(
        tx,
        bill.organizationId,
        payment.facts,
        { currency: bill.currency, exporting: bill.taxType === "EXPORT" },
    );
    if (refused) throw refusedWords(refused);
    const applied = await applyBillCaptureInTx(tx, payment, invoices);
    if (applied.outcome === "REFUND_CLAIMED") {
        // Rolled back: staff asked for an invoice, not a refund.
        throw new ConflictException(BILL_ENDED);
    }
    const invoiceId =
        applied.invoiceId ??
        (applied.outcome === "ALREADY_APPLIED"
            ? (
                  await tx.sarohBill.findUnique({
                      where: { id: target.billId },
                      select: { invoiceId: true },
                  })
              )?.invoiceId
            : null);
    const invoice = invoiceId
        ? await tx.sarohInvoice.findUnique({
              where: { id: invoiceId },
              select: { id: true, number: true },
          })
        : null;
    if (!invoice) throw new ConflictException(NOT_WRITTEN);
    return {
        invoiceId: invoice.id,
        number: invoice.number,
        already: applied.outcome === "ALREADY_APPLIED",
    };
}
