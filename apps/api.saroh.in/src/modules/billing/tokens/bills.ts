/**
 * Saroh's bill rows on the token path (billing map U4): freezing a bill
 * once under the business's locks, and the moves an OPEN bill can make —
 * void, expire, lapse, re-freeze. Callers (checkout U7, renewal U8, events
 * U9, admin U10) only orchestrate; the bill itself is `periodBill`'s.
 *
 * Lock order (README): `offer-payer:*` → coupon → `billing-cycle` →
 * Subscription → SarohBill → adjustments → charges. No provider call here.
 */
import { ConflictException } from "@nestjs/common";
import type { Prisma, SarohBill, SarohCharge } from "@saroh/database";
import { outsideOrgContext, prisma } from "@saroh/database";

import { dayWords } from "../../../common/words-format";
import { addDays, istStartOf } from "../bill-dates";
import { raiseBillingActionInTx } from "../billing-actions";
import { takeCouponPlaceInTx } from "../coupon-checkout";
import { holdPayerOffersInTx } from "../offers";
import type { PeriodBill } from "../period-bill";
import { periodBill, periodBillSchema } from "../period-bill";
import { offerHeld, samePayer, tokenOfferHolders } from "../same-payer";
import { SAROH_TIMEZONE } from "../saroh-invoice-terms";
import { holdXactLock } from "../xact-lock";
import type { BillInputsRequest } from "./bill-inputs";
import { billInputsInTx } from "./bill-inputs";
import { chargeInFlight } from "./bill-state";
import { enqueueTokenSettleInTx } from "./token-job-queue";
import type { BillCollectBy, ChargeKind, PayLinkReason } from "./values";
import { billChargeKey } from "./values";

type Tx = Prisma.TransactionClient;

const MINUTE_MS = 60 * 1000;

/** The advisory lock every bill write of one business takes, after the payer and coupon locks. */
export const billingCycleLock = (organizationId: string): string =>
    `billing-cycle:${organizationId}`;

/** 409: a renewal is being collected; a change waits until it settles. */
export class RenewalInFlight extends ConflictException {
    constructor(readonly renewalOn: string) {
        super({
            message: `Your renewal is being collected. Try again after ${dayWords(istStartOf(renewalOn), SAROH_TIMEZONE)}.`,
            details: { reason: "renewal-in-flight", date: renewalOn },
        });
    }
}

/** 409: a bill to pay (or a payment due) comes first. */
export class OpenBillFirst extends ConflictException {
    constructor() {
        super({
            message: "Pay the bill that's open first, then change your plan.",
            details: { reason: "open-bill-first" },
        });
    }
}

/** A bill can't be voided while its charge is with the provider. */
export class ChargeInFlight extends ConflictException {
    constructor(readonly billId: string) {
        super({
            message: "This bill is being collected and can't be changed now.",
            details: { reason: "charge-in-flight" },
        });
    }
}

/** Another bill claimed an adjustment first: retry the freeze. */
export class AdjustmentRace extends Error {
    readonly retryable = true;
    constructor() {
        super("An adjustment was claimed by another bill; freeze again");
        this.name = "AdjustmentRace";
    }
}

/** How a frozen bill is collected: the caller's pure decision. */
export interface CollectionChoice {
    collectBy: BillCollectBy;
    payLinkReason?: PayLinkReason | null;
    mandateId?: string | null;
    payBy?: Date | null;
    dueAt?: Date | null;
    expiresAt?: Date | null;
    /** AUTOPAY renewals frozen at T-7: no charge row yet (U8 writes it at T-2). */
    deferCharge?: boolean;
}
export type ChooseCollection = (bill: PeriodBill) => CollectionChoice;

export type OfferRefusalRule =
    "SAME_OWNER" | "SAME_BILLING_PERSON" | "SAME_GSTIN";

export interface FreezeResult {
    status: "FROZEN" | "EXISTS";
    bill: SarohBill;
    charge: SarohCharge | null;
    periodBill: PeriodBill;
    offerRefusal: { rule: OfferRefusalRule } | null;
}

const CHARGE_KIND: Partial<Record<BillCollectBy, ChargeKind>> = {
    SETUP: "SETUP",
    ONE_TIME: "ONE_TIME",
    AUTOPAY: "RENEWAL_DEBIT",
};

const dayColumn = (day: string) => new Date(`${day}T00:00:00.000Z`);

