/**
 * The showcase businesses (DEC-284): the seed's own businesses, with their
 * people, logins and data, written on any database — the dev environment
 * and production, India and Global — for the team to sign in to for
 * examples, checks and load tests. They work with no limit; only the
 * numbers leave them out (`Organization.isShowcase`).
 *
 * What it writes is what the seed writes, from the seed's own modules
 * (`seed/showcase/run.ts`, `seed/global/run.ts`), never a copy:
 *
 * - India: Rye & Co., Pulse Fitness, Kavi Dental, Gulmohar Salon & Bridal
 *   and the rest of the showcase; Northwind Supply too where the base seed
 *   made it (the dev environment), never on production.
 * - Global: Thistlewick Bakery, Larkspur & Vane, Ironvale Fitness and
 *   Wrenfield Dental.
 * - Their owner (`demo@saroh.dev`) and team logins (`@saroh.dev`), whose
 *   password is `SEED_PASSWORD` (required off this machine, never printed),
 *   hashed with better-auth's own hasher.
 *
 * Then, so nothing real can start from these rows:
 *
 * - every one is marked `isShowcase`;
 * - each is on its plan (Grow or Pro, as the seed puts it) through an
 *   admin plan override with no end, and its Saroh `Subscription` is
 *   removed: the renewal job never sees one, and nothing is ever charged;
 * - off this machine, no payment or email provider connection is written
 *   (`stand-in-providers.ts`), and the run fails if one is there;
 * - no job is queued.
 *
 * One transaction. It refuses, writing nothing, when an address or a login
 * it writes is a real business's or person's, or when the database has no
 * live India or Global catalogue (the seed would otherwise install its
 * sample one). A second run adds no row; `--dry-run` does the same work and
 * rolls it back. Runbook: docs/architecture/runbooks/SHOWCASE_BUSINESSES.md.
 *
 * On a database the product runs on, these businesses gather rows the seed
 * didn't write. Analytics aggregates the API computed for them are cleared
 * every run (the seed writes its own for the same days). A sale made in
 * one, by hand or by the membership renewal job, can block the seed (an
 * invoice holding a number it needs, an order on a customer it rewrites);
 * `clearTestData` deletes the sales in them the seed didn't write, and the
 * dry run counts them first.
 */
import type { PrismaClient } from "@prisma/client";

import { isThrowawayDatabase } from "../database-target";
import { setStatementTimeout } from "../org-context";
import { liveCatalogueVersion } from "../pricing-catalogue";
import { onTransaction } from "../rls-proxy";
import { OWNER_EMAIL, seedPassword } from "../seed/data";
import { GLOBAL_BUSINESSES } from "../seed/global/data";
import { hashPassword, id } from "../seed/helpers";
import { NORTHWIND, SHOWCASE_KEY } from "../seed/showcase/data";
import { PLACEHOLDER_CREDENTIALS } from "../seed/stand-in-providers";
import type { TransactionClient } from "../transaction";

/** Every row the seed writes carries it. */
const SEED_ID = "seed\\_%";
/** The seed's owner of every showcase business. */
const OWNER_ID = id("user", "owner");
const OWNER_ACCOUNT_ID = id("account", "owner");
/** Flags the showcase turns on per business; registered dark if missing. */
const FLAG_KEYS = [
    ...[
        "COMMERCE",
        "CRM",
        "APPOINTMENTS",
        "WEBSITE",
        "PAYMENTS",
        "INSIGHTS",
        "COMMUNICATIONS",
        "AUTOMATIONS",
        "COURSES",
        "CLASS_PACKS",
    ].map((m) => `MODULE_${m}`),
    "ASK_AI",
    "PLAN_ENFORCEMENT",
    "SITE_SHOP",
];
/** Where the showcase's businesses live: India's, Global's, and Northwind. */
const SHOWCASE_PREFIX = id(SHOWCASE_KEY, "");
const GLOBAL_PREFIX = "seed_gl_";
/** Each Global business's plan, as the seed means it (owner, 16 Nov). */
const GLOBAL_PLAN = new Map(
    GLOBAL_BUSINESSES.map((b) => [`${GLOBAL_PREFIX}${b.key}_org`, b.plan]),
);

