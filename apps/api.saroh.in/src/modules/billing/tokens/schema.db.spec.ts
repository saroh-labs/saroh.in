/**
 * The tokens tables against a real Postgres (billing map U5, migration
 * `20270301110000_saroh_billing_tokens`): the partial uniques that keep one
 * live renewal per cycle, one open checkout, one current token and one
 * charge in flight; the CHECKs that hold a bill's sums and states; RLS on
 * all four tables; and the backfill of `Subscription.collection`.
 *
 * `db push` builds the partial uniques (the datamodel declares them), so
 * those run in both modes. CHECKs and policies exist only where the
 * migrations ran: those run under TEST_RLS=on. Sample figures only.
 * Runs in the integration project (TEST_DATABASE_URL).
 */
import { readFileSync } from "node:fs";
import * as path from "node:path";

import type { Prisma } from "@saroh/database";
import { prisma, runInOrgContext } from "@saroh/database";

import { isRlsTestMode } from "../../../../test/rls-mode";
import { billChargeKey } from "./values";

const describeRls = isRlsTestMode() ? describe : describe.skip;
const tag = `${process.pid}-${Date.now()}`;
let n = 0;

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

interface Business {
    organizationId: string;
    subscriptionId: string;
    planId: string;
}

async function business(
    sub: Partial<Prisma.SubscriptionUncheckedCreateInput> = {},
): Promise<Business> {
    n += 1;
    const org = await prisma.organization.create({
        data: { name: `Token Shop ${n}`, slug: `stok-${n}-${tag}` },
    });
    const plan = await prisma.plan.create({
        data: {
            key: `u5.b.${tag}.${n}`,
            name: "Plan B",
            priceCents: 11_100,
            entitlements: {},
        },
    });
    const subscription = await prisma.subscription.create({
        data: { organizationId: org.id, planId: plan.id, ...sub },
    });
    return {
        organizationId: org.id,
        subscriptionId: subscription.id,
        planId: plan.id,
    };
}

/** A valid OPEN PLAN RENEWAL bill on autopay; `over` changes any of it. */
function bill(
    b: Business,
    over: Partial<Prisma.SarohBillUncheckedCreateInput> = {},
) {
    return prisma.sarohBill.create({
        data: {
            organizationId: b.organizationId,
            subscriptionId: b.subscriptionId,
            planId: b.planId,
            stream: "PLAN",
            kind: "RENEWAL",
            collectBy: "AUTOPAY",
            edition: "INDIA",
            currency: "INR",
            catalogueVersion: 1,
            engineVersion: 1,
            cycle: "month",
            cycleStart: day("2030-06-16"),
            cycleEnd: day("2030-07-16"),
            anchorDay: 16,
            bill: {},
            subtotalPaise: 11_100,
            discountPaise: 0,
            creditPaise: 0,
            taxablePaise: 11_100,
            cgstPaise: 999,
            sgstPaise: 999,
            igstPaise: 0,
            taxPaise: 1_998,
            totalPaise: 13_098,
            taxType: "INTRA",
            ...over,
        },
    });
}

const paid = () => ({
    status: "PAID",
    paidAt: new Date(),
    invoiceId: `inv-${tag}-${++n}`,
});
const voided = () => ({
    status: "VOID",
    voidedAt: new Date(),
    voidReason: "REFROZEN",
});

function mandate(
    b: Business,
    over: Partial<Prisma.SarohMandateUncheckedCreateInput> = {},
) {
    return prisma.sarohMandate.create({
        data: {
            organizationId: b.organizationId,
            provider: "RAZORPAY",
            method: "UPI",
            maxAmountPaise: 20_000,
            currency: "INR",
            frequency: "MONTHLY",
            startAt: day("2030-07-16"),
            setupExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
            ...over,
        },
    });
}

function charge(
    billId: string,
    b: Business,
    attempt: number,
    over: Partial<Prisma.SarohChargeUncheckedCreateInput> = {},
) {
    return prisma.sarohCharge.create({
        data: {
            organizationId: b.organizationId,
            billId,
            kind: "PAY_LINK",
            key: over.key ?? billChargeKey(billId, attempt),
            attempt,
            amountPaise: 13_098,
            currency: "INR",
            ...over,
        },
    });
}

