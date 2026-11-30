"use client";

import { Badge } from "@saroh/ui/badge";
import { Button } from "@saroh/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@saroh/ui/dropdown-menu";
import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useState } from "react";

import { RazorpayId } from "@/components/billing/razorpay-id";
import { ChangedRow } from "@/components/changed-row";
import type {
    AdminNextBill,
    AdminTokenBilling,
} from "@/lib/token-billing-words";
import {
    adjustmentState,
    billKindWords,
    billMoney,
    billStatusTone,
    billStatusWords,
    chargeStatusWords,
    collectionWords,
    cycleWords,
    endedByWords,
    mandateStatusWords,
    nextBillFoot,
    noticeWords,
    refusalWords,
    shortDay,
    shortDayTime,
    SUGGEST_YEARLY,
    textMoney,
} from "@/lib/token-billing-words";
import { useChangeFeedback } from "@/lib/use-change-feedback";

import { GiveOffer } from "../give-offer";
import { OfferSheet } from "../offer-sheet";
import { DevRenewal } from "./dev-renewal";
import {
    AddAdjustment,
    CancelAutopay,
    SendPayLink,
    WithdrawAdjustment,
} from "./token-billing-actions";

type Action = "pay-link" | "adjust" | "cancel-autopay" | "price";

/**
 * A business's Billing tab on Saroh's own bills (billing map U10, board 8):
 * read-first rows — collection, plan and cycle, offer, next bill, autopay,
 * last charge, adjustments, bills — and each write an `OperatorDialog`.
 * Desk puts each action in its row; phone stacks the rows, turns the bills
 * into cards and gathers the actions in one Actions menu at the top. The
 * API says what the reader may do (`canAct`); staff without
 * `saroh-billing:act` see the rows only. "Run renewal now (dev)" (U13)
 * shows under the bills only for them, and only where the API says its
 * dev tools are on (never in production).
 */