/** The whole write: the showcase is tens of thousands of rows. */
const TIMEOUT_MS = 60 * 60_000;

export interface ShowcaseReport {
    businesses: { id: string; name: string; slug: string; edition: string }[];
    /**
     * Rows the seed added (net), not counting what was cleared or what the
     * running API wrote meanwhile: 0 on a second run.
     */
    created: number;
    /** Per table, where `created` is not 0. */
    changes: Record<string, number>;
    /**
     * Rows of theirs the seed didn't write: aggregates cleared before it
     * ran; sales cleared with `clearTestData`, else only counted.
     */
    cleared: {
        aggregates: number;
        invoices: number;
        orders: number;
        packs: number;
        memberships: number;
    };
    dryRun: boolean;
}

export interface ShowcaseOptions {
    dryRun?: boolean;
    now?: Date;
    env?: NodeJS.ProcessEnv;
    /** The seed's writers; replaced in tests. */
    seed?: (now: Date, tx: TransactionClient) => Promise<void>;
    /** better-auth's hasher; replaced where its ESM build can't load (Jest). */
    hash?: (password: string) => Promise<string>;
    /** Delete the invoices in them the seed didn't write (`--clear-test-data`). */
    clearTestData?: boolean;
}

/** The seed's two showcase writers, India's then Global's. */
async function seedBoth(now: Date): Promise<void> {
    const { seedShowcase } = await import("../seed/showcase/run");
    const { seedGlobal } = await import("../seed/global/run");
    await seedShowcase(now);
    await seedGlobal(now);
}

export async function makeShowcaseBusinesses(
    db: PrismaClient,
    options: ShowcaseOptions = {},
): Promise<ShowcaseReport> {
    const env = options.env ?? process.env;
    const now = options.now ?? new Date();
    const dryRun = options.dryRun ?? false;
    const local = isThrowawayDatabase(env.DATABASE_URL);
    // Before anything is read: off this machine the password is the
    // operator's own, 12+ characters, never the documented fixture.
    const password = seedPassword(env);
    if (!local) await requireLiveCatalogues(db, now);
    await requireGlobalAddresses(db);

    const run = async (tx: TransactionClient): Promise<ShowcaseReport> => {
        await setStatementTimeout(tx, TIMEOUT_MS);
        // Inside one transaction the planner has no statistics for the rows
        // the seed has just written, and a nested loop over them runs for
        // minutes. This transaction only.
        await tx.$executeRaw`SELECT set_config('enable_nestloop', 'off', true)`;
        const cleared = await clearTheirRows(
            tx,
            options.clearTestData ?? false,
        );
        // Counted after the clearing: what went is reported apart.
        const before = await countRows(tx);
        await ensureOwner(tx, await (options.hash ?? hashPassword)(password));
        await ensureFlags(tx);
        // Every ambient `prisma` call the seed makes joins this transaction.
        await onTransaction(tx, () => (options.seed ?? seedBoth)(now, tx));
        const businesses = await showcaseBusinesses(tx);
        const ids = businesses.map((b) => b.id);
        await tx.organization.updateMany({
            where: { id: { in: ids } },
            data: { isShowcase: true },
        });
        await planByOverride(tx, ids, now);
        await assertNothingReal(tx);
        await assertNothingStarts(tx, ids, local);
        const changes = await seedChanges(tx, before);
        return {
            businesses,
            created: Object.values(changes).reduce((a, n) => a + n, 0),
            changes,
            cleared,
            dryRun,
        };
    };

    let report: ShowcaseReport | undefined;
    try {
        await db.$transaction(
            async (tx) => {
                report = await run(tx);
                if (dryRun) throw new DryRunRollback();
            },
            { maxWait: 30_000, timeout: TIMEOUT_MS },
        );
    } catch (e) {
        if (!(e instanceof DryRunRollback)) throw e;
    }
    if (!report) throw new Error("The showcase run finished without a report");
    return report;
}

