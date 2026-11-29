"use client";

import type { Plan } from "@saroh/pricing-catalog";
import { Button } from "@saroh/ui/button";
import { Checkbox } from "@saroh/ui/checkbox";
import { cn } from "@saroh/ui/lib/utils";
import {
    Sheet,
    SheetContent,
    SheetDescription,
    SheetHeader,
    SheetTitle,
} from "@saroh/ui/sheet";
import { useId, useMemo } from "react";

import { planMoney } from "@/lib/plan-money";

import { useDraft } from "../draft-store";
import { priceWas } from "../grid/grid-model";
import { Segmented } from "../offers/parts";
import { usePlans } from "../plans-context";
import { errorsByPath, toggleFeatured } from "../plans/catalog-edits";
import { PlanFields, SMALL_BUTTON } from "../plans/plan-fields";
import { CardPreview } from "./card-preview";
import { SheetFoot } from "./sheet-foot";
import { keepersLine, onPlanLine, stepChoices } from "./sheet-model";

/**
 * A plan's own sheet, from its pencil in the pricing table (admin redesign
 * U12, R22): its name, price (a new one reaches businesses already on it
 * at their renewal), the line under the name, the button and the
 * highlight, beside its card as the pricing page will draw it, which
 * follows every keystroke. Retire sits in its own block and says who keeps
 * the plan; a plan that was never published can be removed instead.
 *
 * It edits the shared draft like the table's cells, so it has no Save of
 * its own: every change autosaves, and a 409 or a failed save is the draft
 * bar's to say. Without `pricing:edit` it reads the same and nothing
 * changes.
 */
