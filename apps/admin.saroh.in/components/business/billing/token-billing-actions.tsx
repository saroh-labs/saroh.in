"use client";

import { Input } from "@saroh/ui/input";
import { Label } from "@saroh/ui/label";
import { moneySign } from "@saroh/ui/lib/money";
import { Segmented } from "@saroh/ui/segmented";
import { useId, useState } from "react";

import { OperatorDialog } from "@/components/operator-dialog";
import {
    addAdjustmentAction,
    cancelAdjustmentAction,
    cancelTokenAutopayAction,
    sendPayLinkAction,
} from "@/lib/billing-actions";
import { currencyWord } from "@/lib/billing-words";
import {
    ADD_ADJUSTMENT_HELP,
    CANCEL_AUTOPAY_EFFECT,
} from "@/lib/token-billing-words";

/**
 * Board 8's writes, one `OperatorDialog` each (billing map U10): a reason
 * for the ledger and one idempotency key per attempt. Each takes either a
 * `trigger` (a button in its row, desk) or `open` / `onOpenChange` (the
 * phone's Actions menu). The API checks the permission, the admin's own
 * business and a renewal being collected again, whatever the screen says.
 */

interface Opened {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    /** Off, with why under the button. */
    disabledReason?: string | null;
    onDone: (message: string) => void;
}

/** Minor units from what was typed: "1360", "1,360.50", "$11", any currency sign. */
export function toMinor(value: string | undefined): number | null {
    const text = (value ?? "").replace(/[\p{Sc},\s]/gu, "");
    const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
    if (!match) return null;
    const [, whole, cents = ""] = match;
    const minor = Number(whole) * 100 + Number(cents.padEnd(2, "0"));
    return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

export function AddAdjustment({
    organizationId,
    goesOn,
    currency,
    ...opened
}: Opened & {
    organizationId: string;
    /** "Grow, 16 Jul to 15 Aug, 1,604.80 now", with the currency's sign. */
    goesOn: string;
    currency: string;
}) {
    const id = useId();
    const [direction, setDirection] = useState<"CREDIT" | "CHARGE">("CREDIT");
    const sign = moneySign(currency);
    return (
        <OperatorDialog
            trigger={
                opened.open === undefined ? "Add credit or charge" : undefined
            }
            open={opened.open}
            onOpenChange={opened.onOpenChange}
            disabled={!!opened.disabledReason}
            disabledReason={opened.disabledReason ?? undefined}
            title="Add credit or charge"
            effect={`Goes on the next bill: ${goesOn}.`}
            reasonLabel="Reason (only admins see this)"
            submitLabel={direction === "CREDIT" ? "Add credit" : "Add charge"}
            fields={
                <div className="grid gap-3">
                    <div className="grid gap-1.5">
                        <span
                            id={`${id}-direction`}
                            className="text-sm font-medium"
                        >
                            Credit or charge
                        </span>
                        <Segmented
                            label="Credit or charge"
                            aria-labelledby={`${id}-direction`}
                            value={direction}
                            onValueChange={setDirection}
                            options={[
                                { value: "CREDIT", label: "Credit" },
                                { value: "CHARGE", label: "Charge" },
                            ]}
                        />
                    </div>
                    <div className="grid gap-1.5">
                        <Label htmlFor={`${id}-amount`}>Amount ({sign})</Label>
                        <Input
                            id={`${id}-amount`}
                            name="amount"
                            inputMode="decimal"
                            autoComplete="off"
                            aria-describedby={`${id}-help`}
                            required
                        />
                        <p
                            id={`${id}-help`}
                            className="text-xs text-muted-foreground"
                        >
                            {ADD_ADJUSTMENT_HELP}
                        </p>
                    </div>
                </div>
            }
            onSubmit={async ({ reason, idempotencyKey, values }) => {
                const amountPaise = toMinor(values.amount);
                if (amountPaise === null) {
                    return {
                        ok: false,
                        error: `Give the amount in ${currencyWord(currency)}, like 200 or 200.50.`,
                    };
                }
                const result = await addAdjustmentAction({
                    organizationId,
                    direction,
                    amountPaise,
                    reason,
                    idempotencyKey,
                });
                if (result.ok) {
                    const what = direction === "CREDIT" ? "Credit" : "Charge";
                    opened.onDone(
                        result.data.waitsForNextBill
                            ? `${what} saved. It goes on the bill after this one.`
                            : `${what} added to the next bill.`,
                    );
                }
                return result;
            }}
        />
    );
}

export function SendPayLink({
    organizationId,
    billId,
    businessName,
    amount,
    ...opened
}: Opened & {
    organizationId: string;
    billId: string;
    businessName: string;
    /** The bill's amount, with its currency's sign. */
    amount: string;
}) {
    return (
        <OperatorDialog
            trigger={opened.open === undefined ? "Send pay link" : undefined}
            open={opened.open}
            onOpenChange={opened.onOpenChange}
            disabled={!!opened.disabledReason}
            disabledReason={opened.disabledReason ?? undefined}
            title="Send pay link"
            effect={`Emails ${businessName} a new link to pay its ${amount} bill. The older link stops working; the pay-by date doesn't change.`}
            submitLabel="Send pay link"
            onSubmit={async ({ reason, idempotencyKey }) => {
                const result = await sendPayLinkAction({
                    organizationId,
                    billId,
                    reason,
                    idempotencyKey,
                });
                if (result.ok)
                    opened.onDone(`Pay link emailed to ${businessName}.`);
                return result;
            }}
        />
    );
}

export function CancelAutopay({
    organizationId,
    subscriptionId,
    ...opened
}: Opened & { organizationId: string; subscriptionId: string }) {
    return (
        <OperatorDialog
            trigger={opened.open === undefined ? "Cancel autopay" : undefined}
            open={opened.open}
            onOpenChange={opened.onOpenChange}
            disabled={!!opened.disabledReason}
            disabledReason={opened.disabledReason ?? undefined}
            title="Cancel autopay"
            effect={CANCEL_AUTOPAY_EFFECT}
            submitLabel="Cancel autopay"
            onSubmit={async ({ reason, idempotencyKey }) => {
                const result = await cancelTokenAutopayAction({
                    organizationId,
                    subscriptionId,
                    reason,
                    idempotencyKey,
                });
                if (result.ok)
                    opened.onDone("Autopay cancelled. The plan continues.");
                return result;
            }}
        />
    );
}

export function WithdrawAdjustment({
    organizationId,
    adjustmentId,
    what,
    onDone,
    disabledReason,
}: {
    organizationId: string;
    adjustmentId: string;
    /** "Credit 200", with the currency's sign. */
    what: string;
    onDone: (message: string) => void;
    disabledReason?: string | null;
}) {
    return (
        <OperatorDialog
            trigger="Withdraw"
            triggerVariant="ghost"
            disabled={!!disabledReason}
            disabledReason={disabledReason ?? undefined}
            title={`Withdraw: ${what}`}
            effect="It comes off the next bill. A bill already worked out is worked out again without it."
            submitLabel="Withdraw"
            onSubmit={async ({ reason, idempotencyKey }) => {
                const result = await cancelAdjustmentAction({
                    organizationId,
                    adjustmentId,
                    reason,
                    idempotencyKey,
                });
                if (result.ok) onDone(`${what} withdrawn.`);
                return result;
            }}
        />
    );
}
