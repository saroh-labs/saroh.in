/**
 * Admin › Business › Billing for a business on Saroh's own bills (billing
 * map U10, board 8): collection, plan and cycle, offer, next bill, autopay,
 * last charge, bills and adjustments, and what the reader may do about
 * them, worked out by the same guards the writes use. The next bill is
 * U8's `nextBillOf`, never a third calculator. Read-only, no locks.
 *
 * CROSS-TENANT READ: the one business in the path, behind the admin
 * guards. Amounts go to admin only and are never logged; a token id is
 * shortened (first 6 + last 4).
 */
import { prisma } from "@saroh/database";
import { catalogPlanIdForKey, planYearlySold } from "@saroh/pricing-catalog";

import type { PlatformAdminInfo } from "../../common/decorators/platform-admin-context.decorator";
import type { IstDay } from "../billing/bill-dates";
import { addDays } from "../billing/bill-dates";
import { catalogueOfVersion } from "../billing/offers";
import type { AutopayState } from "../billing/tokens/autopay-state";
import { chargeInFlight } from "../billing/tokens/bill-state";
import type { OfferRefusalRule } from "../billing/tokens/bills";
import { launchOfferTakenInTx } from "../billing/tokens/bills";
import type { NextBill } from "../billing/tokens/next-bill";
import { nextBillOf } from "../billing/tokens/next-bill";
import type { Collection } from "../billing/tokens/values";
import { isOwnBusiness, OWN_BUSINESS } from "./admin-billing-controls.service";
import { AdminPermission } from "./admin-permissions";

export const RENEWAL_COLLECTING = "A renewal is being collected";

export interface AdminTokenToken {
    id: string;
    status: string;
    method: string;
    displayHint: string | null;
    maxAmountPaise: number;
    /** The mandate's own: what its limit is in. */
    currency: string;
    expiresAt: string | null;
    providerTokenId: string | null;
    cancelRequestedAt: string | null;
    cancelReason: string | null;
}

export type AdminNextBill = NextBill & { frozenAt: string | null };

export interface AdminTokenBilling {
    collection: Collection | null;
    subscriptionId: string | null;
    plan: {
        name: string;
        cycle: "month" | "year";
        anchorDay: number | null;
        renewsAt: string | null;
        status: string;
        pendingPlanName: string | null;
        pendingFrom: string | null;
    } | null;
    addonCycle: {
        anchorDay: number | null;
        renewsAt: string | null;
        paymentDueUntil: string | null;
    } | null;
    /** `endsOn` is the offer's last day (the stamp's end is exclusive). */
    offer: {
        offerId: string;
        endsOn: IstDay | null;
        stampedAt: string | null;
    } | null;
    refusedBy: OfferRefusalRule | null;
    nextBill: { plan: AdminNextBill | null; addons: AdminNextBill | null };
    autopay: {
        state: AutopayState | null;
        current: AdminTokenToken | null;
        pending: AdminTokenToken | null;
        /** The last token that ended, for "turned off … on ‹date›". */
        lastEnded: Pick<
            AdminTokenToken,
            "cancelReason" | "cancelRequestedAt"
        > | null;
    };
    lastCharge: {
        kind: string;
        status: string;
        providerOrderId: string | null;
        providerPaymentId: string | null;
        notificationStatus: string | null;
        debitAfter: string | null;
        failureReason: string | null;
        createdAt: string;
        inFlight: boolean;
    } | null;
    bills: {
        id: string;
        kind: string;
        stream: string;
        cycleStart: IstDay;
        cycleEnd: IstDay;
        status: string;
        voidReason: string | null;
        collectBy: string;
        totalPaise: number;
        currency: string;
        invoiceId: string | null;
        invoiceNumber: string | null;
    }[];
    adjustments: {
        id: string;
        direction: string;
        amountPaise: number;
        currency: string;
        reason: string;
        createdBy: string | null;
        createdAt: string;
        billId: string | null;
        billCycleStart: IstDay | null;
        invoiceNumber: string | null;
        consumedAt: string | null;
        cancelledAt: string | null;
    }[];
    hints: { suggestYearly: boolean };
    /** The open bill Send pay link sends, if any. */
    payLinkBillId: string | null;
    canAct: {
        sendPayLink: boolean;
        adjust: boolean;
        cancelAutopay: boolean;
        reasonIfNot: string | null;
    };
}

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
const day = (d: Date) => d.toISOString().slice(0, 10);

/** "tkn_Kx81Qa…9f2d": never the whole id on a screen. */
export function shortTokenId(id: string | null): string | null {
    if (!id) return null;
    return id.length <= 10 ? id : `${id.slice(0, 6)}…${id.slice(-4)}`;
}

