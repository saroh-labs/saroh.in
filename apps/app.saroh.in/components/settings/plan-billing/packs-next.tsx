"use client";

import { RadioCards } from "@saroh/ui/choice-group";
import { ConfirmDialog } from "@saroh/ui/confirm-dialog";
import { cn } from "@saroh/ui/lib/utils";
import { showError, showSuccess } from "@saroh/ui/toast";
import { useState } from "react";

import { afterSettingsSave } from "@/lib/query/invalidate";
import {
    confirmCheckoutAction,
    setAddonAction,
} from "@/lib/saroh-billing/billing-actions";
import type { TokenQuote } from "@/lib/saroh-billing/quote-words-tokens";
import {
    isTokenQuote,
    packToStart,
    tokenQuoteSummary,
} from "@/lib/saroh-billing/quote-words-tokens";
import type { WindowReturn } from "@/lib/saroh-billing/razorpay-window";
import {
    NOT_FINISHED,
    openRazorpayWindow,
} from "@/lib/saroh-billing/razorpay-window";

/** U16's words for a yearly plan's packs, when the API sends none. */
export const PACKS_MONTHLY =
    "Packs on a yearly plan are billed monthly, from today.";

const START_FAILED =
    "We couldn't start the payment for your packs. Nothing was charged. Try again.";

/**
 * The second payment of a yearly plan's visit (billing map U16 Y1, Y3): its
 * held packs' first monthly bill, offered as soon as the yearly payment is
 * confirmed. Paying makes that bill (the add-ons `PUT` of a held pack at its
 * quantity) and opens Razorpay's window; "Not now" leaves the packs to their
 * bill's own expiry, as U16's rules say.
 */
export function PacksNext({
    quote,
    onDone,
}: {
    quote: TokenQuote | null;
    /** Paid, started or left: back to Plan and billing. */
    onDone: () => void;
}) {
    const [autopay, setAutopay] = useState<"UPI" | "CARD">("UPI");
    const summary = quote ? tokenQuoteSummary(quote, {}) : null;
    const pack = quote ? packToStart(quote) : null;

    async function pay(handoffName: string) {
        if (!pack) return { ok: false, error: START_FAILED };
        const res = await setAddonAction(
            pack.addonId,
            pack.quantity,
            undefined,
            summary?.chooses ? autopay : undefined,
        );
        if (!res.ok) return { ok: false, error: res.error };
        const handoff = res.data.payment?.handoff;
        if (!handoff || !isTokenQuote(res.data.payment?.quote)) {
            return { ok: false, error: START_FAILED };
        }
        // The dialog closes first: it would trap the window's focus.
        window.setTimeout(() => {
            void (async () => {
                let returned: WindowReturn | undefined;
                const outcome = await openRazorpayWindow(
                    handoff,
                    handoffName,
                    (r) => {
                        returned = r;
                    },
                );
                if (outcome === "paid") {
                    const done = await confirmCheckoutAction(returned);
                    showSuccess(
                        (done.ok ? done.data.message : null) ??
                            "Your packs are paid. They're yours as soon as the payment is confirmed.",
                    );
                } else if (outcome === "closed") {
                    showError(NOT_FINISHED);
                } else {
                    showError(
                        "Razorpay's payment window couldn't open.",
                        "Nothing was charged. Check your connection and try again.",
                    );
                }
                afterSettingsSave();
            })();
        }, 0);
        return { ok: true };
    }

    return (
        <ConfirmDialog
            open={quote !== null && pack !== null}
            onOpenChange={(open) => {
                if (!open) onDone();
            }}
            title="Pay for your packs"
            description={quote?.message ?? PACKS_MONTHLY}
            confirmLabel={summary?.confirm ?? "Pay"}
            busyLabel="Opening the payment…"
            keepLabel="Not now"
            tone="neutral"
            onConfirm={() => pay("Packs, monthly")}
        >
            {summary ? (
                <div className="grid gap-2">
                    <dl className="m-0 overflow-hidden rounded-lg border border-border text-[13px]">
                        {summary.lines.map((l, i) => (
                            <div
                                key={l.label}
                                // The label keeps its words' width; the amount wraps beside it at 320.
                                className={cn(
                                    "grid grid-cols-[fit-content(55%)_minmax(0,1fr)] gap-4 px-3.5 py-2",
                                    i > 0 && "border-t border-border/70",
                                )}
                            >
                                <dt className="text-pretty text-foreground/80">
                                    {l.label}
                                </dt>
                                <dd className="m-0 text-right tabular-nums">
                                    {l.value}
                                </dd>
                            </div>
                        ))}
                    </dl>
                    {summary.notes.map((n) => (
                        <p
                            key={n}
                            role="note"
                            className="m-0 text-pretty text-[12.5px] text-foreground/80"
                        >
                            {n}
                        </p>
                    ))}
                    {summary.chooses ? (
                        <RadioCards
                            label="How to pay each month"
                            options={[
                                {
                                    value: "UPI",
                                    label: "UPI autopay",
                                    note: "Approve it in your UPI app.",
                                },
                                {
                                    value: "CARD",
                                    label: "Card autopay",
                                    note: "Approve it with your bank.",
                                },
                            ]}
                            value={autopay}
                            onChange={setAutopay}
                        />
                    ) : null}
                </div>
            ) : null}
        </ConfirmDialog>
    );
}
