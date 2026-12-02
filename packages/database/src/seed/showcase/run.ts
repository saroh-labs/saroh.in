import type { Prisma } from "@prisma/client";
import { seedRyeAskAi } from "./rye-ask-ai";

import { holdOpenLines } from "../../backfill/held-stock";
import {
    backfillInvoicePayments,
    describeInvoicePaymentsReport,
} from "../../backfill/invoice-payments";
import { assertDatabaseTarget } from "../../database-target";
import { alignOrderNumberSequence } from "../../order-number";
import {
    ANALYTICS_DAYS,
    ANALYTICS_PATHS,
    CONTACTS as BASE_CONTACTS,
    OWNER_EMAIL,
    passwordHint,
    SEED_PREFIX,
    seedPassword,
} from "../data";
import type { Db } from "../helpers";
import {
    at,
    balanceStockLog,
    buildAnalyticsRows,
    emailFor,
    hashPassword,
    id,
    linkSeededPayers,
    publishSeedPost,
    syncStorefrontFulfilmentTypes,
    utcDay,
    writeSite,
} from "../helpers";
import { seedPlanId } from "../pricing";
import { deleteSeeded } from "../run";
import { seedStandInPaymentProvider } from "../stand-in-providers";
import { checkAchaar, seedAchaar } from "./achaar";
import { bookingRows, planBookings, upsertServices } from "./appointments";
import { RYE, seedBakery } from "./bakery";
import type { BillingContext, InvoiceRows, InvoiceSpec, Seen } from "./billing";
import {
    invoiceRows,
    planCourses,
    planManualInvoices,
    planPacks,
    planSubscriptions,
} from "./billing";
import { checkBoutique, seedBoutique } from "./boutique";
import { checkCarePoint, seedCarePointBilling } from "./carepoint-billing";
import { CAREPOINT_POSTS } from "./carepoint-posts";
import type { RyeCounts } from "./check";
import { checkRye, checkShowcase } from "./check";
import type { KaviCounts } from "./clinic";
import { checkKavi, KAVI, seedClinic } from "./clinic";
import { KAVI_DESK } from "./clinic-data";
import type { OrderStatus, PaymentStatus, SellableProduct } from "./commerce";
import { planOrders, toPaise, upsertCatalog } from "./commerce";
import { checkDummyContacts, scrubSeededPhones } from "./contact-check";
import type { LeadSpec } from "./crm";
import { planLeads, upsertPipeline } from "./crm";
import type { ModuleKey, OrgRole, ShowcaseBusiness, TeamMember } from "./data";
import {
    CAREPOINT,
    LEAD_TIMELINE,
    LUMEN_POSTS,
    NORTHWIND,
    NORTHWIND_BASE_PRODUCT_DEMAND,
    NORTHWIND_CATEGORY_INDEX,
    NORTHWIND_LEADS,
    NORTHWIND_NEW_CATEGORIES,
    NORTHWIND_NEW_PRODUCTS,
    PULSE,
    RENAMED_BUSINESSES,
    RETIRED_BUSINESS_KEYS,
    ROLE_ACCOUNTS,
    SHOWCASE_BUSINESSES,
    SHOWCASE_KEY,
    SHOWCASE_SEED,
    staffEmail,
    TIMEZONE,
} from "./data";
import type { Desk42Counts } from "./desk42";
import { checkDesk42, seedDesk42 } from "./desk42";
import { seedDiaryShop } from "./diary-shop";
import { checkDiaryShop } from "./diary-shop-check";
import { checkFrameVow, seedFrameVow } from "./frame-vow";
import { writeTrailRows } from "./invoice-states";
import type { JournalPost } from "./journal";
import { seedJournal } from "./journal";
import { checkPagdandi, seedPagdandi } from "./pagdandi";
import type { Person } from "./people";
import { earliest, hashKey, istAt, makePeople } from "./people";
import { MOTION } from "./physio-data";
import { checkPixelChai, seedPixelChai } from "./pixel-chai";
import type { PulseCounts } from "./pulse";
import {
    checkPulse,
    planPulse,
    seedPulseTrainingBlock,
    upsertPulseStaff,
} from "./pulse";
import { PULSE_POSTS } from "./pulse-posts";
import { checkPulseShop, PULSE_STORE_ID, seedPulseShop } from "./pulse-shop";
import { createRng } from "./random";
import { NOOR } from "./salon-data";
import type { ShikshaCounts } from "./shiksha";
import { checkShiksha, seedShiksha } from "./shiksha";
import type { TrafficKind } from "./traffic";
import { writeTraffic } from "./traffic";

/**
 * Lay the showcase over the base seed.
 *
 * STRUCTURE is upserted on fixed ids — people, businesses, memberships,
 * modules, catalogue, services, sites — exactly as the base seed does.
 *
 * VOLUME — contacts, customers, orders, bookings, leads and their timelines,
 * form entries, courses and enrolments, subscriptions, pack sales and the
 * classes spent from them, invoices — is regenerated each run: this
 * business's `seed_sc_<key>_` rows are deleted and written again with
 * `createMany`, in one pass per table. The generator is a seeded PRNG and
 * every date is relative to "now" rounded down to the half hour, so a re-run
 * in the same half hour writes the same rows with the same ids and values; a
 * re-run a week later moves the diary, the renewals and the invoices with the
 * calendar instead of leaving "upcoming" bookings in the past. Rows a
 * developer added by hand have no seed id and are never touched.
 *
 * Jobs: none. Bookings made by hand queue a `booking.notify` job in the API;
 * the showcase's bookings are history and queue nothing, and the API starts
 * its own `subscription.renew` run on boot, so the seed never enqueues one.
 * The checks at the end (`./check.ts`) prove all of this and that the money,
 * the numbers, the periods and the capacity reconcile; they stop the run if
 * anything does not.
 */

const sid = (key: string, ...parts: (string | number)[]) =>
    id(SHOWCASE_KEY, key, ...parts);

/** One random stream per business and concern, so editing one leaves the rest. */
const rngFor = (...parts: string[]) =>
    createRng((SHOWCASE_SEED ^ hashKey(...parts)) >>> 0);

const CHUNK = 1000;
async function createInChunks<T>(
    rows: T[],
    write: (data: T[]) => Promise<unknown>,
): Promise<void> {
    for (let k = 0; k < rows.length; k += CHUNK) {
        await write(rows.slice(k, k + CHUNK));
    }
}

const fullName = (p: { first: string; last: string }) => `${p.first} ${p.last}`;

interface Context {
    prisma: Db;
    now: Date;
    password: string;
    demoUserId: string;
}

