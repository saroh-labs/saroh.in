/**
 * What a token checkout change is and what it would cost (billing map U7):
 * the plan and holdings asked for, read against the business, and the
 * quote the checkout shows before anything is frozen. Read-only.
 */
import { ConflictException, Logger, NotFoundException } from "@nestjs/common";
import type { Plan, Prisma, SarohMandate } from "@saroh/database";
import { prisma } from "@saroh/database";
import type { Catalog } from "@saroh/pricing-catalog";
import {
    addonOfferedOn,
    autopayStepsOf,
    catalogPlanIdForKey,
    planYearlySold,
} from "@saroh/pricing-catalog";

import type { OrganizationContext } from "../../../common/types/organization-context";
import { allows } from "../../organizations/organization-policy";
import type { IstDay } from "../bill-dates";
import { addDays, istDayOf, istStartOf } from "../bill-dates";
import { nonEmpty, readBillingParty } from "../billing-details";
import { billingDetailsView } from "../checkout-party";
import { catalogueOfVersion } from "../offers";
import { pauseCounts, summaryOf } from "../over-limit";
import { overLimit } from "../over-limit.service";
import type { PeriodBill } from "../period-bill";
import { periodBill } from "../period-bill";
import type { PlansService } from "../plans.service";
import { CARD_NEEDS_PHONE } from "../providers/razorpay-tokens";
import type { BillInputsRequest } from "./bill-inputs";
import { billInputsInTx } from "./bill-inputs";
import { launchOfferTakenInTx } from "./bills";
import type {
    AutopayChoice,
    HeldAddon,
    TokenChangeKind,
    TokenQuoteView,
} from "./token-checkout-rules";
import {
    changeKind,
    CheckoutRefused,
    chooseOneTimeCollection,
    collectWords,
    COUPON_FIRST_ONLY,
    day,
    OFFER_REFUSED,
    OFFER_REFUSED_GLOBAL,
    oneTimeWords,
    postOfferFrom,
    priced,
    yearlyNotSold,
} from "./token-checkout-rules";
import { collectingRenewal, openBillsInTx } from "./token-moves";
import { billView, typedCoupon, yearEndBill } from "./token-one-time";
import { currentTokenInTx } from "./tokens";
import type { BillStream } from "./values";

export { typedCoupon } from "./token-one-time";

// ── Service ────────────────────────────────────────────────────────────

export interface Resolved {
    target: Plan & { hidden: boolean };
    /** The catalogue plan id. */
    planId: string;
    /** The Plan row the bill is for: the subscription's own on a same-plan change. */
    row: Plan;
    catalog: Catalog | null;
    sub: CheckoutSub | null;
    addons: HeldAddon[];
    kind: TokenChangeKind;
    /** A yearly plan's packs are their own stream (U16); absent, the plan's. */
    stream?: BillStream;
    /** The bill a paid kind freezes; absent, FIRST without a paid plan, else CHANGE. */
    billKind?: "FIRST" | "CHANGE";
}

/** The bill a paid kind freezes: its kind, stream and cycle, and the holdings on it. */
export function billOf(r: Resolved): {
    kind: "FIRST" | "CHANGE";
    stream: BillStream;
    cycle: "month" | "year";
    addons: HeldAddon[];
} {
    const stream = r.stream ?? "PLAN";
    const cycle =
        stream === "PLAN" && r.target.interval === "year" ? "year" : "month";
    return {
        kind: r.billKind ?? (paidSub(r.sub) ? "CHANGE" : "FIRST"),
        stream,
        cycle,
        // A yearly plan's bill never carries packs: they are the ADDONS stream's (U4).
        addons: cycle === "year" ? [] : r.addons,
    };
}

/** A yearly plan's packs as a checkout of the ADDONS stream: FIRST unless an add-on cycle is running. */
export function addonsResolved(
    r: Pick<Resolved, "target" | "planId" | "row" | "catalog" | "sub">,
    addons: HeldAddon[],
    now: Date,
): Resolved {
    const running =
        (r.sub?.addonPeriodEnd?.getTime() ?? 0) > now.getTime() &&
        r.sub?.billingCycle === "year";
    return {
        ...r,
        addons,
        kind: "CHANGE",
        stream: "ADDONS",
        billKind: running ? "CHANGE" : "FIRST",
    };
}

export type CheckoutSub = Prisma.SubscriptionGetPayload<{
    include: { plan: true; addons: true };
}>;

