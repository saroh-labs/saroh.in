/**
 * The seed's businesses on the pricing catalogue (plans catalogue U12).
 *
 * The demo businesses used to sit on a hand-made legacy `business` plan. They
 * now subscribe to a catalogue plan, so what they may do is read the way a
 * real business's is (`CatalogueAccessService`). The catalogue itself is the
 * SAMPLE catalogue, `@saroh/pricing-catalog/seed` (made-up prices and limits;
 * Saroh's real ones are entered in the admin console, never in code),
 * installed as version 1 on a database that has none. A database that
 * already has versions keeps them; the businesses go on the live one.
 *
 * They are put on the top plan so no catalogue lock or limit ever bites a
 * demo, a film or a browser spec (the custom roles, the team, the products).
 * This file is the only place in the seed that names the catalogue.
 */
import type { Edition } from "@prisma/client";
import {
    freeOnlyCatalog,
    parseCatalog,
    planRows,
} from "@saroh/pricing-catalog";
import { SEED_CATALOG, SEED_NOTE } from "@saroh/pricing-catalog/seed";

import {
    liveCataloguePlanRow,
    liveCatalogueVersion,
    writeCatalogueVersion,
} from "../pricing-catalogue";
import type { Db } from "./helpers";

/** The catalogue plan the seeded businesses are on. */
export const SEED_PLAN_ID = "pro";

/**
 * The catalogue's entry plan: the one Saroh-email business that shows a
 * plan with no room to connect its own email (DEC-086) is on it.
 */
export const SEED_ENTRY_PLAN_ID = "free";

/**
 * When the seed's version 1 went live: long before any seed's `now`. The
 * base seed runs on the wall clock and the showcase on the clock rounded
 * down to the half hour, so a version live from the base seed's `now` was
 * not yet live at the showcase's, and every fresh showcase seed failed
 * (plan U29, found running `prepush --e2e`).
 */
const SEED_LIVE_FROM = new Date("2020-01-01T00:00:00.000Z");

/**
 * The Global edition's seeded catalogue (stage 9, KTD3b): India's sample
 * Free only, in dollars with no tax, as production's first Global version
 * is made. Paid plans are priced in the Global admin console.
 */
const GLOBAL_SEED_VERSION_CATALOG = freeOnlyCatalog(SEED_CATALOG, {
    currency: "USD",
    tax: "none",
});

const SEED_CATALOGUES: Record<Edition, typeof SEED_CATALOG> = {
    INDIA: SEED_CATALOG,
    GLOBAL: GLOBAL_SEED_VERSION_CATALOG,
};

/**
 * Install the seed catalogue as version 1 (India's) and the Global one as
 * version 2 where the edition has none. Two seeds racing for a version meet
 * the unique index; the loser reads it.
 */
async function ensureCatalogue(prisma: Db, edition: Edition): Promise<void> {
    const any = await prisma.pricingCatalogVersion.findFirst({
        where: { edition },
        select: { id: true },
    });
    if (any) return;
    const newest = await prisma.pricingCatalogVersion.findFirst({
        orderBy: { version: "desc" },
        select: { version: true },
    });
    // India's is version 1, seeded first; Global's the next.
    const version = (newest?.version ?? 0) + 1;
    const catalog = SEED_CATALOGUES[edition];
    try {
        await writeCatalogueVersion(prisma, {
            version,
            edition,
            catalog,
            goLiveAt: SEED_LIVE_FROM,
            policy: "keep",
            note: SEED_NOTE,
            changes: [],
            publishedByUserId: null,
            planRows: planRows(catalog, version),
        });
    } catch (e) {
        if ((e as { code?: string }).code !== "P2002") throw e;
    }
}

/**
 * The `Plan` row the seeded businesses subscribe to: {@link SEED_PLAN_ID},
 * monthly, on the edition's live version. Throws when the live version has
 * no such plan, rather than seeding a business onto nothing.
 */
export async function seedPlanId(
    prisma: Db,
    now: Date,
    planKey: string = SEED_PLAN_ID,
    edition: Edition = "INDIA",
): Promise<string> {
    await ensureCatalogue(prisma, "INDIA");
    await ensureCatalogue(prisma, edition);
    const row = await liveCataloguePlanRow(
        prisma,
        edition,
        planKey,
        "month",
        now,
    );
    if (!row) {
        throw new Error(
            `The live pricing catalogue has no "${planKey}" plan to seed businesses on.`,
        );
    }
    return row.id;
}

/**
 * On a throwaway database (local, CI, the release's screenshot run) whose
 * live Global catalogue has no paid plans: the SAMPLE catalogue with its
 * paid plans, in dollars with no tax, as the next Global version. So the
 * Global demo businesses go on Grow and Pro everywhere their shots are taken
 * (owner, 16 Nov 2026), with made-up prices: a database with a real
 * catalogue imported (`catalogue:import`) keeps it.
 */
export async function ensureSampleGlobalPaidPlans(prisma: Db): Promise<void> {
    const now = new Date();
    const live = await liveCatalogueVersion(prisma, "GLOBAL", now);
    if (
        live &&
        (await liveCataloguePlanRow(prisma, "GLOBAL", "pro", "month", now))
    )
        return;
    const newest = await prisma.pricingCatalogVersion.findFirst({
        orderBy: { version: "desc" },
        select: { version: true },
    });
    const version = (newest?.version ?? 0) + 1;
    const free = freeOnlyCatalog(SEED_CATALOG, {
        currency: "USD",
        tax: "none",
    });
    const catalog = parseCatalog({
        ...SEED_CATALOG,
        currency: free.currency,
        tax: free.tax,
        yearly: { ...SEED_CATALOG.yearly, on: false },
        // Autopay steps and the launch offer are rupees only (U3), as in
        // `GLOBAL_SEED_CATALOG`.
        autopay: { charges: 12 },
        offer: undefined,
        plans: SEED_CATALOG.plans
            .filter((p) => !p.retired)
            .map(({ autopayStepPaise: _step, ...p }) => p),
        addons: [],
        messagePrices: undefined,
        messagePacks: undefined,
    });
    await writeCatalogueVersion(prisma, {
        version,
        edition: "GLOBAL",
        catalog,
        // Live now, after whatever was live before it.
        goLiveAt: new Date(now.getTime() - 60_000),
        policy: "keep",
        note: SEED_NOTE,
        changes: [],
        publishedByUserId: null,
        planRows: planRows(catalog, version),
    });
}
