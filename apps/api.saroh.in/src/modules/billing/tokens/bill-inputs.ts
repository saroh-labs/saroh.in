/**
 * What `periodBill` is given, read for the token path (billing map U4): the
 * one place that reads the catalogue, overrides, the offer stamp, coupons,
 * adjustments, held add-ons and the bill a change credits. Read-only and
 * lock-free: the caller (`freezeBillInTx`, the next-bill read, the admin
 * preview) holds whatever locks it needs.
 */
import { ConflictException } from "@nestjs/common";
import type { Prisma } from "@saroh/database";
import { liveCatalogueVersion } from "@saroh/database";
import { editionProfile } from "@saroh/edition";
import type { Catalog, Override } from "@saroh/pricing-catalog";
import {
    catalogPlanIdForKey,
    catalogPlanKey,
    isLive,
    offerEligible,
    priceOverridePaise,
    validateCatalog,
} from "@saroh/pricing-catalog";

import { stateCode } from "../../invoices/gst-states";
import {
    hadPaidPlanOrLaunchOffer,
    LAUNCH_OFFER_USED_ELSEWHERE,
} from "../../pricing/coupons.service";
import { LAUNCH_OFFER_REASON } from "../../waitlist/launch-offer";
import type { IstDay } from "../bill-dates";
import {
    addMonthsAnchored,
    dayOf,
    istDayOf,
    istStartOf,
    offerEndFor,
} from "../bill-dates";
import type { BillSupply, CreditedBill, PeriodBillInput } from "../period-bill";
import { periodBillSchema } from "../period-bill";
import { sarohSupply } from "../saroh-invoice-terms";
import { sarohSeller } from "../saroh-seller";
import type { BillKind, BillStream } from "./values";

type Tx = Prisma.TransactionClient;

export interface BillInputsRequest {
    organizationId: string;
    kind: BillKind;
    stream: BillStream;
    /** FIRST and CHANGE: what the business is moving to. */
    target?: {
        planId: string;
        cycle: "month" | "year";
        addons: { addonId: string; quantity: number }[];
    };
    /** FIRST and CHANGE: the day it starts; today when absent. */
    changeOn?: IstDay;
    couponCode?: string;
    /**
     * A RENEWAL quoted as if this Plan row were pending (U16 Y4's quote of
     * the year-end merge before the move is written). Never on a freeze.
     */
    pendingPlanId?: string;
    /** REBILL: the bill it bills again. */
    rebillOf?: string;
    now: Date;
}

export interface BillInputsContext {
    subscriptionId: string;
    planRowId: string;
    billingProfileId: string | null;
    /** FIRST: the launch offer a hold would take, when the business may have it. */
    offerCandidate: { offerId: string; endsOn: IstDay } | null;
    couponId: string | null;
    /** The year-end merge's credit dropped: the ADDONS bill's supply isn't the profile's. */
    creditDropped: null | "SUPPLY_CHANGED";
}

/**
 * When a typed coupon taken on this bill ends (exclusive): `months` cycles
 * on, stamped at capture as `PricingCouponRedemption.endsAt`.
 */
export function typedCouponEndsOn(
    bill: {
        cycleStart: IstDay;
        cycle: "month" | "year";
        stream: BillStream;
        anchorDay: number;
    },
    months: number,
): IstDay {
    // shortcut: a yearly coupon is "months' worth" off the first year, so it lives that year.
    const yearly = bill.cycle === "year" && bill.stream === "PLAN";
    return addMonthsAnchored(
        bill.cycleStart,
        yearly ? 12 : months,
        bill.anchorDay,
    );
}

/** A `@db.Date` column as the IST day it holds. */
const dayColumn = (d: Date): IstDay => d.toISOString().slice(0, 10);

async function catalogueOf(tx: Tx, version: number): Promise<Catalog> {
    const row = await tx.pricingCatalogVersion.findUniqueOrThrow({
        where: { version },
        select: { catalog: true },
    });
    const parsed = validateCatalog(row.catalog);
    if (!parsed.ok) {
        throw new Error(`Catalogue version ${version} doesn't parse`);
    }
    return parsed.catalog;
}

async function liveRowInTx(
    tx: Tx,
    edition: "INDIA" | "GLOBAL",
    planId: string,
    cycle: "month" | "year",
    now: Date,
) {
    const live = await liveCatalogueVersion(tx, edition, now);
    const row = live
        ? await tx.plan.findUnique({
              where: {
                  key_version_interval: {
                      key: catalogPlanKey(planId),
                      version: live.version,
                      interval: cycle,
                  },
              },
          })
        : null;
    if (!row) {
        throw new ConflictException({
            message: `There's no plan "${planId}" to buy.`,
            details: { field: "plan" },
        });
    }
    return row;
}