/** The bill's columns from its PeriodBill: totals and supply copied, the whole kept as `bill`. */
export function billColumns(pb: PeriodBill) {
    const t = pb.totals;
    return {
        stream: pb.stream,
        kind: pb.kind,
        edition: pb.edition,
        currency: pb.currency,
        catalogueVersion: pb.catalogueVersion,
        engineVersion: pb.v,
        cycle: pb.cycle,
        cycleStart: dayColumn(pb.period.cycleStart),
        cycleEnd: dayColumn(pb.period.cycleEnd),
        anchorDay: pb.period.anchorDay,
        bill: pb as unknown as Prisma.InputJsonValue,
        subtotalPaise: t.subtotalPaise,
        discountPaise: t.discountPaise,
        creditPaise: t.creditPaise,
        taxablePaise: t.taxablePaise,
        cgstPaise: t.cgstPaise,
        sgstPaise: t.sgstPaise,
        igstPaise: t.igstPaise,
        taxPaise: t.taxPaise,
        totalPaise: t.totalPaise,
        taxType: pb.supply.taxType,
        placeOfSupply: pb.supply.placeOfSupply,
        billToState: pb.supply.billToState,
        billToGstin: pb.supply.billToGstin,
    };
}

/** The rebilled bill's frozen PeriodBill as a REBILL; its adjustments aren't claimed again. */
async function rebilledInTx(
    tx: Tx,
    organizationId: string,
    billId: string,
): Promise<PeriodBill> {
    const was = await tx.sarohBill.findFirstOrThrow({
        where: { id: billId, organizationId },
        select: { bill: true },
    });
    const frozen = periodBillSchema.parse(was.bill);
    return {
        ...frozen,
        kind: "REBILL",
        applied: {
            ...frozen.applied,
            adjustmentIds: [],
            deferredAdjustmentIds: [],
        },
    };
}