export async function seedShowcase(
    /** The clock to seed at (`--now=<ISO>`), to prove a date works; else now. */
    clock: Date = new Date(),
): Promise<void> {
    const target = assertDatabaseTarget();
    console.log(`[showcase] target: ${target.database} on ${target.host}`);
    // Before any write: a shared database needs its own password.
    seedPassword();

    const { prisma } = await import("../../client");
    // Rounded down to the half hour: a re-run inside it writes identical rows.
    // Half past and on the hour are both boundaries in Kolkata (UTC+5:30), so
    // a renewal due at local midnight is on the same side of both clocks.
    const now = new Date(Math.floor(clock.getTime() / 1_800_000) * 1_800_000);
    if (Number.isNaN(now.getTime())) {
        throw new Error("--now is not a date: pass an ISO time");
    }
    console.log(`[showcase] now: ${now.toISOString()}`);
    const started = Date.now();
    const jobsBefore = await countJobs(prisma);

    // One hash for every showcase login. better-auth salts each hash, so a
    // shared one verifies for all of them; hashing ~20 times would only cost
    // seconds of scrypt.
    const password = await hashPassword(seedPassword());
    const demo = await prisma.user.findUniqueOrThrow({
        where: { email: OWNER_EMAIL },
        select: { id: true },
    });
    const ctx: Context = { prisma, now, password, demoUserId: demo.id };

    const roleUsers = {
        admin: await ensureUser(ctx, {
            email: ROLE_ACCOUNTS.admin.email,
            name: ROLE_ACCOUNTS.admin.name,
            userId: id("user", "admin"),
            accountId: id("account", "admin"),
        }),
        member: await ensureUser(ctx, {
            email: ROLE_ACCOUNTS.member.email,
            name: ROLE_ACCOUNTS.member.name,
            userId: id("user", "member"),
            accountId: id("account", "member"),
        }),
    };

    await retireBusinesses(ctx);
    // Northwind is the base seed's business: the showcase adds to it where
    // it exists, and goes without it where only the showcase is written
    // (`backfill/showcase-businesses.ts`, on production).
    const northwind = await prisma.organization.findUnique({
        where: { id: NORTHWIND.orgId },
        select: { id: true },
    });
    const businesses: { id: string; name: string; prefix: string }[] = [];
    if (northwind) {
        await seedNorthwind(ctx, roleUsers);
        businesses.push({
            id: NORTHWIND.orgId,
            name: "Northwind Supply",
            prefix: sid("nw", ""),
        });
    }
    // The beauty & dresses boutique the products screens are filmed in (#471).
    businesses.push(
        await seedBoutique({ prisma, now, demoUserId: ctx.demoUserId }),
    );
    // The GST bakery the invoices, orders and subscriptions screens are
    // filmed in (U9). Nisha works its counter as a Member.
    businesses.push(
        await seedBakery({
            prisma,
            now,
            demoUserId: ctx.demoUserId,
            counterUserId: await ensureTeamMember(ctx, {
                first: "Nisha",
                last: "Kulkarni",
                role: "MEMBER",
            }),
        }),
    );
    // Its Ask AI conversations, already asked, for saroh.in's shots.
    await seedRyeAskAi(prisma, now, ctx.demoUserId);
    // The dental clinic the round-2 bookings screens are verified and filmed
    // in (E29). Divya Kamath works its desk as a Member.
    businesses.push(
        await seedClinic({
            prisma,
            now,
            demoUserId: ctx.demoUserId,
            deskUserId: await ensureTeamMember(ctx, KAVI_DESK),
        }),
    );
    // The service studios (vertical demos): a wedding photography and
    // planning studio, and a social-media agency on retainers. Meher Bhati
    // and Nikita Rathi work their diaries as Members.
    const frameVow = await seedFrameVow({
        prisma,
        now,
        demoUserId: ctx.demoUserId,
        memberUserId: await ensureTeamMember(ctx, {
            first: "Meher",
            last: "Bhati",
            role: "MEMBER",
        }),
    });
    businesses.push(frameVow);
    const pixelChai = await seedPixelChai({
        prisma,
        now,
        demoUserId: ctx.demoUserId,
        memberUserId: await ensureTeamMember(ctx, {
            first: "Nikita",
            last: "Rathi",
            role: "MEMBER",
        }),
    });
    businesses.push(pixelChai);
    // Two demo shops: Ammi Ki Barni, a home pickle kitchen in Lucknow
    // (Faizan Khan takes the orders as an Admin), and Margin Books, a
    // bookshop with a café corner in Pune (Siddharth Kale, a Member).
    businesses.push(
        await seedAchaar({
            prisma,
            now,
            demoUserId: ctx.demoUserId,
            staffUserId: await ensureTeamMember(ctx, {
                first: "Faizan",
                last: "Khan",
                role: "ADMIN",
            }),
            staffRole: "ADMIN",
        }),
        await seedPagdandi({
            prisma,
            now,
            demoUserId: ctx.demoUserId,
            staffUserId: await ensureTeamMember(ctx, {
                first: "Siddharth",
                last: "Kale",
                role: "MEMBER",
            }),
            staffRole: "MEMBER",
        }),
    );
    // Two vertical demos (unit 4): a coaching centre in Jaipur and a
    // coworking space in Pune, each linking its own payers.
    const vertical = {
        prisma,
        now,
        demoUserId: ctx.demoUserId,
        teamUser: (person: TeamMember) => ensureTeamMember(ctx, person),
    };
    const shiksha = await seedShiksha(vertical);
    const desk42 = await seedDesk42(vertical);
    businesses.push(shiksha, desk42);
    const linksOwnPayers = new Set([
        RYE.orgId,
        KAVI.orgId,
        shiksha.id,
        desk42.id,
        frameVow.id,
        pixelChai.id,
    ]);
    // A salon and bridal studio in Jaipur and a physio clinic in
    // Indiranagar: diaries with several people, packs, memberships the desk
    // books, a counter, and a journal (`diary-shop*.ts`).
    const diaryShops = [NOOR, MOTION];
    for (const biz of diaryShops) {
        businesses.push(
            await seedDiaryShop(
                {
                    prisma,
                    now,
                    demoUserId: ctx.demoUserId,
                    deskUserId: await ensureTeamMember(ctx, {
                        ...biz.desk,
                        role: "MEMBER",
                    }),
                },
                biz,
            ),
        );
    }
    for (const business of SHOWCASE_BUSINESSES) {
        const orgId = await seedBusiness(ctx, business, roleUsers);
        await seedExtras(ctx, business, orgId);
        businesses.push({
            id: orgId,
            name: business.name,
            prefix: sid(business.key, ""),
        });
    }

    // Every shelf the showcase set opens its stock log (#513), counted by
    // each business's owner at the seed's (past) now. Seeded businesses
    // only: on a shared database a real business's log is its owner's.
    const seeded = await prisma.organization.findMany({
        where: { id: { startsWith: SEED_PREFIX } },
        select: { id: true },
    });
    for (const { id: organizationId } of seeded) {
        await balanceStockLog(prisma, { organizationId, at: now });
    }
    // Which ways each storefront offers, now its orders exist (B2a).
    await syncStorefrontFulfilmentTypes(
        prisma,
        businesses.map((b) => b.id),
    );
    // Each business's one order-number series (P3, DEC-066) continues from
    // its fixtures: the next order taken by hand follows the highest.
    for (const b of businesses) {
        await alignOrderNumberSequence(prisma, b.id);
    }
    // Every paying customer gets a contact, as a payment would give them,
    // so the Customers list shows them (C2).
    // Rye & Co. and Kavi Dental link their own (their films count them).
    await linkSeededPayers(
        prisma,
        businesses.map((b) => b.id).filter((id) => !linksOwnPayers.has(id)),
    );
    // Every paid invoice but an order's has its payment in the ledger
    // (DEC-173), written by the same backfill a live database runs.
    const ledger = await backfillInvoicePayments(prisma, {
        organizationIds: businesses.map((b) => b.id),
    });
    if (ledger.skipped.length > 0) {
        throw new Error(
            `The showcase has paid invoices the ledger can't hold: ${describeInvoicePaymentsReport(ledger).join("; ")}`,
        );
    }
    const counts = await checkShowcase(prisma, now, businesses);
    const scrubbed = await scrubSeededPhones(prisma);
    if (scrubbed > 0) {
        console.log(`[showcase] made ${scrubbed} stale phone numbers dummies`);
    }
    await checkDummyContacts(prisma);
    await checkBoutique(prisma);
    const pulse = businesses.find((b) => b.name === PULSE.name);
    const pulseCounts: PulseCounts | null = pulse
        ? await checkPulse(prisma, pulse.id, now)
        : null;
    const ryeCounts: RyeCounts = await checkRye(prisma, RYE.orgId, now);
    const kaviCounts: KaviCounts = await checkKavi(prisma, KAVI.orgId, now);
    const studioCounts = {
        "Golden Hour Weddings": await checkFrameVow(prisma, frameVow.id, now),
        "Loop Local Media": await checkPixelChai(prisma, pixelChai.id, now),
    };
    const demoShopCounts = [
        await checkAchaar(prisma, now),
        await checkPagdandi(prisma, now),
    ];
    const shikshaCounts: ShikshaCounts = await checkShiksha(
        prisma,
        shiksha.id,
        now,
    );
    const desk42Counts: Desk42Counts = await checkDesk42(
        prisma,
        desk42.id,
        now,
    );
    const pulseShop = pulse
        ? await checkPulseShop(prisma, pulse.id, now)
        : null;
    const carepoint = businesses.find((b) => b.name === CAREPOINT.name);
    const carepointCounts = carepoint
        ? await checkCarePoint(prisma, carepoint.id, now)
        : null;
    const diaryShopCounts = [];
    for (const biz of diaryShops) {
        diaryShopCounts.push({
            name: biz.name,
            counts: await checkDiaryShop(prisma, biz, now),
        });
    }
    const jobsAfter = await countJobs(prisma);
    if (jobsAfter !== jobsBefore) {
        throw new Error(
            `The showcase queued jobs (${jobsBefore} → ${jobsAfter}); it must queue none`,
        );
    }
    console.table(counts);
    if (pulseCounts) {
        console.log("[showcase] Pulse Fitness, as its films need it:");
        console.table(pulseCounts);
    }
    console.log("[showcase] Rye & Co., as its films need it:");
    console.table(ryeCounts);
    console.log("[showcase] Kavi Dental, as its films need it:");
    console.table(kaviCounts);
    console.log(
        "[showcase] Golden Hour Weddings and Loop Local Media, as their demos need them:",
    );
    console.table(studioCounts);
    console.log("[showcase] Ammi Ki Barni and Margin Books:");
    console.table(demoShopCounts);
    console.log("[showcase] Aarohan Academy, as its demo needs it:");
    console.table(shikshaCounts);
    console.log("[showcase] Baithak Cowork, as its demo needs it:");
    console.table(desk42Counts);
    if (pulseShop) {
        console.log("[showcase] Pulse Fitness's front desk:");
        console.table(pulseShop);
    }
    if (carepointCounts) {
        console.log("[showcase] CarePoint Clinic's bills and journal:");
        console.table(carepointCounts);
    }
    for (const { name, counts } of diaryShopCounts) {
        console.log(`[showcase] ${name}, as its demos need it:`);
        console.table(counts);
    }

    console.log(
        `[showcase] done in ${((Date.now() - started) / 1000).toFixed(1)}s. ` +
            `Every account's password: ${passwordHint(seedPassword())}`,
    );
}

