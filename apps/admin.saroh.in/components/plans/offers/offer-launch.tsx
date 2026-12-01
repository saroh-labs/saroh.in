"use client";

import type { CatalogOffer } from "@saroh/pricing-catalog";
import { planYearlySold, regularYearlyPaise } from "@saroh/pricing-catalog";
import { Button } from "@saroh/ui/button";
import { DatePicker } from "@saroh/ui/date-picker";
import { useId, useMemo } from "react";

import { planCurrencySign, planMoney, planTaxed } from "@/lib/plan-money";
import { useDraft } from "../draft-store";
import { usePlans } from "../plans-context";
import { errorsByPath } from "../plans/catalog-edits";
import { fieldClass, RupeesField, WholeField } from "./number-field";
import {
    blankOffer,
    dayOfText,
    dayText,
    messagesUnder,
    offerablePlans,
    setOfferPrice,
} from "./offers";
import { ChangedDot, OfferCard } from "./parts";

/** One field's problem, under it, named by the field. */
function Problem({ id, text }: { id: string; text?: string }) {
    if (!text) return null;
    return (
        <span id={id} role="alert" className="text-[12px] text-destructive">
            {text}
        </span>
    );
}

/**
 * The launch offer (billing map U3, board BT9): prices a business whose
 * first paid plan starts on or before the last day pays for so many
 * months, and a percent off its add-ons. Part of the draft; the token path
 * stamps the offer's id on the subscription, so a new offer gets a new id.
 * The schema's messages show under the field they are about.
 */
