"use client";

import { Button } from "@saroh/ui/button";
import { showError } from "@saroh/ui/toast";
import { CircleAlert, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";

import { ViewerDate } from "@/components/shared/dates/viewer-date";
import type { PendingCheckout } from "@/lib/saroh-billing/plan-view";
import type { WindowReturn } from "@/lib/saroh-billing/razorpay-window";
import { openRazorpayWindow } from "@/lib/saroh-billing/razorpay-window";

import { runAction } from "@/lib/api/run-action";
import { Notice } from "@saroh/ui/notice";
import { useCheckoutConfirm } from "./use-checkout-confirm";

/**
 * A plan change waiting for its payment: "Your plan"'s one message while
 * it waits, before any other (DEC-093, UX-003; `planMessage`).
 * Arriving here — back from Razorpay by hand, or after the window closed —
 * checks once with Razorpay through the API, so a payment the webhook
 * hasn't brought yet still moves the plan. It never offers to start again
 * (a second mandate): "Continue payment" reopens the same one.
 */
/** A pack's payment declined: nothing to choose again (as the Add-ons card says it). */
const PACKS_FAILED = {
    lead: "The payment for your packs didn't go through, so nothing changed.",
    detail: "Add them again to try once more.",
};

export function CheckoutPending({ pending }: { pending: PendingCheckout }) {
    // Packs for the plan it's on are never "a move to" it.
    const what = pending.addons ? "your packs" : pending.planName;
    const { phase, confirm } = useCheckoutConfirm(
        what,
        pending.addons ? PACKS_FAILED : undefined,
    );
    const [opening, setOpening] = useState(false);

    useEffect(() => {
        void confirm(1);
        // Once per arrival; the buttons ask again.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    async function resume() {
        const handoff = pending.handoff;
        if (!handoff) return;
        let returned: WindowReturn | undefined;
        const outcome = await runAction(
            () =>
                openRazorpayWindow(
                    handoff,
                    pending.addons ? "Packs" : pending.planName,
                    (r) => {
                        returned = r;
                    },
                ),
            { setBusy: setOpening },
        );
        if (!outcome) return;
        if (outcome === "paid") await confirm(8, undefined, returned);
        else if (outcome === "unavailable") {
            showError(
                "Razorpay's payment window couldn't open.",
                "Nothing was charged. Check your connection and try again.",
            );
        }
    }

    const checking = phase === "checking" || phase === "idle";
    return (
        <Notice tone="warning" aria-live="polite" align="center">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <p className="flex min-w-0 flex-[1_1_260px] items-start gap-2 text-pretty font-medium">
                    {checking ? (
                        <LoaderCircle
                            aria-hidden
                            className="mt-px size-4 shrink-0 animate-spin motion-reduce:animate-none"
                        />
                    ) : (
                        <CircleAlert
                            aria-hidden
                            className="mt-px size-4 shrink-0"
                        />
                    )}
                    {checking ? (
                        <span>
                            Checking your payment for {what} with Razorpay…
                        </span>
                    ) : (
                        <span>
                            {pending.addons
                                ? "Your packs are waiting for their payment."
                                : `Your move to ${pending.planName} is waiting for its payment.`}{" "}
                            If you&apos;ve just paid, it can take a minute to
                            reach us, and you don&apos;t need to pay again. It
                            lapses on <ViewerDate iso={pending.expiresAt} />.
                        </span>
                    )}
                </p>
                {checking ? null : (
                    <div className="flex flex-wrap gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => void confirm(3)}
                        >
                            Check again
                        </Button>
                        {pending.handoff ? (
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => void resume()}
                                busy={opening}
                                busyLabel="Opening…"
                            >
                                Continue payment
                            </Button>
                        ) : null}
                    </div>
                )}
            </div>
        </Notice>
    );
}
