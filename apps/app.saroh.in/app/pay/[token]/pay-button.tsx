"use client";

import { Button } from "@saroh/ui/button";
import { Notice } from "@saroh/ui/notice";
import { CircleCheck } from "lucide-react";
import { useState } from "react";

import type { PayState } from "@/lib/saroh-billing/public-pay";
import { PAY_WORDS } from "@/lib/saroh-billing/public-pay";
import {
    payLinkConfirmAction,
    payLinkOrderAction,
} from "@/lib/saroh-billing/public-pay-actions";
import type { WindowReturn } from "@/lib/saroh-billing/razorpay-window";
import {
    NOT_FINISHED,
    openRazorpayWindow,
} from "@/lib/saroh-billing/razorpay-window";

/**
 * Pay on a bill's link (board 6 frame 3): one button, busy while the order
 * is made and the window is up; then the bill paid, or why not. A second
 * tab that finds it paid or being collected says so.
 */
export function PayButton({ token, label }: { token: string; label: string }) {
    const [state, setState] = useState<PayState | "closed">("open");
    const [busy, setBusy] = useState(false);

    async function pay() {
        setBusy(true);
        try {
            const order = await payLinkOrderAction(token);
            if ("state" in order) {
                setState(order.state);
                return;
            }
            let returned: WindowReturn | undefined;
            const outcome = await openRazorpayWindow(
                order.handoff,
                "Saroh bill",
                (r) => (returned = r),
            );
            if (outcome === "paid") {
                setState((await payLinkConfirmAction(token, returned)).state);
            } else {
                setState(outcome === "closed" ? "closed" : "failed");
            }
        } finally {
            setBusy(false);
        }
    }

    if (state === "paid") return <Said text={PAY_WORDS.paid} done />;
    if (state === "expired") return <Said text={PAY_WORDS.expired} />;
    if (state === "collecting") return <Said text={PAY_WORDS.collecting} />;
    if (state === "waiting") return <Said text={PAY_WORDS.waiting} />;
    return (
        <div className="mt-2.5 grid gap-2.5">
            {state === "failed" ? (
                <Notice tone="warning" role="alert">
                    <p className="text-pretty">{PAY_WORDS.failed}</p>
                </Notice>
            ) : null}
            {state === "closed" ? (
                <Notice tone="neutral" role="status">
                    <p className="text-pretty">{NOT_FINISHED}</p>
                </Notice>
            ) : null}
            <Button
                type="button"
                size="lg"
                className="min-h-11 w-full"
                busy={busy}
                busyLabel={label}
                onClick={() => void pay()}
            >
                {label}
            </Button>
        </div>
    );
}

export function Said({ text, done = false }: { text: string; done?: boolean }) {
    return (
        <Notice tone="neutral" role="status" className="mt-2.5">
            <p className="flex items-center gap-2 text-pretty">
                {done ? (
                    <CircleCheck
                        aria-hidden
                        className="size-4 shrink-0 text-success"
                    />
                ) : null}
                {text}
            </p>
        </Notice>
    );
}
