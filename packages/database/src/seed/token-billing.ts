import { catalogPlanIdForKey } from "@saroh/pricing-catalog";
import { SEED_CATALOG } from "@saroh/pricing-catalog/seed";

import type { Db } from "./helpers";
import { DAY_MS, id } from "./helpers";
import { seedPlanId } from "./pricing";

/**
 * Admin › Business › Billing on Saroh's own bills (billing map U10,
 * `admin-billing-tokens.spec.ts`): one business per browser project
 * (`desk`, `phone`), each on the sample catalogue's top plan, billed by
 * Saroh on tokens, with a live autopay token and an OPEN
 * RENEWAL bill to pay by link (renewal charges are off on a seeded stack,
 * `KILL_SWITCH`) with no charge. And one business Sam (staff) owns, for the
 * own-business refusal. Each spec run writes to its own project's business
 * only. Nothing else reads them.
 *
 * No paid FIRST bill: a PAID bill needs its invoice, which only the API's
 * one invoice writer makes (U4); the spec reads the open bill.
 *
 * Made-up figures only: the sample catalogue's price, GST at 18% within
 * one state. A re-seed puts the renewal 20 days out again (outside the
 * sweep's 7-day freeze), so no job touches the bills before the spec runs.
 * Local and CI databases only (Sam exists only there).
 */
export const TOKEN_BILLING_BUSINESSES = {
    desk: { key: "desk", name: "Token Studio Desk" },
    phone: { key: "phone", name: "Token Studio Phone" },
    staff: { key: "staff", name: "Token Studio Staff" },
} as const;

const SET = "token-billing";
/** The renewal: this many days after the seed ran. */
const RENEWAL_IN_DAYS = 20;
const IST_MS = 5.5 * 60 * 60 * 1000;
const GST_BPS = 1_800;

const istDay = (at: Date) =>
    new Date(at.getTime() + IST_MS).toISOString().slice(0, 10);
const istStart = (day: string) =>
    new Date(new Date(`${day}T00:00:00.000Z`).getTime() - IST_MS);
const dayCol = (day: string) => new Date(`${day}T00:00:00.000Z`);

function addMonths(day: string, months: number, anchor: number): string {
    const [y, m] = day.split("-").map(Number) as [number, number];
    const index = y * 12 + (m - 1) + months;
    const ty = Math.floor(index / 12);
    const tm = (index % 12) + 1;
    const last = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
    return `${ty}-${String(tm).padStart(2, "0")}-${String(Math.min(anchor, last)).padStart(2, "0")}`;
}

const daysBetween = (a: string, b: string) =>
    Math.round((dayCol(b).getTime() - dayCol(a).getTime()) / DAY_MS);

/** One plan line, as `periodBill` (U4) would write a `PeriodBill` for it. */
function sampleBill(input: {
    kind: "FIRST" | "RENEWAL";
    catalogueVersion: number;
    planId: string;
    planName: string;
    pricePaise: number;
    cycleStart: string;
    anchorDay: number;
}) {
    const cycleEnd = addMonths(input.cycleStart, 1, input.anchorDay);
    const tax = Math.floor((input.pricePaise * GST_BPS + 5_000) / 10_000);
    const half = Math.floor(tax / 2);
    const line = {
        kind: "CHARGE",
        ref: "plan",
        creditedInvoiceId: null,
        description: input.planName,
        sac: null,
        quantity: 1,
        unitPaise: input.pricePaise,
        discountPaise: 0,
        taxablePaise: input.pricePaise,
        gstRateBps: GST_BPS,
        cgstPaise: half,
        sgstPaise: tax - half,
        igstPaise: 0,
        taxPaise: tax,
        amountPaise: input.pricePaise + tax,
    };
    const totals = {
        subtotalPaise: input.pricePaise,
        discountPaise: 0,
        creditPaise: 0,
        taxablePaise: input.pricePaise,
        cgstPaise: half,
        sgstPaise: tax - half,
        igstPaise: 0,
        taxPaise: tax,
        totalPaise: input.pricePaise + tax,
    };
    const bill = {
        v: 1,
        kind: input.kind,
        stream: "PLAN",
        edition: "INDIA",
        currency: "INR",
        catalogueVersion: input.catalogueVersion,
        planId: input.planId,
        cycle: "month",
        period: {
            cycleStart: input.cycleStart,
            cycleEnd,
            anchorDay: input.anchorDay,
            cycleDays: daysBetween(input.cycleStart, cycleEnd),
        },
        lines: [line],
        totals,
        creditBasis: {
            lines: [{ ref: "plan", taxablePaise: input.pricePaise }],
            totalPaise: input.pricePaise,
        },
        supply: {
            taxType: "INTRA",
            placeOfSupply: "29",
            billToState: "29",
            billToGstin: null,
        },
        applied: {
            offer: false,
            addonOffer: false,
            coupon: false,
            credit: null,
            adjustmentIds: [],
            deferredAdjustmentIds: [],
        },
        next: {
            renewalTotalPaise: totals.totalPaise,
            postOfferTotalPaise: null,
        },
        autopay: { eligible: true, limitStepPaise: null, reason: null },
    };
    return { bill, totals, cycleEnd };
}