/** Thrown inside a dry run's transaction to undo it; never escapes. */
class DryRunRollback extends Error {}

/**
 * Off this machine, both editions need a live catalogue: the seed installs
 * its SAMPLE catalogue (made-up prices) on an edition that has none.
 */
async function requireLiveCatalogues(db: PrismaClient, now: Date) {
    for (const edition of ["INDIA", "GLOBAL"] as const) {
        if (!(await liveCatalogueVersion(db, edition, now))) {
            throw new Error(
                `No ${edition} pricing catalogue is live on this database. Publish one in admin first; nothing was written.`,
            );
        }
    }
}

/**
 * The Global businesses are made new each run, so an address that is a
 * real business's would fail on its unique index: say which instead.
 * (India's are written by address; `assertNothingReal` catches those.)
 */
async function requireGlobalAddresses(db: PrismaClient) {
    const taken = await db.organization.findMany({
        where: {
            slug: { in: GLOBAL_BUSINESSES.map((b) => b.slug) },
            id: { not: { startsWith: GLOBAL_PREFIX } },
        },
        select: { slug: true },
    });
    if (taken.length > 0) {
        throw new Error(
            `The address ${taken.map((t) => `"${t.slug}"`).join(", ")} is another business's; nothing was written.`,
        );
    }
}

/** The seed's owner, `demo@saroh.dev`, as the base seed makes them. */
async function ensureOwner(tx: TransactionClient, hash: string) {
    const holder = await tx.user.findUnique({
        where: { email: OWNER_EMAIL },
        select: { id: true },
    });
    if (holder && holder.id !== OWNER_ID) {
        throw new Error(
            `${OWNER_EMAIL} is a person the seed didn't make (${holder.id}); nothing was written.`,
        );
    }
    await tx.user.upsert({
        where: { id: OWNER_ID },
        update: {},
        create: {
            id: OWNER_ID,
            email: OWNER_EMAIL,
            name: "Demo Owner",
            emailVerified: true,
        },
    });
    // Left alone on a re-run, as the showcase's logins are.
    await tx.account.upsert({
        where: { id: OWNER_ACCOUNT_ID },
        update: {},
        create: {
            id: OWNER_ACCOUNT_ID,
            accountId: OWNER_ID,
            providerId: "credential",
            userId: OWNER_ID,
            password: hash,
        },
    });
}

/**
 * The rollout flags the showcase turns on per business, registered dark
 * where missing (as the base seed does); one already there is left alone.
 */
async function ensureFlags(tx: TransactionClient) {
    for (const key of FLAG_KEYS) {
        await tx.featureFlag.upsert({
            where: { key },
            update: {},
            create: {
                id: `flag_${key}`,
                key,
                description: `Registered by the showcase businesses script (DEC-284); off unless turned on.`,
                enabledByDefault: false,
            },
        });
    }
}

/**
 * Every showcase business: India's and Global's, and Northwind where the
 * base seed made it. Not the base seed's other fixtures (a plan ending, a
 * newcomer…), whose subscriptions are what they test.
 */
async function showcaseBusinesses(tx: TransactionClient) {
    return tx.organization.findMany({
        where: {
            OR: [
                { id: { startsWith: SHOWCASE_PREFIX } },
                { id: { startsWith: GLOBAL_PREFIX } },
                { id: NORTHWIND.orgId },
            ],
            memberships: { some: { userId: OWNER_ID } },
        },
        select: { id: true, name: true, slug: true, edition: true },
        orderBy: [{ edition: "asc" }, { name: "asc" }],
    });
}

/**
 * Each business's plan as an admin plan override with no end, and no Saroh
 * subscription: nothing renews, nothing is charged, nothing reads as paused.
 */
