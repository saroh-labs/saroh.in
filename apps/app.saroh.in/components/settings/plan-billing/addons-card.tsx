"use client";

import { Button } from "@saroh/ui/button";
import { ConfirmDialog } from "@saroh/ui/confirm-dialog";
import { IconButton } from "@saroh/ui/icon-button";
import { cn } from "@saroh/ui/lib/utils";
import { showError, showInfo, showSuccess } from "@saroh/ui/toast";
import { useState, useTransition } from "react";

import {
    confirmCheckoutAction,
    setAddonAction,
} from "@/lib/saroh-billing/billing-actions";
import type { AddonRow, CheckoutHandoff } from "@/lib/saroh-billing/plan-view";
import type { TokenQuoteSummary } from "@/lib/saroh-billing/quote-words-tokens";
import {
    isTokenQuote,
    tokenQuoteSummary,
} from "@/lib/saroh-billing/quote-words-tokens";
import type { WindowReturn } from "@/lib/saroh-billing/razorpay-window";
import {
    NOT_FINISHED,
    openRazorpayWindow,
} from "@/lib/saroh-billing/razorpay-window";
import { asOrg, useSettingsSave } from "@/lib/settings/use-settings";

import { runAction } from "@/lib/api/run-action";
import { afterSettingsSave } from "@/lib/query/invalidate";

import { card } from "./styles";
import { useCheckoutConfirm } from "./use-checkout-confirm";

/** The packs' payment declined: nothing to choose again. */
const PACKS_FAILED = {
    lead: "The payment for your packs didn't go through, so nothing changed.",
    detail: "Add them again to try once more.",
};

/**
 * Add-ons ("Saroh Settings" design; U16): what the plan can take more of,
 * a pack or a unit at a time (− n +), or a module switched on (Add /
 * Remove). Limits move at once; billed with the plan's next charge. The
 * heading's sum is the API's (`heldPaise`).
 */
