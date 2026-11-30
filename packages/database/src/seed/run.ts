import type { PrismaClient } from "@prisma/client";

import { holdOpenLines } from "../backfill/held-stock";
import { assertDatabaseTarget } from "../database-target";
import { alignOrderNumberSequence } from "../order-number";
import { seedAskAi } from "./ask-ai";
import { seedCalendarOnlyTeammate } from "./calendar-only-teammate";
import {
    ANALYTICS_DAYS,
    ANALYTICS_PATHS,
    BOOKINGS,
    CATEGORIES,
    COMMUNICATION_PROVIDER,
    CONTACTS,
    CURRENCY,
    DOMAIN,
    LEADS,
    LIVE_PAYMENT_PROVIDER,
    MODULE_STATES,
    NORTHWIND_ADDRESS,
    ONLINE_STOCK,
    ORDERS,
    ORG_NAME,
    ORG_SLUG,
    OWNER_EMAIL,
    passwordHint,
    PIPELINE_STAGES,
    POSTS,
    PRODUCTS,
    REVIEWER_EMAIL,
    SEED_PREFIX,
    SEEDED_FOOTER,
    seedPassword,
    SERVICES,
    SIDE_BUSINESSES,
    SITES,
    STAFF_EMAIL,
    SUBMISSIONS,
} from "./data";
import { seedEmailPromptBusinesses } from "./email-prompt";
import { seedFounder } from "./founder";
import type { Db } from "./helpers";
import {
    assertHeldStock,
    at,
    balanceStockLog,
    buildAnalyticsRows,
    emailFor,
    hashPassword,
    id,
    linkSeededPayers,
    listProductAt,
    publishSeedPost,
    setStockLevel,
    syncStorefrontFulfilmentTypes,
    writeSite,
} from "./helpers";
import { seedNewcomer } from "./newcomer";
import { seedPlanEndingBusiness } from "./plan-ending";
import { seedPreviousAddress } from "./previous-address";
import { seedPlanId } from "./pricing";
import { seedStaff } from "./staff";
import {
    PLACEHOLDER_CREDENTIALS,
    seedStandInCommunicationProvider,
    seedStandInPaymentProvider,
} from "./stand-in-providers";
import { seedStorefrontTeammate } from "./storefront-teammate";
import { seedTokenBillingBusinesses } from "./token-billing";

/**
 * Build a believable Northwind Supply, or remove it.
 *
 * Every row this writes carries an id beginning with `SEED_PREFIX`, which buys
 * two things at once: `upsert` on that id makes re-running idempotent without
 * needing a natural unique key on every table, and teardown can delete exactly
 * what the seed created and nothing a developer added by hand.
 *
 * Dates are relative to the moment it runs, so bookings stay genuinely past and
 * upcoming however long the fixture sits in the database.
 */