async function planByOverride(
    tx: TransactionClient,
    orgIds: string[],
    now: Date,
) {
    const subscriptions = await tx.subscription.findMany({
        where: { organizationId: { in: orgIds } },
        select: { organizationId: true, plan: { select: { key: true } } },
    });
    for (const s of subscriptions) {
        // A Global business's plan is the fixture's: production's Global
        // catalogue has only Free today, so the seed's row says Free.
        const planKey =
            GLOBAL_PLAN.get(s.organizationId) ??
            s.plan.key.replace(/^catalog\./, "");
        const overrideId = id("showcase", "plan", s.organizationId);
        const override = {
            kind: "plan",
            key: "plan",
            planKey,
            value: null,
            moduleKey: null,
            expiresAt: null,
            revokedAt: null,
            reason: "Showcase business (DEC-284): on its plan with no subscription, so nothing renews or is charged.",
            grantedByUserId: OWNER_ID,
        };
        await tx.entitlementOverride.upsert({
            where: { id: overrideId },
            update: override,
            create: {
                id: overrideId,
                organizationId: s.organizationId,
                ...override,
                createdAt: now,
            },
        });
    }
    await tx.subscription.deleteMany({
        where: { organizationId: { in: orgIds } },
    });
}

/**
 * Refuse (the transaction rolls back) when a seed row landed on something
 * the seed didn't make: an address or a login that is a real business's or
 * person's. The seed writes by address and by email, so a clash shows as
 * its own membership or login on a business or person without a seed id.
 */
async function assertNothingReal(tx: TransactionClient) {
    const memberships = await tx.membership.findMany({
        where: {
            id: { startsWith: "seed_" },
            OR: [
                { organizationId: { not: { startsWith: "seed_" } } },
                { userId: { not: { startsWith: "seed_" } } },
            ],
        },
        select: { organizationId: true, userId: true },
        take: 5,
    });
    const accounts = await tx.account.findMany({
        where: {
            id: { startsWith: "seed_" },
            userId: { not: { startsWith: "seed_" } },
        },
        select: { userId: true },
        take: 5,
    });
    if (memberships.length + accounts.length > 0) {
        const which = [
            ...memberships.map((m) => `business ${m.organizationId}`),
            ...accounts.map((a) => `person ${a.userId}`),
        ];
        throw new Error(
            `An address or login the showcase writes belongs to a business or person the seed didn't make (${Array.from(new Set(which)).join(", ")}); nothing was written.`,
        );
    }
}

/**
 * Nothing these rows hold can reach out: no job queued for them, and off
 * this machine no provider connection that reads as connected.
 */
async function assertNothingStarts(
    tx: TransactionClient,
    orgIds: string[],
    local: boolean,
) {
    // Only this transaction's: on a live database the API queues jobs for
    // these businesses while the run goes on (a crawler's visit to a site).
    const [{ jobs }] = await tx.$queryRaw<{ jobs: number }[]>`
        SELECT count(*)::int AS jobs FROM "Job"
        WHERE "organizationId" = ANY(${orgIds})
          AND xmin = pg_current_xact_id()::xid`;
    if (jobs > 0) {
        throw new Error(
            `The showcase queued ${jobs} job(s); it must queue none. Nothing was written.`,
        );
    }
    if (local) return;
    const scope = { organizationId: { in: orgIds }, status: "CONNECTED" };
    const connected =
        (await tx.merchantPaymentProvider.count({ where: scope })) +
        (await tx.communicationProvider.count({ where: scope }));
    if (connected > 0) {
        throw new Error(
            `${connected} provider connection(s) read as connected on a showcase business (stand-ins hold "${PLACEHOLDER_CREDENTIALS.encryptedCredentials}"); nothing was written.`,
        );
    }
}

/** Every showcase business, by id: India's, Global's and Northwind. */
const IN_SHOWCASE = {
    OR: [
        { organizationId: { startsWith: SHOWCASE_PREFIX } },
        { organizationId: { startsWith: GLOBAL_PREFIX } },
        { organizationId: NORTHWIND.orgId },
    ],
};
const NOT_SEEDED = { NOT: { id: { startsWith: "seed_" } } };