export function AddonsCard({
    rows,
    sum,
    canChange,
}: {
    /** Only the plan's own add-ons, each with its maximum (DEC-157). */
    rows: AddonRow[];
    /** "₹500 a month in add-ons", or "" with none. */
    sum: string;
    canChange: boolean;
}) {
    const { orgId } = useSettingsSave();
    const [pending, start] = useTransition();
    const [busy, setBusy] = useState<string | null>(null);
    // Saroh's own bills (U11, board 2): the frozen bill, said before paying.
    const [toPay, setToPay] = useState<{
        name: string;
        handoff: CheckoutHandoff;
        summary: TokenQuoteSummary;
    } | null>(null);

    const { confirm } = useCheckoutConfirm("your packs", PACKS_FAILED);

    async function payFor(name: string, handoff: CheckoutHandoff) {
        let returned: WindowReturn | undefined;
        const outcome = await openRazorpayWindow(handoff, name, (r) => {
            returned = r;
        });
        if (outcome === "paid") {
            // Asked a few times, as the plan's checkout is: a slow first look-up heals itself.
            const state = await confirm(3, undefined, returned);
            if (state === "waiting") {
                showInfo(
                    `${name}: paid. It's yours as soon as the payment is confirmed.`,
                );
            }
        } else if (outcome === "closed") {
            showError(NOT_FINISHED);
        } else {
            showError(
                "Razorpay's payment window couldn't open.",
                "Nothing was charged. Check your connection and try again.",
            );
        }
        afterSettingsSave();
    }

    function set(row: AddonRow, quantity: number) {
        setBusy(row.id);
        start(async () => {
            const res = await runAction(
                () => setAddonAction(row.id, quantity, ...asOrg(orgId)),
                { setBusy: (on) => setBusy(on ? row.id : null) },
            );
            if (!res) return;
            if (!res.ok) {
                showError(res.error);
                return;
            }
            afterSettingsSave();
            // A plan paid one month at a time (stage 9): a whole month of
            // it is paid now, and it's held once the payment lands.
            const handoff = res.data.payment?.handoff;
            const quote = res.data.payment?.quote;
            if (handoff && isTokenQuote(quote)) {
                setToPay({
                    name: row.name,
                    handoff,
                    summary: tokenQuoteSummary(quote, {}),
                });
                return;
            }
            if (handoff) {
                const outcome = await openRazorpayWindow(
                    handoff,
                    row.name,
                    // A token checkout's pack is applied on its confirm (U7).
                    (r) => void confirmCheckoutAction(r),
                );
                if (outcome === "paid") {
                    showSuccess(
                        `${row.name}: paid for this month. It's yours as soon as the payment is confirmed.`,
                    );
                } else if (outcome === "unavailable") {
                    showError(
                        "Razorpay's payment window couldn't open.",
                        "Nothing was charged. Check your connection and try again.",
                    );
                }
                // What the window changed is read again.
                afterSettingsSave();
                return;
            }
            if (row.isModule) {
                showSuccess(
                    quantity
                        ? `${row.name} added. It's yours from today.`
                        : `${row.name} removed.`,
                );
            }
        });
    }

    return (
        <section id="add-ons" aria-label="Add-ons" className={card}>
            <div className="flex flex-wrap items-baseline gap-2 border-b border-border/70 px-[18px] py-3">
                <span
                    data-ph-unmask=""
                    className="flex-auto font-display text-[15px] font-semibold"
                >
                    Add-ons
                </span>
                {sum ? (
                    <span className="text-[12.5px] text-muted-foreground">
                        {sum}
                    </span>
                ) : null}
            </div>
            {rows.map((row, i) => {
                const off = !canChange || pending;
                return (
                    <div
                        key={row.id}
                        aria-busy={busy === row.id || undefined}
                        className={cn(
                            "flex flex-wrap items-center gap-3 px-[18px] py-3",
                            i > 0 && "border-t border-border/70",
                        )}
                    >
                        <div className="min-w-0 flex-[1_1_240px]">
                            <p className="text-[14px] font-semibold">
                                {row.name}
                            </p>
                            <p className="mt-0.5 text-[12px] text-muted-foreground">
                                {row.line}
                            </p>
                        </div>
                        {row.total ? (
                            <span className="text-[12.5px] text-foreground/80">
                                {row.total}
                            </span>
                        ) : null}
                        {row.isModule ? (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={
                                    off || (!row.quantity && !row.available)
                                }
                                onClick={() => set(row, row.quantity ? 0 : 1)}
                            >
                                {row.quantity ? "Remove" : "Add"}
                            </Button>
                        ) : (
                            <div className="flex items-center gap-1">
                                <IconButton
                                    label={`Fewer: ${row.name}`}
                                    icon={<span>−</span>}
                                    variant="outline"
                                    disabled={off || row.quantity === 0}
                                    onClick={() => set(row, row.quantity - 1)}
                                />
                                <span className="min-w-6 text-center font-semibold tabular-nums">
                                    {row.quantity}
                                </span>
                                <IconButton
                                    label={`More: ${row.name}`}
                                    icon={<span>+</span>}
                                    variant="outline"
                                    disabled={
                                        off ||
                                        !row.available ||
                                        row.quantity >= row.max
                                    }
                                    onClick={() => set(row, row.quantity + 1)}
                                />
                            </div>
                        )}
                    </div>
                );
            })}
            <ConfirmDialog
                open={toPay !== null}
                onOpenChange={(open) => {
                    if (!open) setToPay(null);
                }}
                title={toPay?.summary.title ?? "Add to your plan"}
                description={toPay?.summary.lead ?? ""}
                confirmLabel={toPay?.summary.confirm ?? "Pay"}
                busyLabel="Opening the payment…"
                keepLabel="Not now"
                tone="neutral"
                onConfirm={() => {
                    const paying = toPay;
                    if (paying) {
                        // The dialog closes first: it would trap the window's focus.
                        window.setTimeout(
                            () => void payFor(paying.name, paying.handoff),
                            0,
                        );
                    }
                    return { ok: true };
                }}
            >
                {toPay ? (
                    <div className="grid gap-2">
                        <dl className="m-0 overflow-hidden rounded-lg border border-border text-[13px]">
                            {toPay.summary.lines.map((l, i) => (
                                <div
                                    key={l.label}
                                    className={cn(
                                        "grid grid-cols-[minmax(0,1fr)_auto] gap-4 px-3.5 py-2",
                                        i > 0 && "border-t border-border/70",
                                    )}
                                >
                                    <dt className="min-w-0 text-pretty text-foreground/80">
                                        {l.label}
                                    </dt>
                                    <dd className="m-0 whitespace-nowrap text-right tabular-nums">
                                        {l.value}
                                    </dd>
                                </div>
                            ))}
                        </dl>
                        {toPay.summary.notes.map((n) => (
                            <p
                                key={n}
                                role="note"
                                className="m-0 text-pretty text-[12.5px] text-foreground/80"
                            >
                                {n}
                            </p>
                        ))}
                    </div>
                ) : null}
            </ConfirmDialog>
        </section>
    );
}
