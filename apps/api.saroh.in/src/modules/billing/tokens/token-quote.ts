/**
 * What a token checkout change is and what it would cost (billing map U7):
 * the plan and holdings asked for, read against the business, and the
 * quote the checkout shows before anything is frozen. Read-only.
 */
import { ConflictException, NotFoundException } from "@nestjs/common";
import type { Plan, Prisma, SarohMandate } from "@saroh/database";
import { prisma } from "@saroh/database";
import type { Catalog } from "@saroh/pricing-catalog";
import {
    addonOfferedOn,
    autopayStepsOf,
    catalogPlanIdForKey,
} from "@saroh/pricing-catalog";

import type { OrganizationContext } from "../../../common/types/organization-context";
import { allows } from "../../organizations/organization-policy";
import type { IstDay } from "../bill-dates";
import { addDays, istDayOf } from "../bill-dates";
import { nonEmpty, readBillingParty } from "../billing-details";
import { billingDetailsView } from "../checkout-party";
import { catalogueOfVersion } from "../offers";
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
    chooseCheckoutCollection,
    collectWords,
    COUPON_FIRST_ONLY,
    day,
    HandToOneTime,
    OFFER_REFUSED,
    postOfferFrom,
    priced,
    yearlyNotHere,
} from "./token-checkout-rules";
import { currentTokenInTx } from "./tokens";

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
): Promise<Preview> {
    return prisma.$transaction(async (tx) => {
        const request: BillInputsRequest = {
            organizationId,
            kind: r.kind === "NEW" ? "FIRST" : "CHANGE",
            stream: "PLAN",
            target: { planId: r.planId, cycle: "month", addons: r.addons },
            changeOn: istDayOf(now),
            couponCode,
            now,
        };
        const { input, context } = await billInputsInTx(tx, request);
        const taken =
            request.kind === "FIRST" && context.offerCandidate
                ? await launchOfferTakenInTx(tx, organizationId, now)
                : null;
        const offer = input.offer ?? (taken ? null : context.offerCandidate);
        const pb = priced(() => periodBill({ ...input, offer }));
        const { current } = await currentTokenInTx(tx, organizationId);
        const party = await readBillingParty(tx, organizationId);
        const catalog = await catalogueOfVersion(tx, pb.catalogueVersion);
        return {
            pb,
            offerEndsOn: offer?.endsOn ?? null,
            refusal: taken ? OFFER_REFUSED : null,
            current,
            hasPhone: Boolean(nonEmpty(party.profile?.phone)),
            steps: catalog ? autopayStepsOf(catalog) : [],
        };
    });
}

export async function quoteOf(
    ctx: OrganizationContext,
    r: Resolved,
    input: { coupon?: string | null; autopay?: AutopayChoice | null },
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
        // shortcut: the DEC-114 list (R33) is U11's to show; empty until it reads the over-limit measure.
        pausesOnMove: [],
        message: null,
        registeredAddress: details.registeredAddress,
        // A profile is its owner's (R2): only those who change what the business pays see which.
        billingDetails: allows(ctx, "billing:manage")
            ? details.billingDetails
            : { ...details.billingDetails, profile: null },
    };
    if (r.kind === "SCHEDULED") {
        const end = r.sub?.currentPeriodEnd;
        view.effectiveOn = end ? istDayOf(end) : null;
        view.message = view.effectiveOn
            ? `From ${day(view.effectiveOn)} you're on ${r.target.name}. Nothing is charged now.`
            : null;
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
    if (r.kind !== "NEW" && r.kind !== "UPGRADE" && r.kind !== "CHANGE") {
        return view;
    }
    const typed = input.coupon?.trim() ? input.coupon.trim() : undefined;
    const couponFirstOnly = typed !== undefined && r.kind !== "NEW";
    const p = await preview(
        ctx.organizationId,
        r,
        couponFirstOnly ? undefined : typed,
        now,
    );
    const { pb } = p;
    view.bill = {
        lines: pb.lines.map((l) => ({
            kind: l.kind,
            description: l.description,
            amountPaise: l.amountPaise,
        })),
        totals: pb.totals,
        cycleStart: pb.period.cycleStart,
        cycleLast: addDays(pb.period.cycleEnd, -1),
    };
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
    try {
        const c = chooseCheckoutCollection({
            bill: pb,
            kind: r.kind === "NEW" ? "FIRST" : "CHANGE",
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
        };
        view.message = collectWords(c, pb, p.steps[p.steps.length - 1] ?? null);
    } catch (error) {
        if (error instanceof HandToOneTime) throw yearlyNotHere();
        if (!(error instanceof CheckoutRefused)) throw error;
        view.collect = {
            by: "SETUP",
            stepPaise: null,
            reason: null,
            problem: CARD_NEEDS_PHONE,
        };
    }
    return view;
}

/**
 * Before any paid bill (DEC-068): the business may start a charge, and
 * who it bills is whole, with what was missing saved to its profile.
 * Returns the profile's id.
 */