/** Freeze one bill. See the U4 spec's steps; callers hold no locks of their own. */
export async function freezeBillInTx(
    tx: Tx,
    request: BillInputsRequest,
    chooseCollection: ChooseCollection,
): Promise<FreezeResult> {
    const { organizationId, kind, stream, now } = request;
    const checkout = kind === "FIRST" || kind === "CHANGE";

    // 1. The payer's locks, then the coupon's place.
    if (kind === "FIRST" || request.couponCode) {
        await holdPayerOffersInTx(tx, organizationId, false, now);
    }
    if (request.couponCode) {
        const coupon = await tx.pricingCoupon.findUnique({
            where: { code: request.couponCode.trim().toUpperCase() },
            select: { id: true, code: true, maxRedemptions: true },
        });
        if (coupon) await takeCouponPlaceInTx(tx, coupon, organizationId, now);
    }
    // 2–3.
    await holdXactLock(tx, billingCycleLock(organizationId));
    const rows = await tx.$queryRaw<{ id: string; status: string }[]>`
        SELECT "id", "status" FROM "Subscription" WHERE "organizationId" = ${organizationId} FOR UPDATE`;
    if (rows.length === 0) {
        throw new Error(`No subscription for ${organizationId}`);
    }
    const sub = rows[0];

    // 4. Once per payer, asked again under the locks.
    const refusal =
        kind === "FIRST"
            ? await launchOfferTakenInTx(tx, organizationId, now)
            : null;

    // 5. A change waits for a renewal being collected, and for a bill to pay.
    if (checkout) {
        const open = await tx.sarohBill.findMany({
            where: { organizationId, status: "OPEN" },
            include: { charges: true },
            orderBy: { createdAt: "asc" },
        });
        const collecting = open.find((b) => b.charges.some(chargeInFlight));
        if (collecting) {
            throw new RenewalInFlight(
                collecting.cycleStart.toISOString().slice(0, 10),
            );
        }
        const owed = open.some(
            (b) =>
                b.kind !== "FIRST" &&
                b.kind !== "CHANGE" &&
                b.charges.some(
                    (c) => c.kind === "PAY_LINK" && c.status === "ORDERED",
                ),
        );
        if (owed || sub.status === "PAST_DUE") throw new OpenBillFirst();
        for (const b of open) {
            const earlierCheckout = b.kind === "FIRST" || b.kind === "CHANGE";
            if (!earlierCheckout && b.stream !== stream) continue;
            await voidBillInTx(
                tx,
                b.id,
                earlierCheckout ? "REFROZEN" : "CHANGE_OPENED",
                now,
            );
        }
    }

    // 6. (A second run of the renewal job finds the bill it froze.)
    const { input, context } = await billInputsInTx(tx, request);
    if (kind === "RENEWAL") {
        const existing = await tx.sarohBill.findFirst({
            where: {
                organizationId,
                stream,
                kind: "RENEWAL",
                cycleStart: dayColumn(input.cycleStart),
                status: { in: ["OPEN", "PAID"] },
            },
            include: { charges: { orderBy: { attempt: "desc" }, take: 1 } },
        });
        if (existing) {
            const { charges, ...bill } = existing;
            return {
                status: "EXISTS",
                bill,
                charge: charges[0] ?? null,
                periodBill: periodBillSchema.parse(bill.bill),
                offerRefusal: null,
            };
        }
    }

    const hold =
        context.offerCandidate && !refusal ? context.offerCandidate : null;
    // A lost dispute bills the frozen bill again as it was (U8): same period, lines, totals and credit.
    const pb = request.rebillOf
        ? await rebilledInTx(tx, organizationId, request.rebillOf)
        : periodBill({ ...input, offer: input.offer ?? hold });
    const choice = chooseCollection(pb);

    // 7.
    const bill = await tx.sarohBill.create({
        data: {
            organizationId,
            subscriptionId: context.subscriptionId,
            planId: context.planRowId,
            billingProfileId: context.billingProfileId,
            ...billColumns(pb),
            collectBy: choice.collectBy,
            payLinkReason: choice.payLinkReason ?? null,
            payBy: choice.payBy ?? null,
            dueAt: choice.dueAt ?? null,
            expiresAt:
                choice.expiresAt ??
                (checkout
                    ? new Date(
                          istStartOf(
                              addDays(pb.period.cycleStart, 1),
                          ).getTime() +
                              30 * MINUTE_MS,
                      )
                    : null),
            creditedBillId: input.credited?.billId ?? null,
            holdsOfferId: hold?.offerId ?? null,
            couponId: request.couponCode ? context.couponId : null,
        },
    });
    if (context.creditDropped) {
        await raiseBillingActionInTx(tx, {
            organizationId,
            code: "saroh_bill_supply_changed",
            refs: { bill: bill.id },
            note: `The payer's GSTIN or state changed since the add-on bill this year-end bill would credit, so bill ${bill.id} has no credit for the add-ons' unused days (a credit never mixes places of supply). Add it as a credit adjustment if it is owed.`,
            dedupeKey: `saroh_bill_supply_changed:bill:${bill.id}`,
        });
    }

    // 8.
    const ids = pb.applied.adjustmentIds;
    if (ids.length > 0) {
        const claimed = await tx.sarohBillAdjustment.updateMany({
            where: {
                id: { in: ids },
                organizationId,
                billId: null,
                consumedAt: null,
                cancelledAt: null,
            },
            data: { billId: bill.id },
        });
        if (claimed.count !== ids.length) throw new AdjustmentRace();
    }

    // 9.
    const chargeKind = CHARGE_KIND[choice.collectBy];
    const charge =
        chargeKind && pb.totals.totalPaise > 0 && !choice.deferCharge
            ? await tx.sarohCharge.create({
                  data: {
                      organizationId,
                      billId: bill.id,
                      mandateId:
                          chargeKind === "RENEWAL_DEBIT"
                              ? (choice.mandateId ?? null)
                              : null,
                      kind: chargeKind,
                      key: billChargeKey(bill.id, 1),
                      attempt: 1,
                      amountPaise: pb.totals.totalPaise,
                      currency: pb.currency,
                  },
              })
            : null;
    return {
        status: "FROZEN",
        bill,
        charge,
        periodBill: pb,
        offerRefusal:
            context.offerCandidate && refusal ? { rule: refusal } : null,
    };
}

/** Its adjustments back for the next bill. */
async function releaseAdjustmentsInTx(tx: Tx, billId: string): Promise<void> {
    await tx.sarohBillAdjustment.updateMany({
        where: { billId, consumedAt: null },
        data: { billId: null },
    });
}

