"use client";

import { Button } from "@saroh/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@saroh/ui/dialog";
import { IconButton } from "@saroh/ui/icon-button";
import { cn } from "@saroh/ui/lib/utils";
import { showError, showInfo, showSuccess } from "@saroh/ui/toast";
import { useState, useTransition } from "react";

import { localDateKey } from "@/lib/format/datetime";
import {
    abandonCheckoutAction,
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
import { BILL_ZONE } from "@/lib/saroh-billing/token-view";
import { asOrg, useSettingsSave } from "@/lib/settings/use-settings";

import { runAction } from "@/lib/api/run-action";
import { afterSettingsSave } from "@/lib/query/invalidate";

import { card } from "./styles";
import { TokenQuoteBody } from "./token-quote-body";
import { useCheckoutConfirm } from "./use-checkout-confirm";

/** "Products pack" → "products pack"; a name in capitals stays. */
const lowerFirst = (s: string) =>
    /^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s;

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
/**
 * "Add 1 products pack" (board 2). A pack named by its own count ("100 more
 * products") would read "Add 1 100 more products", so its count goes first
 * only past one: "Add 100 more products", "Add 2 × 100 more products".
 */
export function addTitle(count: number, name: string): string {
    if (!/^\d/.test(name)) return `Add ${count} ${lowerFirst(name)}`;
    return count === 1 ? `Add ${name}` : `Add ${count} × ${name}`;
}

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

    /**
     * Cancel before paying: the checkout the − n + control opened is given
     * up, so "Your plan" doesn't say a payment is waiting (nothing was
     * charged; the window never opened).
     */
    function cancelPaying() {
        setToPay(null);
        void abandonCheckoutAction().then(() => afterSettingsSave());
    }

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
            // A plan paid one month at a time (stage 9): a whole month of
            // it is paid now, and it's held once the payment lands.
            const handoff = res.data.payment?.handoff;
            const quote = res.data.payment?.quote;
            if (handoff && isTokenQuote(quote)) {
                setToPay({
                    name: row.name,
                    handoff,
                    // Board 2: what is added, one at a time from the − n + control.
                    summary: tokenQuoteSummary(quote, {
                        title: addTitle(quantity - row.quantity, row.name),
                        today: localDateKey(new Date(), BILL_ZONE),
                    }),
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
            // No payment to wait for. With one, the page is read after it is paid or
            // given up, so "waiting for their payment" never shows behind the bill.
            afterSettingsSave();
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
            <Dialog
                open={toPay !== null}
                onOpenChange={(open) => {
                    if (!open && toPay) cancelPaying();
                }}
            >
                <DialogContent size="md">
                    <DialogHeader>
                        <DialogTitle>
                            {toPay?.summary.title ?? "Add to your plan"}
                        </DialogTitle>
                        <DialogDescription className="text-pretty text-[13px] leading-[1.55] text-foreground/80">
                            {toPay?.summary.lead ?? ""}
                        </DialogDescription>
                    </DialogHeader>
                    {toPay ? <TokenQuoteBody summary={toPay.summary} /> : null}
                    <DialogFooter>
                        <Button
                            type="button"
                            variant="outline"
                            onClick={cancelPaying}
                        >
                            {toPay?.summary.cancel ?? "Cancel"}
                        </Button>
                        <Button
                            type="button"
                            onClick={() => {
                                const paying = toPay;
                                setToPay(null);
                                if (paying) {
                                    // The dialog closes first: it would trap the window's focus.
                                    window.setTimeout(
                                        () =>
                                            void payFor(
                                                paying.name,
                                                paying.handoff,
                                            ),
                                        0,
                                    );
                                }
                            }}
                        >
                            {toPay?.summary.confirm ?? "Pay"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </section>
    );
}