export async function seed(): Promise<void> {
    const target = assertDatabaseTarget();
    console.log(`[seed] target: ${target.database} on ${target.host}`);
    // Before any write: a shared database needs its own password.
    seedPassword();

    // Imported after the guard so nothing connects to a database we refuse.
    const { prisma } = await import("../client");
    const now = new Date();

    // --- identity -------------------------------------------------------
    // A credential, not just a User row. The previous seed created a user with
    // no Account, so the "demo" login did not exist and every reviewer had to
    // sign up by hand before they could look at anything.
    const user = await prisma.user.upsert({
        where: { email: OWNER_EMAIL },
        update: { name: "Demo Owner", emailVerified: true },
        create: {
            id: id("user", "owner"),
            email: OWNER_EMAIL,
            name: "Demo Owner",
            emailVerified: true,
        },
    });

    // better-auth's own hasher, so the credential is byte-identical to one
    // created through sign-up. Reimplementing the KDF here would be a second
    // source of truth that silently rots when better-auth changes it.
    await prisma.account.upsert({
        where: { id: id("account", "owner") },
        update: { password: await hashPassword(seedPassword()) },
        create: {
            id: id("account", "owner"),
            accountId: user.id,
            providerId: "credential",
            userId: user.id,
            password: await hashPassword(seedPassword()),
        },
    });

    // --- tenant ---------------------------------------------------------
    const org = await prisma.organization.upsert({
        where: { slug: ORG_SLUG },
        update: { name: ORG_NAME },
        create: { id: id("org"), name: ORG_NAME, slug: ORG_SLUG },
    });

    // The zone the business keeps time in (ADR-007): renewal dates and
    // "today" are counted in it. And its registered address, which every
    // invoice prints: issuing one, or connecting a provider, asks for it
    // first (DEC-068).
    await prisma.businessProfile.upsert({
        where: { organizationId: org.id },
        update: { timezone: "Asia/Kolkata", ...NORTHWIND_ADDRESS },
        create: {
            id: id("profile"),
            organizationId: org.id,
            timezone: "Asia/Kolkata",
            ...NORTHWIND_ADDRESS,
        },
    });

    await prisma.membership.upsert({
        where: {
            organizationId_userId: { organizationId: org.id, userId: user.id },
        },
        update: { role: "OWNER" },
        create: {
            id: id("membership", "owner"),
            organizationId: org.id,
            userId: user.id,
            role: "OWNER",
        },
    });

    for (const m of MODULE_STATES) {
        await prisma.organizationModule.upsert({
            where: {
                organizationId_moduleKey: {
                    organizationId: org.id,
                    moduleKey: m.key,
                },
            },
            update: { status: m.status },
            create: {
                id: id("module", m.key.toLowerCase()),
                organizationId: org.id,
                moduleKey: m.key,
                status: m.status,
                enabledAt: m.status === "ENABLED" ? now : null,
                enabledByUserId: m.status === "ENABLED" ? user.id : null,
            },
        });
    }

    /*
     * Each module's ROLLOUT flag, and an override turning it on for this
     * organization (#266).
     *
     * A module is available only when its rollout flag is on AND the
     * organization has enabled it AND entitlement AND authorization pass. The
     * seed used to write only the `OrganizationModule` rows above, and the flag
     * resolver fails closed on a flag that is registered in code but absent
     * from the database — so a freshly seeded workspace had seven modules
     * ENABLED and every one of them reporting ROLLOUT_DISABLED. Every screen
     * read "Website is turned off", which is the opposite of what AGENTS.md
     * promises this seed produces.
     *
     * TWO ROWS, DELIBERATELY, rather than one global flag flipped on. The
     * rollout gate is Saroh's kill switch and is meant to default false so
     * modules dark-roll out; a seed that flipped it globally would be seeding
     * away the mechanism. Registering the flag dark and granting THIS
     * organization an override is what the override mechanism is for, and it
     * leaves a second org in the same database seeing the production default.
     *
     * The key is derived from the module key, so a module added to
     * `MODULE_STATES` seeds its own flag and cannot be forgotten.
     *
     * The flag row itself is registry rather than demo data — it makes the
     * database match the code — so it is NOT seed-prefixed and the reset leaves
     * it alone. Deleting it would cascade to overrides belonging to
     * organizations this seed never created.
     *
     * `ORG_AUTHORIZATION` is deliberately untouched: it selects an
     * authorization path for Stores rather than gating a surface, and turning
     * it on here would change behaviour under test rather than reveal it.
     */
    for (const m of MODULE_STATES) {
        const flagKey = `MODULE_${m.key}`;
        await prisma.featureFlag.upsert({
            where: { key: flagKey },
            // Never re-dark a flag someone has deliberately turned on.
            update: {},
            create: {
                id: `flag_${flagKey}`,
                key: flagKey,
                description: `Saroh-side rollout switch for the ${m.key} module.`,
                enabledByDefault: false,
            },
        });
        await prisma.featureFlagOverride.upsert({
            where: {
                flagKey_organizationId: {
                    flagKey,
                    organizationId: org.id,
                },
            },
            update: { enabled: true },
            create: {
                id: id("flagoverride", m.key.toLowerCase()),
                flagKey,
                organizationId: org.id,
                enabled: true,
            },
        });
    }

    /*
     * Changing the web address (DEC-069, L4) is on for everyone here, unlike
     * the module flags above. It gates a release order in production (the
     * renderer's forwarding goes out first), not a surface a business
     * chooses, and the browser spec that changes an address does it on a
     * business it sets up itself (`e2e/fixtures/own-business.ts`) — one the
     * seed can't know to give an override. Production's row is made off in
     * the admin console; `update: {}` leaves a row someone set alone.
     */
    /*
     * WhatsApp sign-in codes for a business's customers (DEC-196): off for
     * everyone, as in production, where the owner turns it on per business
     * in admin's Flags.
     */
    await prisma.featureFlag.upsert({
        where: { key: "CUSTOMER_PHONE_CODES" },
        update: {},
        create: {
            id: "flag_CUSTOMER_PHONE_CODES",
            key: "CUSTOMER_PHONE_CODES",
            description:
                "WhatsApp sign-in codes for a business's customers (DEC-196). Off until the owner approves a business.",
            enabledByDefault: false,
        },
    });

    /*
     * Saroh's own plans abroad (stage 9, DEC-211): on in local development,
     * as on the development environment (set in its admin), so the team
     * buys, renews and fails payments with test keys. Production has no row
     * until the owner opens it.
     */
    await prisma.featureFlag.upsert({
        where: { key: "SAROH_BILLING_GLOBAL" },
        update: {},
        create: {
            id: "flag_SAROH_BILLING_GLOBAL",
            key: "SAROH_BILLING_GLOBAL",
            description:
                "Saroh's own plans for Global businesses, in US dollars (DEC-211). On in development, off in production until the owner opens it.",
            enabledByDefault: true,
        },
    });

    /*
     * Choosing a website template from an AI app (DEC-216): on in local
     * development, CI and the gate, as on the development environment (set
     * in its admin). Production has no row until templates open (DEC-135).
     */
    await prisma.featureFlag.upsert({
        where: { key: "SITE_TEMPLATE_CHOICE" },
        update: {},
        create: {
            id: "flag_SITE_TEMPLATE_CHOICE",
            key: "SITE_TEMPLATE_CHOICE",
            description:
                "An AI app's website starts from the template it chose (DEC-216). On in development, off in production until templates open.",
            enabledByDefault: true,
        },
    });

    await prisma.featureFlag.upsert({
        where: { key: "WEB_ADDRESS_CHANGE" },
        update: {},
        create: {
            id: "flag_WEB_ADDRESS_CHANGE",
            key: "WEB_ADDRESS_CHANGE",
            description:
                "Lets a business's owner change its web address (DEC-069). On in the seed so a business a test sets up can change its own.",
            enabledByDefault: true,
        },
    });

    /*
     * Test releases (DEC-071, KTD-16): off by default, as in production, and
     * on for Northwind, the write sandbox, where the plan's rollout turns it
     * on first and the browser specs make their releases. The flag row is
     * registry (`update: {}` leaves one someone set alone); the override is
     * Northwind's.
     */
    await prisma.featureFlag.upsert({
        where: { key: "SITE_TEST_RELEASES" },
        update: {},
        create: {
            id: "flag_SITE_TEST_RELEASES",
            key: "SITE_TEST_RELEASES",
            description:
                "Test releases of a website: a frozen version on a test address, shared by link (DEC-071). Off by default; on for Northwind in the seed.",
            enabledByDefault: false,
        },
    });
    await prisma.featureFlagOverride.upsert({
        where: {
            flagKey_organizationId: {
                flagKey: "SITE_TEST_RELEASES",
                organizationId: org.id,
            },
        },
        update: { enabled: true },
        create: {
            id: id("flagoverride", "site-test-releases"),
            flagKey: "SITE_TEST_RELEASES",
            organizationId: org.id,
            enabled: true,
        },
    });

    // A connected-but-disabled provider: a merchant who set Razorpay up and
    // then turned it off. Kept alongside the live Cashfree connection below so
    // `/settings/integrations` has a provider set that is genuinely mixed rather
    // than uniformly healthy.
    await prisma.merchantPaymentProvider.upsert({
        where: {
            organizationId_provider: {
                organizationId: org.id,
                provider: "RAZORPAY",
            },
        },
        update: { status: "DISABLED" },
        create: {
            id: id("payments", "razorpay"),
            organizationId: org.id,
            provider: "RAZORPAY",
            status: "DISABLED",
            // Placeholders: nothing here is a real credential, and the seed
            // must never fabricate one that looks usable. DISABLED, so
            // nothing ever opens them.
            ...PLACEHOLDER_CREDENTIALS,
        },
    });

    await seedCrm(prisma, org.id, user.id, now);
    await seedAppointments(prisma, org.id, now);
    const storeId = await seedCommerce(prisma, org.id, user.id, now);

    // Billing first: the sites and the domain claim below are both entitlement-
    // gated, and an org on the FREE default may hold neither.
    await seedBilling(prisma, org.id, now);
    const sideOrgIds = await seedSideBusinesses(prisma, user.id, now);
    const siteIds = await seedWebsite(prisma, org.id, sideOrgIds, user.id, now);
    await seedReviewer(prisma, org.id, user.id, siteIds[0]);
    // An old address of Northwind's that still forwards to its site (L3).
    await seedPreviousAddress(prisma, org.id, siteIds[0], now);
    await seedStorefrontTeammate(prisma, org.id, storeId);
    // Tara, Calendar only, with one booking of her own on a seeded
    // service (#868; `role-calendar-only.spec.ts`).
    await seedCalendarOnlyTeammate(prisma, org.id, id("service", 2), now);
    const founderId = await seedFounder(prisma);
    // Sam, Saroh staff, a Platform owner on the operator console (admin
    // plan U23). Local and CI databases only.
    const staffUserId = await seedStaff(prisma);
    if (staffUserId) {
        console.log(
            `[seed] the operator console as staff: ${STAFF_EMAIL} / ${passwordHint(seedPassword())}`,
        );
    }
    // Saroh's own bills on tokens, for the admin Billing tab (billing map
    // U10; `admin-billing-tokens.spec.ts`). Local and CI databases only.
    await seedTokenBillingBusinesses(prisma, staffUserId, now);
    // Kiran, in no business, for Help's setup shots. Local and CI only.
    await seedNewcomer(prisma);
    // Three with no email of their own, Communications rolled out for them
    // alone, one on an enforced entry plan (#850; `email-setup-prompt.spec.ts`).
    await seedEmailPromptBusinesses(prisma, founderId, now);
    // Ask AI on for Northwind and one entry-plan business, and the AI
    // settings a turn reads, as made-up test values (`ask-ai.spec.ts`).
    await seedAskAi(prisma, org.id, user.id);
    // One of Asha's on a plan that ends in ten days (#805;
    // `plan-ending.spec.ts`).
    await seedPlanEndingBusiness(prisma, founderId, now);
    // Content after the website: a post belongs to the site it is published on
    // (ADR-004), so there has to be a site first.
    await seedContent(prisma, org.id, siteIds[0] ?? "", user.id);
    await seedSubmissions(prisma, org.id, siteIds[0] ?? "", now);
    await seedProviders(prisma, org.id, siteIds, now);
    await seedAnalytics(prisma, org.id, now);

    // Every shelf the seed set opens its stock log (#513), counted by the
    // owner when the seed ran — never later than now.
    await balanceStockLog(prisma, {
        organizationId: org.id,
        at: now,
        actorUserId: user.id,
    });
    await assertHeldStock(prisma, org.id);
    // Which ways each storefront offers, now its orders exist (B2a).
    await syncStorefrontFulfilmentTypes(prisma, [
        org.id,
        ...Object.values(sideOrgIds),
    ]);
    // Every paying customer gets a contact, as a payment would give them.
    await linkSeededPayers(prisma, [org.id, ...Object.values(sideOrgIds)]);
    await report(prisma, org.id);
}