/**
 * Before the seed runs: the analytics aggregates the API computed for these
 * businesses (it recomputes them; the seed writes its own for the same
 * days, on the same unique key), always. With `clearTestData`, the sales
 * in them the seed didn't write, made by hand or by the running product
 * (the membership renewal job's invoices): an invoice can hold a number
 * the seed needs, and an order, pack sold or membership holds on
 * (`Restrict`) to the seeded customer, product, pack or plan the seed
 * rewrites. Without it they are only counted. What hangs off them goes
 * with them (Cascade) or lets go (SetNull); the order's discount use and
 * legacy payment are `Restrict`, so they go first.
 */
async function clearTheirRows(tx: TransactionClient, clearTestData: boolean) {
    const theirs = { ...IN_SHOWCASE, ...NOT_SEEDED };
    const aggregates = (
        await tx.analyticsDailyAggregate.deleteMany({ where: theirs })
    ).count;
    const sales = {
        invoices: await tx.invoice.count({ where: theirs }),
        orders: await tx.order.count({ where: theirs }),
        packs: await tx.packPurchase.count({ where: theirs }),
        memberships: await tx.customerSubscription.count({ where: theirs }),
    };
    if (clearTestData) {
        await tx.invoice.deleteMany({ where: theirs });
        const order = { order: theirs };
        await tx.discountRedemption.deleteMany({ where: order });
        await tx.refund.deleteMany({ where: { transaction: order } });
        await tx.transaction.deleteMany({ where: order });
        await tx.order.deleteMany({ where: theirs });
        await tx.packPurchase.deleteMany({ where: theirs });
        await tx.customerSubscription.deleteMany({ where: theirs });
    }
    return { aggregates, ...sales };
}

/** Every table with an `id`, and whether it has an `organizationId`. */
async function seedTables(tx: TransactionClient) {
    return tx.$queryRaw<{ table: string; org: boolean }[]>`
        SELECT c.table_name AS "table",
               bool_or(c.column_name = 'organizationId') AS org
        FROM information_schema.columns c
        JOIN information_schema.tables t
          ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = current_schema()
          AND t.table_type = 'BASE TABLE'
          AND c.column_name IN ('id', 'organizationId')
          AND c.table_name <> '_prisma_migrations'
        GROUP BY c.table_name
        HAVING bool_or(c.column_name = 'id')
        ORDER BY 1`;
}

/** The rows of one table the seed owns: its ids, and its businesses' rows. */
function ownedWhere(org: boolean) {
    return org
        ? `(id::text LIKE $1 OR "organizationId"::text LIKE $1)`
        : `id::text LIKE $1`;
}
const quoted = (table: string) => `"${table.replace(/"/g, '""')}"`;

/**
 * Every row the seed owns, per table: its `seed_` ids, and every row of its
 * businesses. Before and after, in the same transaction.
 *
 * shortcut: a child row with neither a seed id nor its own organizationId
 * is not counted; the seed writes every row it makes on a seed id.
 */
async function countRows(tx: TransactionClient): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const { table, org } of await seedTables(tx)) {
        const rows = await tx.$queryRawUnsafe<{ n: bigint }[]>(
            `SELECT count(*) AS n FROM ${quoted(table)} WHERE ${ownedWhere(org)}`,
            SEED_ID,
        );
        counts.set(table, Number(rows[0].n));
    }
    return counts;
}

/**
 * Per table, the rows the seed added since `before`. A table this
 * transaction wrote no row of is left out: what changed there is the
 * running API's doing (a job queued for one of these businesses, a visit
 * to its site) or went with a business the seed made anew (Global's),
 * never a row the seed added.
 */
async function seedChanges(
    tx: TransactionClient,
    before: Map<string, number>,
): Promise<Record<string, number>> {
    const changes: Record<string, number> = {};
    for (const { table, org } of await seedTables(tx)) {
        const [{ n, ours }] = await tx.$queryRawUnsafe<
            { n: bigint; ours: boolean }[]
        >(
            `SELECT count(*) AS n,
                    bool_or(xmin = pg_current_xact_id()::xid) AS ours
             FROM ${quoted(table)} WHERE ${ownedWhere(org)}`,
            SEED_ID,
        );
        const diff = Number(n) - (before.get(table) ?? 0);
        if (diff !== 0 && ours) changes[table] = diff;
    }
    return changes;
}
