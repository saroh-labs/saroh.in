"use client";

import { Input } from "@saroh/ui/input";
import { Label } from "@saroh/ui/label";
import { useId } from "react";

import { rupeesToPaise } from "@/lib/billing-action-words";
import {
    endAutopayAction,
    issueInvoiceAction,
    recheckRefundAction,
    recordRefundAction,
    resolveBillingActionAction,
    syncCustomerAction,
} from "@/lib/billing-actions";
import { currencyWord, formatPaise, istDate } from "@/lib/billing-words";
import { CANCEL_AUTOPAY_EFFECT } from "@/lib/token-billing-words";

import { OperatorDialog } from "../operator-dialog";

/**
 * Admin › Billing's writes (DEC-166), one `OperatorDialog` each: what will
 * change, a reason for the ledger, one idempotency key per attempt. Shown
 * only to operators holding `saroh-billing:act`; the API refuses anyone
 * else regardless.
 */

/** What a control says back once its write went through (U8 feedback). */
type OnDone = () => void;

/** A write's result, telling `onDone` when it went through. */
async function then<R extends { ok: boolean }>(
    write: Promise<R>,
    onDone: OnDone | undefined,
): Promise<R> {
    const result = await write;
    if (result.ok) onDone?.();
    return result;
}

/** Close a Needs-action row. */
export function ResolveAction({ id, label }: { id: string; label: string }) {
    return (
        <OperatorDialog
            trigger="Mark resolved"
            triggerVariant="ghost"
            title={`Mark "${label}" resolved`}
            effect="It leaves Needs action and goes on the record with your reason. Nothing changes at the billing provider or for the business."
            submitLabel="Mark resolved"
            reasonLabel="What was done (kept in the audit trail)"
            onSubmit={({ reason, idempotencyKey }) =>
                resolveBillingActionAction({ id, reason, idempotencyKey })
            }
        />
    );
}

/**
 * Issue the invoice Saroh held back for a payment (1 Dec 2026): the API
 * reads the payment from Razorpay again, writes and emails the invoice,
 * and resolves the row; it says why when it still can't.
 */
export function IssueInvoice({ id, onDone }: { id: string; onDone?: OnDone }) {
    return (
        <OperatorDialog
            trigger="Issue the invoice"
            triggerVariant="outline"
            title="Issue the invoice"
            effect="Saroh checks the payment with Razorpay, writes the invoice it held back and emails it to the business, as it would have when they paid. This row is then resolved with your reason. Issuing it twice writes nothing new."
            submitLabel="Issue the invoice"
            reasonLabel="What was fixed (kept in the audit trail)"
            onSubmit={({ reason, idempotencyKey }) =>
                then(issueInvoiceAction({ id, reason, idempotencyKey }), onDone)
            }
        />
    );
}

/** Ask the provider again about a double charge's refund. */
export function RecheckRefund({
    providerPaymentId,
    onDone,
}: {
    providerPaymentId: string;
    onDone?: OnDone;
}) {
    return (
        <OperatorDialog
            trigger="Check the refund again"
            triggerVariant="ghost"
            title={`Check the refund of ${providerPaymentId} again`}
            effect="Saroh asks the billing provider again. If the payment is already refunded in full (by hand, say), it is recorded as refunded and the business is emailed, without refunding twice; otherwise Saroh tries the refund once more."
            submitLabel="Check again"
            onSubmit={async ({ reason, idempotencyKey }) => {
                const result = await recheckRefundAction({
                    providerPaymentId,
                    reason,
                    idempotencyKey,
                });
                if (result.ok && result.data.already === "refunded") {
                    return {
                        ok: false,
                        error: "It is already recorded as refunded. Nothing to do.",
                    };
                }
                if (result.ok) onDone?.();
                return result;
            }}
        />
    );
}

/** Send the business's billing profile to its provider customer again. */
export function SyncCustomer({
    organizationId,
    onDone,
    trigger = "Sync again",
}: {
    organizationId: string;
    onDone?: OnDone;
    /** The button's words: "Sync with Razorpay…" on a business's Billing tab. */
    trigger?: string;
}) {
    return (
        <OperatorDialog
            trigger={trigger}
            triggerVariant="outline"
            title="Sync the Razorpay customer again"
            effect="Saroh sends the billing profile's legal name, email, phone and GSTIN to its customer at the billing provider, in the background. The profile may bill other businesses too; they share the one customer. A refusal shows here as the last error."
            submitLabel="Sync again"
            onSubmit={({ reason, idempotencyKey }) =>
                then(
                    syncCustomerAction({
                        organizationId,
                        reason,
                        idempotencyKey,
                    }),
                    onDone,
                )
            }
        />
    );
}