export function TokenBilling({
    organizationId,
    businessName,
    data,
    canAct,
    canOffer,
    devTools = false,
    now,
}: {
    organizationId: string;
    businessName: string;
    data: AdminTokenBilling;
    /** Holds `saroh-billing:act`. */
    canAct: boolean;
    /** Holds `pricing:override` (Custom price opens the offer sheet). */
    canOffer: boolean;
    /** The API runs billing's dev tools (U13, `readDevTools`). */
    devTools?: boolean;
    /** The clock, for the words' "this year" (tests). */
    now?: Date;
}) {
    const router = useRouter();
    const feedback = useChangeFeedback();
    const [phoneAction, setPhoneAction] = useState<Action | null>(null);
    const done = (rowId: string) => (message: string) => {
        feedback.report({ message, rowId });
        router.refresh();
    };

    const plan = data.plan;
    const next = data.nextBill.plan ?? data.nextBill.addons;
    const cycle = plan?.cycle ?? "month";
    const tip = data.canAct.reasonIfNot;
    const collecting = tip === "A renewal is being collected";
    const own = tip !== null && !collecting;
    const token = data.autopay.current ?? data.autopay.pending;
    const payBill = data.payLinkBillId
        ? ((data.nextBill.plan?.billId === data.payLinkBillId
              ? data.nextBill.plan
              : data.nextBill.addons) ?? null)
        : null;

    // What each action shows, and why it is off.
    const show = {
        payLink: canAct && data.payLinkBillId !== null,
        adjust: canAct && next !== null,
        cancelAutopay: canAct && token !== null,
    };
    const why = {
        payLink: data.canAct.sendPayLink ? null : (tip ?? null),
        adjust: data.canAct.adjust ? null : own ? tip : null,
        cancelAutopay: data.canAct.cancelAutopay ? null : (tip ?? null),
    };
    const goesOn = next
        ? `${next.lines[0]?.description ?? "the next bill"}, ${billMoney(next.totals.totalPaise, next.currency)} now`
        : "";
    const actions = {
        payLink: (o: {
            open?: boolean;
            onOpenChange?: (v: boolean) => void;
        }) =>
            data.payLinkBillId ? (
                <SendPayLink
                    {...o}
                    organizationId={organizationId}
                    billId={data.payLinkBillId}
                    businessName={businessName}
                    amount={
                        payBill
                            ? billMoney(
                                  payBill.totals.totalPaise,
                                  payBill.currency,
                              )
                            : "open"
                    }
                    disabledReason={o.open === undefined ? why.payLink : null}
                    onDone={done("next-bill")}
                />
            ) : null,
        adjust: (o: { open?: boolean; onOpenChange?: (v: boolean) => void }) =>
            next ? (
                <AddAdjustment
                    {...o}
                    organizationId={organizationId}
                    goesOn={goesOn}
                    currency={next.currency}
                    disabledReason={o.open === undefined ? why.adjust : null}
                    onDone={done("adjustments")}
                />
            ) : null,
        cancelAutopay: (o: {
            open?: boolean;
            onOpenChange?: (v: boolean) => void;
        }) =>
            data.subscriptionId ? (
                <CancelAutopay
                    {...o}
                    organizationId={organizationId}
                    subscriptionId={data.subscriptionId}
                    disabledReason={
                        o.open === undefined ? why.cancelAutopay : null
                    }
                    onDone={done("autopay")}
                />
            ) : null,
    };
    const customPrice =
        canOffer && plan ? (
            own ? (
                <div className="flex w-min flex-col gap-1">
                    <Button type="button" size="sm" variant="outline" disabled>
                        Custom price
                    </Button>
                    <p className="text-xs leading-snug text-muted-foreground">
                        {tip}
                    </p>
                </div>
            ) : (
                <GiveOffer
                    organizationId={organizationId}
                    businessName={businessName}
                    label="Custom price"
                    variant="outline"
                    start={{ kind: "price" }}
                    onDone={done("plan")}
                />
            )
        ) : null;

    const menu: { key: Action; label: string; off: string | null }[] = [
        ...(show.adjust
            ? [
                  {
                      key: "adjust" as const,
                      label: "Add credit or charge",
                      off: why.adjust,
                  },
              ]
            : []),
        ...(canOffer && plan
            ? [
                  {
                      key: "price" as const,
                      label: "Custom price",
                      off: own ? tip : null,
                  },
              ]
            : []),
        ...(show.cancelAutopay
            ? [
                  {
                      key: "cancel-autopay" as const,
                      label: "Cancel autopay",
                      off: why.cancelAutopay,
                  },
              ]
            : []),
        ...(show.payLink
            ? [
                  {
                      key: "pay-link" as const,
                      label: "Send pay link",
                      off: why.payLink,
                  },
              ]
            : []),
    ];

    return (
        <div className="grid" data-token-billing>
            {menu.length > 0 && (
                <div className="mb-2 sm:hidden">
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                type="button"
                                variant="outline"
                                className="h-11 w-full justify-between"
                            >
                                Actions
                                <ChevronDown aria-hidden className="size-3.5" />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                            align="start"
                            className="w-[var(--radix-dropdown-menu-trigger-width)]"
                        >
                            {menu.map((m) => (
                                <DropdownMenuItem
                                    key={m.key}
                                    disabled={!!m.off}
                                    onSelect={() => setPhoneAction(m.key)}
                                    className="flex flex-col items-start"
                                >
                                    <span>{m.label}</span>
                                    {m.off && (
                                        <span className="text-xs text-muted-foreground">
                                            {m.off}
                                        </span>
                                    )}
                                </DropdownMenuItem>
                            ))}
                            {!show.payLink && (
                                <p className="px-2 py-1.5 text-xs text-muted-foreground">
                                    Send pay link shows when a bill is to be
                                    paid by link.
                                </p>
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                    {phoneAction === "adjust" &&
                        actions.adjust({
                            open: true,
                            onOpenChange: (v) => !v && setPhoneAction(null),
                        })}
                    {phoneAction === "pay-link" &&
                        actions.payLink({
                            open: true,
                            onOpenChange: (v) => !v && setPhoneAction(null),
                        })}
                    {phoneAction === "price" && (
                        <OfferSheet
                            organizationId={organizationId}
                            businessName={businessName}
                            start={{ kind: "price" }}
                            onOpenChange={(v) => !v && setPhoneAction(null)}
                            onDone={done("plan")}
                        />
                    )}
                    {phoneAction === "cancel-autopay" &&
                        actions.cancelAutopay({
                            open: true,
                            onOpenChange: (v) => !v && setPhoneAction(null),
                        })}
                </div>
            )}

            <Row id="collection" label="Collection" lit={false}>
                {collectionWords(data.collection)}
            </Row>

            <Row
                id="plan"
                label="Plan and cycle"
                lit={feedback.isHighlighted("plan")}
                action={customPrice}
            >
                {plan ? (
                    <Lines
                        first={[
                            plan.name,
                            plan.cycle === "year" ? "yearly" : "monthly",
                            plan.anchorDay
                                ? `anchor day ${plan.anchorDay}`
                                : null,
                        ]
                            .filter(Boolean)
                            .join(" · ")}
                        second={[
                            plan.cycle === "year"
                                ? `paid to ${shortDay(plan.renewsAt, now)}`
                                : `renews ${shortDay(plan.renewsAt, now)}`,
                            data.addonCycle
                                ? `add-on cycle renews ${shortDay(data.addonCycle.renewsAt, now)}`
                                : "no add-on cycle",
                            plan.pendingPlanName
                                ? `moves to ${plan.pendingPlanName} on ${shortDay(plan.pendingFrom, now)}`
                                : null,
                        ]
                            .filter(Boolean)
                            .join(" · ")}
                    />
                ) : (
                    "Free"
                )}
            </Row>

            <Row id="offer" label="Offer" lit={false}>
                {data.offer ? (
                    <Lines
                        first={
                            <span>
                                <span className="font-mono text-[13px]">
                                    {data.offer.offerId}
                                </span>
                                {data.offer.endsOn
                                    ? ` · ends ${shortDay(data.offer.endsOn, now)}`
                                    : ""}
                            </span>
                        }
                        second={
                            data.offer.stampedAt
                                ? `stamped at first payment, ${shortDay(data.offer.stampedAt, now)}`
                                : null
                        }
                    />
                ) : data.refusedBy ? (
                    refusalWords(data.refusedBy)
                ) : (
                    <span className="text-muted-foreground">None</span>
                )}
            </Row>

            <NextBillRow
                id="next-bill"
                label="Next bill"
                bill={data.nextBill.plan}
                cycle={cycle}
                now={now}
                lit={feedback.isHighlighted("next-bill")}
                action={
                    <>
                        {show.payLink &&
                            (payBill === null ||
                                payBill !== data.nextBill.addons) &&
                            actions.payLink({})}
                        {show.adjust &&
                            next === data.nextBill.plan &&
                            actions.adjust({})}
                    </>
                }
            />
            {data.nextBill.addons && (
                <NextBillRow
                    id="next-packs-bill"
                    label="Next packs bill"
                    bill={data.nextBill.addons}
                    cycle="month"
                    now={now}
                    lit={false}
                    action={
                        <>
                            {show.payLink &&
                                payBill !== null &&
                                payBill === data.nextBill.addons &&
                                actions.payLink({})}
                            {show.adjust &&
                                next === data.nextBill.addons &&
                                actions.adjust({})}
                        </>
                    }
                />
            )}

            <Row
                id="autopay"
                label="Autopay"
                lit={feedback.isHighlighted("autopay")}
                action={show.cancelAutopay ? actions.cancelAutopay({}) : null}
            >
                <AutopayValue data={data} now={now} />
            </Row>

            {data.hints.suggestYearly && (
                <Row id="suggest-yearly" label="Suggest yearly" lit={false}>
                    {SUGGEST_YEARLY}
                </Row>
            )}

            <Row id="last-charge" label="Last charge" lit={false}>
                {data.lastCharge ? (
                    <LastCharge charge={data.lastCharge} now={now} />
                ) : (
                    <span className="text-muted-foreground">None yet</span>
                )}
            </Row>

            <Row
                id="adjustments"
                label="Adjustments"
                lit={feedback.isHighlighted("adjustments")}
            >
                {data.adjustments.length === 0 ? (
                    <span className="text-muted-foreground">None</span>
                ) : (
                    <ul className="grid gap-1.5">
                        {data.adjustments.map((a) => {
                            const state = adjustmentState(a);
                            const what = `${a.direction === "CREDIT" ? "Credit" : "Charge"} ${textMoney(a.amountPaise, a.currency)}`;
                            const detail =
                                state === "On bill"
                                    ? `on the ${shortDay(a.billCycleStart, now)} bill`
                                    : state === "Used"
                                      ? `on invoice ${a.invoiceNumber ?? "—"}`
                                      : `“${a.reason}” · ${a.createdBy ?? "Saroh"}, ${shortDay(a.createdAt, now)}`;
                            return (
                                <li
                                    key={a.id}
                                    className="flex flex-wrap items-center gap-2"
                                >
                                    <Badge
                                        size="sm"
                                        variant={
                                            state === "Waiting"
                                                ? "info"
                                                : state === "Used"
                                                  ? "success"
                                                  : "neutral"
                                        }
                                    >
                                        {state}
                                    </Badge>
                                    <span
                                        className={
                                            state === "Withdrawn" ||
                                            state === "Used"
                                                ? "text-muted-foreground"
                                                : undefined
                                        }
                                    >
                                        {what} · {detail}
                                    </span>
                                    {canAct &&
                                        (state === "Waiting" ||
                                            state === "On bill") && (
                                            <WithdrawAdjustment
                                                organizationId={organizationId}
                                                adjustmentId={a.id}
                                                what={what}
                                                disabledReason={
                                                    own ? tip : null
                                                }
                                                onDone={done("adjustments")}
                                            />
                                        )}
                                </li>
                            );
                        })}
                    </ul>
                )}
            </Row>

            <Bills data={data} now={now} />
            {canAct && devTools && (
                <div className="pt-4">
                    <DevRenewal organizationId={organizationId} />
                </div>
            )}
        </div>
    );
}

function Row({
    id,
    label,
    children,
    action,
    lit,
}: {
    id: string;
    label: string;
    children: ReactNode;
    action?: ReactNode;
    lit: boolean;
}) {
    return (
        <ChangedRow
            changed={lit}
            data-billing-row={id}
            className="flex flex-col gap-1.5 border-t border-border py-3 sm:flex-row sm:items-start sm:gap-4 sm:py-3.5"
        >
            <p className="text-sm text-muted-foreground sm:w-40 sm:shrink-0 sm:pt-px">
                {label}
            </p>
            <div className="min-w-0 flex-1 text-sm">{children}</div>
            {action ? (
                <div className="hidden flex-none flex-col items-end gap-2 sm:flex">
                    {action}
                </div>
            ) : null}
        </ChangedRow>
    );
}

function Lines({ first, second }: { first: ReactNode; second?: ReactNode }) {
    return (
        <div className="flex flex-col gap-0.5">
            <span>{first}</span>
            {second ? (
                <span className="text-sm text-muted-foreground">{second}</span>
            ) : null}
        </div>
    );
}

function NextBillRow({
    id,
    label,
    bill,
    cycle,
    now,
    lit,
    action,
}: {
    id: string;
    label: string;
    bill: AdminNextBill | null;
    cycle: "month" | "year";
    now?: Date;
    lit: boolean;
    action: ReactNode;
}) {
    return (
        <Row id={id} label={label} lit={lit} action={bill ? action : null}>
            {bill ? (
                <div className="flex max-w-[440px] flex-col gap-2">
                    <dl className="grid gap-1" data-next-bill>
                        {bill.lines.map((l) => (
                            <div
                                key={l.ref}
                                className="flex justify-between gap-4"
                            >
                                <dt className="min-w-0">{l.description}</dt>
                                <dd className="shrink-0 whitespace-nowrap tabular-nums">
                                    {/* A credit line's taxable amount carries its minus. */}
                                    {billMoney(l.taxablePaise, bill.currency)}
                                </dd>
                            </div>
                        ))}
                        {bill.totals.taxPaise > 0 && (
                            <div className="flex justify-between gap-4">
                                <dt>GST</dt>
                                <dd className="tabular-nums">
                                    {billMoney(
                                        bill.totals.taxPaise,
                                        bill.currency,
                                    )}
                                </dd>
                            </div>
                        )}
                        <div className="flex justify-between gap-4 border-t border-border pt-1 font-semibold">
                            <dt>Total</dt>
                            <dd className="tabular-nums">
                                {billMoney(
                                    bill.totals.totalPaise,
                                    bill.currency,
                                )}
                            </dd>
                        </div>
                    </dl>
                    <p className="text-sm text-muted-foreground">
                        {nextBillFoot(bill, cycle, now)}
                    </p>
                </div>
            ) : (
                <span className="text-muted-foreground">No bill yet</span>
            )}
        </Row>
    );
}

function AutopayValue({ data, now }: { data: AdminTokenBilling; now?: Date }) {
    const { current, pending, lastEnded } = data.autopay;
    const token = current ?? pending;
    if (!token) {
        const aboveTop = data.nextBill.plan?.payLinkReason === "ABOVE_TOP_STEP";
        return (
            <span className="flex flex-wrap items-center gap-2">
                <Badge size="sm" variant="neutral">
                    {aboveTop ? "None" : "Off"}
                </Badge>
                <span>
                    {aboveTop
                        ? "no autopay for this amount"
                        : lastEnded?.cancelRequestedAt
                          ? `${endedByWords(lastEnded.cancelReason)} on ${shortDay(lastEnded.cancelRequestedAt, now)}`
                          : "never set up"}
                </span>
            </span>
        );
    }
    const status = mandateStatusWords(token.status);
    const currency = data.nextBill.plan?.currency ?? "INR";
    return (
        <Lines
            first={
                <span className="flex flex-wrap items-center gap-2">
                    <Badge size="sm" variant={status.tone}>
                        {status.label}
                    </Badge>
                    <span>
                        {[
                            token.method === "CARD" ? "Card" : "UPI",
                            token.displayHint,
                            `limit ${textMoney(token.maxAmountPaise, currency)}`,
                        ]
                            .filter(Boolean)
                            .join(" · ")}
                    </span>
                </span>
            }
            second={[
                token.providerTokenId ? `token ${token.providerTokenId}` : null,
                token.expiresAt
                    ? `expires ${shortDay(token.expiresAt, now)}`
                    : null,
                current && pending ? "replacing: a new setup is pending" : null,
            ]
                .filter(Boolean)
                .join(" · ")}
        />
    );
}

function LastCharge({
    charge,
    now,
}: {
    charge: NonNullable<AdminTokenBilling["lastCharge"]>;
    now?: Date;
}) {
    const status = chargeStatusWords(charge.status);
    return (
        <Lines
            first={
                <span className="flex flex-wrap items-center gap-1.5">
                    <Badge size="sm" variant={status.tone}>
                        {status.label}
                    </Badge>
                    <span>{shortDay(charge.createdAt, now)}</span>
                    {charge.providerOrderId && (
                        <>
                            <span aria-hidden>·</span>
                            <RazorpayId id={charge.providerOrderId} short />
                        </>
                    )}
                </span>
            }
            second={[
                charge.debitAfter
                    ? `Debit after ${shortDayTime(charge.debitAfter, now)}`
                    : null,
                noticeWords(charge.notificationStatus),
                charge.failureReason ? `failed: ${charge.failureReason}` : null,
            ]
                .filter(Boolean)
                .join(" · ")}
        />
    );
}

function Bills({ data, now }: { data: AdminTokenBilling; now?: Date }) {
    const invoice = (n: string | null) =>
        n ? (
            <Link
                href={`/billing/invoices?q=${encodeURIComponent(n)}`}
                className="underline underline-offset-4"
            >
                {n}
            </Link>
        ) : (
            <span className="text-muted-foreground">—</span>
        );
    return (
        <div
            className="grid gap-2.5 border-t border-border py-3 sm:py-3.5"
            data-billing-row="bills"
        >
            <p className="text-sm text-muted-foreground">Bills</p>
            {data.bills.length === 0 ? (
                <p className="text-sm">None</p>
            ) : (
                <>
                    <div className="hidden overflow-hidden rounded-xl border border-border sm:block">
                        <table className="w-full text-sm">
                            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                                <tr>
                                    <th className="px-3 py-2 font-medium">
                                        Kind
                                    </th>
                                    <th className="px-3 py-2 font-medium">
                                        Cycle
                                    </th>
                                    <th className="px-3 py-2 font-medium">
                                        Status
                                    </th>
                                    <th className="px-3 py-2 text-right font-medium">
                                        Total
                                    </th>
                                    <th className="px-3 py-2 font-medium">
                                        Invoice
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {data.bills.map((b) => (
                                    <tr
                                        key={b.id}
                                        className="border-t border-border"
                                    >
                                        <td className="px-3 py-2">
                                            {billKindWords(b.kind)}
                                        </td>
                                        <td className="px-3 py-2">
                                            {cycleWords(
                                                b.cycleStart,
                                                b.cycleEnd,
                                                now,
                                            )}
                                        </td>
                                        <td className="px-3 py-2">
                                            <Badge
                                                size="sm"
                                                variant={billStatusTone(
                                                    b.status,
                                                )}
                                            >
                                                {billStatusWords(
                                                    b.status,
                                                    b.voidReason,
                                                )}
                                            </Badge>
                                        </td>
                                        <td className="px-3 py-2 text-right tabular-nums">
                                            {billMoney(
                                                b.totalPaise,
                                                b.currency,
                                            )}
                                        </td>
                                        <td className="px-3 py-2">
                                            {invoice(b.invoiceNumber)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <ul className="grid gap-2 sm:hidden" data-bill-cards>
                        {data.bills.map((b) => (
                            <li
                                key={b.id}
                                className="grid gap-1 rounded-xl border border-border px-3.5 py-3"
                            >
                                <div className="flex justify-between gap-2">
                                    <b className="text-sm">
                                        {billKindWords(b.kind)}
                                    </b>
                                    <span className="font-semibold tabular-nums">
                                        {billMoney(b.totalPaise, b.currency)}
                                    </span>
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-sm text-muted-foreground">
                                        {cycleWords(
                                            b.cycleStart,
                                            b.cycleEnd,
                                            now,
                                        )}
                                    </span>
                                    <Badge
                                        size="sm"
                                        variant={billStatusTone(b.status)}
                                    >
                                        {billStatusWords(
                                            b.status,
                                            b.voidReason,
                                        )}
                                    </Badge>
                                </div>
                                {b.invoiceNumber && (
                                    <p className="text-sm">
                                        {invoice(b.invoiceNumber)}
                                    </p>
                                )}
                            </li>
                        ))}
                    </ul>
                </>
            )}
        </div>
    );
}