function tokenOf(m: {
    id: string;
    status: string;
    method: string;
    displayHint: string | null;
    maxAmountPaise: number;
    currency: string;
    expiresAt: Date | null;
    providerTokenId: string | null;
    cancelRequestedAt: Date | null;
    cancelReason: string | null;
}): AdminTokenToken {
    return {
        id: m.id,
        status: m.status,
        method: m.method,
        displayHint: m.displayHint,
        maxAmountPaise: m.maxAmountPaise,
        currency: m.currency,
        expiresAt: iso(m.expiresAt),
        providerTokenId: shortTokenId(m.providerTokenId),
        cancelRequestedAt: iso(m.cancelRequestedAt),
        cancelReason: m.cancelReason,
    };
}

const EMPTY = (
    collection: Collection | null,
    subscriptionId: string | null,
): AdminTokenBilling => ({
    collection,
    subscriptionId,
    plan: null,
    addonCycle: null,
    offer: null,
    refusedBy: null,
    nextBill: { plan: null, addons: null },
    autopay: { state: null, current: null, pending: null, lastEnded: null },
    lastCharge: null,
    bills: [],
    adjustments: [],
    hints: { suggestYearly: false },
    payLinkBillId: null,
    canAct: {
        sendPayLink: false,
        adjust: false,
        cancelAutopay: false,
        reasonIfNot: null,
    },
});

