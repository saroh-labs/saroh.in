"use client";

import { Button } from "@saroh/ui/button";
import { RadioCards } from "@saroh/ui/choice-group";
import { FormSheet } from "@saroh/ui/form-sheet";
import { Notice } from "@saroh/ui/notice";
import { showError, showInfo } from "@saroh/ui/toast";
import { useEffect, useState } from "react";

import { useCheckoutConfirm } from "@/components/settings/plan-billing/use-checkout-confirm";
import { afterSettingsSave } from "@/lib/query/invalidate";
import type { WindowReturn } from "@/lib/saroh-billing/razorpay-window";
import {
    NOT_FINISHED,
    openRazorpayWindow,
} from "@/lib/saroh-billing/razorpay-window";
import { payBillAction } from "@/lib/saroh-billing/token-actions";
import type { PaySheetView } from "@/lib/saroh-billing/token-view";
import { PAY_NOW_HREF } from "@/lib/saroh-billing/token-view";

import type { AutopayMethod } from "./autopay-row";
import { METHOD_CHOICES } from "./autopay-row";
import { BillRows } from "./next-bill";

type Way = "once" | "autopay";

/** A bill's payment declined: never "choose the plan again". */
const BILL_FAILED = {
    lead: "The payment didn't go through, so this bill is still open.",
    detail: "Pay now to try once more, or use another way to pay.",
};

/** Paid in Razorpay's window but not confirmed yet: said, never a reason to pay again. */
export const BILL_WAITING =
    "We're checking your payment with Razorpay. You don't need to pay again.";

/** A card set up with no phone on who Saroh bills: said before the button. */
export const CARD_NEEDS_PHONE_HERE =
    "Card autopay needs a phone number on Who Saroh bills. Add one there, or choose UPI.";

/**
 * Pay now on a bill to pay (billing map U11, board 6 frame 2): the bill's
 * lines and "Pay ‹total›"; on an India monthly bill under the top step,
 * also "Pay and set up autopay" in one step (owner, 29 Nov): UPI or Card
 * (UPI first), R27 with the step, one button. The payment is the bill
 * (no ₹1 check). A refusal (409) says its reason, and plain Pay stays.
 * Opens from the bill's button, a note's Pay now or the banner (`#pay-due`).
 */
export function PaySheet({
    sheet,
    hasPhone,
}: {
    sheet: PaySheetView;
    /** Who Saroh bills has a phone: a card's autopay needs one. */
    hasPhone: boolean;
}) {
    const [open, setOpen] = useState(false);
    const [pending, setPending] = useState(false);
    const [way, setWay] = useState<Way>("once");
    const [method, setMethod] = useState<AutopayMethod>("UPI");
    const [refused, setRefused] = useState<string | null>(null);
    const { confirm } = useCheckoutConfirm("Saroh bill", BILL_FAILED);
    const setUp = refused ? null : sheet.setUp;
    const step = way === "autopay" ? setUp : null;
    const withAutopay = step !== null;
    const needsPhone = withAutopay && method === "CARD" && !hasPhone;

    useEffect(() => {
        const show = () => {
            if (window.location.hash === PAY_NOW_HREF) setOpen(true);
        };
        show();
        window.addEventListener("hashchange", show);
        return () => window.removeEventListener("hashchange", show);
    }, []);

    function close() {
        setOpen(false);
        if (window.location.hash === PAY_NOW_HREF) {
            window.history.replaceState(
                null,
                "",
                window.location.pathname + window.location.search,
            );
        }
    }

    async function pay() {
        if (needsPhone) return;
        setPending(true);
        try {
            const res = await payBillAction(
                sheet.billId,
                withAutopay ? { setUpAutopay: true, method } : {},
            );
            if (!res.ok) {
                if (withAutopay) {
                    // Pay alone is still there: the reason, then plain Pay.
                    setRefused(res.error);
                    setWay("once");
                } else showError(res.error);
                return;
            }
            // Out of the way: a sheet over Razorpay's window traps its focus.
            setOpen(false);
            let returned: WindowReturn | undefined;
            const outcome = await openRazorpayWindow(
                res.data,
                sheet.title,
                (r) => (returned = r),
            );
            if (outcome === "paid") {
                // The confirm says completed or failed itself, in the API's words.
                const state = await confirm(8, undefined, returned);
                if (state === "waiting") showInfo(BILL_WAITING);
                close();
                afterSettingsSave();
            } else if (outcome === "closed") {
                showError(NOT_FINISHED);
                setOpen(true);
            } else {
                showError(
                    "Razorpay's payment window couldn't open, so nothing was charged.",
                );
                setOpen(true);
            }
        } finally {
            setPending(false);
        }
    }

    return (
        <>
            <Button
                type="button"
                className="max-sm:min-h-11 max-sm:w-full"
                onClick={() => setOpen(true)}
            >
                Pay now
            </Button>
            <FormSheet
                open={open}
                title={sheet.title}
                // Board 6 draws no line under the title: said to a screen reader only.
                description={
                    <span data-ph-unmask="" className="sr-only">
                        Paid now in Razorpay&apos;s window. Anyone with the
                        emailed link can pay this one bill too.
                    </span>
                }
                pending={pending}
                bottomOnPhone
                onClose={close}
                onSubmit={(e) => {
                    e.preventDefault();
                    void pay();
                }}
                saveLabel={step ? step.pay : sheet.pay}
                savingLabel="Opening the payment…"
                saveOff={needsPhone}
            >
                <div className="overflow-hidden rounded-lg border border-border">
                    <BillRows rows={sheet.rows} />
                </div>
                {setUp ? (
                    <RadioCards
                        label="How to pay"
                        options={[
                            { value: "once", label: sheet.pay },
                            {
                                value: "autopay",
                                label: "Pay and set up autopay",
                                note: "This bill is the first autopay payment.",
                            },
                        ]}
                        value={way}
                        onChange={setWay}
                    />
                ) : null}
                {step ? (
                    <>
                        <RadioCards
                            label="Autopay with"
                            options={METHOD_CHOICES}
                            value={method}
                            onChange={setMethod}
                        />
                        <p className="m-0 text-pretty text-[13px] text-foreground/80">
                            {step.approve}
                        </p>
                    </>
                ) : null}
                {needsPhone ? (
                    <Notice tone="warning" role="note">
                        <p className="text-pretty">{CARD_NEEDS_PHONE_HERE}</p>
                    </Notice>
                ) : null}
                {refused ? (
                    <Notice tone="neutral" role="status">
                        <p className="text-pretty">{refused}</p>
                    </Notice>
                ) : null}
            </FormSheet>
        </>
    );
}
