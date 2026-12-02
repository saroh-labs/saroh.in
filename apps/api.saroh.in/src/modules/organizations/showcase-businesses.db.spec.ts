/**
 * The showcase businesses script (DEC-284) against a real Postgres, with a
 * small stand-in for the seed (the whole seed is run by hand, runbook
 * SHOWCASE_BUSINESSES.md): it writes its owner and login, marks what the
 * seed wrote `isShowcase`, moves each Saroh subscription to a plan
 * override, adds no row on a second run, rolls a dry run back, and refuses,
 * writing nothing, when an address or a login is a real business's or
 * person's. The unit is packages/database/src/backfill/showcase-businesses.ts
 * (imported from source, as demo-businesses is). Integration project
 * (TEST_DATABASE_URL), plain and `TEST_RLS=on`.
 */
import type { TransactionClient } from "@saroh/database";
import { prisma } from "@saroh/database";

import { makeShowcaseBusinesses } from "../../../../../packages/database/src/backfill/showcase-businesses";

const tag = `${process.pid}${Date.now() % 100000}`;
const ORG = "seed_sc_spec_org";
const OWNER = "seed_user_owner";
// A database on this machine: the fixture password, no catalogue check.
const env = { DATABASE_URL: "postgresql://test@localhost:5432/showcase" };
const hash = (password: string) => Promise.resolve(`hashed:${password.length}`);
let planId = "";

/** What the seed would write for one business, much smaller. */
async function seedOne(_now: Date, tx: TransactionClient) {
    await tx.organization.upsert({
        where: { slug: `showcase-spec-${tag}` },
        update: { name: "Spec Studio" },
        create: { id: ORG, name: "Spec Studio", slug: `showcase-spec-${tag}` },
    });
    await tx.membership.upsert({
        where: { id: "seed_sc_spec_membership_demo" },
        update: {},
        create: {
            id: "seed_sc_spec_membership_demo",
            organizationId: ORG,
            userId: OWNER,
            role: "OWNER",
        },
    });
    // The seed puts it on Pro by a Saroh subscription, as it does locally.
    await tx.subscription.upsert({
        where: { organizationId: ORG },
        update: { planId, status: "ACTIVE" },
        create: {
            id: "seed_sc_spec_subscription",
            organizationId: ORG,
            planId,
        },
    });
}

beforeAll(async () => {
    planId = (
        await prisma.plan.create({
            data: {
                key: "catalog.pro",
                version: 900_000 + Math.floor(Math.random() * 90_000),
                name: "Pro",
                entitlements: {},
            },
        })
    ).id;
});