const supplyOf = (b: {
    taxType: string;
    placeOfSupply: string | null;
    billToState: string | null;
    billToGstin: string | null;
}): BillSupply => ({
    taxType: b.taxType as BillSupply["taxType"],
    placeOfSupply: b.placeOfSupply,
    billToState: b.billToState,
    billToGstin: b.billToGstin,
});

const sameSupply = (a: BillSupply, b: BillSupply) =>
    a.taxType === b.taxType &&
    a.placeOfSupply === b.placeOfSupply &&
    a.billToState === b.billToState &&
    a.billToGstin === b.billToGstin;

/**
 * The latest PAID bill of `stream` whose cycle contains `day` and that no
 * live bill credits yet, as `periodBill` credits it. A pack's CHANGE bill
 * can start the same day as the FIRST bill it credits, so `cycleStart`
 * alone can pick the FIRST bill, already credited (SarohBill_credited_once).
 * An OPEN bill's credit doesn't count: a freeze voids the open one first,
 * and a quote must read the same bill the freeze will.
 */
async function creditedInTx(
    tx: Tx,
    organizationId: string,
    stream: BillStream,
    day: IstDay,
): Promise<(CreditedBill & { anchorDay: number }) | null> {
    const at = new Date(`${day}T00:00:00.000Z`);
    const bill = await tx.sarohBill.findFirst({
        where: {
            organizationId,
            stream,
            status: "PAID",
            cycleStart: { lte: at },
            cycleEnd: { gt: at },
            creditedBy: { none: { status: "PAID" } },
        },
        orderBy: [
            { cycleStart: "desc" },
            { paidAt: "desc" },
            { createdAt: "desc" },
        ],
        include: { sarohInvoice: { select: { id: true, number: true } } },
    });
    if (!bill?.sarohInvoice) return null;
    const frozen = periodBillSchema.parse(bill.bill);
    return {
        billId: bill.id,
        invoiceId: bill.sarohInvoice.id,
        invoiceNumber: bill.sarohInvoice.number,
        stream: bill.stream as BillStream,
        cycle: bill.cycle as "month" | "year",
        cycleStart: dayColumn(bill.cycleStart),
        cycleEnd: dayColumn(bill.cycleEnd),
        creditBasis: frozen.creditBasis,
        supply: supplyOf(bill),
        anchorDay: bill.anchorDay,
    };
}