// --- CRM ----------------------------------------------------------------

async function seedCrm(prisma: Db, orgId: string, userId: string, now: Date) {
    const contacts: string[] = [];
    for (let i = 0; i < CONTACTS.length; i++) {
        const c = CONTACTS[i];
        const contact = await prisma.contact.upsert({
            where: {
                organizationId_email: {
                    organizationId: orgId,
                    email: emailFor(c.first, c.last),
                },
            },
            update: { firstName: c.first, lastName: c.last },
            create: {
                id: id("contact", i),
                organizationId: orgId,
                email: emailFor(c.first, c.last),
                firstName: c.first,
                lastName: c.last,
                company: c.company ?? null,
                source: c.source,
            },
        });
        contacts.push(contact.id);
    }

    const pipeline = await prisma.pipeline.upsert({
        where: { id: id("pipeline") },
        update: { name: "Sales" },
        create: {
            id: id("pipeline"),
            organizationId: orgId,
            name: "Sales",
            isDefault: true,
        },
    });

    const stages: string[] = [];
    for (let i = 0; i < PIPELINE_STAGES.length; i++) {
        const name = PIPELINE_STAGES[i];
        const stage = await prisma.stage.upsert({
            where: { id: id("stage", i) },
            update: { name, order: i },
            create: {
                id: id("stage", i),
                organizationId: orgId,
                pipelineId: pipeline.id,
                name,
                order: i,
            },
        });
        stages.push(stage.id);
    }

    for (let i = 0; i < LEADS.length; i++) {
        const l = LEADS[i];
        const contactId = contacts.at(l.contact);
        const stageId = stages.at(l.stage);
        if (!contactId || !stageId) continue;

        await prisma.lead.upsert({
            where: { id: id("lead", i) },
            update: { title: l.title, stageId, status: l.status ?? "OPEN" },
            create: {
                id: id("lead", i),
                organizationId: orgId,
                contactId,
                pipelineId: pipeline.id,
                stageId,
                title: l.title,
                value: l.value,
                status: l.status ?? "OPEN",
            },
        });

        // An overdue task is a row with dueAt in the past and completedAt null.
        // Home counts these; without them its OVERDUE ranking is unreachable.
        const dueAt =
            l.overdueDays !== undefined
                ? at(now, -l.overdueDays, 10)
                : l.dueInDays !== undefined
                  ? at(now, l.dueInDays, 10)
                  : null;

        if (dueAt) {
            await prisma.activity.upsert({
                where: { id: id("activity", i) },
                update: { dueAt, completedAt: null },
                create: {
                    id: id("activity", i),
                    organizationId: orgId,
                    leadId: id("lead", i),
                    type: "TASK",
                    body: `Follow up: ${l.title}`,
                    actorUserId: userId,
                    dueAt,
                },
            });
        }
    }
}

// --- Appointments -------------------------------------------------------

async function seedAppointments(prisma: Db, orgId: string, now: Date) {
    const services: string[] = [];
    for (let i = 0; i < SERVICES.length; i++) {
        const s = SERVICES[i];
        const service = await prisma.service.upsert({
            where: { id: id("service", i) },
            update: { name: s.name, status: "ACTIVE" },
            create: {
                id: id("service", i),
                organizationId: orgId,
                name: s.name,
                description: s.description,
                durationMinutes: s.minutes,
                priceCents: s.priceCents,
                currency: s.priceCents === null ? null : CURRENCY,
                timezone: "Asia/Kolkata",
                status: "ACTIVE",
            },
        });
        services.push(service.id);

        // Availability, without which the service has no open slots at all —
        // the public booking form offers nothing and the reschedule picker
        // (#121) says "no open times". A seeded service that cannot be booked
        // is a state the product itself cannot produce.
        await prisma.availabilityRule.deleteMany({
            where: { serviceId: service.id },
        });
        await prisma.availabilityRule.createMany({
            // Mon–Fri, 09:00–17:00 in the service's own zone.
            data: [1, 2, 3, 4, 5].map((dayOfWeek) => ({
                organizationId: orgId,
                serviceId: service.id,
                dayOfWeek,
                startMinute: 9 * 60,
                endMinute: 17 * 60,
            })),
        });
    }

    for (let i = 0; i < BOOKINGS.length; i++) {
        const b = BOOKINGS[i];
        const serviceId = services.at(b.service);
        if (!serviceId) continue;
        const startAt = at(now, b.dayOffset, b.hour);
        const service = SERVICES.at(b.service);
        const endAt = new Date(
            startAt.getTime() + (service?.minutes ?? 30) * 60_000,
        );

        await prisma.booking.upsert({
            where: { id: id("booking", i) },
            // `outcome: null` is not redundant: without it a re-seed keeps
            // whatever outcome a previous run recorded, and the seed stops
            // being a known clean state (#241).
            update: { startAt, endAt, status: b.status, outcome: null },
            create: {
                id: id("booking", i),
                organizationId: orgId,
                serviceId,
                contactId: id("contact", b.contact),
                startAt,
                endAt,
                timezone: "Asia/Kolkata",
                status: b.status,
                // The schema keeps an immutable record of the terms as booked,
                // so later edits to the Service never rewrite history.
                snapshot: {
                    serviceName: service?.name ?? "Service",
                    durationMinutes: service?.minutes ?? 30,
                    priceCents: service?.priceCents ?? null,
                    currency: service?.priceCents == null ? null : CURRENCY,
                },
            },
        });

        // Where each booking's history starts (#121). No actor: a seeded
        // booking was made by the booker, not by staff — the same thing the
        // public booking command records.
        //
        // No outcome is seeded (#241). The past bookings here are deliberately
        // left unanswered, because that is the state the merchant has to act
        // on and the one the "Needs an outcome" view exists to surface —
        // seeding them as attended would hide the whole workflow on fresh
        // data.
        await prisma.bookingEvent.deleteMany({
            where: { bookingId: id("booking", i) },
        });
        await prisma.bookingEvent.create({
            data: {
                bookingId: id("booking", i),
                organizationId: orgId,
                type: "BOOKED",
                toStartAt: startAt,
            },
        });
    }
}

// --- Commerce -----------------------------------------------------------

/** Where Northwind's local deliveries and shipments go. */
const NORTHWIND_DELIVERY_ADDRESS = {
    deliveryName: "Receiving desk",
    deliveryPhone: "+91 00000 00006",
    deliveryLine1: "Plot 14, EPIP Zone",
    deliveryLine2: "Whitefield",
    deliveryCity: "Bengaluru",
    deliveryState: "Karnataka",
    deliveryPostalCode: "560066",
} as const;

/** A pick-up or a digital order goes to no address. */
const NO_DELIVERY_ADDRESS = {
    deliveryName: null,
    deliveryPhone: null,
    deliveryLine1: null,
    deliveryLine2: null,
    deliveryCity: null,
    deliveryState: null,
    deliveryPostalCode: null,
} as const;

