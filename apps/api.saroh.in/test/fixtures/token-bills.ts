import type { Prisma } from "@saroh/database";
import { prisma, writeCatalogueVersion } from "@saroh/database";
import type { Catalog } from "@saroh/pricing-catalog";
import { catalogPlanKey, planRows } from "@saroh/pricing-catalog";

import { istStartOf } from "../../src/modules/billing/bill-dates";
import type {
    BillSupply,
    PeriodBill,
    PeriodBillInput,
} from "../../src/modules/billing/period-bill";
import { periodBill } from "../../src/modules/billing/period-bill";
import { SarohInvoicesService } from "../../src/modules/billing/saroh-invoices.service";
import type { SarohSeller } from "../../src/modules/billing/saroh-seller";
import { billColumns } from "../../src/modules/billing/tokens/bills";
import { sampleIndiaCatalog } from "./bill-catalog";

/**
 * Rows for the token path's integration specs (billing map U4): the sample
 * catalogue installed as a live version, a business with a billing profile
 * on it, and a SarohBill stored from a `periodBill`. Made-up figures only.
 */

const DAY = 24 * 60 * 60 * 1000;
let n = 0;
const tag = `${process.pid}-${Date.now()}`;

/** A live catalogue version; returns its Plan rows by `planId:cycle`. */
export async function installCatalogue(
    version: number,
    catalog: Catalog = sampleIndiaCatalog(),
    edition: "INDIA" | "GLOBAL" = "INDIA",
    goLiveAt: Date = new Date(Date.now() - DAY),
): Promise<Map<string, string>> {
    const rows = planRows(catalog, version);
    const { planIds } = await writeCatalogueVersion(prisma, {
        version,
        catalog,
        edition,
        goLiveAt,
        policy: "keep",
        planRows: rows,
    });
    const out = new Map<string, string>();
    rows.forEach((r, i) => {
        const plan = catalog.plans.find((p) => catalogPlanKey(p.id) === r.key);
        if (plan) out.set(`${plan.id}:${r.interval}`, planIds[i]!);
    });
    return out;
}

export interface TokenBusiness {
    organizationId: string;
    subscriptionId: string;
    billingProfileId: string;
    ownerUserId: string;
}

/** A business with an owner, a billing profile in `gstState`, and a subscription on `planRowId`. */
export async function tokenBusiness(input: {
    planRowId: string;
    edition?: "INDIA" | "GLOBAL";
    gstState?: string;
    gstin?: string | null;
    sub?: Partial<Prisma.SubscriptionUncheckedCreateInput>;
    /** Share this owner (a second business of one person). */
    ownerUserId?: string;
}): Promise<TokenBusiness> {
    n += 1;
    const ownerUserId =
        input.ownerUserId ??
        (
            await prisma.user.create({
                data: { email: `tok-${n}-${tag}@example.com`, name: "Asha" },
            })
        ).id;
    const profile = await prisma.billingProfile.create({
        data: {
            ownerUserId,
            legalName: `Token Shop ${n}`,
            billingEmail: `bill-${n}-${tag}@example.com`,
            gstState: input.gstState ?? "29",
            gstin: input.gstin ?? null,
            addressLine1: "1 Test Road",
            city: "Testville",
            postalCode: "560001",
            country: input.edition === "GLOBAL" ? "US" : "IN",
            provider: "RAZORPAY",
        },
    });
    const org = await prisma.organization.create({
        data: {
            name: `Token Shop ${n}`,
            slug: `tok-${n}-${tag}`,
            edition: input.edition ?? "INDIA",
            billingProfileId: profile.id,
            memberships: { create: { userId: ownerUserId, role: "OWNER" } },
        },
    });
    const sub = await prisma.subscription.create({
        data: {
            organizationId: org.id,
            planId: input.planRowId,
            ...input.sub,
        },
    });
    return {
        organizationId: org.id,
        subscriptionId: sub.id,
        billingProfileId: profile.id,
        ownerUserId,
    };
}

/** A SarohBill row holding `bill`, OPEN unless `over` says otherwise. */
export function storeBill(
    b: TokenBusiness,
    planRowId: string,
    bill: PeriodBill,
    over: Partial<Prisma.SarohBillUncheckedCreateInput> = {},
) {
    return prisma.sarohBill.create({
        data: {
            organizationId: b.organizationId,
            subscriptionId: b.subscriptionId,
            planId: planRowId,
            billingProfileId: b.billingProfileId,
            collectBy: "ONE_TIME",
            ...billColumns(bill),
            expiresAt: new Date(
                istStartOf(bill.period.cycleStart).getTime() + 2 * DAY,
            ),
            ...over,
        },
    });
}

/** A monthly `b` business on TOKENS (anchor 1) whose June 2030 bill is paid. */
export async function paidJuneBusiness(
    planRowId: string,
    over: Partial<Parameters<typeof tokenBusiness>[0]> = {},
): Promise<{ b: TokenBusiness; juneId: string }> {
    const b = await tokenBusiness({
        planRowId,
        ...over,
        sub: {
            collection: "TOKENS",
            anchorDay: 1,
            currentPeriodEnd: istStartOf("2030-07-01"),
            ...over.sub,
        },
    });
    const june = await storeBill(b, planRowId, sampleBill({ kind: "FIRST" }));
    await payBillDirectly(june.id);
    return { b, juneId: june.id };
}

/** Saroh as seller in specs: made up. */
export const TEST_SELLER: SarohSeller = {
    name: "Saroh",
    legalName: "Example Labs Pvt Ltd",
    gstin: "29AAAAA0000A1ZY",
    state: "29",
    address: "1 Test Road, Testville",
    email: "billing@example.test",
    sac: "999999",
    prefix: "TST",
    exportPrefix: "TSG",
    exportNote: "Supply under LUT (test)",
};

export const INTRA_29: BillSupply = {
    taxType: "INTRA",
    placeOfSupply: "29",
    billToState: "29",
    billToGstin: null,
};

/** A `periodBill` on the sample India catalogue: a monthly `b` RENEWAL on 1 Jun 2030 unless `over` says. */
export function sampleBill(over: Partial<PeriodBillInput> = {}): PeriodBill {
    const cycleStart = over.cycleStart ?? "2030-06-01";
    return periodBill({
        kind: "RENEWAL",
        stream: "PLAN",
        edition: "INDIA",
        catalog: sampleIndiaCatalog(),
        catalogueVersion: 1,
        planId: "b",
        cycle: "month",
        priceOverridePaise: null,
        addons: [],
        offer: null,
        coupon: null,
        cycleStart,
        anchorDay: Number(cycleStart.slice(8, 10)),
        credited: null,
        adjustments: [],
        supply: INTRA_29,
        sac: TEST_SELLER.sac,
        names: { plan: "Plan B", addons: { "more-things": "More things" } },
        ...over,
    });
}

/** Pays an OPEN bill as Saroh would with no payment: its invoice written, the bill PAID. */
export async function payBillDirectly(billId: string, paidAt = new Date()) {
    const invoices = new SarohInvoicesService(TEST_SELLER);
    return prisma.$transaction((tx) =>
        invoices.invoiceFromBillInTx(tx, billId, {
            providerPaymentId: null,
            paidAt,
        }),
    );
}