export async function tokenBillingOf(
    staff: PlatformAdminInfo,
    organizationId: string,
    now: Date = new Date(),
): Promise<AdminTokenBilling> {
    const next = await nextBillOf(prisma, organizationId, now);
    const sub = await prisma.subscription.findUnique({
        where: { organizationId },
        include: {
            plan: { select: { name: true, key: true, version: true } },
            pendingPlan: { select: { name: true } },
        },
    });
    if (!sub || next.collection !== "TOKENS") {
        return EMPTY(next.collection, sub?.id ?? null);
    }

    const [mandates, lastCharge, bills, adjustments, charges, own] =
        await Promise.all([
            prisma.sarohMandate.findMany({
                where: { organizationId },
                orderBy: { createdAt: "desc" },
                take: 10,
            }),
            prisma.sarohCharge.findFirst({
                where: { organizationId },
                orderBy: { createdAt: "desc" },
            }),
            prisma.sarohBill.findMany({
                where: { organizationId },
                orderBy: { createdAt: "desc" },
                take: 24,
            }),
            prisma.sarohBillAdjustment.findMany({
                where: { organizationId },
                orderBy: { createdAt: "desc" },
                take: 50,
                include: { bill: { select: { cycleStart: true } } },
            }),
            prisma.sarohCharge.findMany({
                where: {
                    organizationId,
                    status: {
                        in: ["CREATED", "ORDERED", "DEBITING", "UNKNOWN"],
                    },
                    bill: { status: "OPEN" },
                },
                select: { kind: true, status: true },
            }),
            isOwnBusiness(staff.userId, organizationId),
        ]);

    const billIds = [
        ...new Set([
            ...bills.map((b) => b.id),
            ...adjustments.flatMap((a) => (a.billId ? [a.billId] : [])),
        ]),
    ];
    const userIds = [...new Set(adjustments.map((a) => a.createdByUserId))];
    const [invoices, users] = await Promise.all([
        prisma.sarohInvoice.findMany({
            where: { billId: { in: billIds } },
            select: { id: true, number: true, billId: true },
        }),
        prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, name: true },
        }),
    ]);
    const invoiceOf = new Map(invoices.map((i) => [i.billId, i]));
    const nameOf = new Map(users.map((u) => [u.id, u.name]));

    const current = mandates.find((m) => m.isCurrent) ?? null;
    const pending = mandates.find((m) => m.status === "PENDING") ?? null;
    const ended =
        mandates.find((m) => !m.isCurrent && m.cancelRequestedAt) ?? null;

    // The offer: the stamp, or why the launch offer would be refused now.
    const offer = sub.offerId
        ? {
              offerId: sub.offerId,
              endsOn: sub.offerEndsAt
                  ? addDays(day(sub.offerEndsAt), -1)
                  : null,
              stampedAt: iso(sub.offerStampedAt),
          }
        : null;
    const refusedBy = offer
        ? null
        : await launchOfferTakenInTx(prisma, organizationId, now, {
              othersOnly: true,
          });

    const frozenAt = async (
        b: NextBill | null,
    ): Promise<AdminNextBill | null> => {
        if (!b) return null;
        const row = b.billId
            ? (bills.find((x) => x.id === b.billId) ??
              (await prisma.sarohBill.findUnique({
                  where: { id: b.billId },
                  select: { createdAt: true },
              })))
            : null;
        return { ...b, frozenAt: iso(row?.createdAt) };
    };
    const planBill = await frozenAt(next.plan);
    const addonsBill = await frozenAt(next.addons);

    const planId = catalogPlanIdForKey(sub.plan.key);
    const catalog = await catalogueOfVersion(prisma, sub.plan.version);
    const suggestYearly =
        planBill?.payLinkReason === "ABOVE_TOP_STEP" &&
        planId !== null &&
        catalog !== null &&
        planYearlySold(catalog, planId);

    // What the writes would allow (the same guards, read now).
    const acts = staff.permissions.includes(AdminPermission.SarohBillingAct);
    const inFlight = charges.some(chargeInFlight);
    const payLink = bills.find(
        (b) => b.status === "OPEN" && b.collectBy === "PAY_LINK",
    );
    const open = sub.status !== "CANCELLED";
    const free = acts && !own;

    return {
        collection: "TOKENS",
        subscriptionId: sub.id,
        plan: {
            name: sub.plan.name,
            cycle: sub.billingCycle === "year" ? "year" : "month",
            anchorDay: sub.anchorDay,
            renewsAt: iso(sub.currentPeriodEnd),
            status: sub.status,
            pendingPlanName: sub.pendingPlan?.name ?? null,
            pendingFrom: iso(sub.pendingFrom),
        },
        addonCycle:
            sub.billingCycle === "year" && sub.addonPeriodEnd
                ? {
                      anchorDay: sub.addonAnchorDay,
                      renewsAt: iso(sub.addonPeriodEnd),
                      paymentDueUntil: iso(sub.addonPaymentDueUntil),
                  }
                : null,
        offer,
        refusedBy,
        nextBill: { plan: planBill, addons: addonsBill },
        autopay: {
            state: (planBill ?? addonsBill)?.autopay ?? null,
            current: current ? tokenOf(current) : null,
            pending: pending ? tokenOf(pending) : null,
            lastEnded: ended
                ? {
                      cancelReason: ended.cancelReason,
                      cancelRequestedAt: iso(ended.cancelRequestedAt),
                  }
                : null,
        },
        lastCharge: lastCharge
            ? {
                  kind: lastCharge.kind,
                  status: lastCharge.status,
                  providerOrderId: lastCharge.providerOrderId,
                  providerPaymentId: lastCharge.providerPaymentId,
                  notificationStatus: lastCharge.notificationStatus,
                  debitAfter: iso(lastCharge.debitAfter),
                  failureReason: lastCharge.failureReason,
                  createdAt: lastCharge.createdAt.toISOString(),
                  inFlight: chargeInFlight(lastCharge),
              }
            : null,
        bills: bills.map((b) => ({
            id: b.id,
            kind: b.kind,
            stream: b.stream,
            cycleStart: day(b.cycleStart),
            cycleEnd: day(b.cycleEnd),
            status: b.status,
            voidReason: b.voidReason,
            collectBy: b.collectBy,
            totalPaise: b.totalPaise,
            currency: b.currency,
            invoiceId: invoiceOf.get(b.id)?.id ?? null,
            invoiceNumber: invoiceOf.get(b.id)?.number ?? null,
        })),
        adjustments: [
            ...adjustments.filter((a) => !a.cancelledAt && !a.consumedAt),
            ...adjustments
                .filter((a) => a.cancelledAt !== null || a.consumedAt !== null)
                .slice(0, 10),
        ].map((a) => ({
            id: a.id,
            direction: a.direction,
            amountPaise: a.amountPaise,
            currency: a.currency,
            reason: a.reason,
            createdBy: nameOf.get(a.createdByUserId) ?? null,
            createdAt: a.createdAt.toISOString(),
            billId: a.billId,
            billCycleStart: a.bill ? day(a.bill.cycleStart) : null,
            invoiceNumber: a.billId
                ? (invoiceOf.get(a.billId)?.number ?? null)
                : null,
            consumedAt: iso(a.consumedAt),
            cancelledAt: iso(a.cancelledAt),
        })),
        hints: { suggestYearly },
        payLinkBillId: payLink?.id ?? null,
        canAct: {
            sendPayLink: free && open && !!payLink && !inFlight,
            adjust: free && open && (planBill ?? addonsBill) !== null,
            cancelAutopay: free && !!(current ?? pending) && !inFlight,
            reasonIfNot: own
                ? OWN_BUSINESS
                : inFlight
                  ? RENEWAL_COLLECTING
                  : null,
        },
    };
}
