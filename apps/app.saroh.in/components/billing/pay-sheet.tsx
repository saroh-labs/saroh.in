"use client";

import { Button } from "@saroh/ui/button";
import { RadioCards } from "@saroh/ui/choice-group";
import { Field } from "@saroh/ui/field";
import { FormSheet } from "@saroh/ui/form-sheet";
import { Notice } from "@saroh/ui/notice";
import { showError, showInfo } from "@saroh/ui/toast";
import { Check } from "lucide-react";
import { useEffect, useState } from "react";

import { useCheckoutConfirm } from "@/components/settings/plan-billing/use-checkout-confirm";
import { BusinessPhoneInput } from "@/components/shared/fields/business-phone-input";
import { phoneProblem } from "@/lib/organizations/business-phone";
import { afterSettingsSave } from "@/lib/query/invalidate";
import { updateBillingProfileAction } from "@/lib/saroh-billing/billing-actions";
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

/** After Pay and set up autopay (board 6 frame 4): never "on" until the bank says so. */
export const PAID_SETTING_UP =
    "Paid. Autopay is being set up. It's on once your bank or UPI app confirms it.";

/** Under the inline phone field (board 6 frame 3). */
export const PHONE_HINT =
    "Your bank needs a phone number to set up card autopay.";

/** A card with no phone, billed to a profile that isn't this person's to change. */
export const CARD_NEEDS_PHONE_HERE =
    "Card autopay needs a phone number on Who Saroh bills. Add one there, or choose UPI.";

/**
 * Pay now on a bill to pay (billing map U11, board 6 frame 2): the bill's
 * lines and "Pay ‹total›"; on an India monthly bill under the top step,
 * also "Pay and set up autopay" in one step (owner, 29 Nov): UPI or Card
 * (UPI first), R27 with the step, one button. The payment is the bill
 * (no ₹1 check). A card with no phone asks for it inline (frame 3) and
 * saves it on who Saroh bills. Autopay refused (409) says its reason, and
 * plain Pay stays; Pay refused takes the button's place, with Close
 * (board 3). Opens from the bill's button, a note's Pay now or the banner
 * (`#pay-due`).
 */
export function PaySheet({
    sheet,
    hasPhone,
    phoneProfileId = null,
    onPaidSettingUp,
}: {
    sheet: PaySheetView;
    /** Who Saroh bills has a phone: a card's autopay needs one. */
    hasPhone: boolean;
    /** The owner's own profile, where a phone typed here is saved; null: not theirs. */
    phoneProfileId?: string | null;
    /** Paid with autopay being set up: the page says so (`PaidSheet`), as this bill leaves it. */
    onPaidSettingUp?: (title: string) => void;
}) {
    const [open, setOpen] = useState(false);
    const [pending, setPending] = useState(false);
    const [way, setWay] = useState<Way>("once");
    const [method, setMethod] = useState<AutopayMethod>("UPI");
    const [refused, setRefused] = useState<string | null>(null);
    const [blocked, setBlocked] = useState<string | null>(null);
    const [phone, setPhone] = useState("");
    const [phoneError, setPhoneError] = useState<string | null>(null);
    const [phoneSaved, setPhoneSaved] = useState(false);
    const { confirm } = useCheckoutConfirm("Saroh bill", BILL_FAILED);
    const setUp = refused ? null : sheet.setUp;
    const step = way === "autopay" ? setUp : null;
    const withAutopay = step !== null;
    const needsPhone =
        withAutopay && method === "CARD" && !hasPhone && !phoneSaved;
    const asksPhone = needsPhone && phoneProfileId !== null;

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
        setBlocked(null);
        if (window.location.hash === PAY_NOW_HREF) {
            window.history.replaceState(
                null,
                "",
                window.location.pathname + window.location.search,
            );
        }
    }

    async function pay() {
        if (needsPhone && !asksPhone) return;
        if (asksPhone) {
            const problem = phone
                ? phoneProblem(phone)
                : "Add a phone number, or choose UPI.";
            if (problem) {
                setPhoneError(problem);
                return;
            }
        }
        setPending(true);
        try {
            if (asksPhone) {
                const saved = await updateBillingProfileAction(phoneProfileId, {
                    phone,
                });
                if (!saved.ok) {
                    setPhoneError(saved.error);
                    return;
                }
                setPhoneSaved(true);
                afterSettingsSave();
            }
            const res = await payBillAction(
                sheet.billId,
                withAutopay ? { setUpAutopay: true, method } : {},
            );
            if (!res.ok) {
                if (res.reason === "renewal-in-flight") {
                    // Board 3: ours, with the bill's own day; never the API's text.
                    setBlocked(sheet.collecting || res.error);
                } else if (res.reason && !withAutopay) {
                    setBlocked(res.error);
                } else if (withAutopay) {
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
                "Saroh bill",
                (r) => (returned = r),
            );
            if (outcome === "paid") {
                // The confirm says completed or failed itself, in the API's words.
                const settingUp = withAutopay && onPaidSettingUp;
                const state = await confirm(
                    8,
                    undefined,
                    returned,
                    Boolean(settingUp),
                );
                if (state === "waiting") showInfo(BILL_WAITING);
                close();
                if (state === "completed" && settingUp) settingUp(sheet.title);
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
                saveOff={needsPhone && !asksPhone}
                // Board 3: the bill stays; the words take the button's place.
                doneOnly={blocked !== null}
                doneLabel="Close"
                doneQuiet
                footNote={
                    blocked ? (
                        <Notice tone="info" role="note">
                            <p className="text-pretty">{blocked}</p>
                        </Notice>
                    ) : undefined
                }
            >
                <div className="overflow-hidden rounded-lg border border-border">
                    <BillRows rows={sheet.rows} />
                </div>
                {setUp && !blocked ? (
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
                {step && !blocked ? (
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
                {asksPhone && !blocked ? (
                    <Field
                        label="Phone number"
                        hint={PHONE_HINT}
                        holdsData={false}
                        error={phoneError}
                    >
                        <BusinessPhoneInput
                            id="pay-phone"
                            value={phone}
                            onValueChange={(v) => {
                                setPhone(v);
                                setPhoneError(null);
                            }}
                            autoComplete="tel-national"
                        />
                    </Field>
                ) : null}
                {needsPhone && !asksPhone && !blocked ? (
                    <Notice tone="warning" role="note">
                        <p className="text-pretty">{CARD_NEEDS_PHONE_HERE}</p>
                    </Notice>
                ) : null}
                {refused && !blocked ? (
                    <Notice tone="neutral" role="status">
                        <p className="text-pretty">{refused}</p>
                    </Notice>
                ) : null}
            </FormSheet>
        </>
    );
}

/**
 * After Pay and set up autopay (board 6 frame 4): the bill's title, "Paid.
 * Autopay is being set up…" and Done. The page draws it, as the paid bill's
 * own sheet leaves with the bill.
 */
export function PaidSheet({
    title,
    onClose,
}: {
    title: string;
    onClose: () => void;
}) {
    return (
        <FormSheet
            open
            title={title}
            description={<span className="sr-only">{PAID_SETTING_UP}</span>}
            bottomOnPhone
            onClose={onClose}
            doneOnly
        >
            <div className="grid justify-items-start gap-3 py-3">
                <span className="inline-flex size-10 items-center justify-center rounded-full bg-success-subtle text-success-subtle-foreground">
                    <Check aria-hidden className="size-5" />
                </span>
                <p
                    role="status"
                    className="m-0 text-pretty text-[15px] font-medium leading-[1.55]"
                >
                    {PAID_SETTING_UP}
                </p>
            </div>
        </FormSheet>
    );
}