/** Notification and renewal jobs: the showcase must add none of either. */
const countJobs = (prisma: Db) =>
    prisma.job.count({
        where: { type: { in: ["booking.notify", "subscription.renew"] } },
    });

/**
 * Remove what an earlier line-up seeded for businesses the showcase no longer
 * has, and the staff logins only they used.
 */
async function retireBusinesses(ctx: Context) {
    let removed = 0;
    for (const key of RETIRED_BUSINESS_KEYS) {
        removed += await deleteSeeded(ctx.prisma, sid(key, ""));
    }
    for (const { key, slug } of RENAMED_BUSINESSES) {
        const site = await ctx.prisma.site.findUnique({
            where: { id: sid(key, "site") },
            select: { slug: true },
        });
        if (site && site.slug !== slug) {
            removed += await deleteSeeded(ctx.prisma, sid(key, ""));
        }
    }
    const orphans = await ctx.prisma.user.findMany({
        where: {
            id: { startsWith: sid("user", "") },
            memberships: { none: {} },
        },
        select: { id: true },
    });
    if (orphans.length > 0) {
        const ids = orphans.map((u) => u.id);
        await ctx.prisma.account.deleteMany({ where: { userId: { in: ids } } });
        removed += (
            await ctx.prisma.user.deleteMany({ where: { id: { in: ids } } })
        ).count;
    }
    if (removed > 0) {
        console.log(`[showcase] removed ${removed} rows of retired businesses`);
    }
}

/** GST state names the showcase's registered addresses use. */
const STATE_NAMES: Record<string, string> = { "29": "Karnataka" };

/**
 * The registered address as an invoice prints it — the API's
 * `formatSellerAddress`: "line 1, city PIN, state".
 */
function printedAddress(a: ShowcaseBusiness["registeredAddress"]): string {
    const state = STATE_NAMES[a.gstState];
    if (!state) throw new Error(`No state name for GST state ${a.gstState}`);
    return `${a.addressLine1}, ${a.city} ${a.postalCode}, ${state}`;
}

/**
 * The business's zone (ADR-007): what renewals and "today" are counted in;
 * and its registered address, which its invoices print (DEC-068).
 */
async function setProfile(
    ctx: Context,
    key: string,
    orgId: string,
    address: ShowcaseBusiness["registeredAddress"],
    paper?: ShowcaseBusiness["invoicePaper"],
) {
    const profile = {
        timezone: TIMEZONE,
        ...address,
        ...(paper
            ? { invoiceStyle: paper.style, invoiceColour: paper.colour }
            : {}),
    };
    await ctx.prisma.businessProfile.upsert({
        where: { organizationId: orgId },
        update: profile,
        create: {
            id: sid(key, "profile"),
            organizationId: orgId,
            ...profile,
        },
    });
}

// --- People and access ----------------------------------------------------

async function ensureUser(
    ctx: Context,
    u: { email: string; name: string; userId: string; accountId: string },
): Promise<string> {
    const user = await ctx.prisma.user.upsert({
        where: { email: u.email },
        update: { name: u.name, emailVerified: true },
        create: {
            id: u.userId,
            email: u.email,
            name: u.name,
            emailVerified: true,
        },
    });
    // A credential, not just a User row, so every account can sign in. Left
    // alone on a re-run: re-hashing would rewrite the row for nothing.
    await ctx.prisma.account.upsert({
        where: { id: u.accountId },
        update: {},
        create: {
            id: u.accountId,
            accountId: user.id,
            providerId: "credential",
            userId: user.id,
            password: ctx.password,
        },
    });
    return user.id;
}

async function ensureTeamMember(
    ctx: Context,
    person: TeamMember,
): Promise<string> {
    const handle = staffEmail(person).split("@")[0].replace(/\./g, "_");
    return ensureUser(ctx, {
        email: staffEmail(person),
        name: fullName(person),
        userId: sid("user", handle),
        accountId: sid("account", handle),
    });
}

async function upsertMembership(
    ctx: Context,
    organizationId: string,
    userId: string,
    role: OrgRole,
    membershipId: string,
) {
    await ctx.prisma.membership.upsert({
        where: { organizationId_userId: { organizationId, userId } },
        update: { role },
        create: { id: membershipId, organizationId, userId, role },
    });
}

/**
 * Turn modules on: the `OrganizationModule` row AND the `MODULE_<KEY>` rollout
 * override for this organization. Without the override the flag resolver
 * fails closed and the module reads as switched off (#266, run.ts). The flag
 * rows themselves are registered by the base seed.
 */
async function enableModules(
    ctx: Context,
    key: string,
    orgId: string,
    modules: readonly ModuleKey[],
    byUserId: string,
    enabledAt: Date,
) {
    for (const moduleKey of modules) {
        await ctx.prisma.organizationModule.upsert({
            where: {
                organizationId_moduleKey: { organizationId: orgId, moduleKey },
            },
            update: { status: "ENABLED" },
            create: {
                id: sid(key, "module", moduleKey.toLowerCase()),
                organizationId: orgId,
                moduleKey,
                status: "ENABLED",
                enabledAt,
                enabledByUserId: byUserId,
            },
        });
        const flagKey = `MODULE_${moduleKey}`;
        await ctx.prisma.featureFlagOverride.upsert({
            where: {
                flagKey_organizationId: { flagKey, organizationId: orgId },
            },
            update: { enabled: true },
            create: {
                id: sid(key, "flagoverride", moduleKey.toLowerCase()),
                flagKey,
                organizationId: orgId,
                enabled: true,
            },
        });
    }
}

/**
 * The catalogue plan the base seed uses (`pricing.ts`), so the
 * entitlements (sites, team members) allow what the showcase creates.
 */
async function subscribe(ctx: Context, key: string, orgId: string) {
    const plan = { id: await seedPlanId(ctx.prisma, ctx.now) };
    await ctx.prisma.subscription.upsert({
        where: { organizationId: orgId },
        update: { planId: plan.id, status: "ACTIVE" },
        create: {
            id: sid(key, "subscription"),
            organizationId: orgId,
            planId: plan.id,
            status: "ACTIVE",
            currentPeriodEnd: at(ctx.now, 12, 9),
        },
    });
}

