"use client";

import {
    AUTOPAY_CHARGES_MAX,
    AUTOPAY_CHARGES_MIN,
    autopayCharges,
    catalogMoney,
} from "@saroh/pricing-catalog";
import { Button } from "@saroh/ui/button";
import { IconButton } from "@saroh/ui/icon-button";
import { Plus, X } from "lucide-react";
import { useMemo } from "react";

import { planCurrencySign } from "@/lib/plan-money";
import { useDraft } from "../draft-store";
import { errorsByPath } from "../plans/catalog-edits";
import { RupeesField, WholeField } from "./number-field";
import { messagesUnder } from "./offers";
import { ChangedDot, OfferCard } from "./parts";

/** The most steps a ladder holds (the schema's rule). */
const MAX_STEPS = 5;

/**
 * How many monthly charges one autopay approval covers (DEC-161): before it
 * runs out, the business is asked to approve the next one. Part of the
 * draft, so a new count reaches only autopays approved after it is
 * published; those already approved keep theirs. Not a price promise.
 */
export function OfferAutopay() {
    const { catalog, live, edit, canEdit, check } = useDraft();
    const errors = useMemo(() => errorsByPath(check.errors), [check.errors]);
    if (!catalog) return null;
    const charges = autopayCharges(catalog);
    const steps = catalog.autopay.stepsPaise ?? [];
    const changed =
        !!live &&
        (autopayCharges(live.catalog) !== charges ||
            JSON.stringify(live.catalog.autopay.stepsPaise ?? []) !==
                JSON.stringify(steps));
    // Tokens are rupees only: no ladder on a dollar catalogue.
    const rupees = catalogMoney(catalog).currency === "INR";
    const setSteps = (next: number[]) =>
        edit((c) => {
            if (next.length) c.autopay.stepsPaise = next;
            else delete c.autopay.stepsPaise;
        });
    const problems = messagesUnder(errors, "autopay.stepsPaise");

    return (
        <OfferCard label="Autopay">
            <span className="flex items-center gap-2 font-semibold">
                Autopay
                <ChangedDot on={changed} />
            </span>
            <div className="flex flex-wrap items-center gap-2 text-foreground/80">
                One approval covers
                <WholeField
                    aria-label="Monthly charges one autopay covers"
                    value={charges}
                    min={AUTOPAY_CHARGES_MIN}
                    max={AUTOPAY_CHARGES_MAX}
                    disabled={!canEdit}
                    className="w-20"
                    onValue={(n) =>
                        edit((c) => {
                            c.autopay = { ...c.autopay, charges: n };
                        })
                    }
                />
                monthly charges
            </div>
            <span className="text-[12.5px] leading-normal text-muted-foreground">
                Before it runs out, the business is asked to approve the next
                one. A new count applies to autopays approved after this version
                goes live; Razorpay takes up to {AUTOPAY_CHARGES_MAX}.
            </span>
            {rupees ? (
                <section aria-label="Autopay steps" className="grid gap-2">
                    <span className="font-semibold">
                        Autopay steps ({planCurrencySign()})
                    </span>
                    <span className="text-[12.5px] leading-normal text-muted-foreground">
                        The most one autopay charge may take, lowest first. Each
                        plan picks its step in its sheet; a plan that
                        doesn&apos;t takes the lowest.
                    </span>
                    {/* Board BT9: each step a field with its ×, then Add a step, wrapping. */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                        {steps.map((paise, i) => (
                            <span
                                // Steps have no id of their own; their place is it.
                                key={i}
                                className="inline-flex items-center gap-1"
                            >
                                <RupeesField
                                    aria-label={`Autopay step ${i + 1}`}
                                    paise={paise}
                                    disabled={!canEdit}
                                    className="w-24"
                                    onPaise={(v) =>
                                        setSteps(
                                            steps.map((x, j) =>
                                                j === i ? v : x,
                                            ),
                                        )
                                    }
                                />
                                {canEdit ? (
                                    <IconButton
                                        label={`Remove step ${i + 1}`}
                                        icon={<X />}
                                        variant="ghost"
                                        onClick={() =>
                                            setSteps(
                                                steps.filter((_, j) => j !== i),
                                            )
                                        }
                                    />
                                ) : null}
                            </span>
                        ))}
                        {canEdit && steps.length < MAX_STEPS ? (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                // A new step starts at the top one; the operator
                                // raises it (no amount is written into the console).
                                onClick={() =>
                                    setSteps([...steps, steps.at(-1) ?? 0])
                                }
                            >
                                <Plus aria-hidden />
                                Add a step
                            </Button>
                        ) : null}
                    </div>
                </section>
            ) : null}
            {problems.map((m) => (
                <span
                    key={m}
                    role="alert"
                    className="text-[12px] text-destructive"
                >
                    {m}
                </span>
            ))}
        </OfferCard>
    );
}