/** OPEN → VOID. Throws `ChargeInFlight` while one is with the provider; false when not OPEN. */
export async function voidBillInTx(
    tx: Tx,
    billId: string,
    reason: "CHANGE_OPENED" | "REFROZEN" | "PLAN_ENDED",
    now: Date = new Date(),
): Promise<boolean> {
    const charges = await tx.sarohCharge.findMany({ where: { billId } });
    if (charges.some(chargeInFlight)) throw new ChargeInFlight(billId);
    const voided = await tx.sarohBill.updateMany({
        where: { id: billId, status: "OPEN" },
        data: { status: "VOID", voidedAt: now, voidReason: reason },
    });
    if (voided.count === 0) return false;
    await releaseAdjustmentsInTx(tx, billId);
    await tx.sarohCharge.updateMany({
        where: {
            billId,
            kind: { in: ["ONE_TIME", "PAY_LINK"] },
            status: { in: ["CREATED", "ORDERED"] },
        },
        data: { status: "ABANDONED", finalAt: now },
    });
    return true;
}

/** An OPEN FIRST or CHANGE bill past `expiresAt` → EXPIRED; false when it isn't one. */
export async function expireBillInTx(
    tx: Tx,
    billId: string,
    now: Date,
): Promise<boolean> {
    const expired = await tx.sarohBill.updateMany({
        where: {
            id: billId,
            status: "OPEN",
            kind: { in: ["FIRST", "CHANGE"] },
            expiresAt: { lte: now },
            // A payment taken (left open in Needs action) never ends the bill.
            charges: { none: { status: "CAPTURED" } },
        },
        data: { status: "EXPIRED" },
    });
    if (expired.count === 0) return false;
    await releaseAdjustmentsInTx(tx, billId);
    // Its unpaid charges (a SETUP one too) and their setups go, so nothing stays "being collected".
    const live = await tx.sarohCharge.findMany({
        where: { billId, status: { in: ["CREATED", "ORDERED"] } },
        select: { mandateId: true },
    });
    await tx.sarohCharge.updateMany({
        where: { billId, status: { in: ["CREATED", "ORDERED"] } },
        data: { status: "ABANDONED", finalAt: now },
    });
    const mandateIds = live.flatMap((c) => (c.mandateId ? [c.mandateId] : []));
    await tx.sarohMandate.updateMany({
        where: { id: { in: mandateIds }, status: "PENDING" },
        data: {
            status: "FAILED",
            failedAt: now,
            failureReason: "setup_expired",
        },
    });
    return true;
}

/**
 * A FIRST or CHANGE bill the sweep EXPIRED, paid before its `expiresAt` by
 * Razorpay's clock (`paidAt`) and captured late → OPEN again, its credits
 * claimed back, so the capture applies it; false (the payment is refunded)
 * when it wasn't paid in time or the expiry can't be undone cleanly.
 *
 * Safe against paying an old order after expiry to take the offer late:
 * `paidAt` is Razorpay's `created_at`, which the payer can't set, so a
 * payment made after `expiresAt` never gets here. And nothing granted since
 * the expiry is given twice: a newer bill of the stream, a credit claimed by
 * another bill, or the offer taken by another business of the payer → false.
 */
export async function reopenOnTimeInTx(
    tx: Tx,
    bill: Pick<
        SarohBill,
        | "id"
        | "organizationId"
        | "subscriptionId"
        | "stream"
        | "kind"
        | "status"
        | "expiresAt"
        | "createdAt"
        | "holdsOfferId"
        | "bill"
    >,
    paidAt: Date,
): Promise<boolean> {
    if (
        bill.status !== "EXPIRED" ||
        (bill.kind !== "FIRST" && bill.kind !== "CHANGE") ||
        !bill.expiresAt ||
        paidAt >= bill.expiresAt
    ) {
        return false;
    }
    const newer = await tx.sarohBill.count({
        where: {
            subscriptionId: bill.subscriptionId,
            stream: bill.stream,
            id: { not: bill.id },
            createdAt: { gt: bill.createdAt },
            status: { notIn: ["EXPIRED", "VOID"] },
        },
    });
    if (newer > 0) return false;
    if (
        (await takesNewOfferInTx(tx, bill)) &&
        (await launchOfferTakenInTx(tx, bill.organizationId, paidAt, {
            othersOnly: true,
        }))
    ) {
        return false;
    }
    const ids = periodBillSchema.parse(bill.bill).applied.adjustmentIds;
    const free = {
        id: { in: ids },
        organizationId: bill.organizationId,
        billId: null,
        consumedAt: null,
        cancelledAt: null,
    };
    if ((await tx.sarohBillAdjustment.count({ where: free })) !== ids.length) {
        return false;
    }
    const reopened = await tx.sarohBill.updateMany({
        where: { id: bill.id, status: "EXPIRED" },
        data: { status: "OPEN" },
    });
    if (reopened.count === 0) return false;
    await tx.sarohBillAdjustment.updateMany({
        where: free,
        data: { billId: bill.id },
    });
    // The expiry failed this bill's autopay setup; paid on time, it waits again and is
    // read at Razorpay now, so a confirmed token goes live rather than being ignored.
    const setups = await tx.sarohMandate.findMany({
        where: {
            setupBillId: bill.id,
            status: "FAILED",
            failureReason: "setup_expired",
        },
        select: { id: true },
    });
    for (const m of setups) {
        // One PENDING setup a business (SarohMandate_one_setup): a newer one wins.
        const waiting = await tx.sarohMandate.count({
            where: { organizationId: bill.organizationId, status: "PENDING" },
        });
        if (waiting > 0) break;
        await tx.sarohMandate.update({
            where: { id: m.id },
            data: { status: "PENDING", failedAt: null, failureReason: null },
        });
        await enqueueTokenSettleInTx(tx, m.id, paidAt);
    }
    return true;
}

