import { prisma } from "@saroh/database";

import { istStartOf } from "../../src/modules/billing/bill-dates";
import {
    FakeBillingProvider,
    FakeBillingProviderFactory,
} from "../../src/modules/billing/providers/fake.provider";
import { SarohInvoicesService } from "../../src/modules/billing/saroh-invoices.service";
import { RenewalChargeHandler } from "../../src/modules/billing/tokens/renewal-charge.job";
import { RenewalWarningsHandler } from "../../src/modules/billing/tokens/renewal-warnings.job";
import { RenewalSweepHandler } from "../../src/modules/billing/tokens/renewal.job";
import type { TokenBusiness } from "./token-bills";
import { TEST_SELLER, tokenBusiness } from "./token-bills";

/**
 * The renewal specs' world (billing map U8): the fake billing provider
 * (no Razorpay call), the three handlers on it, a business on tokens
 * renewing on 16 Jul 2030 (instant 15 Jul 18:30 UTC), and a live token
 * the fake knows. Made-up figures only; example.com emails.
 */

export const RENEWAL = istStartOf("2030-07-16");
export const at = (iso: string) => new Date(iso);
/** 00:00 IST on a day, plus `hours`. */
export const ist = (day: string, hours = 0) =>
    new Date(istStartOf(day).getTime() + hours * 60 * 60 * 1000);

export interface RenewalWorld {
    fake: FakeBillingProvider;
    sweep: RenewalSweepHandler;
    charges: RenewalChargeHandler;
    warnings: RenewalWarningsHandler;
    invoices: SarohInvoicesService;
    /** The fake provider's clock. */
    setNow: (now: Date) => void;
}

export function renewalWorld(
    fake: FakeBillingProvider = new FakeBillingProvider(
        "RAZORPAY",
        "whsec_fake",
    ),
): RenewalWorld {
    fake.publicKeyValue = "rzp_test_fake";
    let now = new Date();
    fake.tokens.merchant.now = () => now;
    const factory = new FakeBillingProviderFactory(fake);
    const invoices = new SarohInvoicesService(TEST_SELLER);
    return {
        fake,
        invoices,
        sweep: new RenewalSweepHandler(factory, invoices),
        charges: new RenewalChargeHandler(factory, invoices),
        warnings: new RenewalWarningsHandler(factory),
        setNow: (n) => {
            now = n;
        },
    };
}

/** `SAROH_BILLING_TOKEN_CHARGES` for one business (off by default). */
export async function chargesFlag(organizationId: string, enabled: boolean) {
    await prisma.featureFlag.upsert({
        where: { key: "SAROH_BILLING_TOKEN_CHARGES" },
        create: { key: "SAROH_BILLING_TOKEN_CHARGES", enabledByDefault: false },
        update: {},
    });
    await prisma.featureFlagOverride.upsert({
        where: {
            flagKey_organizationId: {
                flagKey: "SAROH_BILLING_TOKEN_CHARGES",
                organizationId,
            },
        },
        create: {
            flagKey: "SAROH_BILLING_TOKEN_CHARGES",
            organizationId,
            enabled,
        },
        update: { enabled },
    });
}

/** A monthly business on tokens, anchor 16, renewing on 16 Jul 2030. */
export function monthlyOnTokens(
    planRowId: string,
    sub: Parameters<typeof tokenBusiness>[0]["sub"] = {},
    over: Partial<Parameters<typeof tokenBusiness>[0]> = {},
): Promise<TokenBusiness> {
    return tokenBusiness({
        planRowId,
        ...over,
        sub: {
            collection: "TOKENS",
            provider: "RAZORPAY",
            status: "ACTIVE",
            billingCycle: "month",
            anchorDay: 16,
            currentPeriodEnd: RENEWAL,
            ...sub,
        },
    });
}

let seq = 0;

/** A token the fake knows and the row that holds it, current and ACTIVE. */
export async function liveToken(
    world: RenewalWorld,
    b: TokenBusiness,
    maxAmountPaise: number,
    opts: { method?: "UPI" | "CARD"; expiresAt?: Date | null } = {},
) {
    seq += 1;
    const method = opts.method ?? "UPI";
    const made = await world.fake.tokens.createSetup({
        organizationId: b.organizationId,
        purpose: { mandateId: `seed_${seq}_${b.organizationId}` },
        method,
        providerCustomerId: "cust_fake",
        customerPhone: "+910000000000",
        firstAmountPaise: 100,
        maxAmountPaise,
        startAt: RENEWAL,
        description: "test",
    });
    const setup = world.fake.tokens.merchant.authorise(made.setupOrderId);
    if (opts.expiresAt !== undefined) setup.expiresAt = opts.expiresAt;
    return prisma.sarohMandate.create({
        data: {
            organizationId: b.organizationId,
            billingProfileId: b.billingProfileId,
            provider: "RAZORPAY",
            providerCustomerId: "cust_fake",
            providerTokenId: setup.providerMandateId,
            setupOrderId: made.setupOrderId,
            method,
            maxAmountPaise,
            currency: "INR",
            frequency: "MONTHLY",
            startAt: RENEWAL,
            status: "ACTIVE",
            isCurrent: true,
            expiresAt: opts.expiresAt ?? null,
            displayHint: setup.displayHint,
            setupExpiresAt: new Date("2030-06-02T06:00:00Z"),
        },
    });
}

/** The business's renewal bills, newest first. */
export const renewalBills = (organizationId: string) =>
    prisma.sarohBill.findMany({
        where: { organizationId, kind: { in: ["RENEWAL", "REBILL"] } },
        include: { charges: true },
        orderBy: { createdAt: "desc" },
    });

/** The billing emails queued for the business, by kind and moment. */
export async function emailsOf(organizationId: string) {
    const jobs = await prisma.job.findMany({
        where: { organizationId, type: "billing.email" },
        orderBy: { createdAt: "asc" },
    });
    return jobs.map((j) => {
        const p = j.payload as Record<string, unknown>;
        return [p.kind, p.moment ?? p.final ?? null]
            .filter((x) => x !== null)
            .join(":");
    });
}

/** The renewal charge jobs queued for the business, as step@runAt. */
export async function chargeJobs(organizationId: string) {
    const jobs = await prisma.job.findMany({
        where: {
            organizationId,
            type: "billing.renewal.charge",
            status: "PENDING",
        },
        orderBy: { createdAt: "asc" },
    });
    return jobs.map((j) => ({
        id: j.id,
        step: (j.payload as { step: string }).step,
        chargeId: (j.payload as { chargeId: string }).chargeId,
        runAt: j.runAt,
    }));
}

/** Mark every pending charge job done, so the next look is clean. */
export const clearChargeJobs = (organizationId: string) =>
    prisma.job.updateMany({
        where: {
            organizationId,
            type: "billing.renewal.charge",
            status: "PENDING",
        },
        data: { status: "DONE" },
    });