const unique = { code: "P2002" };

afterAll(async () => {
    await prisma.$disconnect();
});

describe("SarohBill partial uniques", () => {
    it("refuses a second live RENEWAL for one business, stream and cycle start, and takes one after the first is VOID", async () => {
        const b = await business();
        const first = await bill(b);
        await expect(bill(b)).rejects.toMatchObject(unique);
        await prisma.sarohBill.update({
            where: { id: first.id },
            data: voided(),
        });
        await expect(bill(b)).resolves.toMatchObject({ status: "OPEN" });
    });

    it("refuses a PAID and an OPEN RENEWAL on one cycle", async () => {
        const b = await business();
        await bill(b, paid());
        await expect(bill(b)).rejects.toMatchObject(unique);
    });

    it("takes a PLAN and an ADDONS RENEWAL with the same cycle start", async () => {
        const b = await business();
        await bill(b);
        await expect(bill(b, { stream: "ADDONS" })).resolves.toMatchObject({
            stream: "ADDONS",
        });
    });

    it("refuses two OPEN RENEWALs on one stream, cycles apart", async () => {
        const b = await business();
        await bill(b);
        await expect(
            bill(b, {
                cycleStart: day("2030-07-16"),
                cycleEnd: day("2030-08-16"),
            }),
        ).rejects.toMatchObject(unique);
    });

    it("takes a FIRST and a CHANGE on the same day, and refuses two OPEN CHANGEs", async () => {
        const b = await business();
        const first = await bill(b, {
            kind: "FIRST",
            collectBy: "SETUP",
            ...paid(),
        });
        await expect(
            bill(b, { kind: "CHANGE", creditedBillId: first.id }),
        ).resolves.toMatchObject({ kind: "CHANGE" });
        const other = await bill(b, {
            kind: "RENEWAL",
            stream: "ADDONS",
            ...paid(),
        });
        await expect(
            bill(b, { kind: "CHANGE", creditedBillId: other.id }),
        ).rejects.toMatchObject(unique);
    });

    it("refuses a second OPEN or PAID bill crediting one bill, and takes one after the first is VOID", async () => {
        const b = await business();
        const credited = await bill(b, {
            kind: "FIRST",
            collectBy: "SETUP",
            ...paid(),
        });
        const change = await bill(b, {
            kind: "CHANGE",
            creditedBillId: credited.id,
            ...paid(),
        });
        await expect(
            bill(b, { kind: "CHANGE", creditedBillId: credited.id }),
        ).rejects.toMatchObject(unique);
        await prisma.sarohBill.update({
            where: { id: change.id },
            data: {
                status: "VOID",
                paidAt: null,
                invoiceId: null,
                voidedAt: new Date(),
                voidReason: "CHANGE_OPENED",
            },
        });
        await expect(
            bill(b, { kind: "CHANGE", creditedBillId: credited.id }),
        ).resolves.toMatchObject({ creditedBillId: credited.id });
    });

    it("takes the year-end merge (a PLAN RENEWAL crediting an ADDONS bill) and refuses a CHANGE crediting that ADDONS bill too", async () => {
        const b = await business();
        const addons = await bill(b, {
            stream: "ADDONS",
            cycleStart: day("2030-06-01"),
            cycleEnd: day("2030-07-01"),
            anchorDay: 1,
            ...paid(),
        });
        await expect(
            bill(b, { creditedBillId: addons.id }),
        ).resolves.toMatchObject({ stream: "PLAN" });
        await expect(
            bill(b, { kind: "CHANGE", creditedBillId: addons.id }),
        ).rejects.toMatchObject(unique);
    });
});