/**
 * Remove this business's generated volume, children first, before it is
 * written again. Scoped to the business's own `seed_sc_<key>_` prefix.
 */
async function clearVolume(ctx: Context, key: string) {
    const where = { id: { startsWith: sid(key, "") } };
    const p = ctx.prisma;
    await p.invoiceLine.deleteMany({ where });
    await p.invoice.deleteMany({ where });
    // The emails that sent and reminded about its invoices (#1129): an
    // invoice's delete leaves them, so they go on their own seeded ids.
    await p.message.deleteMany({ where });
    await p.packRedemption.deleteMany({ where });
    await p.submission.deleteMany({ where });
    await p.activity.deleteMany({ where });
    await p.lead.deleteMany({ where });
    await p.contactNote.deleteMany({ where });
    await p.bookingEvent.deleteMany({ where });
    await p.booking.deleteMany({ where });
    await p.courseEnrollment.deleteMany({ where });
    await p.courseSession.deleteMany({ where });
    await p.course.deleteMany({ where });
    await p.packPurchase.deleteMany({ where });
    await p.customerSubscription.deleteMany({ where });
    await p.orderItem.deleteMany({ where });
    await p.order.deleteMany({ where });
    await p.customer.deleteMany({ where });
    await p.contact.deleteMany({ where });
}

// --- Northwind ------------------------------------------------------------

async function seedNorthwind(
    ctx: Context,
    roleUsers: { admin: string; member: string },
) {
    const { prisma, now } = ctx;
    const key = "nw";
    const orgId = NORTHWIND.orgId;
    const storeId = NORTHWIND.storeId;

    // The team: two role-test accounts and two people who work there.
    await upsertMembership(
        ctx,
        orgId,
        roleUsers.admin,
        "ADMIN",
        id("membership", "admin"),
    );
    await upsertMembership(
        ctx,
        orgId,
        roleUsers.member,
        "MEMBER",
        id("membership", "member"),
    );
    const staffIds: string[] = [];
    for (const person of NORTHWIND.staff) {
        const userId = await ensureTeamMember(ctx, person);
        staffIds.push(userId);
        await upsertMembership(
            ctx,
            orgId,
            userId,
            person.role,
            sid(key, "membership", person.first.toLowerCase()),
        );
    }

    // Categories: the base three plus labels, tools and shipping.
    for (const c of NORTHWIND_NEW_CATEGORIES) {
        await prisma.category.upsert({
            where: {
                organizationId_slug: { organizationId: orgId, slug: c.slug },
            },
            update: { name: c.name },
            create: {
                id: sid(key, "category", c.slug),
                organizationId: orgId,
                name: c.name,
                slug: c.slug,
            },
        });
    }
    const categories = await prisma.category.findMany({
        where: {
            organizationId: orgId,
            slug: { in: Object.keys(NORTHWIND_CATEGORY_INDEX) },
        },
        select: { id: true, slug: true },
    });
    const categoryId = (slug: string) => {
        const found = categories.find((c) => c.slug === slug);
        if (!found) throw new Error(`Northwind has no "${slug}" category`);
        return found.id;
    };

    const newProducts = await upsertCatalog(prisma, {
        storeId,
        orgId,
        currency: "INR",
        categoryId,
        products: NORTHWIND_NEW_PRODUCTS,
        productId: (i) => sid(key, "product", i),
        variantId: (i, v) => sid(key, "variant", i, v),
        listingId: (i) => sid(key, "listing", i),
        listingVariantId: (i, v) => sid(key, "listingvariant", i, v),
        stockLevelId: (i) => sid(key, "stocklevel", i),
        createdAt: (i) => at(now, -(200 - i * 3), 11),
    });
    const baseProducts = await prisma.product.findMany({
        where: {
            organizationId: orgId,
            slug: { in: Object.keys(NORTHWIND_BASE_PRODUCT_DEMAND) },
        },
        select: { id: true, slug: true },
        orderBy: { slug: "asc" },
    });
    const products: SellableProduct[] = [
        ...baseProducts.map((p) => {
            const demand = NORTHWIND_BASE_PRODUCT_DEMAND[p.slug];
            return {
                id: p.id,
                priceCents: toPaise(demand.price),
                bulk: demand.bulk,
                weight: demand.weight,
            };
        }),
        ...newProducts,
    ];

    await clearVolume(ctx, key);

    // Trade customers. Addresses already used by the base seed are reserved
    // so no generated one collides with a base row.
    const used = new Set(BASE_CONTACTS.map((c) => emailFor(c.first, c.last)));
    const peopleRng = rngFor(key, "people");
    const customers = makePeople(peopleRng, NORTHWIND.customers, used, {
        companies: "generated",
        companyShare: 0.9,
        cities: true,
    });

    const planned = planOrders(rngFor(key, "orders"), {
        now,
        count: NORTHWIND.orders,
        days: NORTHWIND.orderDays,
        products,
        customers: customers.length,
        lineWeights: [45, 30, 17, 8],
        weekdayWeights: [0.2, 1, 1.1, 1.05, 1.1, 1, 0.65],
        growth: 0.6,
        openMinute: 9 * 60 + 30,
        closeMinute: 19 * 60,
        taxRate: NORTHWIND.taxRate,
        // Free delivery on a big order, a flat charge otherwise, and nothing
        // for the one in five who collect from the Peenya counter.
        shipping: (subtotal, rng) =>
            subtotal >= NORTHWIND.freeShippingFromPaise || rng.chance(0.2)
                ? 0
                : NORTHWIND.shippingPaise,
        // A 5% trade discount on some larger orders, to the rupee.
        discount: (subtotal, rng) =>
            subtotal > 500_000 && rng.chance(0.15)
                ? Math.round((subtotal * 0.05) / 100) * 100
                : 0,
        status: northwindStatus,
        orderNumber: (n) =>
            `ORD-${String(NORTHWIND.firstOrderNumber + n).padStart(3, "0")}`,
        orderId: (n) => sid(key, "order", n),
        itemId: (n, line) => sid(key, "orderitem", n, line),
        storeId,
        orgId,
        currency: "INR",
    });

    const customerRng = rngFor(key, "customers");
    const customerCreatedAt = customers.map((_, i) => {
        const r = customerRng.next();
        const first = planned.firstOrderAt.get(i);
        return first
            ? new Date(
                  first.getTime() - Math.round(r * 30) * 86_400_000 - 3_600_000,
              )
            : istAt(now, -Math.round(5 + r * 150), 11 * 60);
    });
    await writeCustomers(
        ctx,
        key,
        storeId,
        orgId,
        customers,
        customerCreatedAt,
    );
    await writeOrders(ctx, key, planned);
    // The open ones hold their units, as the order form's reserve does
    // (#511); what each product can sell stays its catalogue `stock`.
    await holdOpenLines(prisma, {
        organizationId: orgId,
        orderIdPrefix: SEED_PREFIX,
    });

    // CRM: the best customers are contacts too, plus prospects not yet buying.
    const prospects = makePeople(
        peopleRng,
        NORTHWIND.contacts - NORTHWIND.contactsFromCustomers,
        used,
        {
            companies: "generated",
        },
    );
    const contactPeople = [
        ...customers.slice(0, NORTHWIND.contactsFromCustomers),
        ...prospects,
    ];
    const sources = [
        "WEBSITE",
        "REFERRAL",
        "WALK_IN",
        "INSTAGRAM",
        "TRADE_FAIR",
    ];
    const contactRng = rngFor(key, "contacts");
    const contactCreatedAt = contactPeople.map((_, i) => {
        const r = contactRng.next();
        return i < NORTHWIND.contactsFromCustomers
            ? customerCreatedAt[i]
            : istAt(
                  now,
                  -Math.round(3 + r * 110),
                  10 * 60 + Math.round(r * 400),
              );
    });
    const contactSource = contactPeople.map(() => contactRng.pick(sources));

    // Leads: mostly prospects, some existing buyers wanting more.
    const leadRng = rngFor(key, "leads");
    const leadContacts = [
        ...Array.from(
            { length: 14 },
            (_, i) => NORTHWIND.contactsFromCustomers + i,
        ),
        ...Array.from({ length: 10 }, (_, i) => i * 3),
    ];
    const specs: LeadSpec[] = leadContacts.map((c) => {
        const template = leadRng.pick(NORTHWIND_LEADS);
        const person = contactPeople[c];
        const createdAt = new Date(
            Math.max(
                contactCreatedAt[c].getTime() + 3_600_000,
                istAt(
                    now,
                    -leadRng.int(2, 70),
                    leadRng.int(10 * 60, 18 * 60),
                ).getTime(),
            ),
        );
        return {
            contactId: sid(key, "contact", c),
            title: `${template.title} — ${person.company ?? fullName(person)}`,
            value: roundValue(template.value * (0.8 + leadRng.next() * 0.5)),
            formId: null,
            createdAt: earliest(createdAt, new Date(now.getTime() - 7_200_000)),
        };
    });

    await writeContacts(
        ctx,
        orgId,
        contactPeople.map((p, i) => ({
            id: sid(key, "contact", i),
            person: p,
            source: contactSource[i],
            createdAt: contactCreatedAt[i],
        })),
    );

    const stages = await prisma.stage.findMany({
        where: { pipelineId: NORTHWIND.pipelineId },
        orderBy: { order: "asc" },
        select: { id: true, name: true },
    });
    const { leads, activities } = planLeads(leadRng, specs, {
        now,
        orgId,
        pipelineId: NORTHWIND.pipelineId,
        stageIds: stages.map((s) => s.id),
        stageNames: stages.map((s) => s.name),
        actorUserIds: [ctx.demoUserId, ...staffIds],
        notes: LEAD_TIMELINE.nw.notes,
        tasks: LEAD_TIMELINE.nw.tasks,
        wonShare: 0.4,
        lostShare: 0.1,
        leadId: (n) => sid(key, "lead", n),
        activityId: (n, k) => sid(key, "activity", n, k),
    });
    await prisma.lead.createMany({ data: leads });
    await prisma.activity.createMany({ data: activities });

    // Analytics that agree with the orders: busier traffic than the base
    // seed's, and paid orders counted from the Order table itself.
    await prisma.analyticsDailyAggregate.deleteMany({
        where: { organizationId: orgId, id: { startsWith: id("agg", "") } },
    });
    await writeAnalytics(ctx, orgId, {
        paths: ANALYTICS_PATHS,
        trendBase: 190,
        trendSlope: 0.8,
        weekendFactor: 0.45,
        idFor: (iso, k) => id("agg", iso, k),
        noiseOffset: 0,
    });

    console.log(
        `[showcase] Northwind Supply: +${newProducts.length} products, ` +
            `+${customers.length} customers, +${planned.orders.length} orders, ` +
            `+${contactPeople.length} contacts, +${leads.length} leads`,
    );
}