async function seedCommerce(
    prisma: Db,
    orgId: string,
    userId: string,
    now: Date,
): Promise<string> {
    // Keyed by its fixed id: a location has no slug (DEC-069, L14).
    const store = await prisma.store.upsert({
        where: { id: id("store") },
        update: { name: `${ORG_NAME} Store`, organizationId: orgId },
        create: {
            id: id("store"),
            organizationId: orgId,
            name: `${ORG_NAME} Store`,
            description: "Packaging, storage and safety supplies.",
        },
    });

    await prisma.storeOwner.upsert({
        where: { storeId_userId: { storeId: store.id, userId } },
        update: { role: "OWNER" },
        create: {
            id: id("storeowner"),
            storeId: store.id,
            userId,
            role: "OWNER",
        },
    });
    await prisma.storeSettings.upsert({
        where: { storeId: store.id },
        update: { currency: CURRENCY },
        create: {
            id: id("storesettings"),
            storeId: store.id,
            currency: CURRENCY,
        },
    });
    await prisma.storeFeatures.upsert({
        where: { storeId: store.id },
        update: { ecommerceEnabled: true, blogsEnabled: true },
        create: {
            id: id("storefeatures"),
            storeId: store.id,
            ecommerceEnabled: true,
            blogsEnabled: true,
        },
    });

    const categories: string[] = [];
    for (let i = 0; i < CATEGORIES.length; i++) {
        const c = CATEGORIES[i];
        // The business's categories (#529): keyed by the business, not the
        // storefront.
        const category = await prisma.category.upsert({
            where: {
                organizationId_slug: { organizationId: orgId, slug: c.slug },
            },
            update: { name: c.name },
            create: {
                id: id("category", i),
                organizationId: orgId,
                name: c.name,
                slug: c.slug,
            },
        });
        categories.push(category.id);
    }

    const productIds: string[] = [];
    const variantsOf: string[][] = [];
    for (let i = 0; i < PRODUCTS.length; i++) {
        const p = PRODUCTS[i];
        const product = await prisma.product.upsert({
            where: {
                organizationId_slug: { organizationId: orgId, slug: p.slug },
            },
            update: { name: p.name, price: p.price, status: "PUBLISHED" },
            create: {
                id: id("product", i),
                storeId: store.id,
                organizationId: orgId,
                categoryId: categories.at(p.category) ?? null,
                name: p.name,
                slug: p.slug,
                description: p.description,
                price: p.price,
                currency: CURRENCY,
                status: "PUBLISHED",
            },
        });
        productIds.push(product.id);

        const variantIds: string[] = [];
        for (let v = 0; v < p.variants.length; v++) {
            const variant = p.variants[v];
            const row = await prisma.productVariant.upsert({
                where: {
                    productId_sku: { productId: product.id, sku: variant.sku },
                },
                update: { title: variant.title, price: variant.price },
                create: {
                    id: id("variant", i, v),
                    productId: product.id,
                    sku: variant.sku,
                    title: variant.title,
                    price: variant.price,
                },
            });
            variantIds.push(row.id);
        }

        // Sold at the storefront, every variant with it (#510).
        await listProductAt(prisma, {
            id: id("listing", i),
            orgId,
            storeId: store.id,
            productId: product.id,
            variants: variantIds.map((variantId, v) => ({
                id: id("listingvariant", i, v),
                variantId,
            })),
        });

        // Counted as a whole, not per variant. Deliberately includes a zero
        // and two near-zero quantities, so the out-of-stock and low-stock
        // presentations have something to render. `stock` is what the
        // storefront can sell: the open orders below hold their units on
        // top of it (holdOpenLines), so a zero stays sold out, not short.
        await setStockLevel(prisma, {
            id: id("stocklevel", i),
            orgId,
            storeId: store.id,
            productId: product.id,
            onHand: p.stock,
            promised: 0,
        });
        variantsOf.push(variantIds);
    }
    await seedOnlineStorefront(prisma, {
        orgId,
        userId,
        productIds,
        variantsOf,
    });

    // Customers mirror the first contacts, so the same person exists on both
    // sides of the commerce/CRM divide. They are NOT auto-linked — that is
    // SEC-005, still open — and this fixture is what will make the fix visible.
    const customers: string[] = [];
    for (let i = 0; i < 8; i++) {
        // `.at()` rather than `[i]`: this loop is capped at 8 independently of
        // CONTACTS.length, so a shorter contact list really would miss.
        const c = CONTACTS.at(i);
        if (!c) continue;
        const customer = await prisma.customer.upsert({
            where: {
                storeId_email: {
                    storeId: store.id,
                    email: emailFor(c.first, c.last),
                },
            },
            update: { firstName: c.first, lastName: c.last },
            create: {
                id: id("customer", i),
                storeId: store.id,
                organizationId: orgId,
                email: emailFor(c.first, c.last),
                firstName: c.first,
                lastName: c.last,
            },
        });
        customers.push(customer.id);
    }

    for (let i = 0; i < ORDERS.length; i++) {
        const o = ORDERS[i];
        const customerId = customers.at(o.customer);
        if (!customerId) continue;

        const lines = o.lines.flatMap((line) => {
            const product = PRODUCTS.at(line.product);
            const productId = productIds.at(line.product);
            if (!product || !productId) return [];
            return [
                {
                    productId,
                    quantity: line.quantity,
                    price: product.price,
                    lineTotal: Number(product.price) * line.quantity,
                },
            ];
        });
        const subtotal = lines.reduce((sum, l) => sum + l.lineTotal, 0);
        const tax = Math.round(subtotal * 0.18 * 100) / 100;

        // A local delivery and a shipment go to the customer's address;
        // a re-seed puts every order back on its type and step.
        const address =
            o.fulfilment === "LOCAL_DELIVERY" || o.fulfilment === "SHIPPING"
                ? NORTHWIND_DELIVERY_ADDRESS
                : NO_DELIVERY_ADDRESS;
        const how = {
            fulfilment: o.fulfilment,
            stage: o.stage,
            courierName: o.courier?.name ?? null,
            trackingNumber: o.courier?.number ?? null,
            ...address,
        };
        await prisma.order.upsert({
            where: { id: id("order", i) },
            update: {
                status: o.status,
                paymentStatus: o.paymentStatus,
                ...how,
            },
            create: {
                id: id("order", i),
                storeId: store.id,
                organizationId: orgId,
                orderId: `ORD-${String(i + 1).padStart(3, "0")}`,
                customerId,
                subtotal: subtotal.toFixed(2),
                tax: tax.toFixed(2),
                total: (subtotal + tax).toFixed(2),
                currency: CURRENCY,
                status: o.status,
                paymentStatus: o.paymentStatus,
                ...how,
                createdAt: at(now, o.dayOffset, 12),
                items: {
                    create: lines.map((l, n) => ({
                        id: id("orderitem", i, n),
                        productId: l.productId,
                        quantity: l.quantity,
                        price: l.price,
                    })),
                },
            },
        });
    }

    // Open orders hold their units, as the order form's reserve does, and
    // closed ones hold nothing (#511) — every seeded order in the business,
    // the showcase's included, so a re-seed never leaves a stale hold.
    await holdOpenLines(prisma, {
        organizationId: orgId,
        orderIdPrefix: SEED_PREFIX,
    });
    // The business's one order-number series (P3, DEC-066) continues from
    // the fixtures: the next order taken by hand follows the highest.
    await alignOrderNumberSequence(prisma, orgId);

    return store.id;
}

/**
 * Northwind's second storefront, "Online" (#526): some of the catalogue,
 * each counted as a whole on its own shelf, so Move stock and the
 * several-storefront screens have somewhere to go. Nothing is ordered
 * there, so nothing is promised; its log opens with `balanceStockLog`.
 * Northwind is the write sandbox: re-seeding counts every shelf back.
 */