describe("SarohMandate partial uniques", () => {
    it("refuses a second current token, lets an old ACTIVE and a new PENDING coexist, and refuses a second PENDING", async () => {
        const b = await business();
        await mandate(b, {
            status: "ACTIVE",
            isCurrent: true,
            providerTokenId: `token_a_${tag}_${n}`,
        });
        await expect(
            mandate(b, {
                status: "ACTIVE",
                isCurrent: true,
                providerTokenId: `token_b_${tag}_${n}`,
            }),
        ).rejects.toMatchObject(unique);
        await expect(mandate(b)).resolves.toMatchObject({
            status: "PENDING",
        });
        await expect(mandate(b)).rejects.toMatchObject(unique);
    });

    it("refuses one token id twice for one provider", async () => {
        const a = await business();
        const c = await business();
        const providerTokenId = `token_same_${tag}`;
        await mandate(a, { status: "ACTIVE", providerTokenId });
        await expect(
            mandate(c, { status: "ACTIVE", providerTokenId }),
        ).rejects.toMatchObject(unique);
    });
});

describe("SarohCharge partial uniques", () => {
    it("refuses a second charge in flight on one bill, takes a new attempt after a FAILED one, and refuses a reused key", async () => {
        const b = await business();
        const { id } = await bill(b, {
            collectBy: "PAY_LINK",
            payLinkReason: "AUTOPAY_OFF",
            dueAt: new Date(),
        });
        const first = await charge(id, b, 1);
        await expect(charge(id, b, 2)).rejects.toMatchObject(unique);
        await prisma.sarohCharge.update({
            where: { id: first.id },
            data: { status: "FAILED", finalAt: new Date() },
        });
        await expect(charge(id, b, 2)).resolves.toMatchObject({
            key: billChargeKey(id, 2),
        });
        // A retry with the same key finds the row it already wrote.
        await expect(
            charge(id, b, 3, { key: billChargeKey(id, 2) }),
        ).rejects.toMatchObject(unique);
        await expect(
            prisma.sarohCharge.findUnique({
                where: { key: billChargeKey(id, 2) },
            }),
        ).resolves.toMatchObject({ attempt: 2 });
    });
});

describe("the backfill of Subscription.collection", () => {
    it("marks a business on a provider subscription SUBSCRIPTIONS and leaves a Free one null", async () => {
        const sql = readFileSync(
            path.resolve(
                __dirname,
                "../../../../../../packages/database/prisma/migrations/20270301110000_saroh_billing_tokens/migration.sql",
            ),
            "utf8",
        );
        const backfill = /UPDATE "Subscription"[\s\S]*?;/.exec(sql)![0];
        const old = await business({
            provider: "RAZORPAY",
            providerSubscriptionId: `sub_${tag}`,
        });
        const free = await business();
        await prisma.$executeRawUnsafe(backfill);
        await prisma.$executeRawUnsafe(backfill); // idempotent
        const rows = await prisma.subscription.findMany({
            where: { id: { in: [old.subscriptionId, free.subscriptionId] } },
            select: { id: true, collection: true },
        });
        const of = (id: string) => rows.find((r) => r.id === id)?.collection;
        expect(of(old.subscriptionId)).toBe("SUBSCRIPTIONS");
        expect(of(free.subscriptionId)).toBeNull();
    });
});