describe("the showcase businesses script (DB, DEC-284)", () => {
    it("a dry run reports what it would add and writes nothing", async () => {
        const report = await makeShowcaseBusinesses(prisma, {
            dryRun: true,
            env,
            hash,
            seed: seedOne,
        });
        expect(report.dryRun).toBe(true);
        expect(report.created).toBeGreaterThan(0);
        expect(report.businesses.map((b) => b.id)).toEqual([ORG]);
        expect(await prisma.organization.count({ where: { id: ORG } })).toBe(0);
        expect(await prisma.user.count({ where: { id: OWNER } })).toBe(0);
    });

    it("the first run marks it a showcase, on Pro by an override and no subscription", async () => {
        const report = await makeShowcaseBusinesses(prisma, {
            env,
            hash,
            seed: seedOne,
        });
        expect(report.created).toBeGreaterThan(0);
        const org = await prisma.organization.findUniqueOrThrow({
            where: { id: ORG },
            select: {
                isShowcase: true,
                isDemo: true,
                subscription: { select: { id: true } },
                entitlementOverrides: {
                    select: { kind: true, planKey: true, expiresAt: true },
                },
            },
        });
        expect(org).toEqual({
            isShowcase: true,
            isDemo: false,
            subscription: null,
            entitlementOverrides: [
                { kind: "plan", planKey: "pro", expiresAt: null },
            ],
        });
        // Its owner signs in with the password the run was given.
        const account = await prisma.account.findFirstOrThrow({
            where: { userId: OWNER, providerId: "credential" },
            select: { password: true },
        });
        expect(account.password).toMatch(/^hashed:/);
        expect(await prisma.job.count({ where: { organizationId: ORG } })).toBe(
            0,
        );
    });

    it("a second run adds no row, and a dry run after it says 0", async () => {
        const again = await makeShowcaseBusinesses(prisma, {
            env,
            hash,
            seed: seedOne,
        });
        expect(again.created).toBe(0);
        const dry = await makeShowcaseBusinesses(prisma, {
            dryRun: true,
            env,
            hash,
            seed: seedOne,
        });
        expect(dry.created).toBe(0);
    });

    it("on a live database: clears the API's aggregates, and its sales only when asked", async () => {
        // What the running product made in it (dev, 30 Nov): an aggregate
        // on a key the seed writes, a renewal invoice.
        await prisma.analyticsDailyAggregate.create({
            data: {
                id: `job_agg_${tag}`,
                organizationId: ORG,
                siteId: "",
                date: new Date("2026-11-30T00:00:00Z"),
                type: "pageview",
                dimension: "path",
                dimensionValue: "/",
                count: 3,
            },
        });
        await prisma.invoice.create({
            data: {
                id: `renewal_invoice_${tag}`,
                organizationId: ORG,
                number: `INV-${tag}`,
                currency: "INR",
                subtotal: 100,
                total: 100,
            },
        });
        const real = await prisma.organization.create({
            data: { name: "A real shop", slug: `real-shop-${tag}` },
        });
        await prisma.invoice.create({
            data: {
                organizationId: real.id,
                currency: "INR",
                subtotal: 1,
                total: 1,
            },
        });

        const left = await makeShowcaseBusinesses(prisma, {
            env,
            hash,
            seed: seedOne,
        });
        expect(left.cleared).toMatchObject({ aggregates: 1, invoices: 1 });
        // What went is not counted as the seed's: a re-run adds 0.
        expect(left.created).toBe(0);
        expect(
            await prisma.invoice.count({ where: { organizationId: ORG } }),
        ).toBe(1);

        const dry = await makeShowcaseBusinesses(prisma, {
            dryRun: true,
            clearTestData: true,
            env,
            hash,
            seed: seedOne,
        });
        expect(dry.cleared).toMatchObject({ aggregates: 0, invoices: 1 });
        expect(
            await prisma.invoice.count({ where: { organizationId: ORG } }),
        ).toBe(1);

        await makeShowcaseBusinesses(prisma, {
            clearTestData: true,
            env,
            hash,
            seed: seedOne,
        });
        expect(
            await prisma.invoice.count({ where: { organizationId: ORG } }),
        ).toBe(0);
        // A business the seed didn't make keeps its own.
        expect(
            await prisma.invoice.count({ where: { organizationId: real.id } }),
        ).toBe(1);
    });

    it("refuses, writing nothing, when an address is a real business's", async () => {
        const real = await prisma.organization.create({
            data: { name: "A real studio", slug: `real-studio-${tag}` },
        });
        const clash = async (_now: Date, tx: TransactionClient) => {
            // The seed writes a business by its address.
            const org = await tx.organization.upsert({
                where: { slug: real.slug },
                update: { name: "Seeded over it" },
                create: { id: "seed_sc_clash_org", name: "x", slug: real.slug },
            });
            await tx.membership.create({
                data: {
                    id: "seed_sc_clash_membership_demo",
                    organizationId: org.id,
                    userId: OWNER,
                    role: "OWNER",
                },
            });
        };
        await expect(
            makeShowcaseBusinesses(prisma, { env, hash, seed: clash }),
        ).rejects.toThrow(
            /belongs to a business or person the seed didn't make/,
        );
        const after = await prisma.organization.findUniqueOrThrow({
            where: { id: real.id },
            select: { name: true, isShowcase: true },
        });
        expect(after).toEqual({ name: "A real studio", isShowcase: false });
    });

    it("refuses, writing nothing, when a login is a real person's", async () => {
        const person = await prisma.user.create({
            data: { email: `real-${tag}@saroh.dev`, name: "A real person" },
        });
        const clash = async (_now: Date, tx: TransactionClient) => {
            // The seed writes a login by its email, then its credential.
            const user = await tx.user.upsert({
                where: { email: person.email },
                update: { name: "Seeded over them" },
                create: { id: "seed_sc_user_x", email: person.email },
            });
            await tx.account.create({
                data: {
                    id: "seed_sc_account_x",
                    accountId: user.id,
                    providerId: "credential",
                    userId: user.id,
                    password: "x",
                },
            });
        };
        await expect(
            makeShowcaseBusinesses(prisma, { env, hash, seed: clash }),
        ).rejects.toThrow(
            /belongs to a business or person the seed didn't make/,
        );
        expect(
            (await prisma.user.findUniqueOrThrow({ where: { id: person.id } }))
                .name,
        ).toBe("A real person");
        expect(
            await prisma.account.count({ where: { userId: person.id } }),
        ).toBe(0);
    });
});
