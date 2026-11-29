"use client";

import type { CatalogOffer } from "@saroh/pricing-catalog";
import { planYearlySold } from "@saroh/pricing-catalog";
import { Button } from "@saroh/ui/button";
import { DatePicker } from "@saroh/ui/date-picker";
import { useId, useMemo } from "react";

import { planCurrencySign, planTaxed } from "@/lib/plan-money";
import { useDraft } from "../draft-store";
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
        <OfferCard label="Launch offer">
            <span className="flex items-center gap-2 font-semibold">
                Launch offer
                <ChangedDot on={changed} />
            </span>
            <span className="text-[12.5px] leading-normal text-muted-foreground">
                A business whose first paid plan starts on or before the last
                day gets these prices for the months set, counted from its first
                payment.
            </span>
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
                    <label className="grid gap-1 text-[12.5px] font-medium">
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
                    {offerablePlans(catalog).map((p) => {
                        const entry = offer.plans[p.id] as
                            CatalogOffer["plans"][string] | undefined;
                        const yearly = planYearlySold(catalog, p.id);
                        const at = (f: string) =>
                            err(`plans.${p.id}.${f}`) ?? err(`plans.${p.id}`);
                        return (
                            <div key={p.id} className="grid gap-1">
                                <span className="text-[12.5px] font-semibold">
                                    {p.name}
                                </span>
                                <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted-foreground">
                                    <span aria-hidden>Monthly offer price</span>
                                    {planCurrencySign()}
                                    <RupeesField
                                        aria-label={`${p.name} monthly offer price${before}`}
                                        paise={entry?.monthlyPaise ?? 0}
                                        disabled={!canEdit}
                                        className="w-24"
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
                                    {yearly ? (
                                        <>
                                            <span aria-hidden>
                                                Yearly offer price
                                            </span>
                                            {planCurrencySign()}
                                            <RupeesField
                                                aria-label={`${p.name} yearly offer price${before}`}
                                                paise={entry?.yearlyPaise ?? 0}
                                                disabled={!canEdit || !entry}
                                                className="w-24"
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
                                        </>
                                    ) : null}
                                </div>
                                <Problem
                                    id={`${id}-${p.id}-err`}
                                    text={
                                        at("monthlyPaise") ?? at("yearlyPaise")
                                    }
                                />
                            </div>
                        );
                    })}
                    <span className="text-[12px] text-muted-foreground">
                        Prices are before tax; 0 is no offer on that plan. A
                        yearly offer price needs a monthly one.
                    </span>
                    <div className="flex flex-wrap gap-4">
                        <label className="grid gap-1 text-[12.5px] font-medium">
                            Off add-ons (%)
                            <WholeField
                                value={offer.addonPercentOff}
                                min={0}
                                max={90}
                                disabled={!canEdit}
                                className="w-20"
                                onValue={(n) =>
                                    change((o) => {
                                        o.addonPercentOff = n;
                                    })
                                }
                            />
                        </label>
                        <label className="grid gap-1 text-[12.5px] font-medium">
                            Months
                            <WholeField
                                value={offer.months}
                                min={1}
                                max={24}
                                disabled={!canEdit}
                                className="w-20"
                                onValue={(n) =>
                                    change((o) => {
                                        o.months = n;
                                    })
                                }
                            />
                        </label>
                        <div className="grid gap-1 text-[12.5px] font-medium">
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
                                className="h-[30px] w-[9.5rem] rounded-[7px] border-border-strong bg-card px-2 text-[13px]"
                            />
                            <Problem
                                id={`${id}-last-err`}
                                text={err("lastSignupDay")}
                            />
                        </div>
                    </div>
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