describeRls("the CHECKs", () => {
    it("refuses a PAID bill without an invoice id", async () => {
        const b = await business();
        await expect(
            bill(b, { status: "PAID", paidAt: new Date() }),
        ).rejects.toThrow(/SarohBill_paid/);
    });

    it("refuses a PAY_LINK bill without dueAt", async () => {
        const b = await business();
        await expect(
            bill(b, { collectBy: "PAY_LINK", payLinkReason: "FAILED" }),
        ).rejects.toThrow(/SarohBill_pay_link/);
    });

    it("refuses a negative credit, and totals that don't add up", async () => {
        const b = await business();
        await expect(
            bill(b, {
                creditPaise: -100,
                taxablePaise: 11_200,
                taxPaise: 1_998,
                totalPaise: 13_198,
            }),
        ).rejects.toThrow(/SarohBill_amounts_whole/);
        await expect(bill(b, { totalPaise: 13_000 })).rejects.toThrow(
            /SarohBill_sums/,
        );
        await expect(
            bill(b, {
                creditPaise: 1_100,
                taxablePaise: 10_000,
                cgstPaise: 900,
                sgstPaise: 900,
                taxPaise: 1_800,
                totalPaise: 11_800,
            }),
        ).resolves.toMatchObject({ creditPaise: 1_100 });
    });

    it("refuses IGST on an INTRA bill and any tax on an EXPORT one", async () => {
        const b = await business();
        await expect(
            bill(b, {
                cgstPaise: 0,
                sgstPaise: 0,
                igstPaise: 1_998,
            }),
        ).rejects.toThrow(/SarohBill_tax_split/);
        await expect(bill(b, { taxType: "EXPORT" })).rejects.toThrow(
            /SarohBill_tax_split/,
        );
    });

    it("refuses a CHANGE crediting nothing, and an unknown kind", async () => {
        const b = await business();
        await expect(bill(b, { kind: "CHANGE" })).rejects.toThrow(
            /SarohBill_change_credits/,
        );
        await expect(bill(b, { kind: "BARTER" })).rejects.toThrow(
            /SarohBill_values/,
        );
    });

    it("refuses a PENDING current token and a CANCELLED one with no cancelledAt", async () => {
        const b = await business();
        await expect(mandate(b, { isCurrent: true })).rejects.toThrow(
            /SarohMandate_current_live/,
        );
        await expect(mandate(b, { status: "CANCELLED" })).rejects.toThrow(
            /SarohMandate_cancelled_at/,
        );
    });

    it("refuses a renewal debit with no token, and an attempt of 0", async () => {
        const b = await business();
        const { id } = await bill(b);
        await expect(
            charge(id, b, 1, { kind: "RENEWAL_DEBIT" }),
        ).rejects.toThrow(/SarohCharge_debit_has_token/);
        await expect(charge(id, b, 0, { key: `sb_${id}_0` })).rejects.toThrow(
            /SarohCharge_values/,
        );
    });

    it("refuses an adjustment with a blank reason, or consumed and cancelled both", async () => {
        const b = await business();
        const base = {
            organizationId: b.organizationId,
            direction: "CREDIT",
            amountPaise: 1_000,
            currency: "INR",
            createdByUserId: "user_staff",
            auditEventId: "audit_1",
        };
        await expect(
            prisma.sarohBillAdjustment.create({
                data: { ...base, reason: "   " },
            }),
        ).rejects.toThrow(/SarohBillAdjustment_values/);
        await expect(
            prisma.sarohBillAdjustment.create({
                data: {
                    ...base,
                    reason: "Goodwill",
                    consumedAt: new Date(),
                    cancelledAt: new Date(),
                },
            }),
        ).rejects.toThrow(/SarohBillAdjustment_one_end/);
    });

    it("refuses an unknown collection and an anchor day of 32", async () => {
        await expect(business({ collection: "CHEQUE" })).rejects.toThrow(
            /Subscription_collection_known/,
        );
        await expect(business({ anchorDay: 32 })).rejects.toThrow(
            /Subscription_anchor_days/,
        );
    });
});

describeRls("row-level security on the tokens tables", () => {
    it("shows another business's context none of the four tables' rows", async () => {
        const a = await business();
        const other = await business();
        const b1 = await bill(a);
        await mandate(a);
        await charge(b1.id, a, 1, {
            kind: "PAY_LINK",
        });
        await prisma.sarohBillAdjustment.create({
            data: {
                organizationId: a.organizationId,
                direction: "CHARGE",
                amountPaise: 500,
                currency: "INR",
                reason: "Sample charge",
                createdByUserId: "user_staff",
                auditEventId: "audit_2",
            },
        });
        const where = { organizationId: a.organizationId };
        const counts = (ctx: string) =>
            Promise.all([
                runInOrgContext(ctx, () => prisma.sarohBill.count({ where })),
                runInOrgContext(ctx, () =>
                    prisma.sarohMandate.count({ where }),
                ),
                runInOrgContext(ctx, () => prisma.sarohCharge.count({ where })),
                runInOrgContext(ctx, () =>
                    prisma.sarohBillAdjustment.count({ where }),
                ),
            ]);
        expect(await counts(other.organizationId)).toEqual([0, 0, 0, 0]);
        expect(await counts(a.organizationId)).toEqual([1, 1, 1, 1]);
    });
});
