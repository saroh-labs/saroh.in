/**
 * The business's next bill, line by line (billing map U8, R21): per live
 * stream, the OPEN renewal bill once frozen, else the bill the next
 * renewal would freeze (`billInputsInTx` + `periodBill`, nothing written)
 * and how it is expected to be collected. Read-only, no locks. The only
 * next-bill reader: Settings › Plan (U11), the admin preview (U10).
 */
import type { PrismaClient } from "@saroh/database";

import type { IstDay } from "../bill-dates";
import { addDays, istDayOf, istStartOf } from "../bill-dates";
import type { PeriodBill } from "../period-bill";
import { periodBill, periodBillSchema } from "../period-bill";
import type { AutopayState } from "./autopay-state";
import { autopayState } from "./autopay-state";
import { billInputsInTx } from "./bill-inputs";
import type { BillStanding } from "./bill-state";
import { billStanding } from "./bill-state";
import { collectionOf } from "./collection";
import { tokenChargesOn } from "./renewal-chooser";
import { chooseRenewalCollection } from "./renewal-collection";
import { MERGE_SKIP_DAYS } from "./renewal.job";
import { currentTokenInTx } from "./tokens";
import type { Collection } from "./values";

export interface NextBill {
    billId: string | null;
    frozen: boolean;
    renewsOn: IstDay;
    lines: PeriodBill["lines"];
    totals: PeriodBill["totals"];
    currency: string;
    collectBy: string;
    payLinkReason: string | null;
    payBy: string | null;
    dueAt: string | null;
    standing: BillStanding | null;
    autopay: AutopayState;
    offerEndsOn: IstDay | null;
    postOfferTotalPaise: number | null;
}

/**
 * The token the Autopay row names (U11, board 1): the current one, else a
 * setup waiting for its bank. Method, a masked hint and the limit only;
 * never the provider's id.
 */
export interface AutopayToken {
    method: "UPI" | "CARD";
    /** A masked handle or the last four digits, as the provider gave it. */
    hint: string | null;
    limitPaise: number;
    /** No current token yet: this is the setup being confirmed. */
    pending: boolean;
}

export interface NextBills {
    collection: Collection | null;
    plan: NextBill | null;
    addons: NextBill | null;
    token: AutopayToken | null;
    /**
     * Board 7's "Card can't do autopay" (U9 GAP-9): no token, and the last
     * setup was a card the bank rejected after its first payment paid a
     * bill whose cycle is still running.
     */
    cardRefused: boolean;
    /**
     * The plan's own line on the bill that paid for the cycle running now:
     * its regular price and what was charged. The plan card says it when
     * the next bill is another plan's (a move down waiting). Null: none.
     */
    planNow: { unitPaise: number; taxablePaise: number } | null;
}

type Db = Pick<
    PrismaClient,
    "$transaction" | "subscription" | "sarohBill" | "sarohMandate"
>;

export async function nextBillOf(
    db: Db,
    organizationId: string,
    now: Date,
): Promise<NextBills> {
    const sub = await db.subscription.findUnique({
        where: { organizationId },
        include: {
            pendingPlan: { select: { interval: true, priceCents: true } },
        },
    });
    const collection = collectionOf(sub);
    if (!sub || sub.status === "CANCELLED" || collection !== "TOKENS") {
        return {
            collection,
            plan: null,
            addons: null,
            token: null,
            cardRefused: false,
            planNow: null,
        };
    }
    const merge =
        sub.billingCycle === "year" && sub.pendingPlan?.interval === "month";
    const ending = sub.cancelAtPeriodEnd || sub.pendingPlan?.priceCents === 0;
    const plan =
        sub.currentPeriodEnd && !ending
            ? await streamBill(
                  db,
                  organizationId,
                  "PLAN",
                  sub.currentPeriodEnd,
                  now,
              )
            : null;
    const packsSkipped =
        merge &&
        sub.addonPeriodEnd &&
        sub.currentPeriodEnd &&
        istDayOf(sub.addonPeriodEnd) >=
            addDays(istDayOf(sub.currentPeriodEnd), -MERGE_SKIP_DAYS);
    const addons =
        sub.billingCycle === "year" &&
        sub.addonPeriodEnd &&
        !ending &&
        !packsSkipped
            ? await streamBill(
                  db,
                  organizationId,
                  "ADDONS",
                  sub.addonPeriodEnd,
                  now,
              )
            : null;
    const token = await autopayTokenOf(db, organizationId);
    return {
        collection,
        plan,
        addons,
        token,
        cardRefused: token
            ? false
            : await cardRefusedOf(db, organizationId, now),
        planNow: await planNowOf(db, organizationId, now),
    };
}

/** Exported for its unit test. */
export async function planNowOf(
    db: Pick<PrismaClient, "sarohBill">,
    organizationId: string,
    now: Date,
): Promise<NextBills["planNow"]> {
    const paid = await db.sarohBill.findFirst({
        where: {
            organizationId,
            stream: "PLAN",
            status: "PAID",
            cycleStart: { lte: now },
            cycleEnd: { gt: now },
        },
        // A move up starts a new cycle on the same day: the later bill is the plan it's on.
        orderBy: [{ cycleStart: "desc" }, { createdAt: "desc" }],
        select: { bill: true },
    });
    const parsed = paid ? periodBillSchema.safeParse(paid.bill) : null;
    const line = parsed?.success
        ? parsed.data.lines.find((l) => l.ref === "plan")
        : undefined;
    if (
        line?.quantity !== 1 ||
        line.unitPaise === undefined ||
        line.taxablePaise === undefined
    ) {
        return null;
    }
    return { unitPaise: line.unitPaise, taxablePaise: line.taxablePaise };
}