async function seedOnlineStorefront(
    prisma: Db,
    a: {
        orgId: string;
        userId: string;
        productIds: readonly string[];
        variantsOf: readonly string[][];
    },
) {
    const storeId = id("store", "online");
    await prisma.store.upsert({
        where: { id: storeId },
        update: { name: "Online", organizationId: a.orgId, deletedAt: null },
        create: {
            id: storeId,
            organizationId: a.orgId,
            name: "Online",
            description: "The website's shop: delivered anywhere in India.",
        },
    });
    await prisma.storeOwner.upsert({
        where: { storeId_userId: { storeId, userId: a.userId } },
        update: { role: "OWNER" },
        create: {
            id: id("storeowner", "online"),
            storeId,
            userId: a.userId,
            role: "OWNER",
        },
    });
    await prisma.storeSettings.upsert({
        where: { storeId },
        update: { currency: CURRENCY, collectionEnabled: false },
        create: {
            id: id("storesettings", "online"),
            storeId,
            currency: CURRENCY,
            collectionEnabled: false,
        },
    });
    await prisma.storeFeatures.upsert({
        where: { storeId },
        update: { ecommerceEnabled: true },
        create: {
            id: id("storefeatures", "online"),
            storeId,
            ecommerceEnabled: true,
        },
    });
    for (const [slug, onHand] of Object.entries(ONLINE_STOCK)) {
        const i = PRODUCTS.findIndex((p) => p.slug === slug);
        if (i < 0)
            throw new Error(`Northwind sells no "${slug}" to list Online`);
        await listProductAt(prisma, {
            id: id("listing", i, "online"),
            orgId: a.orgId,
            storeId,
            productId: a.productIds[i],
            variants: a.variantsOf[i].map((variantId, v) => ({
                id: id("listingvariant", i, v, "online"),
                variantId,
            })),
        });
        await setStockLevel(prisma, {
            id: id("stocklevel", i, "online"),
            orgId: a.orgId,
            storeId,
            productId: a.productIds[i],
            onHand,
            promised: 0,
        });
    }
}

// --- Content ------------------------------------------------------------

async function seedContent(
    prisma: Db,
    orgId: string,
    siteId: string,
    userId: string,
) {
    if (!siteId) return;
    const category = await prisma.postCategory.upsert({
        where: { siteId_slug: { siteId, slug: "guides" } },
        update: { name: "Guides" },
        create: {
            id: id("postcategory"),
            siteId,
            name: "Guides",
            slug: "guides",
        },
    });

    for (let i = 0; i < POSTS.length; i++) {
        const p = POSTS[i];
        const seeded = await prisma.post.upsert({
            where: { siteId_slug: { siteId, slug: p.slug } },
            update: { title: p.title, status: p.status },
            create: {
                id: id("post", i),
                siteId,
                authorId: userId,
                categoryId: category.id,
                title: p.title,
                slug: p.slug,
                excerpt: p.excerpt,
                content: `${p.excerpt}\n\nSeeded content for local development.`,
                status: p.status,
            },
        });

        // A post whose status says PUBLISHED must actually be live (#232),
        // or the dev data shows a state the product itself cannot produce.
        if (p.status === "PUBLISHED") {
            await publishSeedPost(prisma, {
                post: seeded,
                orgId,
                siteId,
                publicationId: id("postpub", i),
            });
        }
    }
}

// --- Billing ------------------------------------------------------------

/**
 * Put the org on a paid plan: the catalogue's top plan (`pricing.ts`).
 *
 * This is not scenery. `EntitlementService` caps a business on no plan at one
 * site and refuses a custom-domain claim outright, so without a subscription
 * the website fixture below describes an organization the product would never
 * have allowed to exist.
 */
async function seedBilling(prisma: Db, orgId: string, now: Date) {
    const planId = await seedPlanId(prisma, now);
    await prisma.subscription.upsert({
        where: { organizationId: orgId },
        update: { planId, status: "ACTIVE" },
        create: {
            id: id("subscription"),
            organizationId: orgId,
            planId,
            status: "ACTIVE",
            currentPeriodEnd: at(now, 19, 9),
        },
    });
}

// --- Form entries --------------------------------------------------------

/**
 * Entries through Northwind's website enquiry form (#385), each tied to the
 * contact it came from and that contact's first lead — the shape a live
 * submission leaves. Immutable in the product, so a re-run leaves them be.
 */
async function seedSubmissions(
    prisma: Db,
    orgId: string,
    siteId: string,
    now: Date,
) {
    const form = await prisma.form.findFirst({
        where: {
            siteId,
            organizationId: orgId,
            id: { startsWith: SEED_PREFIX },
        },
        select: { id: true },
    });
    if (!form) return;

    for (let i = 0; i < SUBMISSIONS.length; i++) {
        const entry = SUBMISSIONS[i];
        const person = CONTACTS[entry.contact];
        const leadIndex = LEADS.findIndex((l) => l.contact === entry.contact);
        await prisma.submission.upsert({
            where: { id: id("submission", i) },
            update: {},
            create: {
                id: id("submission", i),
                organizationId: orgId,
                formId: form.id,
                contactId: id("contact", entry.contact),
                leadId: leadIndex >= 0 ? id("lead", leadIndex) : null,
                data: {
                    name: `${person.first} ${person.last}`,
                    email: emailFor(person.first, person.last),
                    ...(entry.phone ? { phone: entry.phone } : {}),
                    ...(person.company ? { company: person.company } : {}),
                    message: entry.message,
                },
                createdAt: at(now, -entry.daysAgo, 11 + (i % 6)),
            },
        });
    }
}

// --- Side businesses -----------------------------------------------------

/**
 * The demo owner's other businesses, each holding one website (ADR-006).
 *
 * Only what a website needs: the business, the owner's membership, and the
 * Website module (and any `modules` it lists) on with its rollout override — the same two rows Northwind
 * gets, for the reason given there. No plan: the FREE default allows one site,
 * which is all each of these has.
 *
 * @returns each business's id, by its `SIDE_BUSINESSES` key.
 */
async function seedSideBusinesses(
    prisma: Db,
    userId: string,
    now: Date,
): Promise<Record<string, string>> {
    const ids: Record<string, string> = {};
    for (const business of SIDE_BUSINESSES) {
        const org = await prisma.organization.upsert({
            where: { slug: business.slug },
            update: { name: business.name },
            create: {
                id: id("org", business.key),
                name: business.name,
                slug: business.slug,
            },
        });
        ids[business.key] = org.id;

        await prisma.membership.upsert({
            where: {
                organizationId_userId: { organizationId: org.id, userId },
            },
            update: { role: "OWNER" },
            create: {
                id: id("membership", business.key),
                organizationId: org.id,
                userId,
                role: "OWNER",
            },
        });

        for (const moduleKey of ["WEBSITE", ...(business.modules ?? [])]) {
            const key = moduleKey.toLowerCase();
            await prisma.organizationModule.upsert({
                where: {
                    organizationId_moduleKey: {
                        organizationId: org.id,
                        moduleKey,
                    },
                },
                update: { status: "ENABLED" },
                create: {
                    id: id("module", business.key, key),
                    organizationId: org.id,
                    moduleKey,
                    status: "ENABLED",
                    enabledAt: now,
                    enabledByUserId: userId,
                },
            });
            // The flag row itself is written with Northwind's modules, above.
            await prisma.featureFlagOverride.upsert({
                where: {
                    flagKey_organizationId: {
                        flagKey: `MODULE_${moduleKey}`,
                        organizationId: org.id,
                    },
                },
                update: { enabled: true },
                create: {
                    id: id("flagoverride", business.key, key),
                    flagKey: `MODULE_${moduleKey}`,
                    organizationId: org.id,
                    enabled: true,
                },
            });
        }
    }
    return ids;
}

// --- Website ------------------------------------------------------------