/** `periodBill`'s input for one bill of the business, and what the freeze needs beside it. */
export async function billInputsInTx(
    tx: Tx,
    request: BillInputsRequest,
): Promise<{ input: PeriodBillInput; context: BillInputsContext }> {
    const { organizationId, kind, stream, now } = request;
    const org = await tx.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: {
            edition: true,
            billingProfile: {
                select: { id: true, gstin: true, gstState: true },
            },
        },
    });
    const edition = org.edition;
    const sub = await tx.subscription.findUniqueOrThrow({
        where: { organizationId },
        include: { plan: true, pendingPlan: true, addons: true },
    });
    const held = sub.addons.map((a) => ({
        addonId: a.addonId,
        quantity: a.pendingQuantity ?? a.quantity,
    }));
    const seller = sarohSeller();
    const today = istDayOf(now);

    const rebill = request.rebillOf
        ? await tx.sarohBill.findFirstOrThrow({
              where: { id: request.rebillOf, organizationId },
              include: { plan: true },
          })
        : null;

    // The plan row, cycle start and anchor of this kind of bill.
    let row = sub.plan;
    let addons = held;
    let cycleStart: IstDay;
    let anchorDay: number;
    let merge = false;
    if (kind === "FIRST" || kind === "CHANGE") {
        const target = request.target;
        if (!target) throw new Error(`A ${kind} bill needs its target`);
        // A yearly plan's packs, and a pack or seat on the plan held, keep the subscription's row.
        const samePlan =
            stream === "ADDONS" ||
            (kind === "CHANGE" &&
                catalogPlanIdForKey(sub.plan.key) === target.planId &&
                sub.plan.interval === target.cycle);
        row = samePlan
            ? sub.plan
            : await liveRowInTx(tx, edition, target.planId, target.cycle, now);
        addons = target.addons;
        cycleStart = request.changeOn ?? today;
        anchorDay = dayOf(cycleStart);
    } else if (kind === "REBILL") {
        if (!rebill) throw new Error("A REBILL bill needs the bill it rebills");
        row = rebill.plan;
        const frozen = periodBillSchema.parse(rebill.bill);
        addons = frozen.lines
            .filter((l) => l.kind === "CHARGE" && l.ref !== "plan")
            .map((l) => ({ addonId: l.ref, quantity: l.quantity }));
        cycleStart = dayColumn(rebill.cycleStart);
        anchorDay = rebill.anchorDay;
    } else if (stream === "ADDONS") {
        if (!sub.addonPeriodEnd || !sub.addonAnchorDay) {
            throw new Error("No add-on cycle to renew");
        }
        cycleStart = istDayOf(sub.addonPeriodEnd);
        anchorDay = sub.addonAnchorDay;
    } else {
        if (!sub.currentPeriodEnd || !sub.anchorDay) {
            throw new Error("No plan cycle to renew");
        }
        const pending = request.pendingPlanId
            ? await tx.plan.findUniqueOrThrow({
                  where: { id: request.pendingPlanId },
              })
            : sub.pendingPlan;
        row = pending ?? sub.plan;
        // Rule 1c: a monthly row waiting on a yearly plan ends the year in one merged bill.
        merge =
            sub.billingCycle === "year" &&
            pending !== null &&
            pending.interval === "month";
        cycleStart = istDayOf(sub.currentPeriodEnd);
        anchorDay = sub.anchorDay;
        if (row.interval === "year") addons = [];
    }
    const planId = catalogPlanIdForKey(row.key);
    if (!planId) throw new Error(`Plan row ${row.id} isn't a catalogue plan`);
    const catalog = await catalogueOf(tx, row.version);
    const cycle: "month" | "year" =
        stream === "ADDONS" || row.interval === "year" ? "year" : "month";

    // Overrides: a live custom price at the cycle start; never a launch-offer plan.
    const overrides = await tx.entitlementOverride.findMany({
        where: { organizationId, kind: { in: ["price", "plan"] } },
    });
    const start = istStartOf(cycleStart);
    if (
        sub.collection === "TOKENS" &&
        overrides.some(
            (o) =>
                o.kind === "plan" &&
                o.reason === LAUNCH_OFFER_REASON &&
                isLive(o as Override, start),
        )
    ) {
        throw new Error(
            "ASSERT_NO_PLAN_OFFER: a TOKENS business has a launch-offer plan override",
        );
    }
    const priceOverride = priceOverridePaise(overrides as Override[], start);

    // The profile's supply now (an export abroad).
    const profile = org.billingProfile;
    const profileSupply: BillSupply =
        editionProfile(edition).sarohPlanMoney.tax === "none"
            ? {
                  taxType: "EXPORT",
                  placeOfSupply: null,
                  billToState: null,
                  billToGstin: null,
              }
            : (() => {
                  const gstin = profile?.gstin?.trim()
                      ? profile.gstin.trim()
                      : null;
                  const s = sarohSupply({
                      billToState: null,
                      billToGstin: gstin,
                      profileState: profile?.gstState ?? null,
                      sellerState: seller.state,
                  });
                  return {
                      taxType: s.taxType,
                      placeOfSupply: s.placeOfSupply,
                      billToState:
                          stateCode(gstin?.slice(0, 2)) ??
                          stateCode(profile?.gstState) ??
                          null,
                      billToGstin: gstin,
                  };
              })();

    // What it credits, and so its supply.
    let credited: CreditedBill | null = null;
    let creditDropped: BillInputsContext["creditDropped"] = null;
    let supply = profileSupply;
    if (kind === "CHANGE") {
        const found = await creditedInTx(
            tx,
            organizationId,
            stream,
            cycleStart,
        );
        if (found) {
            const { anchorDay: creditedAnchor, ...rest } = found;
            credited = rest;
            supply = found.supply;
            // Rule 1a keeps the paid year's end, so it keeps that year's anchor too.
            if (
                stream === "PLAN" &&
                cycle === "year" &&
                found.cycle === "year"
            ) {
                anchorDay = creditedAnchor;
            }
        }
    } else if (merge) {
        credited = await creditedInTx(tx, organizationId, "ADDONS", cycleStart);
        if (credited && !sameSupply(credited.supply, profileSupply)) {
            // R4: a credit never mixes places of supply.
            credited = null;
            creditDropped = "SUPPLY_CHANGED";
        }
    } else if (rebill) {
        supply = supplyOf(rebill);
    }

    // The offer stamp; for a FIRST bill, the offer a hold could take.
    const offer =
        sub.offerId && sub.offerEndsAt
            ? { offerId: sub.offerId, endsOn: dayColumn(sub.offerEndsAt) }
            : null;
    // A yearly plan's packs never take an offer of their own: only the plan's stamp (rule 3).
    const offerCandidate =
        kind === "FIRST" &&
        stream === "PLAN" &&
        !offer &&
        catalog.offer &&
        offerEligible(catalog.offer, cycleStart)
            ? {
                  offerId: catalog.offer.id,
                  endsOn: offerEndFor(cycleStart, catalog.offer.months),
              }
            : null;

    // A typed coupon (held for this bill), else the stamped one.
    let coupon: PeriodBillInput["coupon"] = null;
    if (request.couponCode) {
        const typed = await tx.pricingCoupon.findUnique({
            where: { code: request.couponCode.trim().toUpperCase() },
        });
        if (!(
            typed?.edition === edition &&
            typed.active &&
            !typed.archivedAt &&
            (typed.expiresAt?.getTime() ?? Infinity) > now.getTime()
        )) {
            throw new ConflictException({
                message: `Coupon ${request.couponCode} can't be used.`,
                details: { field: "coupon" },
            });
        }
        // An automatic coupon's code typed: the old path's rule, first paid plan only (F8).
        if (typed.automatic && kind === "FIRST") {
            const had = await hadPaidPlanOrLaunchOffer(organizationId);
            if (had) {
                throw new ConflictException({
                    message:
                        had === "other"
                            ? LAUNCH_OFFER_USED_ELSEWHERE
                            : `Coupon ${typed.code} is for businesses starting their first paid plan.`,
                    details: { field: "coupon" },
                });
            }
        }
        coupon = {
            couponId: typed.id,
            planIds: typed.planIds,
            percentOff: typed.percentOff,
            discountPaise: typed.discountPaise,
            months: typed.months,
            endsOn: typedCouponEndsOn(
                { cycleStart, cycle, stream, anchorDay },
                typed.months,
            ),
        };
    } else {
        const stamped = await tx.pricingCouponRedemption.findFirst({
            where: { organizationId, endsAt: { not: null } },
            orderBy: { createdAt: "desc" },
            include: { coupon: true },
        });
        if (stamped?.endsAt) {
            coupon = {
                couponId: stamped.couponId,
                planIds: stamped.coupon.planIds,
                percentOff: stamped.coupon.percentOff,
                discountPaise: stamped.coupon.discountPaise,
                months: stamped.coupon.months,
                endsOn: dayColumn(stamped.endsAt),
            };
        }
    }

    // Admin adjustments not yet claimed, for this cycle, in the edition's money.
    // A REBILL bills the paid bill again and takes none: they wait for the next renewal (U9).
    const adjustments =
        kind === "REBILL"
            ? []
            : await tx.sarohBillAdjustment.findMany({
                  where: {
                      organizationId,
                      billId: null,
                      consumedAt: null,
                      cancelledAt: null,
                      currency: catalog.currency,
                      OR: [
                          { notBeforeCycleStart: null },
                          {
                              notBeforeCycleStart: {
                                  lte: new Date(`${cycleStart}T00:00:00.000Z`),
                              },
                          },
                      ],
                  },
                  orderBy: { createdAt: "asc" },
              });

    const plan = catalog.plans.find((p) => p.id === planId);
    return {
        input: {
            kind,
            stream,
            edition,
            catalog,
            catalogueVersion: row.version,
            planId,
            cycle,
            priceOverridePaise: priceOverride,
            addons,
            offer,
            coupon,
            cycleStart,
            anchorDay,
            credited,
            adjustments: adjustments.map((a) => ({
                id: a.id,
                direction: a.direction as "CREDIT" | "CHARGE",
                amountPaise: a.amountPaise,
                currency: a.currency,
            })),
            supply,
            sac: seller.sac,
            names: {
                plan: plan?.name ?? row.name,
                addons: Object.fromEntries(
                    catalog.addons.map((a) => [a.id, a.name]),
                ),
            },
        },
        context: {
            subscriptionId: sub.id,
            planRowId: row.id,
            billingProfileId: profile?.id ?? null,
            offerCandidate,
            couponId: coupon?.couponId ?? null,
            creditDropped,
        },
    };
}