function northwindStatus(
    daysAgo: number,
    r1: number,
    r2: number,
): [OrderStatus, PaymentStatus] {
    if (daysAgo < 1) return ["PENDING", r2 < 0.55 ? "PAID" : "UNPAID"];
    if (daysAgo < 3) return ["PROCESSING", r2 < 0.9 ? "PAID" : "UNPAID"];
    if (daysAgo < 8) return ["SHIPPED", "PAID"];
    if (r1 < 0.025) return ["CANCELLED", "REFUNDED"];
    if (r1 < 0.04) return ["CANCELLED", "UNPAID"];
    if (r1 < 0.05) return ["CANCELLED", "FAILED"];
    // A few older orders still waiting on stock: the unfulfilled work Home
    // should be pointing at.
    if (r1 < 0.065 && daysAgo < 25) return ["PROCESSING", "PAID"];
    return ["DELIVERED", "PAID"];
}

/** A lead value to the nearest ₹500, in paise. */
const roundValue = (paise: number) => Math.round(paise / 50_000) * 50_000;

async function writeCustomers(
    ctx: Context,
    key: string,
    storeId: string,
    orgId: string,
    people: readonly Person[],
    createdAt: readonly Date[],
) {
    const rows: Prisma.CustomerCreateManyInput[] = people.map((p, i) => ({
        id: sid(key, "customer", i),
        storeId,
        organizationId: orgId,
        email: p.email,
        firstName: p.first,
        lastName: p.last,
        phone: p.phone,
        country: "India",
        state: p.city?.state ?? "Karnataka",
        city: p.city?.city ?? "Bengaluru",
        zipCode: p.city?.zip ?? "560011",
        createdAt: createdAt[i],
        updatedAt: createdAt[i],
    }));
    await createInChunks(rows, (data) =>
        ctx.prisma.customer.createMany({ data }),
    );
}

async function writeOrders(
    ctx: Context,
    key: string,
    planned: ReturnType<typeof planOrders>,
) {
    const orders = planned.orders.map((o, n) => ({
        ...o,
        customerId: sid(key, "customer", planned.customerOf[n]),
    }));
    await createInChunks(orders, (data) =>
        ctx.prisma.order.createMany({ data }),
    );
    await createInChunks(planned.items, (data) =>
        ctx.prisma.orderItem.createMany({ data }),
    );
}

async function writeContacts(
    ctx: Context,
    orgId: string,
    rows: readonly {
        id: string;
        person: Person;
        source: string;
        createdAt: Date;
    }[],
) {
    const data: Prisma.ContactCreateManyInput[] = rows.map((r) => ({
        id: r.id,
        organizationId: orgId,
        email: r.person.email,
        firstName: r.person.first,
        lastName: r.person.last,
        phone: r.person.phone,
        company: r.person.company,
        source: r.source,
        createdAt: r.createdAt,
        updatedAt: r.createdAt,
    }));
    await createInChunks(data, (chunk) =>
        ctx.prisma.contact.createMany({ data: chunk }),
    );
}

/**
 * Rewrite a business's daily rollups from what its rows say happened: paid
 * orders from the Order table and enquiries from the Submission table, so
 * the Insights totals agree with the lists a viewer clicks through to.
 */
async function writeAnalytics(
    ctx: Context,
    orgId: string,
    shape: {
        paths: readonly { path: string; weight: number }[];
        trendBase: number;
        trendSlope: number;
        weekendFactor: number;
        idFor: (iso: string, key: string) => string;
        noiseOffset: number;
    },
) {
    const since = new Date(
        utcDay(ctx.now).getTime() - ANALYTICS_DAYS * 86_400_000,
    );
    const [paid, entries] = await Promise.all([
        ctx.prisma.order.findMany({
            where: {
                organizationId: orgId,
                paymentStatus: "PAID",
                createdAt: { gte: since },
            },
            select: { createdAt: true },
        }),
        ctx.prisma.submission.findMany({
            where: { organizationId: orgId, createdAt: { gte: since } },
            select: { createdAt: true },
        }),
    ]);
    const byDay = (rows: { createdAt: Date }[]) => {
        const map = new Map<string, number>();
        for (const r of rows) {
            const iso = r.createdAt.toISOString().slice(0, 10);
            map.set(iso, (map.get(iso) ?? 0) + 1);
        }
        return map;
    };

    const rows = buildAnalyticsRows({
        now: ctx.now,
        days: ANALYTICS_DAYS,
        paths: shape.paths,
        idFor: shape.idFor,
        trendBase: shape.trendBase,
        trendSlope: shape.trendSlope,
        weekendFactor: shape.weekendFactor,
        enquiryRate: 0,
        orderRate: 0,
        paidOrders: byDay(paid),
        enquiries: byDay(entries),
        noiseOffset: shape.noiseOffset,
    });
    await createInChunks(rows, (data) =>
        ctx.prisma.analyticsDailyAggregate.createMany({
            data: data.map((r) => ({
                ...r,
                organizationId: orgId,
                siteId: "",
                // The day it counts, so a re-run writes the same row.
                createdAt: r.date,
                updatedAt: r.date,
            })),
        }),
    );
}

// --- The four other businesses ---------------------------------------------