/**
 * Someone invited to review the first site, and nothing else.
 *
 * A signed-in REVIEWER is the one actor in the product that could not be tried
 * out: the role has its own screen, its own list scoping and its own refusals,
 * and seeing any of it meant writing a Membership and a SiteReviewer by hand.
 * Nobody did, which is part of why #274 — every website route 404ing for this
 * role — went unnoticed for as long as it did.
 *
 * The grant covers the FIRST site only, deliberately. A reviewer who could see
 * every site would be a MEMBER with extra powers; the second site staying out
 * of their list is what the role actually means (#276), and a fixture that hid
 * that distinction would make the narrowing untestable.
 */
async function seedReviewer(
    prisma: Db,
    orgId: string,
    grantedByUserId: string,
    siteId: string | undefined,
): Promise<void> {
    const reviewer = await prisma.user.upsert({
        where: { email: REVIEWER_EMAIL },
        update: { name: "Priya (reviewer)", emailVerified: true },
        create: {
            id: id("user", "reviewer"),
            email: REVIEWER_EMAIL,
            name: "Priya (reviewer)",
            emailVerified: true,
        },
    });

    // better-auth's own hasher, for the same reason the owner's uses it: a
    // credential built any other way is a second source of truth.
    await prisma.account.upsert({
        where: { id: id("account", "reviewer") },
        update: { password: await hashPassword(seedPassword()) },
        create: {
            id: id("account", "reviewer"),
            accountId: reviewer.id,
            providerId: "credential",
            userId: reviewer.id,
            password: await hashPassword(seedPassword()),
        },
    });

    await prisma.membership.upsert({
        where: {
            organizationId_userId: {
                organizationId: orgId,
                userId: reviewer.id,
            },
        },
        update: { role: "REVIEWER" },
        create: {
            id: id("membership", "reviewer"),
            organizationId: orgId,
            userId: reviewer.id,
            role: "REVIEWER",
        },
    });

    if (!siteId) return;
    await prisma.siteReviewer.upsert({
        where: { siteId_userId: { siteId, userId: reviewer.id } },
        update: {},
        create: {
            id: id("sitereviewer", 0),
            organizationId: orgId,
            siteId,
            userId: reviewer.id,
            grantedByUserId,
        },
    });
}

/**
 * Build the org's sites, pages, drafts and publications — each written by
 * `writeSite` (helpers.ts), which says how it mirrors a real publish.
 *
 * @returns the site ids, in fixture order.
 */
async function seedWebsite(
    prisma: Db,
    orgId: string,
    sideOrgIds: Readonly<Record<string, string>>,
    userId: string,
    now: Date,
): Promise<string[]> {
    const siteIds: string[] = [];

    for (let s = 0; s < SITES.length; s++) {
        const fixture = SITES[s];
        // One website per business (ADR-006): Northwind's own, or the side
        // business the fixture names.
        const siteOrgId = fixture.business
            ? sideOrgIds[fixture.business]
            : orgId;
        if (!siteOrgId) {
            throw new Error(
                `site ${fixture.slug}: no business "${fixture.business}"`,
            );
        }

        /*
         * A database seeded before ADR-006 has this site under Northwind.
         * Every row beneath it carries its business's id, so it is rebuilt
         * where it now belongs rather than re-pointed: the site cascades to
         * its pages, versions, sections and publications, and its forms —
         * which outlive a site by design — go with it. Seed rows only.
         */
        const stale = await prisma.site.findFirst({
            where: { id: id("site", s), organizationId: { not: siteOrgId } },
            select: { id: true },
        });
        if (stale) {
            await prisma.form.deleteMany({
                where: { id: { startsWith: id("form", s, "") } },
            });
            await prisma.site.delete({ where: { id: stale.id } });
        }

        siteIds.push(
            await writeSite(prisma, {
                fixture,
                orgId: siteOrgId,
                userId,
                now,
                ids: {
                    site: id("site", s),
                    page: (p) => id("page", s, p),
                    pageVersion: (p) => id("pageversion", s, p),
                    section: (p, n) => id("section", s, p, n),
                    sectionKey: (p, n) => id("sectionkey", s, p, n),
                    form: (p, n) => id("form", s, p, n),
                    publication: id("publication", s),
                },
                pipelineId: id("pipeline"),
                serviceId: (index) => id("service", index),
                footer: SEEDED_FOOTER,
            }),
        );
    }

    return siteIds;
}

// --- Providers ----------------------------------------------------------

/**
 * The external services the org depends on, in three different states, so
 * `/settings/integrations` shows the surface doing its job rather than three
 * identical cards.
 */
async function seedProviders(
    prisma: Db,
    orgId: string,
    siteIds: string[],
    now: Date,
) {
    // Stand-ins: CONNECTED on a throwaway database, where the browser specs
    // need them; never written on a shared one (`stand-in-providers.ts`).
    const standIns = await seedStandInPaymentProvider(prisma, {
        id: id("payments", "cashfree"),
        organizationId: orgId,
        provider: LIVE_PAYMENT_PROVIDER.provider,
    });
    if (!standIns) {
        console.log(
            "[seed] not this machine's database: no stand-in provider connections (connect real test keys in Settings › Integrations)",
        );
    }
    await seedStandInCommunicationProvider(prisma, {
        id: id("comms", "email"),
        organizationId: orgId,
        channel: COMMUNICATION_PROVIDER.channel,
        provider: COMMUNICATION_PROVIDER.provider,
        fromAddress: COMMUNICATION_PROVIDER.fromAddress,
    });

    const siteId = siteIds.at(DOMAIN.site);
    await prisma.domain.upsert({
        where: { hostname: DOMAIN.hostname },
        update: { status: DOMAIN.status, siteId: siteId ?? null },
        create: {
            id: id("domain"),
            organizationId: orgId,
            hostname: DOMAIN.hostname,
            siteId: siteId ?? null,
            status: DOMAIN.status,
            verificationToken: DOMAIN.verificationToken,
            createdAt: at(now, -4, 15),
        },
    });
}

// --- Analytics ----------------------------------------------------------

/**
 * Ninety days of daily rollups, in the shape the aggregate job writes them.
 *
 * The dashboard reads ONLY pre-computed `AnalyticsDailyAggregate` rows, and it
 * only ever reads the org-wide ones (`siteId = ""`): the undimensioned rows are
 * the headline totals and the time series, and the `path`-dimensioned rows are
 * the top-pages table. Per-site rows exist in production but the dashboard
 * discards them, so seeding them would be writing rows nothing reads.
 *
 * The numbers are a small supplier's, not a flattering demo's: traffic that
 * halves at the weekend and drifts up slowly, roughly one enquiry per eighty
 * views, and about half a paid order a day — a rate that matches the ten orders
 * the commerce fixture already seeded over the same month. Every day's path
 * counts sum to exactly that day's views, so the top-pages table can never
 * total more than the headline it sits under.
 */
async function seedAnalytics(prisma: Db, orgId: string, now: Date) {
    const rows = buildAnalyticsRows({
        now,
        days: ANALYTICS_DAYS,
        paths: ANALYTICS_PATHS,
        idFor: (iso, key) => id("agg", iso, key),
        trendBase: 74,
        trendSlope: 0.3,
        weekendFactor: 0.45,
        enquiryRate: 0.014,
        orderRate: 0.007,
    });

    // ~1,100 rows, and against a hosted Postgres one-at-a-time is a minute of
    // latency. Run them in small concurrent batches instead of a
    // `$transaction([...])`, whose five-second interactive limit a batch of
    // upserts this size blows straight through.
    const CHUNK = 20;
    for (let k = 0; k < rows.length; k += CHUNK) {
        await Promise.all(
            rows.slice(k, k + CHUNK).map((r) =>
                prisma.analyticsDailyAggregate.upsert({
                    where: {
                        organizationId_siteId_date_type_dimension_dimensionValue:
                            {
                                organizationId: orgId,
                                siteId: "",
                                date: r.date,
                                type: r.type,
                                dimension: r.dimension,
                                dimensionValue: r.dimensionValue,
                            },
                    },
                    update: { count: r.count, uniqueCount: r.uniqueCount },
                    create: {
                        id: r.id,
                        organizationId: orgId,
                        siteId: "",
                        date: r.date,
                        type: r.type,
                        dimension: r.dimension,
                        dimensionValue: r.dimensionValue,
                        count: r.count,
                        uniqueCount: r.uniqueCount,
                    },
                }),
            ),
        );
    }
}