/**
 * End a business's autopay, keeping what it has paid for. On Saroh's own
 * bills (`TOKENS`, U10) it is Cancel autopay: the plan goes on and the
 * next renewal is a bill to pay by link.
 */
export function EndAutopay({
    subscriptionId,
    businessName,
    planName,
    paidUntil,
    collection,
    onDone,
}: {
    subscriptionId: string;
    businessName: string;
    planName: string;
    paidUntil: string | null;
    collection?: string | null;
    onDone?: OnDone;
}) {
    const submit = ({
        reason,
        idempotencyKey,
    }: {
        reason: string;
        idempotencyKey: string;
    }) =>
        then(
            endAutopayAction({ subscriptionId, reason, idempotencyKey }),
            onDone,
        );
    if (collection === "TOKENS") {
        return (
            <OperatorDialog
                trigger="Cancel autopay"
                triggerVariant="outline"
                title="Cancel autopay"
                effect={CANCEL_AUTOPAY_EFFECT}
                submitLabel="Cancel autopay"
                onSubmit={submit}
            />
        );
    }
    return (
        <OperatorDialog
            trigger="End autopay"
            triggerVariant="destructive"
            title={`End ${businessName}'s autopay`}
            effect={
                <div className="grid gap-2">
                    <p>
                        {businessName} keeps {planName} to the end of what it
                        has paid for
                        {paidUntil ? ` (${istDate(paidUntil)})` : ""}, then
                        moves to Free. The billing provider is told to stop
                        charging. Nothing is refunded.
                    </p>
                    <p>
                        The people who manage its billing are emailed. It is the
                        business&apos;s own Cancel plan, done by Saroh.
                    </p>
                </div>
            }
            confirmName={businessName}
            submitLabel="End autopay"
            destructive
            onSubmit={submit}
        />
    );
}

/** Record a refund the owner made by hand in Razorpay. */
export function RecordRefund({
    invoiceId,
    invoiceNumber,
    providerPaymentId,
    totalPaise,
    currency,
    onDone,
}: {
    invoiceId: string;
    invoiceNumber: string;
    providerPaymentId: string | null;
    totalPaise: number;
    /** The invoice's: the refund is in the money it was charged in. */
    currency: string;
    onDone?: OnDone;
}) {
    const id = useId();
    return (
        <OperatorDialog
            trigger="Record a refund"
            triggerVariant="ghost"
            title={`Record a refund on ${invoiceNumber}`}
            effect={`For a refund already made in Razorpay. Saroh refunds nothing here: it keeps the refund against the invoice (total ${formatPaise(totalPaise, currency)}) and adds "credit note may be needed" to Needs action, to ask the CA.`}
            submitLabel="Record refund"
            fields={
                <div className="grid gap-3">
                    <div className="grid gap-1.5">
                        <Label htmlFor={`${id}-payment`}>Payment id</Label>
                        <Input
                            id={`${id}-payment`}
                            name="providerPaymentId"
                            defaultValue={providerPaymentId ?? ""}
                            placeholder="pay_…"
                            autoComplete="off"
                            required
                        />
                    </div>
                    <div className="grid gap-1.5">
                        <Label htmlFor={`${id}-refund`}>Refund id</Label>
                        <Input
                            id={`${id}-refund`}
                            name="providerRefundId"
                            placeholder="rfnd_…"
                            autoComplete="off"
                            required
                        />
                    </div>
                    <div className="grid gap-1.5">
                        <Label htmlFor={`${id}-amount`}>
                            Amount refunded, in {currencyWord(currency)}
                        </Label>
                        <Input
                            id={`${id}-amount`}
                            name="amount"
                            inputMode="decimal"
                            autoComplete="off"
                            required
                        />
                    </div>
                </div>
            }
            onSubmit={({ reason, idempotencyKey, values }) => {
                const amountPaise = rupeesToPaise(values.amount);
                if (amountPaise === null) {
                    return Promise.resolve({
                        ok: false,
                        error: `Give the amount in ${currencyWord(currency)}, like 1180 or 1180.50.`,
                    });
                }
                return then(
                    recordRefundAction({
                        invoiceId,
                        providerPaymentId: (
                            values.providerPaymentId ?? ""
                        ).trim(),
                        providerRefundId: (
                            values.providerRefundId ?? ""
                        ).trim(),
                        amountPaise,
                        reason,
                        idempotencyKey,
                    }),
                    onDone,
                );
            }}
        />
    );
}