/** Exported for its unit test. */
export async function cardRefusedOf(
    db: Db,
    organizationId: string,
    now: Date,
): Promise<boolean> {
    const last = await db.sarohMandate.findFirst({
        where: { organizationId },
        orderBy: { createdAt: "desc" },
        select: {
            status: true,
            method: true,
            failureReason: true,
            setupBillId: true,
        },
    });
    // Saroh's own reasons (`setup_*`: replaced, abandoned, expired) aren't the bank's no.
    if (
        last?.status !== "FAILED" ||
        last.method !== "CARD" ||
        !last.setupBillId ||
        (last.failureReason ?? "").startsWith("setup_")
    ) {
        return false;
    }
    const paid = await db.sarohBill.findUnique({
        where: { id: last.setupBillId },
        select: { status: true, cycleEnd: true },
    });
    return paid?.status === "PAID" && paid.cycleEnd > now;
}

async function autopayTokenOf(
    db: Db,
    organizationId: string,
): Promise<AutopayToken | null> {
    const rows = await db.sarohMandate.findMany({
        where: {
            organizationId,
            OR: [{ isCurrent: true }, { status: "PENDING" }],
        },
        select: {
            isCurrent: true,
            method: true,
            displayHint: true,
            maxAmountPaise: true,
        },
        orderBy: { id: "asc" },
    });
    const shown =
        rows.find((m) => m.isCurrent) ?? (rows.length > 0 ? rows[0] : null);
    if (!shown) return null;
    return {
        method: shown.method === "CARD" ? "CARD" : "UPI",
        hint: shown.displayHint,
        limitPaise: shown.maxAmountPaise,
        pending: !shown.isCurrent,
    };
}

async function streamBill(
    db: Db,
    organizationId: string,
    stream: "PLAN" | "ADDONS",
    renewal: Date,
    now: Date,
): Promise<NextBill | null> {
    const renewsOn = istDayOf(renewal);
    const offerEndsAt = (
        await db.subscription.findUnique({
            where: { organizationId },
            select: { offerEndsAt: true },
        })
    )?.offerEndsAt;
    const offerEndsOn = offerEndsAt
        ? offerEndsAt.toISOString().slice(0, 10)
        : null;
    return db.$transaction(async (tx) => {
        const { current, pending } = await currentTokenInTx(tx, organizationId);
        const open = await tx.sarohBill.findFirst({
            where: { organizationId, stream, kind: "RENEWAL", status: "OPEN" },
            orderBy: { cycleStart: "desc" },
        });
        const state = (total: number, at: Date) =>
            autopayState({
                current,
                setup: pending,
                nextBillTotalPaise: total,
                renewalAt: at,
            });
        if (open) {
            const pb = periodBillSchema.parse(open.bill);
            return {
                billId: open.id,
                frozen: true,
                renewsOn: pb.period.cycleStart,
                lines: pb.lines,
                totals: pb.totals,
                currency: open.currency,
                collectBy: open.collectBy,
                payLinkReason: open.payLinkReason,
                payBy: open.payBy?.toISOString() ?? null,
                dueAt: open.dueAt?.toISOString() ?? null,
                standing: billStanding(open, now),
                autopay: state(
                    open.totalPaise,
                    istStartOf(pb.period.cycleStart),
                ),
                offerEndsOn,
                postOfferTotalPaise: pb.next.postOfferTotalPaise,
            };
        }
        let pb: PeriodBill;
        try {
            const { input } = await billInputsInTx(tx, {
                organizationId,
                kind: "RENEWAL",
                stream,
                now,
            });
            pb = periodBill(input);
        } catch {
            // A catalogue that can't price it now: the page shows the plan alone.
            return null;
        }
        const renewalAt = istStartOf(pb.period.cycleStart);
        const autopay = state(pb.totals.totalPaise, renewalAt);
        const choice = chooseRenewalCollection({
            bill: pb,
            autopay,
            chargesOn: await tokenChargesOn(tx, organizationId),
            currentMandateId: current?.id ?? null,
            renewalAt,
        });
        return {
            billId: null,
            frozen: false,
            renewsOn: renewsOn,
            lines: pb.lines,
            totals: pb.totals,
            currency: pb.currency,
            collectBy:
                choice.collectBy === "AUTOPAY"
                    ? "AUTOPAY_EXPECTED"
                    : "PAY_LINK_EXPECTED",
            payLinkReason: choice.payLinkReason ?? null,
            payBy: choice.payBy?.toISOString() ?? null,
            dueAt: choice.dueAt?.toISOString() ?? null,
            standing: null,
            autopay,
            offerEndsOn,
            postOfferTotalPaise: pb.next.postOfferTotalPaise,
        };
    });
}