/** An OPEN PAY_LINK bill past `dueAt` → LAPSED (U8 then moves the plan or the packs). */
export async function lapseBillInTx(
    tx: Tx,
    billId: string,
    now: Date,
): Promise<boolean> {
    const lapsed = await tx.sarohBill.updateMany({
        where: {
            // A payment taken (left open in Needs action) never ends the bill.
            charges: { none: { status: "CAPTURED" } },
            id: billId,
            status: "OPEN",
            collectBy: "PAY_LINK",
            dueAt: { lte: now },
        },
        data: { status: "LAPSED", lapsedAt: now },
    });
    if (lapsed.count === 0) return false;
    await releaseAdjustmentsInTx(tx, billId);
    return true;
}

/**
 * Each OPEN RENEWAL bill with no charge in flight, voided REFROZEN and
 * frozen again for the same stream and cycle start: with `choose`, or
 * collected as the old one was. Returns the new bills.
 */
export async function refreezeOpenBillsInTx(
    tx: Tx,
    organizationId: string,
    now: Date,
    choose?: ChooseCollection,
): Promise<FreezeResult[]> {
    await holdXactLock(tx, billingCycleLock(organizationId));
    await tx.$queryRaw`SELECT "id" FROM "Subscription" WHERE "organizationId" = ${organizationId} FOR UPDATE`;
    const open = await tx.sarohBill.findMany({
        where: { organizationId, status: "OPEN", kind: "RENEWAL" },
        include: { charges: true },
        orderBy: { createdAt: "asc" },
    });
    const out: FreezeResult[] = [];
    for (const old of open) {
        if (old.charges.some(chargeInFlight)) continue;
        await voidBillInTx(tx, old.id, "REFROZEN", now);
        const mandateId =
            old.charges.find((c) => c.mandateId)?.mandateId ?? null;
        const keep: ChooseCollection = () => ({
            collectBy: old.collectBy as BillCollectBy,
            payLinkReason: old.payLinkReason as PayLinkReason | null,
            payBy: old.payBy,
            dueAt: old.dueAt,
            mandateId,
            // An autopay renewal frozen without its charge keeps waiting for U8's.
            deferCharge: old.collectBy === "AUTOPAY" && !mandateId,
        });
        out.push(
            await freezeBillInTx(
                tx,
                {
                    organizationId,
                    kind: "RENEWAL",
                    stream: old.stream as "PLAN" | "ADDONS",
                    now,
                },
                choose ?? keep,
            ),
        );
    }
    return out;
}

/**
 * Whether paying this bill takes the launch offer now: it holds one, or it
 * is a FIRST bill priced with one that its subscription does not carry yet.
 * A bill priced from the business's own stamp (a re-buy inside its offer
 * months) takes nothing new, so the payer's other businesses don't end it.
 */