/** Seed one business; returns its organization's id. */
async function seedBusiness(
    ctx: Context,
    biz: ShowcaseBusiness,
    roleUsers: { admin: string; member: string },
): Promise<string> {
    const { prisma, now } = ctx;
    const key = biz.key;
    const createdAt = at(now, -biz.site.createdDaysAgo - 14, 10);

    const org = await prisma.organization.upsert({
        where: { slug: biz.slug },
        update: { name: biz.name },
        create: {
            id: sid(key, "org"),
            name: biz.name,
            slug: biz.slug,
            createdAt,
        },
    });
    const orgId = org.id;
    await setProfile(ctx, key, orgId, biz.registeredAddress, biz.invoicePaper);

    // --- team
    const ownerId = biz.owner
        ? await ensureTeamMember(ctx, biz.owner)
        : ctx.demoUserId;
    if (biz.owner) {
        await upsertMembership(
            ctx,
            orgId,
            ownerId,
            "OWNER",
            sid(key, "membership", "owner"),
        );
    }
    await upsertMembership(
        ctx,
        orgId,
        ctx.demoUserId,
        biz.demoRole,
        sid(key, "membership", "demo"),
    );
    const teamIds = [ownerId];
    for (const person of biz.staff) {
        const userId = await ensureTeamMember(ctx, person);
        teamIds.push(userId);
        await upsertMembership(
            ctx,
            orgId,
            userId,
            person.role,
            sid(key, "membership", person.first.toLowerCase()),
        );
    }
    for (const r of biz.roleAccounts) {
        await upsertMembership(
            ctx,
            orgId,
            roleUsers[r.account],
            r.role,
            sid(key, "membership", r.account),
        );
    }

    await enableModules(ctx, key, orgId, biz.modules, ownerId, createdAt);
    await subscribe(ctx, key, orgId);

    if (biz.paymentProvider) {
        // A stand-in on this machine's database only: its keys are
        // placeholders (`stand-in-providers.ts`).
        await seedStandInPaymentProvider(prisma, {
            id: sid(key, "payments", biz.paymentProvider.toLowerCase()),
            organizationId: orgId,
            provider: biz.paymentProvider,
        });
    }

    const pipelineId = biz.pipeline ? sid(key, "pipeline") : null;
    const stageIds = biz.pipeline
        ? await upsertPipeline(prisma, {
              orgId,
              pipelineId: sid(key, "pipeline"),
              stageId: (i) => sid(key, "stage", i),
              name: biz.pipeline.name,
              stages: biz.pipeline.stages,
          })
        : [];

    const services = await upsertServices(prisma, {
        orgId,
        services: biz.services,
        serviceId: (i) => sid(key, "service", i),
        ruleId: (i, k) => sid(key, "rule", i, k),
        createdAt,
    });

    // Pulse Fitness's people, their hours and its booking rules (U9):
    // structure, before the bookings that name who takes them.
    const pulseStaff =
        key === PULSE.key
            ? await upsertPulseStaff(prisma, {
                  orgId,
                  now,
                  createdAt,
                  services,
                  ownerMembershipId: (
                      await prisma.membership.findUniqueOrThrow({
                          where: {
                              organizationId_userId: {
                                  organizationId: orgId,
                                  userId: ownerId,
                              },
                          },
                          select: { id: true },
                      })
                  ).id,
                  ownerUserId: ownerId,
                  id: (...parts) => sid(key, ...parts),
              })
            : null;

    // Generated volume is rewritten whole, so clear it before anything below
    // writes some.
    await clearVolume(ctx, key);

    // --- website: before the entries, which belong to its form
    const siteIds = {
        site: sid(key, "site"),
        page: (p: number) => sid(key, "page", p),
        pageVersion: (p: number) => sid(key, "pageversion", p),
        section: (p: number, n: number) => sid(key, "section", p, n),
        sectionKey: (p: number, n: number) => sid(key, "sectionkey", p, n),
        form: (p: number, n: number) => sid(key, "form", p, n),
        publication: sid(key, "publication"),
    };
    const siteId = await writeSite(prisma, {
        fixture: biz.site,
        orgId,
        userId: ownerId,
        now,
        ids: siteIds,
        pipelineId,
        serviceId: (i) => sid(key, "service", i),
        footer: { format: "text", value: biz.footer },
    });
    const form = findEnquiryForm(biz, siteIds.form);

    if (biz.demoRole === "REVIEWER") {
        // Invited to this business's site and nothing else — what REVIEWER means.
        await prisma.siteReviewer.upsert({
            where: { siteId_userId: { siteId, userId: ctx.demoUserId } },
            update: {},
            create: {
                id: sid(key, "sitereviewer"),
                organizationId: orgId,
                siteId,
                userId: ctx.demoUserId,
                grantedByUserId: ownerId,
            },
        });
    }
    if (key === "lumen") await seedPosts(ctx, key, orgId, siteId, ownerId);

    // --- people in the CRM: entries first, then other leads, then everyone else
    const entryCount = form ? biz.submissions.length : 0;
    const manualLeadCount = biz.pipeline
        ? Math.max(0, (biz.leadTarget ?? entryCount) - entryCount)
        : 0;
    const peopleRng = rngFor(key, "people");
    const contactCount = Math.max(biz.contacts, entryCount + manualLeadCount);
    const people = makePeople(peopleRng, contactCount, new Set(), {
        companies: biz.companies,
        companyShare: 1,
    });
    const contactIds = people.map((_, i) => sid(key, "contact", i));

    // --- entries and the leads they opened
    const leadRng = rngFor(key, "leads");
    const entryAt = biz.submissions.map((_, i) =>
        istAt(
            now,
            -(
                1 +
                Math.round((i * 44) / Math.max(1, entryCount)) +
                leadRng.int(0, 2)
            ),
            leadRng.int(8 * 60, 22 * 60),
        ),
    );
    const specs: LeadSpec[] = [];
    for (let i = 0; i < entryCount && form; i++) {
        specs.push({
            contactId: contactIds[i],
            title: `${fullName(people[i])} — ${form.name}`,
            value: null,
            formId: form.id,
            createdAt: entryAt[i],
        });
    }
    for (let i = 0; i < manualLeadCount; i++) {
        const c = entryCount + i;
        const template = biz.leads[i % biz.leads.length];
        const person = people[c];
        specs.push({
            contactId: contactIds[c],
            title: `${template.title} — ${person.company ?? person.first}`,
            value: roundValue(template.value * (0.85 + leadRng.next() * 0.4)),
            formId: null,
            createdAt: istAt(
                now,
                -leadRng.int(2, key === "lumen" ? 120 : 70),
                leadRng.int(10 * 60, 19 * 60),
            ),
        });
    }

    // --- what it sells beyond a booking (ADR-007): courses come first, since
    // their sessions take places in the diary before anyone drops in
    const leadCount = entryCount + manualLeadCount;
    const billingCtx: BillingContext = {
        now,
        orgId,
        id: (...parts) => sid(key, ...parts),
        rng: (concern) => rngFor(key, concern),
        services,
        contacts: people.map((p, i) => ({
            id: contactIds[i],
            name: fullName(p),
            email: p.email,
            phone: p.phone,
            company: p.company,
        })),
        // Members, students and pack buyers are established contacts, not
        // the people still in the pipeline.
        pool: people.map((_, i) => i).filter((i) => i >= leadCount),
        staff: teamIds,
        invoicing: biz.modules.includes("PAYMENTS"),
        // What `setProfile` wrote: the name and registered address, no
        // legal name or contact email.
        seller: {
            sellerName: biz.name,
            sellerLegalName: null,
            sellerEmail: null,
            sellerAddress: printedAddress(biz.registeredAddress),
        },
    };
    const courses = biz.billing
        ? planCourses(billingCtx, biz.billing.courses)
        : null;

    // --- the diary
    const leadContactIndexes = Array.from({ length: leadCount }, (_, i) => i);
    const planned = services.length
        ? planBookings(rngFor(key, "bookings"), {
              now,
              services: biz.services,
              target: biz.bookings,
              fromDay: biz.diaryFromDay ?? -60,
              toDay: 21,
              contacts: people.length,
              prospects: leadContactIndexes,
              prospectServices: biz.services
                  .map((s, i) => (s.priceCents === null ? i : -1))
                  .filter((i) => i >= 0),
              weekdayWeights: biz.weekdayWeights ?? [
                  0.6, 1.1, 1, 1.1, 1, 1, 0.9,
              ],
              reserved: courses?.reserved,
              busy: courses?.busy,
              // A gym's Today is never empty, Sunday included.
              todayAtLeast: key === PULSE.key ? 4 : undefined,
          })
        : [];
    const diary = bookingRows(planned, {
        now,
        orgId,
        services,
        contacts: people.map((p, i) => ({
            id: contactIds[i],
            name: fullName(p),
            email: p.email,
            phone: p.phone,
        })),
        staffUserIds: teamIds,
        bookingId: (n) => sid(key, "booking", n),
        eventId: (n, kind) => sid(key, "bookingevent", n, kind),
    });

    // --- packs spent on that diary, subscriptions, and what was invoiced
    const packs = biz.billing
        ? planPacks(billingCtx, biz.billing.packs, diary.placed, createdAt)
        : null;
    const subscriptions = biz.billing
        ? planSubscriptions(
              billingCtx,
              biz.billing.plans,
              biz.billing.subscriptions,
              createdAt,
          )
        : null;
    const manual =
        biz.billing && billingCtx.invoicing
            ? planManualInvoices(billingCtx, biz.billing.manualInvoices)
            : null;
    // A class paid from a pack was booked at the desk, by whoever sold it.
    if (packs) {
        for (const event of diary.events) {
            const by = packs.bookedBy.get(event.bookingId);
            if (event.type === "BOOKED" && by) event.actorUserId = by;
        }
    }
    const bookings = [...diary.bookings, ...(courses?.bookings ?? [])];
    const events = [...diary.events, ...(courses?.events ?? [])];

    // Pulse Fitness: who takes each booking, how each was paid, late cancels,
    // the pack and membership states its films show, and notes (U9).
    const pulse =
        pulseStaff && biz.billing && packs && subscriptions
            ? planPulse({
                  now,
                  orgId,
                  id: (...parts) => sid(key, ...parts),
                  rng: rngFor(key, "operations"),
                  staff: pulseStaff,
                  services,
                  bookings,
                  events,
                  packs,
                  packFixtures: biz.billing.packs,
                  subscriptions,
                  planFixtures: biz.billing.plans,
                  contacts: billingCtx.contacts,
                  pool: billingCtx.pool,
                  team: teamIds,
                  manual: manual?.invoices ?? [],
              })
            : null;

    // A contact exists from the first thing they did.
    const contactRng = rngFor(key, "contacts");
    const firstSeen = people.map(() =>
        istAt(now, -Math.round(20 + contactRng.next() * 170), 11 * 60),
    );
    specs.forEach((s, i) => {
        firstSeen[i] = earliest(
            firstSeen[i],
            new Date(s.createdAt.getTime() - (s.formId ? 0 : 86_400_000)),
        );
    });
    for (const b of planned) {
        firstSeen[b.contact] = earliest(
            firstSeen[b.contact],
            new Date(b.startAt.getTime() - 3 * 86_400_000),
        );
    }
    const seen: Seen[] = [
        ...(courses?.seen ?? []),
        ...(packs?.seen ?? []),
        ...(subscriptions?.seen ?? []),
        ...(manual?.seen ?? []),
    ];
    for (const s of seen) {
        firstSeen[s.contact] = earliest(
            firstSeen[s.contact],
            new Date(s.at.getTime() - 86_400_000),
        );
    }
    const sources = ["WALK_IN", "INSTAGRAM", "REFERRAL", "WEBSITE", "GOOGLE"];
    await writeContacts(
        ctx,
        orgId,
        people.map((p, i) => ({
            id: contactIds[i],
            person: p,
            // Entries came in through the site. The product records such a
            // contact's source as `enquiry:form:<id>`; the showcase writes
            // WEBSITE instead, because the contacts list prints the raw value.
            source: i < entryCount ? "WEBSITE" : contactRng.pick(sources),
            createdAt: earliest(firstSeen[i], now),
        })),
    );

    if (biz.pipeline && pipelineId && specs.length) {
        const timeline = LEAD_TIMELINE[key];
        const { leads, activities } = planLeads(leadRng, specs, {
            now,
            orgId,
            pipelineId,
            stageIds,
            stageNames: biz.pipeline.stages,
            actorUserIds: teamIds.slice(0, 3),
            notes: timeline.notes,
            tasks: timeline.tasks,
            wonShare: key === "lumen" ? 0.5 : 0.35,
            lostShare: key === "lumen" ? 0.18 : 0.1,
            leadId: (n) => sid(key, "lead", n),
            activityId: (n, k) => sid(key, "activity", n, k),
        });
        await prisma.lead.createMany({ data: leads });
        await prisma.activity.createMany({ data: activities });
    }

    // Form entries, each tied to its contact and the lead it opened — the
    // shape a live submission leaves (enquiry.service).
    if (form) {
        const entries: Prisma.SubmissionCreateManyInput[] = biz.submissions.map(
            (entry, i) => {
                const person = people[i];
                const values: Record<string, string> = {
                    name: fullName(person),
                    email: person.email,
                    phone: entry.phone ?? person.phone,
                    ...(person.company ? { company: person.company } : {}),
                    ...(entry.extra ?? {}),
                    message: entry.message,
                };
                const data = Object.fromEntries(
                    Object.entries(values).filter(([field]) =>
                        form.fields.includes(field),
                    ),
                );
                return {
                    id: sid(key, "submission", i),
                    organizationId: orgId,
                    formId: form.id,
                    contactId: contactIds[i],
                    leadId: biz.pipeline ? sid(key, "lead", i) : null,
                    data,
                    createdAt: entryAt[i],
                };
            },
        );
        await prisma.submission.createMany({ data: entries });
    }

    // Courses before their bookings, which point at the enrolments.
    if (courses) {
        await prisma.course.createMany({ data: courses.courses });
        await prisma.courseSession.createMany({ data: courses.sessions });
        await prisma.courseEnrollment.createMany({
            data: courses.enrollments,
        });
    }
    // Plans and the people on them before the bookings: a class booked on a
    // membership names its subscription.
    if (biz.billing && packs && subscriptions) {
        await writeCatalogue(ctx, packs, subscriptions);
        await createInChunks(subscriptions.subscriptions, (data) =>
            prisma.customerSubscription.createMany({ data }),
        );
    }
    await createInChunks(bookings, (data) =>
        prisma.booking.createMany({ data }),
    );
    await createInChunks(events, (data) =>
        prisma.bookingEvent.createMany({ data }),
    );
    if (pulse) await prisma.contactNote.createMany({ data: pulse.notes });

    let sold = "";
    if (biz.billing && packs && subscriptions) {
        await prisma.packPurchase.createMany({ data: packs.purchases });
        await prisma.packRedemption.createMany({ data: packs.redemptions });

        const invoiced: InvoiceSpec[] = [
            ...subscriptions.invoices,
            ...packs.invoices,
            ...(courses?.invoices ?? []),
            ...(manual?.invoices ?? []),
        ];
        const rows = invoiceRows(billingCtx, invoiced);
        await writeInvoices(ctx, biz, orgId, rows);
        sold =
            `, ${subscriptions.subscriptions.length} subscriptions, ` +
            `${packs.purchases.length} packs sold (${packs.redemptions.length} classes spent), ` +
            `${courses?.enrollments.length ?? 0} enrolments, ${rows.invoices.length} invoices`;
    }

    await prisma.analyticsDailyAggregate.deleteMany({
        where: {
            organizationId: orgId,
            id: { startsWith: sid(key, "agg", "") },
        },
    });
    await writeAnalytics(ctx, orgId, {
        paths: biz.analytics.paths,
        trendBase: biz.analytics.trendBase,
        trendSlope: 0.25,
        weekendFactor: biz.analytics.weekendFactor,
        idFor: (iso, k) => sid(key, "agg", iso, k),
        noiseOffset: hashKey(key) % 1000,
    });

    console.log(
        `[showcase] ${biz.name}: ${people.length} contacts, ${specs.length} leads, ` +
            `${bookings.length} bookings, ${entryCount} form entries${sold}`,
    );
    return orgId;
}