async function seedOne(
    prisma: Db,
    b: { key: string; name: string },
    ownerUserId: string,
    now: Date,
): Promise<void> {
    const planRowId = await seedPlanId(prisma, now);
    const planRow = await prisma.plan.findUniqueOrThrow({
        where: { id: planRowId },
        select: { key: true, name: true, version: true },
    });
    const planId = catalogPlanIdForKey(planRow.key) ?? "pro";
    const pricePaise =
        SEED_CATALOG.plans.find((p) => p.id === planId)?.pricePaise ?? 0;
    const renewalDay = istDay(
        new Date(now.getTime() + RENEWAL_IN_DAYS * DAY_MS),
    );
    const anchorDay = Math.min(Number(renewalDay.slice(8, 10)), 28);
    const renewOn = `${renewalDay.slice(0, 8)}${String(anchorDay).padStart(2, "0")}`;
    const firstOn = addMonths(renewOn, -1, anchorDay);

    const orgId = id("org", SET, b.key);
    const profileId = id("billingprofile", SET, b.key);
    await prisma.billingProfile.upsert({
        where: { id: profileId },
        update: {},
        create: {
            id: profileId,
            ownerUserId,
            legalName: `${b.name} LLP`,
            billingEmail: `${SET}-${b.key}@example.com`,
            gstState: "29",
            addressLine1: "1 Test Road",
            city: "Testville",
            postalCode: "560001",
            country: "IN",
            provider: "RAZORPAY",
        },
    });
    await prisma.organization.upsert({
        where: { id: orgId },
        update: { name: b.name, billingProfileId: profileId },
        create: {
            id: orgId,
            name: b.name,
            slug: `${SET}-${b.key}`,
            kind: "BUSINESS",
            billingProfileId: profileId,
        },
    });
    await prisma.membership.upsert({
        where: {
            organizationId_userId: {
                organizationId: orgId,
                userId: ownerUserId,
            },
        },
        update: { role: "OWNER" },
        create: {
            id: id("membership", SET, b.key),
            organizationId: orgId,
            userId: ownerUserId,
            role: "OWNER",
        },
    });

    // A re-seed starts the business's billing again from scratch.
    await prisma.sarohBillAdjustment.deleteMany({
        where: { organizationId: orgId },
    });
    await prisma.sarohCharge.deleteMany({ where: { organizationId: orgId } });
    // A bill paid by hand since the last seed has an invoice holding it (no cascade).
    const paid = { organizationId: orgId, billId: { not: null } };
    await prisma.sarohInvoiceLine.deleteMany({ where: { invoice: paid } });
    await prisma.sarohInvoice.deleteMany({ where: paid });
    await prisma.sarohBill.deleteMany({ where: { organizationId: orgId } });
    await prisma.sarohMandate.deleteMany({ where: { organizationId: orgId } });

    const subId = id("subscription", SET, b.key);
    const sub = {
        planId: planRowId,
        status: "ACTIVE",
        billingCycle: "month",
        collection: "TOKENS",
        provider: "RAZORPAY",
        providerSubscriptionId: null,
        anchorDay,
        currentPeriodEnd: istStart(renewOn),
        cancelAtPeriodEnd: false,
    } as const;
    await prisma.subscription.upsert({
        where: { organizationId: orgId },
        update: sub,
        create: { id: subId, organizationId: orgId, ...sub },
    });
    const subscription = await prisma.subscription.findUniqueOrThrow({
        where: { organizationId: orgId },
        select: { id: true },
    });

    const columns = (made: ReturnType<typeof sampleBill>) => ({
        organizationId: orgId,
        subscriptionId: subscription.id,
        planId: planRowId,
        billingProfileId: profileId,
        stream: "PLAN",
        edition: "INDIA" as const,
        currency: "INR",
        catalogueVersion: planRow.version,
        engineVersion: 1,
        cycle: "month",
        cycleStart: dayCol(made.bill.period.cycleStart),
        cycleEnd: dayCol(made.cycleEnd),
        anchorDay,
        bill: made.bill,
        ...made.totals,
        taxType: "INTRA",
        placeOfSupply: "29",
        billToState: "29",
        billToGstin: null,
    });
    await prisma.sarohMandate.create({
        data: {
            id: id("sarohmandate", SET, b.key),
            organizationId: orgId,
            billingProfileId: profileId,
            provider: "RAZORPAY",
            providerCustomerId: `cust_seed${b.key}`,
            providerTokenId: `token_seed${b.key}0000`,
            method: "UPI",
            maxAmountPaise: (pricePaise + Math.ceil(pricePaise * 0.18)) * 4,
            currency: "INR",
            frequency: "MONTHLY",
            startAt: istStart(firstOn),
            status: "ACTIVE",
            isCurrent: true,
            displayHint: "••••@okaxis",
            setupExpiresAt: istStart(firstOn),
        },
    });
    const renewal = sampleBill({
        kind: "RENEWAL",
        catalogueVersion: planRow.version,
        planId,
        planName: planRow.name,
        pricePaise,
        cycleStart: renewOn,
        anchorDay,
    });
    await prisma.sarohBill.create({
        data: {
            id: id("sarohbill", SET, b.key, "renewal"),
            ...columns(renewal),
            kind: "RENEWAL",
            status: "OPEN",
            collectBy: "PAY_LINK",
            payLinkReason: "KILL_SWITCH",
            payBy: istStart(renewOn),
            dueAt: new Date(istStart(renewOn).getTime() + 7 * DAY_MS),
        },
    });
}

export async function seedTokenBillingBusinesses(
    prisma: Db,
    staffUserId: string | null,
    now: Date,
): Promise<void> {
    if (!staffUserId) return;
    const owner = await prisma.user.upsert({
        where: { email: `${SET}-owner@example.com` },
        update: {},
        create: {
            id: id("user", SET, "owner"),
            email: `${SET}-owner@example.com`,
            name: "Token Owner",
            emailVerified: true,
        },
        select: { id: true },
    });
    const t = TOKEN_BILLING_BUSINESSES;
    await seedOne(prisma, t.desk, owner.id, now);
    await seedOne(prisma, t.phone, owner.id, now);
    await seedOne(prisma, t.staff, staffUserId, now);
}