// --- teardown -----------------------------------------------------------

/**
 * Remove what the seed wrote, and everything inside the businesses it made.
 *
 * Matching on the id prefix means a developer's own businesses are never
 * touched, which a truncate-the-table teardown could not promise. Deletion
 * runs children-first because several relations are `Restrict` rather than
 * `Cascade`. One transaction: a failure part-way leaves everything as it
 * was (dev, 30 Nov 2026: a reset that stopped half-way left the seeded
 * businesses without their invoices and payments).
 */
export async function reset(): Promise<void> {
    const target = assertDatabaseTarget();
    console.log(`[seed] resetting ${target.database} on ${target.host}`);

    const { prisma } = await import("../client");
    const removed = await resetSeeded(prisma);
    console.log(`[seed] removed ${removed} seeded rows.`);
}

/** `deleteSeeded` for `prefix`, all or nothing. */
export async function resetSeeded(
    db: PrismaClient,
    prefix: string = SEED_PREFIX,
): Promise<number> {
    return db.$transaction((tx) => deleteSeeded(tx as unknown as Db, prefix), {
        maxWait: 30_000,
        timeout: 30 * 60_000,
    });
}

/**
 * Delete every row whose id starts with `prefix`, and every row of a
 * business whose id does, children first. The reset passes the whole
 * seed's prefix; the showcase passes one retired business's
 * (`seed_sc_<key>_`), Global its own (`seed_gl_`). Returns how many rows
 * went.
 *
 * A seeded business is test data through and through: what someone made
 * in it by hand (an order on a seeded product, an invoice), and what the
 * running product made for it (membership renewal invoices, analytics
 * aggregates, discount redemptions), goes with it, or the `Restrict`
 * relations below stop the delete half-way. A business the seed didn't
 * make is never touched. A table with no `organizationId` is matched on
 * its own seed id, or by its parent's business where that relation is
 * `Restrict` (Transaction).
 */
export async function deleteSeeded(
    prisma: Db,
    prefix: string,
): Promise<number> {
    const where = { id: { startsWith: prefix } };
    const inBusiness = { organizationId: { startsWith: prefix } };
    const inScope = { OR: [where, inBusiness] };
    let removed = 0;

    const inOrder = [
        // What a business sells beyond a booking (ADR-007). Invoices and the
        // classes spent from packs first; plans and packs are `Restrict` from
        // what was sold on them, so they go after the sales.
        () => prisma.invoiceLine.deleteMany({ where: inScope }),
        // Corrections (credit notes, supplementary invoices) before the
        // invoices they correct (ADR-008).
        () =>
            prisma.invoice.deleteMany({
                where: { ...inScope, relatedInvoiceId: { not: null } },
            }),
        () => prisma.invoice.deleteMany({ where: inScope }),
        () => prisma.packRedemption.deleteMany({ where: inScope }),
        // An order's money and timeline (U5, U6): cascade from the order, but
        // written with seeded ids, so removed and counted explicitly.
        () => prisma.paymentRefundLine.deleteMany({ where: inScope }),
        () => prisma.paymentRefund.deleteMany({ where: inScope }),
        () => prisma.paymentAttempt.deleteMany({ where: inScope }),
        () => prisma.paymentIntent.deleteMany({ where: inScope }),
        () => prisma.orderEvent.deleteMany({ where: inScope }),
        // Reviews hang off the order line they were left for (#471).
        () => prisma.productReview.deleteMany({ where: inScope }),
        () => prisma.reviewInvitation.deleteMany({ where: inScope }),
        () => prisma.orderItem.deleteMany({ where }),
        // What the running product hangs off an order, `Restrict` or
        // NoAction from it: a discount used on it; the legacy store
        // payments and their refunds.
        () => prisma.discountRedemption.deleteMany({ where: inScope }),
        () =>
            prisma.refund.deleteMany({
                where: {
                    OR: [
                        where,
                        {
                            transaction: {
                                order: {
                                    organizationId: inBusiness.organizationId,
                                },
                            },
                        },
                    ],
                },
            }),
        () =>
            prisma.transaction.deleteMany({
                where: {
                    OR: [
                        where,
                        {
                            order: {
                                organizationId: inBusiness.organizationId,
                            },
                        },
                    ],
                },
            }),
        () => prisma.order.deleteMany({ where: inScope }),
        // A customer's link to a contact, and the team's notes on a person
        // (U8): they cascade from the contact, but are written with seeded
        // ids, so removed and counted explicitly. The notes go before the
        // allergen list: a database seeded before Z2a still has note
        // allergens, which hold on to it (NoAction) and go with their note.
        () => prisma.customerIdentityLink.deleteMany({ where: inScope }),
        () => prisma.contactNote.deleteMany({ where: inScope }),
        // Needs attention (C1): a seeded contact's entries, and any entry
        // naming a seeded allergen, whatever made it (the backfill's rows
        // don't carry the prefix).
        () =>
            prisma.contactAttention.deleteMany({
                where: {
                    OR: [
                        { id: { startsWith: prefix } },
                        inBusiness,
                        { contactId: { startsWith: prefix } },
                        { allergenId: { startsWith: prefix } },
                    ],
                },
            }),
        () => prisma.subscriptionSkip.deleteMany({ where: inScope }),
        // Stock and where a product is sold (#510), before the variants and
        // products they hang off. Inventory and VariantInventory are no longer
        // written, but rows an older seed left still clear.
        () => prisma.stockLevel.deleteMany({ where: inScope }),
        () => prisma.productListingVariant.deleteMany({ where: inScope }),
        () => prisma.productListing.deleteMany({ where: inScope }),
        () => prisma.inventory.deleteMany({ where: inScope }),
        // Products v2: stock per variant and photos before what they hang off;
        // option values after the variants that choose them (Restrict).
        () => prisma.variantInventory.deleteMany({ where: inScope }),
        () => prisma.productVariant.deleteMany({ where }),
        () => prisma.productImage.deleteMany({ where: inScope }),
        // What a product contains, then the store's allergen list (U8).
        () => prisma.productAllergen.deleteMany({ where: inScope }),
        () => prisma.product.deleteMany({ where: inScope }),
        () => prisma.storeAllergen.deleteMany({ where: inScope }),
        () => prisma.productOptionValue.deleteMany({ where: inScope }),
        () => prisma.productOption.deleteMany({ where: inScope }),
        () => prisma.catalogueDefaults.deleteMany({ where: inScope }),
        // Collections (#516): a seeded one, and any automatic one filled from
        // a seeded category — the category holds on to it (NoAction).
        () =>
            prisma.collection.deleteMany({
                where: {
                    OR: [
                        where,
                        inBusiness,
                        { categoryId: { startsWith: prefix } },
                    ],
                },
            }),
        () => prisma.category.deleteMany({ where: inScope }),
        () => prisma.customer.deleteMany({ where: inScope }),
        // Posts hang off a Site (ADR-004), so they clear before the sites do —
        // and a post's publications before the post, since the live pointer
        // and the publication reference each other (#232).
        () =>
            prisma.post.updateMany({
                where,
                data: { currentPublicationId: null },
            }),
        () => prisma.publication.deleteMany({ where: inScope }),
        () => prisma.post.deleteMany({ where }),
        () => prisma.postCategory.deleteMany({ where }),
        () => prisma.storeFeatures.deleteMany({ where }),
        () => prisma.storeSettings.deleteMany({ where }),
        () => prisma.storeOwner.deleteMany({ where }),
        // A site names the storefront it sells from; let go of it first, or
        // the store cannot be removed before the site is.
        () =>
            prisma.site
                .updateMany({ where: inScope, data: { storefrontId: null } })
                .then(() => ({ count: 0 })),
        () => prisma.store.deleteMany({ where: inScope }),
        // Both cascade from their parent, but the showcase writes them with
        // seeded ids, so they are removed explicitly and counted.
        () => prisma.bookingEvent.deleteMany({ where: inScope }),
        () => prisma.booking.deleteMany({ where: inScope }),
        // Who takes bookings, their hours and the business's rules (U3):
        // cascade from their parents, but written with seeded ids, so
        // removed and counted explicitly.
        () => prisma.staffService.deleteMany({ where: inScope }),
        () => prisma.staffHours.deleteMany({ where: inScope }),
        () => prisma.staffTimeOff.deleteMany({ where: inScope }),
        () => prisma.staffExtraHours.deleteMany({ where: inScope }),
        () => prisma.staffMember.deleteMany({ where: inScope }),
        () => prisma.bookingRules.deleteMany({ where: inScope }),
        // Business closures (E3), written with seeded ids.
        () => prisma.businessClosure.deleteMany({ where: inScope }),
        () => prisma.courseEnrollment.deleteMany({ where: inScope }),
        () => prisma.courseSession.deleteMany({ where: inScope }),
        () => prisma.course.deleteMany({ where: inScope }),
        () => prisma.packPurchase.deleteMany({ where: inScope }),
        () =>
            prisma.classPackService.deleteMany({
                where: { packId: { startsWith: prefix } },
            }),
        () => prisma.classPack.deleteMany({ where: inScope }),
        () => prisma.customerSubscription.deleteMany({ where: inScope }),
        () => prisma.subscriptionPlan.deleteMany({ where: inScope }),
        () => prisma.availabilityRule.deleteMany({ where: inScope }),
        () => prisma.service.deleteMany({ where: inScope }),
        () => prisma.activity.deleteMany({ where: inScope }),
        () => prisma.lead.deleteMany({ where: inScope }),
        () => prisma.stage.deleteMany({ where: inScope }),
        () => prisma.pipeline.deleteMany({ where: inScope }),
        () => prisma.contact.deleteMany({ where: inScope }),
        () => prisma.analyticsDailyAggregate.deleteMany({ where: inScope }),
        () => prisma.section.deleteMany({ where: inScope }),
        () => prisma.pageVersion.deleteMany({ where: inScope }),
        () => prisma.page.deleteMany({ where: inScope }),
        // Forms outlive their Site by design (SetNull), so they are removed
        // explicitly rather than left behind by the Site delete below.
        // Entries cascade from their form, but are removed first so the
        // count the reset reports is what the seed wrote.
        () => prisma.submission.deleteMany({ where: inScope }),
        () => prisma.form.deleteMany({ where: inScope }),
        () => prisma.domain.deleteMany({ where: inScope }),
        // Before the Site: Site.currentPublicationId is SetNull, so dropping
        // the Publication first clears the pointer instead of blocking on it.
        () => prisma.publication.deleteMany({ where: inScope }),
        // Cascades from either side, but removed explicitly so the count the
        // reset reports is the number of rows the seed actually wrote.
        () => prisma.siteReviewer.deleteMany({ where: inScope }),
        // An old address held for Northwind (DEC-069, L3): it goes with
        // its business and loses its site, but is removed and counted here.
        () => prisma.addressReservation.deleteMany({ where: inScope }),
        () => prisma.site.deleteMany({ where: inScope }),
        () => prisma.subscription.deleteMany({ where: inScope }),
        () => prisma.communicationProvider.deleteMany({ where: inScope }),
        () => prisma.merchantPaymentProvider.deleteMany({ where: inScope }),
        () => prisma.featureFlagOverride.deleteMany({ where: inScope }),
        () => prisma.organizationModule.deleteMany({ where: inScope }),
        () => prisma.membership.deleteMany({ where: inScope }),
        // Farah's storefront role (DEC-074); it cascades from the store too.
        () => prisma.storeMembers.deleteMany({ where }),
        () => prisma.businessProfile.deleteMany({ where: inScope }),
        // Keyed by its organization, so matched on that.
        () =>
            prisma.invoiceSequence.deleteMany({
                where: { organizationId: { startsWith: prefix } },
            }),
        () =>
            prisma.orderNumberSequence.deleteMany({
                where: { organizationId: { startsWith: prefix } },
            }),
        () => prisma.organization.deleteMany({ where }),
        // The seed's sample catalogue (a database with no live one): after
        // the businesses, whose Saroh bills, checkouts and subscriptions on
        // it go with them (`Restrict`).
        () => prisma.plan.deleteMany({ where }),
        // Sam's console grant: `Restrict` from its user (review A5), so it
        // goes first; its role rows would cascade, but are counted here.
        () => prisma.platformAdminRoleAssignment.deleteMany({ where }),
        () => prisma.platformAdmin.deleteMany({ where }),
        () => prisma.account.deleteMany({ where }),
        () => prisma.user.deleteMany({ where }),
    ];

    for (const step of inOrder) {
        const { count } = await step();
        removed += count;
    }
    return removed;
}