/**
 * Plans and packs are the business's catalogue: upserted on fixed ids, like
 * its services, so a sale made by hand on one keeps its plan or pack (both
 * are `Restrict` from what was sold on them).
 */
async function writeCatalogue(
    ctx: Context,
    packs: ReturnType<typeof planPacks>,
    subscriptions: ReturnType<typeof planSubscriptions>,
) {
    const p = ctx.prisma;
    for (const plan of subscriptions.plans) {
        await p.subscriptionPlan.upsert({
            where: { id: plan.id },
            update: {
                name: plan.name,
                description: plan.description,
                price: plan.price,
                currency: plan.currency,
                interval: plan.interval,
                classesPerMonth: plan.classesPerMonth,
                status: plan.status,
                updatedAt: plan.updatedAt,
            },
            create: plan,
        });
    }
    for (const pack of packs.packs) {
        await p.classPack.upsert({
            where: { id: pack.id },
            update: {
                name: pack.name,
                description: pack.description,
                credits: pack.credits,
                validityDays: pack.validityDays,
                price: pack.price,
                currency: pack.currency,
                status: pack.status,
                updatedAt: pack.updatedAt,
            },
            create: pack,
        });
    }
    // Which services each pack covers: rewritten whole, like service hours.
    await p.classPackService.deleteMany({
        where: {
            packId: { in: packs.packs.flatMap((x) => (x.id ? [x.id] : [])) },
        },
    });
    await p.classPackService.createMany({ data: packs.packServices });
}