/** The subscription as checkout reads it, with its plan and add-ons. */
export function readSub(organizationId: string): Promise<CheckoutSub | null> {
    return prisma.subscription.findUnique({
        where: { organizationId },
        include: { plan: true, addons: true },
    });
}

export const paidSub = (sub: CheckoutSub | null) =>
    sub !== null && sub.status !== "CANCELLED" && sub.plan.priceCents > 0;

/** A held add-on as a checkout carries it: a pending removal applied. */
export const heldOf = (sub: CheckoutSub | null): HeldAddon[] =>
    (sub?.addons ?? [])
        .map((a) => ({
            addonId: a.addonId,
            quantity: a.pendingQuantity ?? a.quantity,
        }))
        .filter((a) => a.quantity > 0);

export interface Preview {
    pb: PeriodBill;
    offerEndsOn: IstDay | null;
    refusal: string | null;
    current: SarohMandate | null;
    /** No current token and a setup PENDING: autopay is being set up (`autopayState`). */
    settingUp: boolean;
    hasPhone: boolean;
    steps: number[];
}

export async function resolveChange(
    plans: PlansService,
    ctx: OrganizationContext,
    input: { plan: string; cycle: "month" | "year" },
    now: Date,
): Promise<Resolved> {
    const edition = ctx.edition ?? "INDIA";
    let target = await plans.resolveCatalogue(
        edition,
        input.plan,
        input.cycle,
        now,
    );
    // Free has no cycle to choose: its monthly row.
    if (target.priceCents === 0 && input.cycle !== "month") {
        target = await plans.resolveCatalogue(
            edition,
            input.plan,
            "month",
            now,
        );
    }
    if (!target.active) {
        throw new ConflictException(`${target.name} isn't offered any more.`);
    }
    const sub = await readSub(ctx.organizationId);
    // A hidden plan is sold only to a business already on it (U3).
    if (
        target.hidden &&
        !(sub && sub.status !== "CANCELLED" && sub.plan.key === target.key)
    ) {
        throw new NotFoundException("This plan isn't available.");
    }
    const planId = catalogPlanIdForKey(target.key) ?? input.plan;
    const catalog = await catalogueOfVersion(prisma, target.version);
    if (
        target.interval === "year" &&
        catalog &&
        !planYearlySold(catalog, planId)
    ) {
        throw yearlyNotSold();
    }
    const paid = paidSub(sub);
    // Held packs go with the plan, where the plan offers them.
    const addons = paid
        ? heldOf(sub).filter((a) => {
              const def = catalog?.addons.find((d) => d.id === a.addonId);
              return def !== undefined && addonOfferedOn(def, planId);
          })
        : [];
    const subPlanId = sub ? catalogPlanIdForKey(sub.plan.key) : null;
    const kind = changeKind(
        sub && paid
            ? {
                  paid,
                  planId: subPlanId,
                  pricePaise: sub.plan.priceCents,
                  cycle: sub.billingCycle === "year" ? "year" : "month",
                  addons: heldOf(sub),
              }
            : null,
        {
            planId,
            pricePaise: target.priceCents,
            cycle: target.interval === "year" ? "year" : "month",
            addons,
        },
    );
    // A pack or seat on the plan held keeps the subscription's row.
    const row =
        sub && subPlanId === planId && sub.plan.interval === target.interval
            ? sub.plan
            : target;
    return { target, planId, row, catalog, sub, addons, kind };
}

/** `periodBill` for a paid kind, read-only; and what the chooser needs. */
export function preview(
    organizationId: string,
    r: Resolved,
    couponCode: string | undefined,
    now: Date,
    typedGstin?: string | null,
): Promise<Preview> {
    const shape = billOf(r);
    return prisma.$transaction(async (tx) => {
        const request: BillInputsRequest = {
            organizationId,
            kind: shape.kind,
            stream: shape.stream,
            target: {
                planId: r.planId,
                cycle: shape.cycle,
                addons: shape.addons,
            },
            changeOn: istDayOf(now),
            couponCode,
            now,
        };
        const { input, context } = await billInputsInTx(tx, request);
        const taken =
            request.kind === "FIRST" && context.offerCandidate
                ? await launchOfferTakenInTx(tx, organizationId, now, {
                      typedGstin,
                  })
                : null;
        const offer = input.offer ?? (taken ? null : context.offerCandidate);
        // Y3's packs are quoted before the move: on the plan they move to.
        const plan =
            shape.stream === "ADDONS" && r.catalog
                ? {
                      planId: r.planId,
                      catalog: r.catalog,
                      catalogueVersion: r.row.version,
                  }
                : {};
        const pb = priced(() => periodBill({ ...input, ...plan, offer }));
        const { current, pending } = await currentTokenInTx(tx, organizationId);
        const party = await readBillingParty(tx, organizationId);
        const catalog = await catalogueOfVersion(tx, pb.catalogueVersion);
        return {
            pb,
            offerEndsOn: offer?.endsOn ?? null,
            refusal: taken
                ? pb.currency === "INR"
                    ? OFFER_REFUSED
                    : OFFER_REFUSED_GLOBAL
                : null,
            current,
            settingUp: !current && pending !== null,
            hasPhone: Boolean(nonEmpty(party.profile?.phone)),
            steps: catalog ? autopayStepsOf(catalog) : [],
        };
    });
}