export function PlanSheet({
    planId,
    onClose,
    onRemove,
}: {
    planId: string;
    onClose: () => void;
    /** Shown only for a plan that was never published. */
    onRemove?: () => void;
}) {
    const { catalog, live, edit, check, canEdit } = useDraft();
    const { pricing } = usePlans();
    const boxId = useId();
    const errors = useMemo(() => errorsByPath(check.errors), [check.errors]);
    const index = catalog?.plans.findIndex((p) => p.id === planId) ?? -1;
    const plan = index >= 0 ? catalog?.plans[index] : undefined;
    if (!catalog || !plan) return null;

    const name = plan.name || "Unnamed plan";
    const count = pricing.plans.find((p) => p.planId === plan.id);
    const on = count?.businesses ?? 0;
    const at = (path: string) => errors.get(path);
    const step = stepChoices(catalog, plan.id);
    const stepError = at(`plans.${index}.autopayStepPaise`);
    const change = (fn: (p: Plan) => void) =>
        edit((c) => {
            const p = c.plans.find((x) => x.id === plan.id);
            if (p) fn(p);
        });

    return (
        <Sheet
            open
            onOpenChange={(open) => {
                if (!open) onClose();
            }}
        >
            <SheetContent
                className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-[820px]"
                // Most opens are to read: focus the sheet, not Name, so a
                // stray key can't rename the plan in the shared draft (and
                // a phone opens no keyboard). Name is the next Tab.
                onOpenAutoFocus={(e) => {
                    e.preventDefault();
                    (e.currentTarget as HTMLElement).focus();
                }}
            >
                <SheetHeader className="border-b border-border px-6 pb-3.5 pt-5">
                    <SheetTitle>Edit {name}</SheetTitle>
                    <SheetDescription>
                        {onPlanLine(count, name)}
                        {plan.featured
                            ? " · highlighted on the pricing page"
                            : ""}
                        {plan.retired ? " · retired in this draft" : ""}
                    </SheetDescription>
                </SheetHeader>

                <div className="flex flex-1 flex-wrap items-start gap-6 overflow-y-auto px-6 py-5">
                    <div className="grid min-w-0 flex-[1_1_340px] gap-5">
                        <PlanFields
                            plan={plan}
                            yearly={catalog.yearly}
                            priceWas={priceWas(
                                live?.catalog ?? null,
                                catalog,
                                plan.id,
                            )}
                            disabled={!canEdit}
                            errors={{
                                name: at(`plans.${index}.name`),
                                pricePaise: at(`plans.${index}.pricePaise`),
                                yearlyOfferPaise: at(
                                    `plans.${index}.yearlyOfferPaise`,
                                ),
                                cta: at(`plans.${index}.cta`),
                                tagline: at(`plans.${index}.tagline`),
                                plans: at("plans") ?? at(`plans.${index}.id`),
                            }}
                            onChange={(patch) =>
                                change((p) => {
                                    Object.assign(p, patch);
                                    // Blank is no offer: no key, as before it.
                                    if (p.yearlyOfferPaise === undefined)
                                        delete p.yearlyOfferPaise;
                                })
                            }
                            onFeature={() =>
                                edit((c) => toggleFeatured(c, plan.id))
                            }
                        />

                        <section
                            aria-label="Who can buy it"
                            className="grid gap-3"
                        >
                            <div className="grid gap-1">
                                <div className="flex items-center gap-2.5">
                                    <Checkbox
                                        id={`${boxId}-hidden`}
                                        checked={plan.hidden}
                                        disabled={!canEdit}
                                        aria-describedby={`${boxId}-hidden-help`}
                                        onCheckedChange={(v) =>
                                            change((p) => {
                                                p.hidden = v === true;
                                            })
                                        }
                                    />
                                    <label
                                        htmlFor={`${boxId}-hidden`}
                                        className="cursor-pointer text-[13px]"
                                    >
                                        Hidden
                                    </label>
                                </div>
                                <span
                                    id={`${boxId}-hidden-help`}
                                    className="text-[12px] text-muted-foreground"
                                >
                                    Not shown or sold. Businesses already on it
                                    keep it.
                                </span>
                            </div>
                            <div className="flex items-center gap-2.5">
                                <Checkbox
                                    id={`${boxId}-noyear`}
                                    checked={plan.yearlyOff}
                                    disabled={!canEdit}
                                    onCheckedChange={(v) =>
                                        change((p) => {
                                            p.yearlyOff = v === true;
                                        })
                                    }
                                />
                                <label
                                    htmlFor={`${boxId}-noyear`}
                                    className="cursor-pointer text-[13px]"
                                >
                                    No yearly
                                </label>
                            </div>
                            {step.steps.length > 0 && step.current !== null ? (
                                <div className="grid gap-1">
                                    <span className="text-[13px] font-medium">
                                        Autopay step
                                    </span>
                                    <Segmented
                                        label="Autopay step"
                                        size="sm"
                                        value={String(step.current)}
                                        options={step.steps.map((x) => ({
                                            value: String(x),
                                            label: planMoney(x),
                                        }))}
                                        disabled={!canEdit}
                                        onValue={(v) =>
                                            change((p) => {
                                                p.autopayStepPaise = Number(v);
                                            })
                                        }
                                    />
                                </div>
                            ) : null}
                            {stepError ? (
                                <p
                                    role="alert"
                                    className="text-[12px] text-destructive"
                                >
                                    {stepError}
                                </p>
                            ) : null}
                        </section>

                        <section
                            aria-label={`Retire ${name}`}
                            className="grid gap-2 rounded-[12px] border border-destructive/40 p-3.5"
                        >
                            <h3 className="font-semibold">
                                {plan.retired
                                    ? `${name} is retired in this draft`
                                    : `Retire ${name}`}
                            </h3>
                            <p className="text-[13px] leading-[1.5] text-muted-foreground">
                                {plan.retired
                                    ? "It leaves the pricing page when the draft is published, and new businesses can't choose it."
                                    : "New businesses can't choose it once the draft is published."}{" "}
                                {keepersLine(on)}
                            </p>
                            <div className="flex flex-wrap gap-2">
                                <Button
                                    type="button"
                                    variant="outline"
                                    className={cn(
                                        SMALL_BUTTON,
                                        !plan.retired &&
                                            "text-destructive hover:text-destructive",
                                    )}
                                    disabled={!canEdit}
                                    onClick={() =>
                                        change((p) => {
                                            p.retired = !p.retired;
                                        })
                                    }
                                >
                                    {plan.retired
                                        ? "Offer it again"
                                        : `Retire ${name}`}
                                </Button>
                                {canEdit && onRemove && (
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        className={cn(
                                            SMALL_BUTTON,
                                            "text-destructive hover:text-destructive",
                                        )}
                                        onClick={onRemove}
                                    >
                                        Remove plan
                                    </Button>
                                )}
                            </div>
                            {canEdit && onRemove && (
                                <p className="text-[12px] text-muted-foreground">
                                    It has never been published, so it can be
                                    removed from the draft instead.
                                </p>
                            )}
                        </section>
                    </div>
                    <CardPreview
                        catalog={catalog}
                        planId={plan.id}
                        className="min-w-0 flex-[0_1_300px] md:sticky md:top-0"
                    />
                </div>

                <SheetFoot canEdit={canEdit} />
            </SheetContent>
        </Sheet>
    );
}
