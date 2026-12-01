import type { Prisma } from "@saroh/database";

import { normaliseGstin } from "../invoices/gst-states";

/**
 * The businesses that share a payer with this one (M-2, M-3, DEC-227): the
 * free trial and the launch discount are once per person, not per business.
 * A business shares a payer with another when one of its owners owns the
 * other, when they bill to the same billing profile or to profiles of the
 * same person (DEC-167), or when either carries the same GSTIN (its own
 * `taxId` or its billing profile's). The business itself is in the list.
 */
type Db = Pick<Prisma.TransactionClient, "organization">;
type OfferDb = Pick<Prisma.TransactionClient, "subscription" | "sarohBill">;

// Stored normalised since N9 (and by the backfill before it), so a
// normalised compare matches "29AAAAA 0000A1ZY" with "29AAAAA0000A1ZY".
function cleanGstin(v: string | null | undefined): string | null {
    const t = normaliseGstin(v);
    return t === "" ? null : t;
}

export async function samePayer(
    db: Db,
    organizationId: string,
    /** A GSTIN typed at checkout, not saved yet: matched as the bill will match it once saved (review #6). */
    typedGstin?: string | null,
): Promise<string[]> {
    const org = await db.organization.findUnique({
        where: { id: organizationId },
        select: {
            billingProfileId: true,
            billingProfile: { select: { ownerUserId: true, gstin: true } },
            businessProfile: { select: { taxId: true } },
            memberships: {
                where: { role: "OWNER" },
                select: { userId: true },
            },
        },
    });
    if (!org) return [organizationId];
    const people = [
        ...new Set([
            ...org.memberships.map((m) => m.userId),
            ...(org.billingProfile ? [org.billingProfile.ownerUserId] : []),
        ]),
    ];
    const gstins = [
        ...new Set(
            [org.billingProfile?.gstin, org.businessProfile?.taxId, typedGstin]
                .map(cleanGstin)
                .filter((g): g is string => g !== null),
        ),
    ];
    const or: Prisma.OrganizationWhereInput[] = [{ id: organizationId }];
    if (people.length > 0) {
        or.push(
            {
                memberships: {
                    some: { userId: { in: people }, role: "OWNER" },
                },
            },
            { billingProfile: { ownerUserId: { in: people } } },
        );
    }
    if (org.billingProfileId)
        or.push({ billingProfileId: org.billingProfileId });
    for (const gstin of gstins) {
        or.push(
            {
                billingProfile: {
                    gstin: { equals: gstin, mode: "insensitive" },
                },
            },
            {
                businessProfile: {
                    taxId: { equals: gstin, mode: "insensitive" },
                },
            },
        );
    }
    const rows = await db.organization.findMany({
        where: { OR: or },
        select: { id: true },
    });
    return [...new Set([organizationId, ...rows.map((r) => r.id)])];
}

/**
 * A checkout that holds an offer for its business: completed, waiting to
 * start, or still open (N3: two businesses of one person checking out side
 * by side can't both get it).
 */
export function offerHeld(now: Date): Prisma.BillingCheckoutWhereInput {
    return {
        OR: [
            { status: { in: ["COMPLETED", "SCHEDULED"] } },
            { status: "OPEN", expiresAt: { gt: now } },
        ],
    };
}

/** An OPEN Saroh bill (billing map U4) that still holds what it took: not lapsed. */
export function openBillHolds(now: Date): Prisma.SarohBillWhereInput {
    return {
        status: "OPEN",
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    };
}

/**
 * The businesses of `ids` holding the token path's launch offer (billing
 * map U4): stamped on the subscription once paid, or held by an OPEN bill
 * not yet lapsed. Read beside the old path's checkouts and redemptions, so
 * neither path gives a payer the offer twice.
 */
export async function tokenOfferHolders(
    db: OfferDb,
    ids: string[],
    now: Date,
): Promise<string[]> {
    if (ids.length === 0) return [];
    const [stamped, held] = await Promise.all([
        db.subscription.findMany({
            where: { organizationId: { in: ids }, offerId: { not: null } },
            select: { organizationId: true },
        }),
        db.sarohBill.findMany({
            where: {
                organizationId: { in: ids },
                holdsOfferId: { not: null },
                ...openBillHolds(now),
            },
            select: { organizationId: true },
        }),
    ]);
    return [...new Set([...stamped, ...held].map((r) => r.organizationId))];
}