/** Board 11's words while the bank confirms autopay, as the app says them. */
export const SETTING_UP_WORDS =
    "Paid once now. Your bank is confirming autopay. This can take up to a day.";

export async function quoteOf(
    ctx: OrganizationContext,
    r: Resolved,
    input: {
        coupon?: string | null;
        autopay?: AutopayChoice | null;
        /** Typed at checkout, not saved yet: the offer is asked with it as the bill will be. */
        gstin?: string | null;
    },
    now: Date,
): Promise<TokenQuoteView> {
    const party = await readBillingParty(prisma, ctx.organizationId);
    const details = billingDetailsView(party);
    const view: TokenQuoteView = {
        collection: "TOKENS",
        kind: r.kind,
        plan: {
            id: r.planId,
            name: r.target.name,
            version: r.target.version,
        },
        cycle: r.target.interval === "year" ? "year" : "month",
        bill: null,
        next: null,
        collect: null,
        offer: { applied: false, endsOn: null, refusal: null },
        coupon: null,
        effectiveOn: null,
        // DEC-114's list (R33), for a move down: filled below.
        pausesOnMove: [],
        message: null,
        notice: null,
        then: null,
        registeredAddress: details.registeredAddress,
        // A profile is its owner's (R2): only those who change what the business pays see which.
        billingDetails: allows(ctx, "billing:manage")
            ? details.billingDetails
            : { ...details.billingDetails, profile: null },
    };
    if (r.kind === "SCHEDULED") {
        const end = r.sub?.currentPeriodEnd;
        view.effectiveOn = end ? istDayOf(end) : null;
        // As `scheduleChangeInTx` lands it: past a renewal already being collected.
        const collecting = collectingRenewal(
            await openBillsInTx(prisma, ctx.organizationId),
        );
        if (collecting) {
            view.effectiveOn = istDayOf(collecting.cycleEnd);
            view.notice = `Your ${day(istDayOf(collecting.cycleStart))} bill is already being collected, so this applies from ${day(view.effectiveOn)}.`;
        }
        view.message = view.effectiveOn
            ? `From ${day(view.effectiveOn)} you're on ${r.target.name}. Nothing is charged now.`
            : null;
        if (
            view.effectiveOn &&
            r.sub?.billingCycle === "year" &&
            r.target.interval === "month"
        ) {
            // Y4: the merged monthly bill from the year's end, as U8 freezes it (U4 rule 1c).
            const merged = await yearEndBill(
                ctx.organizationId,
                r.target.id,
                now,
            );
            view.bill = billView(merged);
            view.message = `From ${day(view.effectiveOn)} you're on ${r.target.name} monthly.${heldOf(r.sub).length > 0 ? " Your packs join that bill, with credit for their unused days." : ""} Nothing is charged now.`;
        }
    }
    if (r.kind === "TO_FREE") {
        const end = r.sub?.currentPeriodEnd;
        view.effectiveOn =
            end && r.sub?.status !== "PAST_DUE" ? istDayOf(end) : istDayOf(now);
        view.message =
            r.sub?.status === "PAST_DUE"
                ? "You're on Free now. The open bill is cancelled."
                : `${r.sub?.plan.name ?? "Your plan"} stays until ${day(addDays(view.effectiveOn, -1))}, then Free. Nothing more is charged.`;
    }
    if ((r.kind === "SCHEDULED" || r.kind === "TO_FREE") && view.effectiveOn) {
        view.pausesOnMove = await pausesOn(
            ctx.organizationId,
            r.planId,
            view.effectiveOn,
            now,
        );
    }
    if (
        r.kind !== "NEW" &&
        r.kind !== "UPGRADE" &&
        r.kind !== "CHANGE" &&
        r.kind !== "YEARLY"
    ) {
        return view;
    }
    const shape = billOf(r);
    const typed = input.coupon?.trim() ? input.coupon.trim() : undefined;
    const coupon = await typedCoupon(ctx.organizationId, typed, shape.kind);
    const couponFirstOnly = coupon.refused;
    const p = await preview(
        ctx.organizationId,
        r,
        coupon.code,
        now,
        input.gstin,
    );
    const { pb } = p;
    view.bill = billView(pb);
    const from = postOfferFrom(pb, p.offerEndsOn);
    view.next = {
        renewalOn: pb.period.cycleEnd,
        renewalTotalPaise: pb.next.renewalTotalPaise,
        postOfferFrom: from,
        postOfferTotalPaise: from ? pb.next.postOfferTotalPaise : null,
    };
    view.offer = {
        applied: pb.applied.offer,
        endsOn: pb.applied.offer ? p.offerEndsOn : null,
        refusal: p.refusal,
    };
    if (typed) {
        view.coupon = {
            code: typed,
            applied: !couponFirstOnly && pb.applied.coupon,
            why: couponFirstOnly ? COUPON_FIRST_ONLY : null,
        };
    }
    // Y3: a monthly plan's packs move to their own monthly bill, paid next in this visit.
    const was =
        r.sub && paidSub(r.sub)
            ? r.sub.billingCycle === "year"
                ? "year"
                : "month"
            : "NONE";
    if (shape.cycle === "year" && was === "month" && r.addons.length > 0) {
        view.then = await quoteOf(
            ctx,
            addonsResolved(r, r.addons, now),
            { autopay: input.autopay },
            now,
        );
    }
    try {
        const c = chooseOneTimeCollection({
            bill: pb,
            kind: shape.kind,
            autopay: input.autopay ?? "UPI",
            current: p.current,
            hasPhone: p.hasPhone,
            steps: p.steps,
        });
        view.collect = {
            by: c.collectBy,
            stepPaise: c.stepPaise,
            reason: c.reason,
            problem: null,
            settingUp: c.reason === "AUTOPAY_OFF" && p.settingUp,
        };
        view.message = view.collect.settingUp
            ? SETTING_UP_WORDS
            : (oneTimeWords(
                  c,
                  pb,
                  was,
                  view.then?.bill?.totals.totalPaise ?? null,
              ) ?? collectWords(c, pb, p.steps[p.steps.length - 1] ?? null));
    } catch (error) {
        if (!(error instanceof CheckoutRefused)) throw error;
        view.collect = {
            by: "SETUP",
            stepPaise: null,
            reason: null,
            problem: CARD_NEEDS_PHONE,
            settingUp: false,
        };
    }
    return view;
}

