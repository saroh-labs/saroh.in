"use client";

import { Button } from "@saroh/ui/button";
import { showError, showSuccess } from "@saroh/ui/toast";
import { CalendarX2 } from "lucide-react";
import { useRef, useState } from "react";

import { ViewerDate } from "@/components/shared/dates/viewer-date";
import { runAction } from "@/lib/api/run-action";
import {
    formatDate,
    formatDay,
    localDateKey,
    viewerTimeZone,
} from "@/lib/format/datetime";
import { afterSettingsSave } from "@/lib/query/invalidate";
import {
    changePlanAction,
    quoteChangeAction,
} from "@/lib/saroh-billing/billing-actions";
import { tokenDoneWords } from "@/lib/saroh-billing/plan-checkout";
import type { CancelOffer } from "@/lib/saroh-billing/plan-view";
import type { CancelWords } from "@/lib/saroh-billing/quote-words";
import { cancelWords } from "@/lib/saroh-billing/quote-words";
import {
    isTokenQuote,
    tokenQuoteSummary,
} from "@/lib/saroh-billing/quote-words-tokens";
import { BILL_ZONE } from "@/lib/saroh-billing/token-view";
import { asOrg, useSettingsSave } from "@/lib/settings/use-settings";
import { ConfirmDialog } from "@saroh/ui/confirm-dialog";

/** Said when the API answered with something that isn't a move to Free. */
const NOT_CANCELLED = "Your plan couldn't be cancelled. Nothing changed.";

/**
 * "Cancel plan" under Your plan (owner, 17 Oct 2026), for whoever holds
 * `billing:manage`. Pressed, it asks the API for Free's quote first, so
 * the confirm's date is the API's (the end of what is paid), never the
 * browser's. The confirm is the app's one (`ConfirmDialog`): what stops,
 * until when the plan is kept, then Free; "Keep ‹plan›" or "Cancel plan".
 * Cancelling is `POST /billing/change-plan` to Free, the same change the
 * plan picker makes (`CheckoutService.toFree`): autopay stops and the plan
 * runs to the end of what is paid. Afterwards the page is read again and
 * Your plan says it ends. Nothing takes it back yet (no undo in the API).
 */
export function CancelPlan({ offer }: { offer: CancelOffer }) {
    const { orgId } = useSettingsSave();
    const trigger = useRef<HTMLButtonElement>(null);
    const [quoting, setQuoting] = useState(false);
    const [words, setWords] = useState<CancelWords | null>(null);
    // Board 12: what pauses is a list under the words, as Change plan draws it.
    const [pauses, setPauses] = useState<{
        on: string;
        items: string[];
    } | null>(null);

    async function ask() {
        const res = await runAction(
            () => quoteChangeAction({ plan: offer.freePlanId, cycle: "month" }),
            { setBusy: setQuoting },
        );
        if (!res) return;
        if (!res.ok) {
            showError(res.error);
            return;
        }
        if (res.data.kind !== "TO_FREE") {
            showError(NOT_CANCELLED);
            return;
        }
        if (isTokenQuote(res.data)) {
            // Saroh's own bills (U11, board 12): its words and what pauses.
            const said = tokenQuoteSummary(res.data, {
                currentPlan: offer.planName,
                today: localDateKey(new Date(), BILL_ZONE),
            });
            setWords({
                title: "Choose Free",
                lead: [said.lead, ...said.notes].filter(Boolean).join(" "),
                iso: null,
                tail: "",
                confirm: "Choose Free",
                keep: `Keep ${offer.planName}`,
            });
            setPauses(said.pauses ?? null);
            return;
        }
        setPauses(null);
        setWords(
            cancelWords(res.data, {
                planName: offer.planName,
                yearly: offer.yearly,
            }),
        );
    }

    async function cancel() {
        const res = await runAction(
            () =>
                changePlanAction(
                    { plan: offer.freePlanId, cycle: "month" },
                    ...asOrg(orgId),
                ),
            { quiet: true },
        );
        if (!res) return { ok: false, error: undefined };
        if (!res.ok) return { ok: false, error: res.error };
        if (res.data.kind === "TOKENS") {
            afterSettingsSave();
            showSuccess(
                `Free chosen. ${tokenDoneWords(res.data.result, offer.freePlanName, formatDay)}`,
            );
            return { ok: true };
        }
        if (res.data.kind !== "TO_FREE") {
            return { ok: false, error: NOT_CANCELLED };
        }
        afterSettingsSave();
        const at = res.data.effectiveAt;
        showSuccess(
            new Date(at) > new Date()
                ? `Plan cancelled. You keep ${offer.planName} until ${formatDate(at, viewerTimeZone())}.`
                : `Plan cancelled. You're on ${offer.freePlanName} from today.`,
        );
        return { ok: true };
    }

    return (
        <>
            <p>
                <Button
                    ref={trigger}
                    type="button"
                    variant="outline"
                    size="sm"
                    busy={quoting}
                    busyLabel="Checking…"
                    onClick={() => void ask()}
                >
                    Cancel plan
                </Button>
            </p>
            <ConfirmDialog
                open={words !== null}
                onOpenChange={(open) => {
                    if (!open) setWords(null);
                }}
                title={words?.title ?? ""}
                description={
                    words ? (
                        <>
                            {words.lead}
                            {words.iso ? <ViewerDate iso={words.iso} /> : null}
                            {words.tail}
                        </>
                    ) : null
                }
                confirmLabel={words?.confirm ?? "Cancel plan"}
                busyLabel="Cancelling…"
                keepLabel={words?.keep ?? `Keep ${offer.planName}`}
                icon={CalendarX2}
                returnFocusTo={trigger}
                onConfirm={cancel}
            >
                {words && pauses ? (
                    // The same box as `token-quote-body.tsx`'s.
                    <div className="rounded-lg bg-muted px-3.5 py-3 text-[13px]">
                        <p className="m-0 font-semibold">
                            These pause on {pauses.on}:
                        </p>
                        <ul className="m-0 mt-1 list-disc pl-5">
                            {pauses.items.map((item) => (
                                <li key={item}>{item}</li>
                            ))}
                        </ul>
                    </div>
                ) : null}
            </ConfirmDialog>
        </>
    );
}