/**
 * Write the business's invoices and set its sequence to the last number, so
 * the next one the API issues follows on with no gap. An invoice someone
 * issued by hand in a showcase business keeps its number; the seed refuses
 * rather than hand the same number out twice.
 */
async function writeInvoices(
    ctx: Context,
    biz: ShowcaseBusiness,
    orgId: string,
    rows: InvoiceRows,
): Promise<void> {
    const p = ctx.prisma;
    const byHand = await p.invoice.findMany({
        where: {
            organizationId: orgId,
            number: { not: null },
            NOT: { id: { startsWith: sid(biz.key, "") } },
        },
        select: { number: true },
    });
    const handNumbers = byHand.map((i) => Number(i.number?.slice(4)));
    if (handNumbers.some((n) => n <= rows.lastNumber)) {
        throw new Error(
            `${biz.name} has invoices issued by hand that hold numbers the showcase ` +
                `needs (up to ${rows.lastNumber}). Clear it with db:showcase-businesses --clear-test-data (or db:seed:reset on this machine), then seed again.`,
        );
    }
    await createInChunks(rows.invoices, (data) =>
        p.invoice.createMany({ data }),
    );
    await createInChunks(rows.lines, (data) =>
        p.invoiceLine.createMany({ data }),
    );
    // What happened after they went out: payments, shares, emails (#1129).
    await writeTrailRows(p, rows.trails);
    const lastNumber = Math.max(rows.lastNumber, ...handNumbers);
    // The seeded numbers are INV-000n: the legacy series (ADR-008).
    await p.invoiceSequence.upsert({
        where: {
            organizationId_series: { organizationId: orgId, series: "INV" },
        },
        update: { lastNumber },
        create: { organizationId: orgId, series: "INV", lastNumber },
    });
}

/** The site's enquiry form: its id and the field names it accepts. */
function findEnquiryForm(
    biz: ShowcaseBusiness,
    formId: (p: number, n: number) => string,
): { id: string; name: string; fields: string[] } | null {
    for (let p = 0; p < biz.site.pages.length; p++) {
        const sections = biz.site.pages[p].sections;
        for (let n = 0; n < sections.length; n++) {
            const section = sections[n];
            if (section.type === "enquiry") {
                return {
                    id: formId(p, n),
                    name: section.form.name,
                    fields: section.form.fields.map((f) => f.name),
                };
            }
        }
    }
    return null;
}

// --- What some businesses have beyond the shared shape ----------------------

/** A business's journal on its site, and the season its traffic follows. */
const EXTRAS: Readonly<
    Record<string, { posts: readonly JournalPost[]; kind: TrafficKind }>
> = {
    pulse: { posts: PULSE_POSTS, kind: "gym" },
    carepoint: { posts: CAREPOINT_POSTS, kind: "clinic" },
};

/**
 * Pulse's front desk (`pulse-shop.ts`) and CarePoint's bills
 * (`carepoint-billing.ts`), once the business's diary and invoices exist;
 * then each one's journal, and its traffic written again to count the
 * orders and follow the season.
 */
async function seedExtras(
    ctx: Context,
    biz: ShowcaseBusiness,
    orgId: string,
): Promise<void> {
    const extras = EXTRAS[biz.key] as (typeof EXTRAS)[string] | undefined;
    if (!extras) return;
    const { prisma, now } = ctx;
    if (biz.key === PULSE.key) {
        await seedPulseShop(prisma, {
            orgId,
            now,
            ownerUserId: ctx.demoUserId,
        });
        await seedPulseTrainingBlock(prisma, {
            orgId,
            now,
            storeId: PULSE_STORE_ID,
            ownerUserId: ctx.demoUserId,
            services: biz.services,
            id: (...parts) => sid(biz.key, ...parts),
        });
    }
    if (biz.key === CAREPOINT.key) {
        const desk = await prisma.membership.findMany({
            where: { organizationId: orgId, role: { in: ["OWNER", "ADMIN"] } },
            select: { userId: true },
            orderBy: { id: "asc" },
        });
        await seedCarePointBilling(prisma, {
            orgId,
            now,
            sellerName: biz.name,
            sellerAddress: printedAddress(biz.registeredAddress),
            deskUserIds: desk.map((m) => m.userId),
        });
    }
    const site = await prisma.site.findUniqueOrThrow({
        where: {
            organizationId_slug: { organizationId: orgId, slug: biz.site.slug },
        },
        select: { id: true },
    });
    const author = biz.owner
        ? (
              await prisma.user.findUniqueOrThrow({
                  where: { email: staffEmail(biz.owner) },
                  select: { id: true },
              })
          ).id
        : ctx.demoUserId;
    await seedJournal(prisma, {
        siteId: site.id,
        orgId,
        authorId: author,
        now,
        posts: extras.posts,
        id: (...parts) => sid(biz.key, ...parts),
    });
    await writeTraffic(prisma, {
        orgId,
        now,
        kind: extras.kind,
        paths: biz.analytics.paths,
        trendBase: biz.analytics.trendBase,
        trendSlope: 0.25,
        weekendFactor: biz.analytics.weekendFactor,
        idFor: (iso, k) => sid(biz.key, "agg", iso, k),
        idPrefix: sid(biz.key, "agg", ""),
        noiseOffset: hashKey(biz.key) % 1000,
    });
}

// --- Lumen's posts ----------------------------------------------------------

async function seedPosts(
    ctx: Context,
    key: string,
    orgId: string,
    siteId: string,
    authorId: string,
) {
    const { prisma, now } = ctx;
    const category = await prisma.postCategory.upsert({
        where: { siteId_slug: { siteId, slug: "notes" } },
        update: { name: "Studio notes" },
        create: {
            id: sid(key, "postcategory"),
            siteId,
            name: "Studio notes",
            slug: "notes",
        },
    });
    for (let i = 0; i < LUMEN_POSTS.length; i++) {
        const p = LUMEN_POSTS[i];
        const publishedAt = at(now, -p.daysAgo, 10);
        const post = await prisma.post.upsert({
            where: { siteId_slug: { siteId, slug: p.slug } },
            update: { title: p.title, excerpt: p.excerpt, status: "PUBLISHED" },
            create: {
                id: sid(key, "post", i),
                siteId,
                authorId,
                categoryId: category.id,
                title: p.title,
                slug: p.slug,
                excerpt: p.excerpt,
                content: p.content,
                status: "PUBLISHED",
                publishedAt,
                createdAt: at(now, -p.daysAgo - 3, 15),
            },
        });
        await publishSeedPost(prisma, {
            post,
            orgId,
            siteId,
            publicationId: sid(key, "postpub", i),
        });
    }
}