/** After a yearly plan's bill: its held packs with no add-on cycle running, quoted as their FIRST bill. */
export async function packsNext(
    ctx: OrganizationContext,
    now: Date,
): Promise<{ kind: "ADDONS"; quote: TokenQuoteView } | null> {
    const sub = await readSub(ctx.organizationId);
    const held = heldOf(sub);
    const planId = sub ? catalogPlanIdForKey(sub.plan.key) : null;
    if (
        !sub ||
        !planId ||
        held.length === 0 ||
        (sub.addonPeriodEnd?.getTime() ?? 0) > now.getTime()
    ) {
        return null;
    }
    const r = addonsResolved(
        {
            target: { ...sub.plan, hidden: false },
            planId,
            row: sub.plan,
            catalog: await catalogueOfVersion(prisma, sub.plan.version),
            sub,
        },
        held,
        now,
    );
    return { kind: "ADDONS", quote: await quoteOf(ctx, r, {}, now) };
}

/**
 * What the plan moved to pauses on the day it starts (R33, DEC-114), as the
 * move's dialog counts it. Nothing when plan limits aren't enforced. A
 * measure that can't be read leaves the list out: the move itself and the
 * 7-day notice (`move-down-notice.ts`) still say it.
 */
async function pausesOn(
    organizationId: string,
    planId: string,
    on: IstDay,
    now: Date,
): Promise<string[]> {
    try {
        const measure = await overLimit.previewOnPlan(
            organizationId,
            planId,
            istStartOf(on),
            now,
        );
        return measure ? pauseCounts(summaryOf(measure)) : [];
    } catch (error) {
        new Logger("TokenQuote").warn(
            `saroh_quote_pauses_unread org=${organizationId}: ${error instanceof Error ? error.name : "unknown"}`,
        );
        return [];
    }
}