async function report(prisma: Db, organizationId: string) {
    const [
        contacts,
        leads,
        overdue,
        services,
        bookings,
        products,
        orders,
        open,
        posts,
        sites,
        published,
        pages,
        aggregates,
        providers,
    ] = await Promise.all([
        prisma.contact.count({ where: { organizationId } }),
        prisma.lead.count({ where: { organizationId } }),
        prisma.activity.count({
            where: {
                organizationId,
                dueAt: { lt: new Date() },
                completedAt: null,
            },
        }),
        prisma.service.count({ where: { organizationId } }),
        prisma.booking.count({ where: { organizationId } }),
        prisma.product.count({ where: { organizationId } }),
        prisma.order.count({ where: { organizationId } }),
        prisma.order.count({
            where: {
                organizationId,
                status: { in: ["PENDING", "PROCESSING"] },
            },
        }),
        prisma.post.count({ where: { site: { organizationId } } }),
        prisma.site.count({ where: { organizationId, deletedAt: null } }),
        prisma.site.count({
            where: {
                organizationId,
                deletedAt: null,
                currentPublicationId: { not: null },
            },
        }),
        prisma.page.count({ where: { organizationId } }),
        prisma.analyticsDailyAggregate.count({ where: { organizationId } }),
        Promise.all([
            prisma.merchantPaymentProvider.count({ where: { organizationId } }),
            prisma.communicationProvider.count({ where: { organizationId } }),
            prisma.domain.count({ where: { organizationId } }),
        ]),
    ]);

    console.log(
        `[seed] done. ${ORG_NAME} — contacts:${contacts} leads:${leads} ` +
            `overdue-tasks:${overdue} services:${services} bookings:${bookings} ` +
            `products:${products} orders:${orders} (open:${open}) posts:${posts}`,
    );
    console.log(
        `[seed] sites:${sites} (published:${published}) pages:${pages} ` +
            `analytics-aggregates:${aggregates} providers: payment:${providers[0]} ` +
            `comms:${providers[1]} domains:${providers[2]}`,
    );
    console.log(
        `[seed] sign in: ${OWNER_EMAIL} / ${passwordHint(seedPassword())}`,
    );
    // Printed because a role nobody can sign in as is a role nobody looks at.
    console.log(
        `[seed] or as a reviewer of the first site: ${REVIEWER_EMAIL} / ${passwordHint(seedPassword())}`,
    );
}
