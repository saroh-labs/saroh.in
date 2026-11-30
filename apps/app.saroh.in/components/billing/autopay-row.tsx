"use client";

import { Badge } from "@saroh/ui/badge";
import { Button } from "@saroh/ui/button";
import { RadioCards } from "@saroh/ui/choice-group";
import { ConfirmDialog } from "@saroh/ui/confirm-dialog";
import { showError, showInfo } from "@saroh/ui/toast";
import { CreditCard, LoaderCircle, Mail, Smartphone } from "lucide-react";
import { useEffect, useState } from "react";

import { card, cardHead } from "@/components/settings/plan-billing/styles";
import { useCheckoutConfirm } from "@/components/settings/plan-billing/use-checkout-confirm";
import { afterSettingsSave } from "@/lib/query/invalidate";
import type { WindowReturn } from "@/lib/saroh-billing/razorpay-window";
import {
    NOT_FINISHED,
    openRazorpayWindow,
} from "@/lib/saroh-billing/razorpay-window";
import {
    setUpAutopayAction,
    turnOffAutopayAction,
} from "@/lib/saroh-billing/token-actions";
import type { AutopayRowView } from "@/lib/saroh-billing/token-view";
import { SET_UP_HREF } from "@/lib/saroh-billing/token-view";

export type AutopayMethod = "UPI" | "CARD";

/** The check paid in Razorpay's window but not confirmed yet. */
const SETUP_WAITING =
    "We're checking with Razorpay. Autopay shows here once your bank or UPI app confirms it.";

/** A setup's check declined: nothing to choose again. */
const SETUP_FAILED = {
    lead: "Autopay wasn't set up, so nothing changed.",
    detail: "Set up autopay to try once more.",
};

/** UPI first (owner, 29 Nov). */
export const METHOD_CHOICES = [
    { value: "UPI", label: "UPI", note: "Approve it in your UPI app." },
    { value: "CARD", label: "Card", note: "Approve it with your bank." },
] as const;

/**
 * Settings › Plan's Autopay row (billing map U11, board 1, 4, 11, 12): how
 * the next bills are paid, the masked method and the limit approved, with
 * Turn off or Set up autopay for whoever may change billing. "Being set
 * up" never says "Autopay on" before the bank confirms. Set up opens from
 * the row, a note's action or the banner (`#set-up-autopay`).
 */
export function AutopayRow({
    row,
    canChange,
}: {
    row: AutopayRowView;
    canChange: boolean;
}) {
    const [turningOff, setTurningOff] = useState(false);
    const [settingUp, setSettingUp] = useState(false);
    const [method, setMethod] = useState<AutopayMethod>("UPI");
    const { confirm } = useCheckoutConfirm("Autopay", SETUP_FAILED);
    const may = canChange && row.action !== null;

    useEffect(() => {
        if (!may || row.action !== "setUp") return;
        const open = () => {
            if (window.location.hash === SET_UP_HREF) setSettingUp(true);
        };
        open();
        window.addEventListener("hashchange", open);
        return () => window.removeEventListener("hashchange", open);
    }, [may, row.action]);

    async function setUp() {
        const res = await setUpAutopayAction(method);
        if (!res.ok) return res;
        // The dialog closes first: a dialog over Razorpay's window traps its focus.
        window.setTimeout(() => {
            let returned: WindowReturn | undefined;
            void openRazorpayWindow(res.data.handoff, "Saroh autopay", (r) => {
                returned = r;
            }).then(async (outcome) => {
                if (outcome === "paid") {
                    // The confirm says the outcome once; still waiting is said here.
                    const state = await confirm(4, undefined, returned);
                    if (state === "waiting") showInfo(SETUP_WAITING);
                    afterSettingsSave();
                } else if (outcome === "closed") {
                    showError(NOT_FINISHED);
                } else {
                    showError(
                        "Razorpay's payment window couldn't open, so nothing was charged.",
                    );
                }
            });
        }, 0);
        return { ok: true };
    }

    const Icon =
        row.kind === "off" || row.kind === "aboveLimit"
            ? Mail
            : row.method === "CARD"
              ? CreditCard
              : Smartphone;

    return (
        <section aria-label="Autopay" id="autopay" className={card}>
            <h3 data-ph-unmask="" className={cardHead}>
                Autopay
            </h3>
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 px-[18px] py-3.5 max-sm:px-3.5">
                {/* The mark stays beside the words at 320 (board 1); only the badge and button wrap. */}
                <div className="flex min-w-0 flex-[1_1_220px] items-start gap-3.5">
                    <span
                        aria-hidden
                        className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-foreground/80"
                    >
                        <Icon className="size-[18px]" />
                    </span>
                    <div className="grid min-w-0 flex-1 gap-0.5 text-[13px]">
                        <p className="m-0 text-pretty font-semibold text-foreground">
                            {row.lead}
                            {row.hint ? (
                                <span className="font-mono text-[12.5px]">
                                    {row.hint}
                                </span>
                            ) : null}
                            {row.tail}
                        </p>
                        {row.sub ? (
                            <p className="m-0 text-pretty text-foreground/80">
                                {row.sub}
                            </p>
                        ) : null}
                        {row.replacing ? (
                            <p className="m-0 text-pretty text-foreground/80">
                                {row.replacing}
                            </p>
                        ) : null}
                    </div>
                </div>
                {row.kind === "on" ? (
                    <Badge variant="success" size="sm">
                        On
                    </Badge>
                ) : row.kind === "settingUp" ? (
                    <Badge variant="info" size="sm" className="gap-1">
                        <LoaderCircle
                            aria-hidden
                            className="size-3 animate-spin motion-reduce:animate-none"
                        />
                        Being set up
                    </Badge>
                ) : null}
                {may && row.action === "turnOff" ? (
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="max-sm:min-h-11 max-sm:flex-1"
                        onClick={() => setTurningOff(true)}
                    >
                        Turn off
                    </Button>
                ) : null}
                {may && row.action === "setUp" ? (
                    <Button
                        type="button"
                        size="sm"
                        className="max-sm:min-h-11 max-sm:flex-1"
                        onClick={() => setSettingUp(true)}
                    >
                        Set up autopay
                    </Button>
                ) : null}
            </div>
            <ConfirmDialog
                open={turningOff}
                onOpenChange={setTurningOff}
                title="Turn off autopay?"
                description={row.turnOff ?? ""}
                confirmLabel="Turn off autopay"
                busyLabel="Turning off…"
                keepLabel="Keep autopay"
                tone="neutral"
                onConfirm={async () => {
                    const res = await turnOffAutopayAction();
                    if (res.ok) afterSettingsSave();
                    return res;
                }}
            />
            <ConfirmDialog
                open={settingUp}
                onOpenChange={(open) => {
                    setSettingUp(open);
                    if (!open && window.location.hash === SET_UP_HREF) {
                        window.history.replaceState(
                            null,
                            "",
                            window.location.pathname + window.location.search,
                        );
                    }
                }}
                title="Set up autopay"
                description="Approve autopay once, and each bill is paid on its date. Razorpay takes a small amount to check it and refunds it."
                confirmLabel="Continue to approve"
                busyLabel="Opening…"
                keepLabel="Not now"
                tone="neutral"
                onConfirm={setUp}
            >
                <RadioCards
                    label="Autopay with"
                    options={METHOD_CHOICES}
                    value={method}
                    onChange={setMethod}
                />
            </ConfirmDialog>
        </section>
    );
}
