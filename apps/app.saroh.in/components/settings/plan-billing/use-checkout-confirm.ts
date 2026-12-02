"use client";

import { formatDate, viewerTimeZone } from "@/lib/format/datetime";
import { showError, showSuccess } from "@saroh/ui/toast";
import { useCallback, useRef, useState } from "react";

import { afterSettingsSave } from "@/lib/query/invalidate";
import { confirmCheckoutAction } from "@/lib/saroh-billing/billing-actions";
import type { ConfirmResult } from "@/lib/saroh-billing/plan-view";
import type { TokenQuote } from "@/lib/saroh-billing/quote-words-tokens";
import { isTokenQuote } from "@/lib/saroh-billing/quote-words-tokens";
import type { WindowReturn } from "@/lib/saroh-billing/razorpay-window";

/** How a confirm is going: asking, still waiting for Razorpay, or settled. */
export type ConfirmPhase = "idle" | "checking" | "waiting" | "settled";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Asking the API whether the waiting checkout is paid (DEC-093, UX-003),
 * a few times a couple of seconds apart, and saying the outcome once: on
 * the plan now, starting on a date, or declined. Still waiting after the
 * last try is said on the page, never as a reason to pay again.
 */
export function useCheckoutConfirm(
    planName: string,
    /** What a declined payment says when the API gives no words (a bill isn't a plan to choose again). */
    failedWords?: { lead: string; detail: string },
    /** The business the checkout was opened for: a confirm never checks another's. */
    orgId?: string,
) {
    const [phase, setPhase] = useState<ConfirmPhase>("idle");
    const busy = useRef(false);
    // The payment the API offers next (U16: a yearly plan's packs), read once.
    const next = useRef<TokenQuote | null>(null);
    const takeNext = useCallback(() => {
        const quote = next.current;
        next.current = null;
        return quote;
    }, []);
    // A quiet confirm's declined payment, in the API's words if it gave any, read once.
    const declined = useRef<string | null>(null);
    const takeDeclined = useCallback(() => {
        const said = declined.current;
        declined.current = null;
        return said;
    }, []);

    const confirm = useCallback(
        async (
            tries = 1,
            gapMs = 2500,
            returned?: WindowReturn,
            /** The caller's own screen says "completed" and "failed": no toast for them. */
            quietDone = false,
        ): Promise<ConfirmResult["state"]> => {
            if (busy.current) return "waiting";
            busy.current = true;
            setPhase("checking");
            try {
                for (let i = 0; i < tries; i += 1) {
                    const res = await confirmCheckoutAction(returned, orgId);
                    const state = res.ok ? res.data.state : "waiting";
                    if (state !== "waiting") {
                        setPhase("settled");
                        afterSettingsSave();
                        const name = res.ok
                            ? (res.data.plan?.name ?? planName)
                            : planName;
                        if (state === "completed") {
                            const then = res.ok ? res.data.next : null;
                            next.current =
                                then?.kind === "ADDONS" &&
                                isTokenQuote(then.quote)
                                    ? then.quote
                                    : null;
                            // Saroh's own bills say it in their words (board 11).
                            if (!quietDone) {
                                showSuccess(
                                    (res.ok ? res.data.message : null) ??
                                        `You're on ${name} now.`,
                                );
                            }
                        } else if (state === "scheduled" && res.ok) {
                            const zone = viewerTimeZone();
                            showSuccess(
                                res.data.startAt
                                    ? `${name} starts on ${formatDate(res.data.startAt, zone)}, as you approved.`
                                    : `${name} is set up, as you approved.`,
                            );
                        } else if (state === "failed") {
                            // The API's own words first (a refund it claimed).
                            const said = res.ok ? res.data.message : null;
                            if (quietDone) declined.current = said ?? null;
                            else if (said) showError(said);
                            else if (failedWords) {
                                showError(failedWords.lead, failedWords.detail);
                            } else {
                                showError(
                                    `The payment for ${name} didn't go through, so nothing changed.`,
                                    "Choose the plan again to try once more.",
                                );
                            }
                        }
                        return state;
                    }
                    if (i < tries - 1) await wait(gapMs);
                }
                setPhase("waiting");
                return "waiting";
            } finally {
                busy.current = false;
            }
        },
        [planName, failedWords, orgId],
    );

    return { phase, confirm, takeNext, takeDeclined };
}