export async function takesNewOfferInTx(
    tx: Tx,
    bill: Pick<SarohBill, "subscriptionId" | "kind" | "holdsOfferId" | "bill">,
): Promise<boolean> {
    if (bill.holdsOfferId) return true;
    if (
        bill.kind !== "FIRST" ||
        !periodBillSchema.parse(bill.bill).applied.offer
    ) {
        return false;
    }
    const sub = await tx.subscription.findUnique({
        where: { id: bill.subscriptionId },
        select: { offerId: true },
    });
    return !sub?.offerId;
}

/**
 * Whether a business of this one's payer group (`same-payer.ts`, itself
 * included) has had the launch offer or paid Saroh: a stamp or a FIRST
 * bill holding it (token path), an old-path launch-offer redemption, a
 * trial, or a paid plan (DEC-227), counting only businesses of its own
 * edition (amended 1 Dec 2026). Read outside the business's row-level
 * security, while the caller holds the payer's locks. Returns the rule the
 * match came by, or null.
 */
export async function launchOfferTakenInTx(
    _tx: Tx,
    organizationId: string,
    now: Date = new Date(),
    /** Admin's read (U10): only the payer group's other businesses, never its own paid history. */
    opts: { othersOnly?: boolean; typedGstin?: string | null } = {},
): Promise<OfferRefusalRule | null> {
    return outsideOrgContext(async () => {
        const group = await samePayer(prisma, organizationId, opts.typedGstin);
        // Once per person per edition (DEC-227, amended 1 Dec 2026): India and Global are counted apart.
        const self = await prisma.organization.findUnique({
            where: { id: organizationId },
            select: { edition: true },
        });
        const sameEdition = await prisma.organization.findMany({
            where: { id: { in: group }, edition: self?.edition },
            select: { id: true },
        });
        const ids = sameEdition
            .map((o) => o.id)
            .filter((id) => !opts.othersOnly || id !== organizationId);
        if (ids.length === 0) return null;
        const [tokens, redeemed, trials, paid, invoiced] = await Promise.all([
            // Its own earlier checkout is voided by this freeze; a stamp of its own leaves no candidate.
            tokenOfferHolders(
                prisma,
                ids.filter((id) => id !== organizationId),
                now,
            ),
            prisma.pricingCouponRedemption.findMany({
                where: {
                    organizationId: { in: ids },
                    coupon: { automatic: true },
                },
                select: { organizationId: true },
            }),
            prisma.billingCheckout.findMany({
                where: {
                    organizationId: { in: ids },
                    kind: "TRIAL",
                    ...offerHeld(now),
                },
                select: { organizationId: true },
            }),
            prisma.subscription.findMany({
                where: {
                    organizationId: { in: ids },
                    plan: { priceCents: { gt: 0 } },
                },
                select: { organizationId: true },
            }),
            prisma.sarohInvoice.findMany({
                where: {
                    organizationId: { in: ids },
                    source: { not: "TOPUP" },
                },
                select: { organizationId: true },
            }),
        ]);
        const taken = new Set(
            [...redeemed, ...trials, ...paid, ...invoiced]
                .map((r) => r.organizationId)
                .concat(tokens),
        );
        if (taken.size === 0) return null;
        return ruleBetween(organizationId, [...taken]);
    });
}

/** Why `others` share a payer with `organizationId`: the closest tie any of them has. */
async function ruleBetween(
    organizationId: string,
    others: string[],
): Promise<OfferRefusalRule> {
    const orgs = await prisma.organization.findMany({
        where: { id: { in: [organizationId, ...others] } },
        select: {
            id: true,
            billingProfileId: true,
            billingProfile: { select: { ownerUserId: true, gstin: true } },
            memberships: { where: { role: "OWNER" }, select: { userId: true } },
        },
    });
    const self = orgs.find((o) => o.id === organizationId);
    const owners = new Set(self?.memberships.map((m) => m.userId));
    const payer = self?.billingProfile?.ownerUserId;
    const rest = orgs.filter((o) => o.id !== organizationId);
    if (!self || others.includes(organizationId)) return "SAME_OWNER";
    if (rest.some((o) => o.memberships.some((m) => owners.has(m.userId))))
        return "SAME_OWNER";
    if (
        rest.some(
            (o) =>
                (o.billingProfileId !== null &&
                    o.billingProfileId === self.billingProfileId) ||
                (o.billingProfile !== null &&
                    (o.billingProfile.ownerUserId === payer ||
                        owners.has(o.billingProfile.ownerUserId))),
        )
    ) {
        return "SAME_BILLING_PERSON";
    }
    return "SAME_GSTIN";
}