export function OfferLaunch() {
    const { catalog, live, edit, canEdit, check } = useDraft();
    const tokensOn = usePlans().pricing.tokensOn === true;
    const id = useId();
    const errors = useMemo(() => errorsByPath(check.errors), [check.errors]);
    if (!catalog) return null;
    const offer = catalog.offer;
    const changed =
        !!live &&
        JSON.stringify(live.catalog.offer ?? null) !==
            JSON.stringify(offer ?? null);
    const before = planTaxed() ? ", before GST" : "";
    const change = (fn: (o: CatalogOffer) => void) =>
        edit((c) => {
            if (c.offer) fn(c.offer);
        });
    const err = (path: string) => errors.get(`offer.${path}`);

    return (
        <OfferCard label="Launch offer" className="p-5">
            <span className="flex items-center gap-2 font-semibold">
                Launch offer
                <ChangedDot on={changed} />
            </span>
            <span className="text-[12.5px] leading-normal text-muted-foreground">
                A business whose first paid plan starts on or before the last
                day gets these prices for the months set, counted from its first
                payment.
            </span>
            {!tokensOn && (
                <span
                    role="note"
                    className="text-[12.5px] font-medium leading-normal"
                >
                    Not in use yet. The offer applies only once token billing is
                    on for every business. Until then checkout charges full
                    price, and the pricing pages don&apos;t show it.
                </span>
            )}
            {!offer ? (
                <Button
                    type="button"
                    variant="outline"
                    className="justify-self-start"
                    disabled={!canEdit}
                    onClick={() =>
                        edit((c) => {
                            c.offer = blankOffer(dayText(new Date()));
                        })
                    }
                >
                    Add a launch offer
                </Button>
            ) : (
                <div className="grid gap-3">
                    {/* Board BT9: the offer's four facts on one row, then its prices by plan. */}
                    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(180px,100%),1fr))] gap-3">
                        <label className="grid content-start gap-1 text-[12.5px] font-medium">
                            Offer name (id)
                            <input
                                value={offer.id}
                                disabled={!canEdit}
                                aria-invalid={!!err("id")}
                                aria-describedby={`${id}-id-err`}
                                onChange={(e) =>
                                    change((o) => {
                                        o.id = e.target.value;
                                    })
                                }
                                className={fieldClass}
                            />
                            <Problem id={`${id}-id-err`} text={err("id")} />
                        </label>
                        <label className="grid content-start gap-1 text-[12.5px] font-medium">
                            Off add-ons (%)
                            <WholeField
                                value={offer.addonPercentOff}
                                min={0}
                                max={90}
                                disabled={!canEdit}
                                onValue={(n) =>
                                    change((o) => {
                                        o.addonPercentOff = n;
                                    })
                                }
                            />
                        </label>
                        <label className="grid content-start gap-1 text-[12.5px] font-medium">
                            Months
                            <WholeField
                                value={offer.months}
                                min={1}
                                max={24}
                                disabled={!canEdit}
                                onValue={(n) =>
                                    change((o) => {
                                        o.months = n;
                                    })
                                }
                            />
                        </label>
                        <div className="grid content-start gap-1 text-[12.5px] font-medium">
                            <label htmlFor={`${id}-last`}>
                                Last day to sign up
                            </label>
                            <DatePicker
                                id={`${id}-last`}
                                value={dayOfText(offer.lastSignupDay)}
                                onValueChange={(d) => {
                                    if (d)
                                        change((o) => {
                                            o.lastSignupDay = dayText(d);
                                        });
                                }}
                                disabled={!canEdit}
                                aria-describedby={`${id}-last-err`}
                                aria-invalid={!!err("lastSignupDay")}
                                className="h-[30px] w-full rounded-[7px] border-border-strong bg-card px-2 text-[13px]"
                            />
                            <Problem
                                id={`${id}-last-err`}
                                text={err("lastSignupDay")}
                            />
                        </div>
                    </div>
                    <div className="overflow-x-auto rounded-[10px] border border-border">
                        <table className="w-full min-w-[560px] border-collapse text-[13px]">
                            <thead>
                                <tr className="border-b border-border text-left text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
                                    <th
                                        scope="col"
                                        className="px-4 py-2.5 font-semibold"
                                    >
                                        Plan
                                    </th>
                                    <th
                                        scope="col"
                                        className="px-4 py-2.5 font-semibold"
                                    >
                                        Regular, a month
                                    </th>
                                    <th
                                        scope="col"
                                        className="px-4 py-2.5 font-semibold"
                                    >
                                        Monthly offer price (
                                        {planCurrencySign()})
                                    </th>
                                    <th
                                        scope="col"
                                        className="px-4 py-2.5 font-semibold"
                                    >
                                        Yearly offer price ({planCurrencySign()}
                                        )
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {offerablePlans(catalog).map((p, i) => {
                                    const entry = offer.plans[p.id] as
                                        | CatalogOffer["plans"][string]
                                        | undefined;
                                    const yearly = planYearlySold(
                                        catalog,
                                        p.id,
                                    );
                                    const at = (f: string) =>
                                        err(`plans.${p.id}.${f}`) ??
                                        err(`plans.${p.id}`);
                                    const problem =
                                        at("monthlyPaise") ?? at("yearlyPaise");
                                    return (
                                        <tr
                                            key={p.id}
                                            className={
                                                i > 0
                                                    ? "border-t border-border/70"
                                                    : undefined
                                            }
                                        >
                                            <th
                                                scope="row"
                                                className="px-4 py-2.5 text-left font-semibold"
                                            >
                                                {p.name}
                                            </th>
                                            <td className="px-4 py-2.5 tabular-nums text-foreground/80">
                                                {planMoney(p.pricePaise)}
                                            </td>
                                            <td className="px-4 py-2.5 align-top">
                                                <RupeesField
                                                    aria-label={`${p.name} monthly offer price${before}`}
                                                    paise={
                                                        entry?.monthlyPaise ?? 0
                                                    }
                                                    disabled={!canEdit}
                                                    aria-invalid={!!problem}
                                                    aria-describedby={`${id}-${p.id}-err`}
                                                    className="w-28"
                                                    onPaise={(v) =>
                                                        change((o) =>
                                                            setOfferPrice(
                                                                o,
                                                                p.id,
                                                                "month",
                                                                v,
                                                            ),
                                                        )
                                                    }
                                                />
                                                <Problem
                                                    id={`${id}-${p.id}-err`}
                                                    text={problem}
                                                />
                                            </td>
                                            <td className="px-4 py-2.5">
                                                {yearly ? (
                                                    <span className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted-foreground">
                                                        <RupeesField
                                                            aria-label={`${p.name} yearly offer price${before}`}
                                                            paise={
                                                                entry?.yearlyPaise ??
                                                                0
                                                            }
                                                            disabled={
                                                                !canEdit ||
                                                                !entry
                                                            }
                                                            className="w-28"
                                                            onPaise={(v) =>
                                                                change((o) =>
                                                                    setOfferPrice(
                                                                        o,
                                                                        p.id,
                                                                        "year",
                                                                        v,
                                                                    ),
                                                                )
                                                            }
                                                        />
                                                        of{" "}
                                                        {planMoney(
                                                            regularYearlyPaise(
                                                                catalog,
                                                                p,
                                                            ),
                                                        )}
                                                    </span>
                                                ) : (
                                                    <span className="text-[12.5px] text-muted-foreground">
                                                        No yearly
                                                    </span>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    <span className="text-[12px] text-muted-foreground">
                        Prices are before tax; 0 is no offer on that plan. A
                        yearly offer price needs a monthly one.
                    </span>
                    {/* Anything the fields above don't name (a plan that isn't sold). */}
                    {messagesUnder(errors, "offer")
                        .filter(
                            (m) =>
                                m !== err("id") &&
                                m !== err("lastSignupDay") &&
                                !offerablePlans(catalog).some((p) =>
                                    [
                                        err(`plans.${p.id}`),
                                        err(`plans.${p.id}.monthlyPaise`),
                                        err(`plans.${p.id}.yearlyPaise`),
                                    ].includes(m),
                                ),
                        )
                        .map((m) => (
                            <span
                                key={m}
                                role="alert"
                                className="text-[12px] text-destructive"
                            >
                                {m}
                            </span>
                        ))}
                    <Button
                        type="button"
                        variant="ghost"
                        className="justify-self-start text-destructive hover:text-destructive"
                        disabled={!canEdit}
                        onClick={() =>
                            edit((c) => {
                                delete c.offer;
                            })
                        }
                    >
                        Remove the launch offer
                    </Button>
                </div>
            )}
        </OfferCard>
    );
}
