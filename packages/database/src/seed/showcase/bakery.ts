import type { Prisma } from "@prisma/client";

import type { Db } from "../helpers";
import { seedPlanId } from "../pricing";
import { seedStandInPaymentProvider } from "../stand-in-providers";
import type { BakeryProduct, CategoryKey, StoreKey } from "./bakery-catalogue";
import {
    ALLERGENS,
    CATEGORIES,
    HISTORY_PRODUCTS,
    lineName,
    P,
    PRODUCTS,
    rateOf,
    RATES,
    RYE_KEY,
    ryeId,
    unitPaise,
} from "./bakery-catalogue";
import { REVIEWS } from "./bakery-product-page";
import {
    writeRyeDiscounts,
    writeRyePhotos,
    writeRyeReviews,
} from "./bakery-product-page-write";
import { writeRyeSite } from "./bakery-site";
import type { LineForStock, StockPlan } from "./bakery-stock";
import {
    ensureShelves,
    markSoldOut,
    planStock,
    trackedSince,
    writeCollections,
    writeLevels,
    writeOptions,
    writeVariantsAndListings,
} from "./bakery-stock";
import { SHOWCASE_SEED, TIMEZONE } from "./data";
import type {
    InvoiceTrail,
    LedgerMethod,
    LedgerSpec,
    PaperSpec,
    ShareSpec,
} from "./invoice-states";
import {
    addTrailRows,
    emptyTrailRows,
    ledgerColumns,
    RYE_COLOUR,
    writeTrailRows,
} from "./invoice-states";
import { seedJournal } from "./journal";
import { addMinutes, earliest, hashKey, istAt, istWeekday } from "./people";

import type { Period } from "./periods";
import { boundary, periodLabel } from "./periods";
import type { Rng } from "./random";
import { createRng } from "./random";
import { RYE_POSTS } from "./rye-posts";

/**
 * Rye & Co. (U9, ADR-008): the GST bakery the invoices, orders, subscriptions
 * and customer screens are filmed in. A bakery on Hill Road, Bengaluru —
 * registered for GST in Karnataka (state code 29), numbering its paper
 * RC/26-27/0001 and its credit notes RCCN/26-27/0001. Owned by
 * `demo@saroh.dev`; Nisha, who works the counter, is a Member.
 *
 * STRUCTURE — the business, its GST settings, its two storefronts (Hill
 * Road and Online) and website, its allergen list, categories, the designs'
 * products (`bakery-catalogue.ts`) with their GST rate, HSN/SAC, allergens,
 * variants and shelves (`bakery-stock.ts`), collections, and two Sourdough
 * plans — is upserted on seeded ids.
 *
 * VOLUME — store customers and CRM contacts, orders with their kitchen steps,
 * payments, a line refund and an edit, what they hold and sold, the stock
 * log, subscriptions with their renewals and skips, hand-written trade
 * invoices, identity links and notes — is cleared
 * and written again each run, from a seeded PRNG and dates relative to `now`,
 * so a re-run inside the same half hour writes identical rows.
 *
 * Every invoice is the one the API would have written (`invoices/gst.ts`,
 * `order-invoice.ts`, `order-invoicing.ts`, mirrored below in integer paise):
 *
 * - prices include GST; each line's taxable value and CGST + SGST (same
 *   state) or IGST (another state) are derived from its inclusive amount,
 *   rounded to the paisa, and frozen on the line;
 * - an order's invoice is written when it is paid (online at checkout, or
 *   recorded at the counter), PAID, never due, bill-to from the store
 *   customer and, for a delivery, its address; delivery is a taxed line at
 *   the business's delivery rate (18%, SAC 996813); the place of supply is
 *   the delivery state, else Karnataka. An order never paid has no invoice
 *   and takes no number;
 * - a line refund makes a credit note for that line; an edit before
 *   preparing that adds units makes a supplementary invoice — the original
 *   is never changed;
 * - a subscription renewal is a tax invoice whose line carries no rate:
 *   plans have no GST rate of their own, so the loaf goes out at 0% with no
 *   HSN (bread is nil-rated anyway), exactly as `issueInTx` writes it;
 * - a hand-written trade invoice is taxed at each line's rate, the place of
 *   supply from the café's bill-to state — the Goa café's is IGST;
 * - every number is the next in its series (RC/<FY> for invoices and
 *   supplementary invoices, RCCN/<FY> for credit notes), in the order the
 *   paper was issued, the financial year read in Asia/Kolkata.
 */

const KEY = RYE_KEY;
const sid = ryeId;
const rngFor = (...parts: string[]) =>
    createRng((SHOWCASE_SEED ^ hashKey(KEY, ...parts)) >>> 0);

const NAME = "Rye & Co.";
/** Its legal name and contact email, as the profile holds them and its paper prints them (DEC-082). */
const LEGAL_NAME = "Rye & Co. Bakers LLP";
const CONTACT_EMAIL = "ryeandco@example.com";
const DAY = 86_400_000;
const IST = 330 * 60_000;
const CURRENCY = "INR";

export const RYE = {
    key: KEY,
    name: NAME,
    orgId: sid("org"),
    /** Hill Road: the shop, which also delivers. */
    storeId: sid("store"),
    /** Online: the website's shop, delivery only (#526). */
    onlineStoreId: sid("store", "online"),
    slug: "rye-and-co",
    prefix: sid(""),
};

/** The business's GST standing (BusinessProfile). */
const GST = {
    state: "29",
    pan: "AAGCR4375J",
    prefix: "RC",
    deliveryRateBps: 1800,
    deliverySac: "996813",
};

const MODULES = ["COMMERCE", "PAYMENTS", "CRM"] as const;

// --- GST, as the API computes it (apps/api.saroh.in/src/modules/invoices) ----

const GSTIN_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** A GSTIN's check character (`gst-states.ts` gstinCheckChar). */
function gstinCheckChar(first14: string): string {
    let sum = 0;
    for (let i = 0; i < 14; i++) {
        const product =
            GSTIN_ALPHABET.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2);
        sum += Math.floor(product / 36) + (product % 36);
    }
    return GSTIN_ALPHABET[(36 - (sum % 36)) % 36];
}

/** State code + PAN + entity 1 + Z + its check character. */
export const gstin = (state: string, pan: string) =>
    `${state}${pan}1Z${gstinCheckChar(`${state}${pan}1Z`)}`;

export const RYE_GSTIN = gstin(GST.state, GST.pan);

/**
 * The registered address — the shop on Hill Road the storefront names — and
 * how an invoice prints it (CGST rule 46). Its state is `GST.state`.
 */
export const RYE_ADDRESS = {
    addressLine1: "3 Hill Road",
    addressLine2: "Indiranagar",
    city: "Bengaluru",
    postalCode: "560038",
} as const;
export const RYE_ADDRESS_PRINTED =
    "3 Hill Road, Indiranagar, Bengaluru 560038, Karnataka";

const STATE_CODES: Record<string, string> = {
    Karnataka: "29",
    Goa: "30",
    Telangana: "36",
    Maharashtra: "27",
    "West Bengal": "19",
};

/** "18" → 1800; the rate written back on a line ("0", "5", "18"). */
const bpsToRate = (bps: number) => String(bps / 100);

/** Paise as a Decimal(12,2) string: 48000 → "480.00". */
const rupees = (paise: number) => {
    const sign = paise < 0 ? "-" : "";
    const abs = Math.abs(paise);
    return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
};

interface DocLineInput {
    description: string;
    quantity: number;
    unitPaise: number;
    /** Null: no rate on the line (a subscription's), 0% on paper. */
    rateBps: number | null;
    code: string | null;
    orderItemId?: string | null;
}

interface DocLine extends DocLineInput {
    amountPaise: number;
    taxablePaise: number;
    cgstPaise: number;
    sgstPaise: number;
    igstPaise: number;
}

/**
 * One GST-inclusive line → taxable value and tax (`splitInclusive`): the
 * taxable value is rounded to the paisa and the tax is what is left; an odd
 * paisa of intra-state tax goes to CGST.
 */
function taxLine(line: DocLineInput, inter: boolean): DocLine {
    const amountPaise = line.quantity * line.unitPaise;
    const bps = line.rateBps ?? 0;
    const taxablePaise =
        bps <= 0
            ? amountPaise
            : Math.round((amountPaise * 10_000) / (10_000 + bps));
    const tax = amountPaise - taxablePaise;
    const sgst = inter ? 0 : Math.floor(tax / 2);
    return {
        ...line,
        amountPaise,
        taxablePaise,
        cgstPaise: inter ? 0 : tax - sgst,
        sgstPaise: sgst,
        igstPaise: inter ? tax : 0,
    };
}

/** GST inside a set of inclusive lines — `Order.tax` on a registered business. */
const gstInside = (lines: readonly DocLineInput[], inter: boolean) =>
    lines
        .map((l) => taxLine(l, inter))
        .reduce((s, l) => s + l.cgstPaise + l.sgstPaise + l.igstPaise, 0);

// --- Fixtures ----------------------------------------------------------------

/** Delivery, charged per order and taxed at the delivery rate. */
const DELIVERY_PAISE = 6000;

interface Address {
    line1: string;
    line2: string | null;
    city: string;
    state: string;
    zip: string;
}

interface Shopper {
    key: string;
    first: string;
    last: string;
    phone: string;
    address: Address;
    /** How often they order, relative to the others. */
    weight: number;
}

const blr = (line1: string, line2: string | null, zip: string): Address => ({
    line1,
    line2,
    city: "Bengaluru",
    state: "Karnataka",
    zip,
});

/** The store's customers (the design's sample, plus a few regulars). */
const SHOPPERS: readonly Shopper[] = [
    {
        key: "priya",
        first: "Priya",
        last: "Raman",
        phone: "+91 00000 00064",
        address: blr("14 Hill Road", "Indiranagar", "560038"),
        weight: 6,
    },
    {
        key: "meera",
        first: "Meera",
        last: "Nair",
        phone: "+91 00000 00080",
        address: blr("88 Queen Street", "Indiranagar", "560038"),
        weight: 4,
    },
    {
        key: "kavya",
        first: "Kavya",
        last: "Iyer",
        phone: "+91 00000 00096",
        address: blr("22 Church Street", null, "560001"),
        weight: 3,
    },
    {
        key: "dev",
        first: "Dev",
        last: "Shah",
        phone: "+91 00000 00090",
        address: blr("7 Ulsoor Road", "Halasuru", "560042"),
        weight: 4,
    },
    {
        key: "arjun",
        first: "Arjun",
        last: "Mehta",
        phone: "+91 00000 00072",
        address: blr("3 Lavelle Road", null, "560001"),
        weight: 3,
    },
    {
        key: "sana",
        first: "Sana",
        last: "Qureshi",
        phone: "+91 00000 00039",
        address: blr("40 MG Road", null, "560001"),
        weight: 2,
    },
    {
        key: "elena",
        first: "Elena",
        last: "Rossi",
        phone: "+91 00000 00047",
        address: {
            line1: "7 Harbour View",
            line2: "Altinho",
            city: "Panaji",
            state: "Goa",
            zip: "403001",
        },
        weight: 0,
    },
    {
        key: "yuki",
        first: "Yuki",
        last: "Tanaka",
        phone: "+91 00000 00011",
        address: {
            line1: "31 Park Row",
            line2: "Jubilee Hills",
            city: "Hyderabad",
            state: "Telangana",
            zip: "500033",
        },
        weight: 0,
    },
    {
        key: "aditya",
        first: "Aditya",
        last: "Shetty",
        phone: "+91 00000 00061",
        address: {
            line1: "5 Fell Road",
            line2: "Salt Lake",
            city: "Kolkata",
            state: "West Bengal",
            zip: "700091",
        },
        weight: 0.4,
    },
    {
        key: "sanjay",
        first: "Sanjay",
        last: "Whitfield",
        phone: "+91 00000 00048",
        address: {
            line1: "2 Beech Court",
            line2: "Koregaon Park",
            city: "Pune",
            state: "Maharashtra",
            zip: "411001",
        },
        weight: 0.4,
    },
    {
        key: "rohan",
        first: "Rohan",
        last: "Das",
        phone: "+91 00000 00099",
        address: blr("11 Brigade Road", null, "560025"),
        weight: 2,
    },
    {
        key: "nikhil",
        first: "Nikhil",
        last: "Rao",
        phone: "+91 00000 00076",
        address: blr("4 Cambridge Road", "Halasuru", "560008"),
        weight: 4,
    },
    {
        key: "tara",
        first: "Tara",
        last: "Pillai",
        phone: "+91 00000 00036",
        address: blr("26 Richmond Road", null, "560025"),
        weight: 3,
    },
    {
        key: "ishaan",
        first: "Ishaan",
        last: "Menon",
        phone: "+91 00000 00107",
        address: blr("9 Promenade Road", "Frazer Town", "560005"),
        weight: 2,
    },
    {
        key: "anjali",
        first: "Anjali",
        last: "Bose",
        phone: "+91 00000 00086",
        address: blr("61 Residency Road", null, "560025"),
        weight: 2,
    },
    {
        key: "vikram",
        first: "Vikram",
        last: "Hegde",
        phone: "+91 00000 00017",
        address: blr("2 Coles Road", "Frazer Town", "560005"),
        weight: 2,
    },
];
const SHOPPER = Object.fromEntries(
    SHOPPERS.map((s, i) => [s.key, i]),
) as Record<string, number>;
const emailOf = (s: { first: string; last: string }) =>
    `${s.first}.${s.last}@example.com`.toLowerCase();
/** A shopper's key from their email, as a review names its writer. */
export const ryeShopperKey = (email: string) =>
    SHOPPERS.find((s) => emailOf(s) === email)?.key;

/** Trade cafés Rye supplies, billed by hand. */
const CAFES = [
    {
        key: "kiln",
        first: "Anand",
        last: "Rao",
        company: "Kiln & Co. Café",
        email: "kilnandco@example.com",
        phone: "+91 00000 00007",
        pan: "AAKFK8124M",
        state: "29",
        address:
            "Kiln & Co. Café, 12 5th Block, Koramangala, Bengaluru 560095, Karnataka",
    },
    {
        key: "fern",
        first: "Shruti",
        last: "Menon",
        company: "Little Fern Café",
        email: "littlefern@example.com",
        phone: "+91 00000 00004",
        pan: "AAGFL5531Q",
        state: "29",
        address:
            "Little Fern Café, 33 11th Main, Jayanagar 4th Block, Bengaluru 560011, Karnataka",
    },
    {
        key: "brew",
        first: "Vivek",
        last: "Nair",
        company: "Brew Lane",
        email: "brewlane@example.com",
        phone: "+91 00000 00009",
        pan: "ABCFB2207K",
        state: "29",
        address:
            "Brew Lane, 7 27th Main, HSR Layout Sector 1, Bengaluru 560102, Karnataka",
    },
    {
        key: "saltpan",
        first: "Joaquim",
        last: "D'Souza",
        company: "Salt Pan Café",
        email: "saltpan@example.com",
        phone: "+91 00000 00010",
        pan: "AAQFS6618D",
        state: "30",
        address:
            "Salt Pan Café, 18 Rua de Ourém, Fontainhas, Panaji 403001, Goa",
    },
] as const;

/** People on a Sourdough plan who have no store customer. */
const SUBSCRIBERS_ONLY = [
    { key: "lakshmi", first: "Lakshmi", last: "Rao", phone: "+91 00000 00069" },
    { key: "farhan", first: "Farhan", last: "Ali", phone: "+91 00000 00097" },
] as const;

/** The Sourdough plans: weekly, and a month of Saturdays paid at once. */
const PLANS = [
    {
        name: "Sourdough",
        description:
            "A large sourdough loaf every Saturday, collected at Hill Road from 7am.",
        pricePaise: 48_000,
        interval: "WEEK",
    },
    {
        name: "Sourdough, monthly",
        description:
            "Every Saturday's loaf for a month, paid once — four or five collections.",
        pricePaise: 180_000,
        interval: "MONTH",
    },
] as const;

/** Saturday, as `CustomerSubscription.collectionWeekday` (ISO) counts it. */
const SATURDAY_ISO = 6;
/** Saturday, as `istWeekday` (0 = Sunday) counts it. */
const SATURDAY = 6;

// --- Seeding -------------------------------------------------------------------

interface Context {
    prisma: Db;
    now: Date;
    demoUserId: string;
    /** Nisha, who works the counter: a Member. */
    counterUserId: string;
}

export async function seedBakery(
    ctx: Context,
): Promise<{ id: string; name: string; prefix: string }> {
    const { prisma, now, demoUserId } = ctx;
    const orgId = RYE.orgId;
    const storeId = RYE.storeId;
    const createdAt = istAt(now, -210, 10 * 60);

    // --- the business, its GST standing, team, modules and plan
    await prisma.organization.upsert({
        where: { slug: RYE.slug },
        update: { name: NAME },
        create: { id: orgId, name: NAME, slug: RYE.slug, createdAt },
    });
    const profile = {
        legalName: LEGAL_NAME,
        country: "India",
        taxId: RYE_GSTIN,
        contactEmail: CONTACT_EMAIL,
        timezone: TIMEZONE,
        gstRegistered: true,
        gstState: GST.state,
        ...RYE_ADDRESS,
        invoicePrefix: GST.prefix,
        // Its paper (DEC-173, #1129): Band, in the colour of a rye crust.
        invoiceStyle: "BAND",
        invoiceColour: RYE_COLOUR,
        // The business counts stock (#515); a take that turned it off is undone.
        stockTracking: true,
        deliveryGstRate: bpsToRate(GST.deliveryRateBps),
        deliverySacCode: GST.deliverySac,
    };
    await prisma.businessProfile.upsert({
        where: { organizationId: orgId },
        update: profile,
        create: { id: sid("profile"), organizationId: orgId, ...profile },
    });
    for (const [userId, role, key] of [
        [demoUserId, "OWNER", "demo"],
        [ctx.counterUserId, "MEMBER", "nisha"],
    ] as const) {
        await prisma.membership.upsert({
            where: { organizationId_userId: { organizationId: orgId, userId } },
            update: { role },
            create: {
                id: sid("membership", key),
                organizationId: orgId,
                userId,
                role,
            },
        });
    }
    for (const moduleKey of MODULES) {
        await prisma.organizationModule.upsert({
            where: {
                organizationId_moduleKey: { organizationId: orgId, moduleKey },
            },
            update: { status: "ENABLED" },
            create: {
                id: sid("module", moduleKey.toLowerCase()),
                organizationId: orgId,
                moduleKey,
                status: "ENABLED",
                enabledAt: createdAt,
                enabledByUserId: demoUserId,
            },
        });
        const flagKey = `MODULE_${moduleKey}`;
        await prisma.featureFlagOverride.upsert({
            where: {
                flagKey_organizationId: { flagKey, organizationId: orgId },
            },
            update: { enabled: true },
            create: {
                id: sid("flagoverride", moduleKey.toLowerCase()),
                flagKey,
                organizationId: orgId,
                enabled: true,
            },
        });
    }
    const plan = { id: await seedPlanId(prisma, now) };
    await prisma.subscription.upsert({
        where: { organizationId: orgId },
        update: { planId: plan.id, status: "ACTIVE" },
        create: {
            id: sid("subscription"),
            organizationId: orgId,
            planId: plan.id,
            status: "ACTIVE",
            currentPeriodEnd: istAt(now, 30, 9 * 60),
        },
    });
    // Razorpay reads as connected on the film set, on this machine's
    // database only: its keys are placeholders, so on a shared database
    // the seed writes no connection (`stand-in-providers.ts`).
    await seedStandInPaymentProvider(prisma, {
        id: sid("payments", "razorpay"),
        organizationId: orgId,
        provider: "RAZORPAY",
    });

    // --- the storefronts: the shop on Hill Road, which also delivers, and
    // the website's Online shop, which only delivers (#526)
    const stores = { H: storeId, O: RYE.onlineStoreId };
    await writeStorefront(prisma, {
        id: storeId,
        key: "",
        orgId,
        name: "Hill Road",
        description: "Sourdough, pastry and coffee, baked on Hill Road.",
        address: "3 Hill Road, Indiranagar, Bengaluru 560038",
        collect: true,
        createdAt,
        demoUserId,
    });
    await writeStorefront(prisma, {
        id: RYE.onlineStoreId,
        key: "online",
        orgId,
        name: "Online",
        description: "Loaves, beans and gift boxes, delivered.",
        address: null,
        collect: false,
        createdAt: istAt(now, -120, 10 * 60),
        demoUserId,
    });

    // Volume first, so nothing below trips over last run's rows.
    await clearVolume(prisma);

    // --- allergens, categories, options, products
    const allergenId: Record<string, string> = {};
    for (let i = 0; i < ALLERGENS.length; i++) {
        const name = ALLERGENS[i];
        const rowId = sid("allergen", name.toLowerCase());
        await prisma.storeAllergen.upsert({
            where: { id: rowId },
            update: { name, position: i },
            create: {
                id: rowId,
                organizationId: orgId,
                name,
                position: i,
                createdAt,
            },
        });
        allergenId[name] = rowId;
    }
    const categoryId = {} as Record<CategoryKey, string>;
    for (const c of CATEGORIES) {
        const row = await prisma.category.upsert({
            where: {
                organizationId_slug: { organizationId: orgId, slug: c.key },
            },
            update: { name: c.name },
            create: {
                id: sid("category", c.key),
                organizationId: orgId,
                name: c.name,
                slug: c.key,
            },
        });
        categoryId[c.key] = row.id;
    }
    const options = await writeOptions(prisma, orgId);
    const productIds: string[] = [];
    for (let i = 0; i < PRODUCTS.length; i++) {
        const p = PRODUCTS[i];
        const productId = sid("product", i);
        const data = productData(p, {
            categoryId,
            optionId: p.option ? options[p.option].id : null,
            trackedAt: trackedSince(now),
        });
        await prisma.product.upsert({
            where: { id: productId },
            update: data,
            create: {
                id: productId,
                storeId,
                organizationId: orgId,
                slug: p.slug,
                createdAt: istAt(now, -200 + i, 11 * 60),
                ...data,
            },
        });
        productIds.push(productId);
    }
    // Its variants, and where each is sold (#510).
    const variantIds = await writeVariantsAndListings(prisma, {
        orgId,
        stores,
        productIds,
        options,
    });
    // What each product contains or may contain: rewritten whole.
    await prisma.productAllergen.deleteMany({
        where: { productId: { in: productIds } },
    });
    await prisma.productAllergen.createMany({
        data: PRODUCTS.flatMap((p, i) =>
            [
                ...p.contains.map((a) => ({ a, kind: "CONTAINS" })),
                ...p.mayContain.map((a) => ({ a, kind: "MAY_CONTAIN" })),
            ].map(({ a, kind }) => ({
                id: sid("productallergen", i, a.toLowerCase()),
                productId: productIds[i],
                allergenId: allergenId[a],
                organizationId: orgId,
                kind,
            })),
        ),
    });
    await writeCollections(prisma, {
        orgId,
        productIds,
        categoryId,
        createdAt: istAt(now, -30, 11 * 60),
    });
    // The Product Detail and Editor films' photos (#522, #525).
    await writeRyePhotos(prisma, {
        orgId,
        productIds,
        variantIds,
        createdAt: istAt(now, -30, 11 * 60),
    });
    const shelfIds = await ensureShelves(prisma, {
        orgId,
        stores,
        productIds,
        variantIds,
    });

    // --- the Sourdough plans (Restrict from their subscribers: upserted)
    const planIds = PLANS.map((_, i) => sid("plan", i));
    for (let i = 0; i < PLANS.length; i++) {
        const pl = PLANS[i];
        const data = {
            name: pl.name,
            description: pl.description,
            price: rupees(pl.pricePaise),
            currency: CURRENCY,
            interval: pl.interval,
            status: "ACTIVE",
            classesPerMonth: null,
            // A loaf a week is bread: the breads' own rate (exempt, 0%), so
            // a GST-registered bakery's plans are never "rate not set".
            gstRate: bpsToRate(RATES.breads.bps),
        };
        await prisma.subscriptionPlan.upsert({
            where: { id: planIds[i] },
            update: data,
            create: {
                id: planIds[i],
                organizationId: orgId,
                createdAt,
                updatedAt: createdAt,
                ...data,
            },
        });
    }

    // --- the volume, and what it holds and sold from the shelves
    const world = planWorld({
        now,
        orgId,
        stores,
        demoUserId,
        counterUserId: ctx.counterUserId,
        productIds,
        variantIds,
        shelfIds,
        planIds,
        allergenId,
    });
    await writeLevels(prisma, world.stock.levels);
    await writeWorld(prisma, orgId, world);
    await prisma.stockEntry.createMany({ data: world.stock.entries });
    // Reviews from people who bought the product, and the codes that reach
    // the loaf (#522): after the orders they hang off.
    await writeRyeReviews(prisma, {
        orgId,
        now,
        productIds,
        variantIds,
        demoUserId,
        shopperKey: ryeShopperKey,
    });
    await writeRyeDiscounts(prisma, { orgId, now, productIds });
    // Sold out by hand this morning, on a loaf that counts no stock.
    await markSoldOut(prisma, {
        orgId,
        stores,
        productIds,
        at: todayClock(now)(10 * 60 + 15),
        by: ctx.counterUserId,
    });
    const siteId = await writeRyeSite(prisma, {
        orgId,
        userId: demoUserId,
        now,
    });
    // Its journal: cakes, the subscription, and how the bakery bakes.
    await seedJournal(prisma, {
        siteId,
        orgId,
        authorId: demoUserId,
        now,
        posts: RYE_POSTS,
        id: (...parts) => sid(...parts),
    });

    return { id: orgId, name: NAME, prefix: RYE.prefix };
}

/** A storefront, its owner, settings and features. */
async function writeStorefront(
    prisma: Db,
    a: {
        id: string;
        /** "" for the first storefront, whose rows predate the second. */
        key: string;
        orgId: string;
        name: string;
        description: string;
        address: string | null;
        /** Customers can collect here. */
        collect: boolean;
        createdAt: Date;
        demoUserId: string;
    },
) {
    const rowId = (what: string) => (a.key ? sid(what, a.key) : sid(what));
    // Keyed by its fixed id: a location has no slug (DEC-069, L14).
    await prisma.store.upsert({
        where: { id: a.id },
        update: { name: a.name, organizationId: a.orgId, deletedAt: null },
        create: {
            id: a.id,
            organizationId: a.orgId,
            name: a.name,
            description: a.description,
            createdAt: a.createdAt,
        },
    });
    await prisma.storeOwner.upsert({
        where: { storeId_userId: { storeId: a.id, userId: a.demoUserId } },
        update: { role: "OWNER" },
        create: {
            id: rowId("storeowner"),
            storeId: a.id,
            userId: a.demoUserId,
            role: "OWNER",
        },
    });
    const settings = {
        currency: CURRENCY,
        timezone: TIMEZONE,
        kind: "SHOP",
        address: a.address,
        collectionEnabled: a.collect,
        taxEnabled: false,
    };
    await prisma.storeSettings.upsert({
        where: { storeId: a.id },
        update: settings,
        create: { id: rowId("storesettings"), storeId: a.id, ...settings },
    });
    await prisma.storeFeatures.upsert({
        where: { storeId: a.id },
        update: { ecommerceEnabled: true },
        create: {
            id: rowId("storefeatures"),
            storeId: a.id,
            ecommerceEnabled: true,
        },
    });
}

/** A product row's fields, from its catalogue entry. */
function productData(
    p: BakeryProduct,
    a: {
        categoryId: Record<CategoryKey, string>;
        optionId: string | null;
        trackedAt: Date;
    },
) {
    const rate = rateOf(p);
    return {
        name: p.name,
        description: p.description
            ? `<p>${p.description.replace(/&/g, "&amp;")}</p>`
            : null,
        // The details the Product Detail and Editor designs show (#522, #525).
        keyPoints: [...(p.keyPoints ?? [])],
        materials: p.ingredients ?? null,
        howToUse: p.ready ?? null,
        price: rupees(p.price * 100),
        currency: CURRENCY,
        status: p.status ?? "PUBLISHED",
        archivedAt: null,
        categoryId: p.category ? a.categoryId[p.category] : null,
        madeHere: !p.maker,
        maker: p.maker ?? null,
        returnsMode: p.returns === null ? "STOREFRONT" : "OWN",
        returnsText:
            p.returns === null
                ? null
                : (p.returns ?? "Non-returnable — fresh food."),
        gstRate: bpsToRate(rate.bps),
        hsnCode: rate.code,
        optionId: a.optionId,
        // Track stock (#515): on since the log opened, or off.
        stockTracked: p.tracked,
        stockTrackedAt: p.tracked ? a.trackedAt : null,
    };
}

/**
 * This business's volume, children first. Its catalogue and plans stay.
 * Rye is a film set (#526): its whole stock log and every resolved stock
 * check go too, hand-made ones included, so a take that counted, moved or
 * resolved something is undone by the next run.
 */
async function clearVolume(prisma: Db) {
    await prisma.stockCheckResolution.deleteMany({
        where: { organizationId: RYE.orgId },
    });
    await prisma.stockEntry.deleteMany({
        where: { organizationId: RYE.orgId },
    });
    // Every review and invitation, hand-made ones included.
    await prisma.productReview.deleteMany({
        where: { organizationId: RYE.orgId },
    });
    await prisma.reviewInvitation.deleteMany({
        where: { organizationId: RYE.orgId },
    });
    const where = { id: { startsWith: RYE.prefix } };
    // Corrections point at the invoice they correct: remove them first.
    await prisma.invoiceLine.deleteMany({ where });
    await prisma.invoice.deleteMany({
        where: { ...where, relatedInvoiceId: { not: null } },
    });
    await prisma.invoice.deleteMany({ where });
    await prisma.paymentRefundLine.deleteMany({ where });
    await prisma.paymentRefund.deleteMany({ where });
    await prisma.paymentAttempt.deleteMany({ where });
    await prisma.paymentIntent.deleteMany({ where });
    await prisma.orderEvent.deleteMany({ where });
    await prisma.orderItem.deleteMany({ where });
    await prisma.order.deleteMany({ where });
    await prisma.subscriptionSkip.deleteMany({ where });
    await prisma.customerSubscription.deleteMany({ where });
    await prisma.customerIdentityLink.deleteMany({ where });
    await prisma.contactAttention.deleteMany({
        where: {
            OR: [
                { contactId: { startsWith: RYE.prefix } },
                { allergenId: { startsWith: RYE.prefix } },
            ],
        },
    });
    await prisma.contactNote.deleteMany({ where });
    // The emails that sent and reminded about its invoices (#1129): kept
    // by a deleted invoice, so cleared on their own seeded ids.
    await prisma.message.deleteMany({ where });
    await prisma.customer.deleteMany({ where });
    await prisma.contact.deleteMany({ where });
}

// --- Planning ---------------------------------------------------------------------

type Stage =
    | "NEW"
    | "PREPARING"
    | "READY"
    | "COLLECTED"
    | "OUT_FOR_DELIVERY"
    | "HANDED_TO_COURIER"
    | "DELIVERED";

const STATUS_OF: Record<Stage, string> = {
    NEW: "PENDING",
    PREPARING: "PROCESSING",
    READY: "PROCESSING",
    COLLECTED: "DELIVERED",
    OUT_FOR_DELIVERY: "SHIPPED",
    HANDED_TO_COURIER: "SHIPPED",
    DELIVERED: "DELIVERED",
};

/**
 * How an order leaves, in the types' own names (B2c, DEC-045): collected at
 * the counter, taken out by the bakery's own rider in Karnataka, or sent by
 * courier out of the state and from the website's shop.
 */
type Fulfilment = "PICKUP" | "LOCAL_DELIVERY" | "SHIPPING";

interface OrderLine {
    product: number;
    qty: number;
    /** Its variant; absent on a product with variants: the first. */
    variant?: number;
}

interface OrderPlan {
    /**
     * Its rows' key when not its place in the list (the custom-cake orders):
     * the films' orders keep the ids they had before cakes were sold.
     */
    key?: string;
    shopper: number;
    placedAt: Date;
    /** The storefront it was placed at; default Hill Road. */
    store?: StoreKey;
    fulfilment: Fulfilment;
    /** Final quantities (after any edit). */
    lines: OrderLine[];
    /** Fulfilled without taking it off the shelf ("Sale not taken", #514). */
    notTaken?: boolean;
    /** ONLINE: paid at checkout; RECORDED: paid at the counter; FAILED: not paid. */
    pay: "ONLINE" | "RECORDED" | "FAILED";
    moves: { to: Stage; at: Date; by: string }[];
    notes?: string;
    trackingUrl?: string;
    /** Who took it and their number, typed at the handover (B2b). */
    courier?: { name: string; number: string };
    /** Units added to a line while it was New, the difference paid online. */
    edit?: { line: number; from: number; at: Date; paidAt: Date; by: string };
    /** Units of one line refunded after it was delivered. */
    refund?: {
        line: number;
        qty: number;
        at: Date;
        by: string;
        reason: string;
    };
}

export interface PlanInput {
    now: Date;
    orgId: string;
    stores: Record<StoreKey, string>;
    demoUserId: string;
    counterUserId: string;
    productIds: readonly string[];
    variantIds: readonly string[][];
    shelfIds: Map<string, string>;
    planIds: readonly string[];
    allergenId: Record<string, string>;
}

/** A line's variant index: its own, the first of a product with variants, or none. */
const variantOf = (l: OrderLine): number | null =>
    PRODUCTS[l.product].variants ? (l.variant ?? 0) : null;

/** Local day offset of an instant from `now`'s day, in Kolkata. */
const dayOf = (now: Date, at: Date) =>
    Math.round(
        (istAt(new Date(at.getTime()), 0, 0).getTime() -
            istAt(now, 0, 0).getTime()) /
            DAY,
    );

const hex = (rng: Rng, n: number) =>
    Array.from({ length: n }, () =>
        "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789".charAt(
            rng.int(0, 57),
        ),
    ).join("");
const digits = (rng: Rng, n: number) =>
    Array.from({ length: n }, () => rng.int(0, 9)).join("");

/**
 * Today's orders, on a morning clock: planned as minutes of a day that
 * starts at the counter's 06:00 and whose latest step is at 11:40, then laid
 * so that latest step lands twenty minutes before `now` — or, before 11:40,
 * squeezed into the part of today already gone. Either way every order is
 * placed today and every step has already happened.
 */
function todayClock(now: Date): (minute: number) => Date {
    const midnight = istAt(now, 0, 0).getTime();
    const end = 11 * 60 + 40;
    const elapsed = now.getTime() - midnight - 20 * 60_000;
    return (minute: number) =>
        elapsed >= end * 60_000
            ? new Date(now.getTime() - 20 * 60_000 - (end - minute) * 60_000)
            : new Date(midnight + (Math.max(0, elapsed) * minute) / end);
}

function planOrders(input: PlanInput): OrderPlan[] {
    const { now, demoUserId: owner, counterUserId: nisha } = input;
    const rng = rngFor("orders");
    const t = todayClock(now);
    const staff = () => (rng.chance(0.7) ? nisha : owner);

    const collectPath = (placed: Date, by: () => string, r: Rng = rng) => {
        const a = addMinutes(placed, r.int(10, 50));
        const b = addMinutes(a, r.int(30, 80));
        const c = addMinutes(b, r.int(20, 240));
        return [
            { to: "PREPARING" as const, at: a, by: by() },
            { to: "READY" as const, at: b, by: by() },
            { to: "COLLECTED" as const, at: c, by: by() },
        ];
    };
    // A local delivery goes out with the bakery's rider; a shipment is
    // handed to a courier. The same draws either way, so the plan is too.
    const deliverPath = (
        placed: Date,
        by: () => string,
        r: Rng = rng,
        fulfilment: Fulfilment = "SHIPPING",
    ) => {
        const a = addMinutes(placed, r.int(10, 50));
        const b = addMinutes(a, r.int(30, 80));
        const c = addMinutes(b, r.int(15, 60));
        const d = addMinutes(c, r.int(90, 300));
        const handover: Stage =
            fulfilment === "LOCAL_DELIVERY"
                ? "OUT_FOR_DELIVERY"
                : "HANDED_TO_COURIER";
        return [
            { to: "PREPARING" as const, at: a, by: by() },
            { to: "READY" as const, at: b, by: by() },
            { to: handover, at: c, by: by() },
            { to: "DELIVERED" as const, at: d, by: by() },
        ];
    };

    const orders: OrderPlan[] = [];

    // History: five weeks of counter and delivery orders, all done.
    const regulars = SHOPPERS.map((s, i) => ({ i, w: s.weight })).filter(
        (x) => x.w > 0,
    );
    const history = PRODUCTS.slice(0, HISTORY_PRODUCTS);
    const breadAndPastry = history
        .map((p, i) => ({ i, p }))
        .filter((x) => x.p.category !== "coffee");
    for (let d = -35; d <= -1; d++) {
        const weekday = istWeekday(now, d);
        const count =
            weekday === SATURDAY
                ? rng.int(3, 4)
                : weekday === 0
                  ? rng.int(0, 1)
                  : rng.int(1, 2);
        for (let k = 0; k < count; k++) {
            const shopper = rng.weighted(regulars, (x) => x.w).i;
            const far = SHOPPERS[shopper].address.state !== "Karnataka";
            // Out of the state by courier; in it, sometimes by the rider.
            const delivers = far || rng.chance(0.3);
            const fulfilment: Fulfilment = far
                ? "SHIPPING"
                : delivers
                  ? "LOCAL_DELIVERY"
                  : "PICKUP";
            const pool =
                fulfilment === "PICKUP"
                    ? history.map((_, i) => i)
                    : breadAndPastry.map((x) => x.i);
            const n = rng.weighted([1, 2, 3], (x) =>
                x === 1 ? 5 : x === 2 ? 3 : 1,
            );
            const picked: number[] = [];
            while (picked.length < n) {
                const p = rng.pick(pool);
                if (!picked.includes(p)) picked.push(p);
            }
            // Placed by two, so even a delivery's last step is the same day.
            const placedAt = istAt(now, d, rng.int(7 * 60, 14 * 60));
            orders.push({
                shopper,
                placedAt,
                fulfilment,
                lines: picked.map((p) => ({
                    product: p,
                    qty:
                        PRODUCTS[p].slug === "cinnamon-bun"
                            ? rng.int(2, 6)
                            : rng.int(1, 2),
                })),
                pay:
                    fulfilment !== "PICKUP" || rng.chance(0.5)
                        ? "ONLINE"
                        : "RECORDED",
                moves:
                    fulfilment !== "PICKUP"
                        ? deliverPath(placedAt, staff, rng, fulfilment)
                        : collectPath(placedAt, staff),
            });
        }
    }

    // Deliveries out of the state: IGST on the order's invoice.
    const elenaAt = istAt(now, -6, 10 * 60 + 12);
    orders.push({
        shopper: SHOPPER.elena,
        placedAt: elenaAt,
        fulfilment: "SHIPPING",
        lines: [
            { product: P["sourdough-loaf"], qty: 1 },
            { product: P["almond-croissant"], qty: 2 },
        ],
        pay: "ONLINE",
        moves: deliverPath(elenaAt, staff),
        notes: "Gift for my sister — please leave with the security desk.",
    });
    const yukiAt = istAt(now, -9, 10 * 60 + 55);
    orders.push({
        shopper: SHOPPER.yuki,
        placedAt: yukiAt,
        fulfilment: "SHIPPING",
        lines: [
            { product: P["rye-caraway-loaf"], qty: 1 },
            { product: P["cinnamon-bun"], qty: 4 },
        ],
        pay: "ONLINE",
        moves: deliverPath(yukiAt, staff),
    });
    // Partly refunded: one almond croissant arrived squashed.
    const sanaAt = istAt(now, -3, 8 * 60 + 40);
    const sanaMoves = deliverPath(sanaAt, staff);
    orders.push({
        shopper: SHOPPER.sana,
        placedAt: sanaAt,
        fulfilment: "SHIPPING",
        lines: [
            { product: P["sourdough-loaf"], qty: 1 },
            { product: P["almond-croissant"], qty: 2 },
        ],
        pay: "ONLINE",
        moves: sanaMoves,
        refund: {
            line: 1,
            qty: 1,
            at: addMinutes(sanaMoves[sanaMoves.length - 1].at, 95),
            by: owner,
            reason: "One almond croissant arrived squashed",
        },
    });

    // The designs' stock story (#526). Buns for Kolkata, three six-packs,
    // still being prepared: Hill Road has one, so it is 2 short.
    const adityaAt = istAt(now, -3, 8 * 60 + 40);
    orders.push({
        shopper: SHOPPER.aditya,
        placedAt: adityaAt,
        fulfilment: "SHIPPING",
        lines: [{ product: P["cinnamon-bun"], variant: 1, qty: 3 }],
        pay: "ONLINE",
        moves: [{ to: "PREPARING", at: addMinutes(adityaAt, 35), by: nisha }],
        notes: "Blue Dart next day, please — they're for my mother.",
    });
    // Yesterday's loaf, collected at the counter without leaving stock.
    const devAt = istAt(now, -1, 7 * 60 + 5);
    orders.push({
        shopper: SHOPPER.dev,
        placedAt: devAt,
        fulfilment: "PICKUP",
        lines: [{ product: P["sourdough-loaf"], qty: 1 }],
        pay: "RECORDED",
        moves: collectPath(devAt, staff),
        notTaken: true,
    });
    // Beans to Pune, sent from Hill Road's shelf.
    const sanjayAt = istAt(now, -1, 13 * 60 + 10);
    orders.push({
        shopper: SHOPPER.sanjay,
        placedAt: sanjayAt,
        fulfilment: "SHIPPING",
        lines: [{ product: P["house-blend-beans-250g"], qty: 2 }],
        pay: "ONLINE",
        moves: deliverPath(sanjayAt, staff),
    });
    // The website's shop: delivered orders from its own shelves.
    const online = (
        shopper: number,
        daysAgo: number,
        minute: number,
        lines: OrderLine[],
    ) => {
        const at = istAt(now, -daysAgo, minute);
        orders.push({
            shopper,
            placedAt: at,
            store: "O",
            fulfilment: "SHIPPING",
            lines,
            pay: "ONLINE",
            moves: deliverPath(at, staff),
        });
    };
    online(SHOPPER.vikram, 4, 10 * 60 + 5, [
        { product: P["sourdough-loaf"], variant: 1, qty: 2 },
    ]);
    online(SHOPPER.anjali, 2, 11 * 60 + 30, [
        { product: P["house-blend-beans-250g"], qty: 1 },
    ]);
    online(SHOPPER.ishaan, 1, 9 * 60 + 15, [
        { product: P["bakers-gift-box"], qty: 1 },
    ]);

    // Today, one board: every kitchen stage.
    const today = (
        placedMinute: number,
        plan: Omit<OrderPlan, "placedAt" | "moves">,
        moves: [Stage, number, string][],
    ): OrderPlan => ({
        ...plan,
        placedAt: t(placedMinute),
        moves: moves.map(([to, minute, by]) => ({ to, at: t(minute), by })),
    });
    const hhmm = (h: number, m: number) => h * 60 + m;
    orders.push(
        // Collected already.
        today(
            hhmm(6, 50),
            {
                shopper: SHOPPER.nikhil,
                fulfilment: "PICKUP",
                lines: [
                    { product: P["flat-white"], qty: 2 },
                    { product: P["butter-croissant"], qty: 2 },
                ],
                pay: "RECORDED",
            },
            [
                ["PREPARING", hhmm(6, 52), nisha],
                ["READY", hhmm(7, 5), nisha],
                ["COLLECTED", hhmm(7, 9), nisha],
            ],
        ),
        today(
            hhmm(6, 58),
            {
                shopper: SHOPPER.tara,
                fulfilment: "PICKUP",
                lines: [{ product: P["seeded-multigrain-loaf"], qty: 1 }],
                pay: "ONLINE",
            },
            [
                ["PREPARING", hhmm(7, 20), nisha],
                ["READY", hhmm(8, 5), nisha],
                ["COLLECTED", hhmm(9, 40), owner],
            ],
        ),
        // On its way, with a tracking link.
        today(
            hhmm(6, 10),
            {
                shopper: SHOPPER.ishaan,
                fulfilment: "SHIPPING",
                lines: [
                    { product: P["sourdough-loaf"], qty: 1 },
                    { product: P["cinnamon-bun"], qty: 4 },
                ],
                pay: "ONLINE",
                trackingUrl: "https://track.example.in/delivery/RC4402518736",
                courier: { name: "Delhivery", number: "RC4402518736" },
            },
            [
                ["PREPARING", hhmm(7, 0), nisha],
                ["READY", hhmm(9, 10), nisha],
                ["HANDED_TO_COURIER", hhmm(11, 40), owner],
            ],
        ),
        // Ready on the shelf.
        today(
            hhmm(7, 35),
            {
                shopper: SHOPPER.dev,
                fulfilment: "PICKUP",
                lines: [
                    { product: P["seeded-multigrain-loaf"], qty: 1 },
                    { product: P.cappuccino, qty: 1 },
                ],
                pay: "RECORDED",
            },
            [
                ["PREPARING", hhmm(7, 40), nisha],
                ["READY", hhmm(8, 0), nisha],
            ],
        ),
        today(
            hhmm(8, 20),
            {
                shopper: SHOPPER.sana,
                fulfilment: "PICKUP",
                lines: [
                    { product: P.baguette, qty: 2 },
                    { product: P["cold-brew"], qty: 1 },
                ],
                pay: "ONLINE",
                notes: "Picking up on the way to work, around 11.",
            },
            [
                ["PREPARING", hhmm(9, 5), nisha],
                ["READY", hhmm(10, 50), nisha],
            ],
        ),
        // Preparing: a delivery, and one edited while it was new.
        today(
            hhmm(6, 10) + 5,
            {
                shopper: SHOPPER.arjun,
                fulfilment: "LOCAL_DELIVERY",
                lines: [{ product: P["cinnamon-bun"], qty: 3 }],
                pay: "ONLINE",
            },
            [["PREPARING", hhmm(10, 20), nisha]],
        ),
        {
            ...today(
                hhmm(8, 45),
                {
                    shopper: SHOPPER.meera,
                    fulfilment: "PICKUP",
                    lines: [
                        { product: P["sourdough-loaf"], qty: 1 },
                        { product: P["butter-croissant"], qty: 3 },
                    ],
                    pay: "ONLINE",
                },
                [["PREPARING", hhmm(10, 35), nisha]],
            ),
            edit: {
                line: 1,
                from: 1,
                at: t(hhmm(9, 30)),
                paidAt: t(hhmm(9, 34)),
                by: owner,
            },
        },
        // New: the allergy case, a delivery, and one whose payment failed.
        today(
            hhmm(9, 14),
            {
                shopper: SHOPPER.priya,
                fulfilment: "PICKUP",
                lines: [
                    { product: P["sourdough-loaf"], qty: 2 },
                    { product: P["almond-croissant"], qty: 1 },
                ],
                pay: "ONLINE",
                notes: "Collecting after work, around six.",
            },
            [],
        ),
        today(
            hhmm(10, 48),
            {
                shopper: SHOPPER.kavya,
                fulfilment: "LOCAL_DELIVERY",
                lines: [{ product: P["sourdough-loaf"], qty: 1 }],
                pay: "ONLINE",
            },
            [],
        ),
        today(
            hhmm(11, 5),
            {
                shopper: SHOPPER.anjali,
                fulfilment: "PICKUP",
                lines: [
                    { product: P["pain-au-chocolat"], qty: 2 },
                    { product: P["flat-white"], qty: 2 },
                ],
                pay: "FAILED",
            },
            [],
        ),
        // Online, today: a small loaf just in, and beans being packed.
        today(
            hhmm(9, 50),
            {
                shopper: SHOPPER.tara,
                store: "O",
                fulfilment: "SHIPPING",
                lines: [{ product: P["sourdough-loaf"], variant: 1, qty: 1 }],
                pay: "ONLINE",
            },
            [],
        ),
        today(
            hhmm(8, 5),
            {
                shopper: SHOPPER.nikhil,
                store: "O",
                fulfilment: "SHIPPING",
                lines: [
                    {
                        product: P["house-blend-beans-250g"],
                        variant: 1,
                        qty: 1,
                    },
                ],
                pay: "ONLINE",
            },
            [["PREPARING", hhmm(9, 0), nisha]],
        ),
    );
    // Reviews come only from people whose order was done over a day ago
    // (#522), and how many such lines the history holds shifts with the
    // weekday it starts on and the hour the seed runs. So every reviewed
    // product gets at least as many as it has reviews, on any day: short of
    // that, a reviewer who hasn't bought it yet buys one, a week or more
    // back — before the stock log starts — on a random stream of its own,
    // so the rest of the plan is the same either way.
    const topUpRng = rngFor("orders", "reviews");
    const topUpStaff = () => (topUpRng.chance(0.7) ? nisha : owner);
    const reviewable = orders.filter((o) => canReview(o, now));
    let extra = 0;
    for (const [slug, specs] of Object.entries(REVIEWS)) {
        const product = P[slug];
        const buyers = reviewable.flatMap((o) =>
            o.lines.filter((l) => l.product === product).map(() => o.shopper),
        );
        const short = specs.length - buyers.length;
        if (short <= 0) continue;
        const reviewers = Array.from(new Set(specs.map((r) => SHOPPER[r.who])));
        const queue = [
            ...reviewers.filter((s) => !buyers.includes(s)),
            ...reviewers.filter((s) => buyers.includes(s)),
        ];
        for (let k = 0; k < short; k++) {
            const shopper = queue[k % queue.length];
            const far = SHOPPERS[shopper].address.state !== "Karnataka";
            const placedAt = istAt(
                now,
                -(7 + ((2 * extra++) % 28)),
                topUpRng.int(8 * 60, 12 * 60),
            );
            orders.push({
                shopper,
                placedAt,
                fulfilment: far ? "SHIPPING" : "PICKUP",
                lines: [
                    {
                        product,
                        qty: slug === "cinnamon-bun" ? topUpRng.int(2, 6) : 1,
                    },
                ],
                pay: far ? "ONLINE" : "RECORDED",
                moves: far
                    ? deliverPath(placedAt, topUpStaff, topUpRng)
                    : collectPath(placedAt, topUpStaff, topUpRng),
            });
        }
    }

    orders.push(...planCakeOrders(input, t));

    return orders.sort(
        (a, b) =>
            a.placedAt.getTime() - b.placedAt.getTime() ||
            a.shopper - b.shopper,
    );
}

/** "Sat 18 Oct", a day `days` from today, on the Kolkata calendar. */
function dayLabel(now: Date, days: number): string {
    return new Intl.DateTimeFormat("en-GB", {
        weekday: "short",
        day: "numeric",
        month: "short",
        timeZone: TIMEZONE,
    })
        .format(istAt(now, days, 12 * 60))
        .replace(",", "");
}

/**
 * The custom cakes on order (the owner's birthday story): placed this
 * morning, paid online, for delivery in Bengaluru two to five days out —
 * the day, the theme and the words on the cake in the order's note, since
 * an order has no due date of its own. Delivered by the bakery's rider, so
 * none reads as late before it is due a day's wait (`LOCAL_DELIVERY`).
 * Keyed `cake-<n>`, so the films' orders keep their ids.
 */
function planCakeOrders(
    input: PlanInput,
    t: (minute: number) => Date,
): OrderPlan[] {
    const { now, counterUserId: nisha } = input;
    const line = (slug: string, value: string, qty = 1): OrderLine => {
        const product = P[slug];
        const variant = (PRODUCTS[product].variants ?? []).findIndex(
            (v) => v.value === value,
        );
        return variant >= 0 ? { product, variant, qty } : { product, qty };
    };
    const plan = (
        key: string,
        shopper: number,
        minute: number,
        lines: OrderLine[],
        notes: string,
        preparingAt?: number,
    ): OrderPlan => ({
        key,
        shopper,
        placedAt: t(minute),
        fulfilment: "LOCAL_DELIVERY",
        lines,
        pay: "ONLINE",
        notes,
        moves:
            preparingAt === undefined
                ? []
                : [{ to: "PREPARING", at: t(preparingAt), by: nisha }],
    });
    return [
        plan(
            "cake_0",
            SHOPPER.kavya,
            6 * 60 + 40,
            [
                line("theme-cake", "1.5 kg, eggless"),
                line("number-candle", "7"),
                line("cake-topper", "Gold"),
            ],
            `For ${dayLabel(now, 3)}, 4–6pm. Theme: a jungle safari — a lion, a giraffe and palm trees in fondant. Chocolate truffle inside. Message: "Happy 7th, Aarav!" (reference photo sent on WhatsApp)`,
        ),
        plan(
            "cake_1",
            SHOPPER.meera,
            7 * 60 + 25,
            [line("red-velvet-cake", "1 kg"), line("birthday-candles", "")],
            `Anniversary cake for ${dayLabel(now, 2)} evening, after 7pm. Message: "25 years, Amma & Appa". White and gold piping, no fondant please.`,
            10 * 60 + 30,
        ),
        plan(
            "cake_2",
            SHOPPER.arjun,
            8 * 60 + 5,
            [
                line("rasmalai-cake", "2 kg, eggless"),
                line("message-plaque", ""),
            ],
            `Diwali office party, ${dayLabel(now, 4)} — deliver to Prestige Tech Park, Tower B reception, by 3pm. Plaque: "Shubh Deepavali". Pure veg, eggless.`,
        ),
        plan(
            "cake_3",
            SHOPPER.tara,
            9 * 60 + 30,
            [
                line("chocolate-truffle-cake", "1 kg"),
                line("number-candle", "3"),
                line("number-candle", "0"),
            ],
            `Surprise for my husband's 30th on ${dayLabel(now, 2)}. Deliver 11pm–midnight if you can, else 9pm. Message: "Thirty, flirty & thriving, Rahul". Please don't call him — call me.`,
        ),
        plan(
            "cake_4",
            SHOPPER.vikram,
            10 * 60 + 15,
            [line("lemon-blueberry-cake", "500 g")],
            `For ${dayLabel(now, 5)}, lunchtime. Small get-together for my mother's 60th. Message: "Happy 60th, Ma". Less sweet if possible.`,
        ),
    ];
}

/** An order's last touch: its latest step, edit payment or refund. */
function lastTouchOf(o: OrderPlan): Date {
    return [
        o.placedAt,
        ...o.moves.map((m) => m.at),
        ...(o.edit ? [o.edit.paidAt] : []),
        ...(o.refund ? [o.refund.at] : []),
    ].reduce((a, b) => (b > a ? b : a));
}

/**
 * Whether an order's lines can be reviewed at `now`: paid, shipped or
 * delivered, last touched over a day ago — `writeRyeReviews`' query, on the
 * plan.
 */
function canReview(o: OrderPlan, now: Date): boolean {
    const last = o.moves[o.moves.length - 1] as
        OrderPlan["moves"][number] | undefined;
    const status = last ? STATUS_OF[last.to] : undefined;
    return (
        o.pay !== "FAILED" &&
        (status === "SHIPPED" || status === "DELIVERED") &&
        lastTouchOf(o).getTime() < now.getTime() - DAY
    );
}

/** A document before it is numbered. */
export interface DocSpec {
    id: string;
    kind: "INVOICE" | "CREDIT_NOTE" | "SUPPLEMENTARY";
    status: "DRAFT" | "ISSUED" | "PAID" | "CREDITED";
    source: "ORDER" | "SUBSCRIPTION" | "MANUAL";
    createdAt: Date;
    issuedAt: Date | null;
    dueAt: Date | null;
    paidAt: Date | null;
    paymentMethod: string | null;
    paymentReference: string | null;
    paymentNote: string | null;
    orderId?: string;
    contactId?: string;
    subscriptionId?: string;
    period?: Period;
    relatedInvoiceId?: string;
    paymentRefundId?: string;
    /** "Cancel and write a correct one": the invoice this one replaces. */
    reissuedFromId?: string;
    /**
     * After it went out (DEC-173): its payments, shares and emails. With
     * payments, its status and paid columns come from them.
     */
    trail?: InvoiceTrail;
    /** The look it went out in; absent is Classic in ink. */
    paper?: PaperSpec;
    billTo: {
        name: string;
        email: string;
        gstin: string | null;
        /** A GST state code. */
        state: string | null;
        address: string | null;
    };
    placeOfSupply: string;
    lines: DocLineInput[];
    createdByUserId: string | null;
}

export interface World {
    customers: Prisma.CustomerCreateManyInput[];
    contacts: Prisma.ContactCreateManyInput[];
    orders: Prisma.OrderCreateManyInput[];
    items: Prisma.OrderItemCreateManyInput[];
    events: Prisma.OrderEventCreateManyInput[];
    intents: Prisma.PaymentIntentCreateManyInput[];
    attempts: Prisma.PaymentAttemptCreateManyInput[];
    refunds: Prisma.PaymentRefundCreateManyInput[];
    refundLines: Prisma.PaymentRefundLineCreateManyInput[];
    subscriptions: Prisma.CustomerSubscriptionCreateManyInput[];
    skips: Prisma.SubscriptionSkipCreateManyInput[];
    links: Prisma.CustomerIdentityLinkCreateManyInput[];
    notes: Prisma.ContactNoteCreateManyInput[];
    /**
     * Needs attention (C1): Priya's sesame allergy as an entry, which Order
     * Detail's allergy check and the Orders list's tag read (B15). Notes
     * carry text only (Z2a).
     */
    attention: Prisma.ContactAttentionCreateManyInput[];
    docs: DocSpec[];
    /** What the lines hold and sold, the shelves' numbers and the stock log. */
    stock: StockPlan;
}

const METHODS = [
    { method: "UPI", weight: 60 },
    { method: "CASH", weight: 25 },
    { method: "CARD", weight: 15 },
] as const;

function counterPayment(rng: Rng): {
    method: string;
    reference: string | null;
} {
    const { method } = rng.weighted(METHODS, (m) => m.weight);
    return {
        method,
        reference:
            method === "UPI"
                ? `UPI ref ${rng.int(3, 6)}${digits(rng, 11)}`
                : method === "CARD"
                  ? `Card ending ${digits(rng, 4)}`
                  : null,
    };
}

export function planWorld(input: PlanInput): World {
    const { now, orgId, demoUserId: owner } = input;
    const storeId = input.stores.H;
    const w: Omit<World, "stock"> = {
        customers: [],
        contacts: [],
        orders: [],
        items: [],
        events: [],
        intents: [],
        attempts: [],
        refunds: [],
        refundLines: [],
        subscriptions: [],
        skips: [],
        links: [],
        notes: [],
        attention: [],
        docs: [],
    };
    // A customer belongs to a storefront: Online's are their own rows.
    const customerId = (i: number, store: StoreKey = "H") =>
        store === "H"
            ? sid("customer", SHOPPERS[i].key)
            : sid("customer", SHOPPERS[i].key, "online");
    const stockLines: LineForStock[] = [];
    const contactId = (key: string) => sid("contact", key);

    // --- orders, their steps, their money and their paper
    const planned = planOrders(input);
    const payRng = rngFor("payments");
    const firstOrder = new Map<number, Date>();
    const firstOnline = new Map<number, Date>();
    // Ids by place among the films' orders, as before the cakes; numbers by
    // place among them all, in the order they were placed.
    let plain = 0;
    planned.forEach((o, rank) => {
        const n: number | string = o.key ?? plain++;
        const orderId = sid("order", n);
        const number = String(1001 + rank);
        const shopper = SHOPPERS[o.shopper];
        const store = o.store ?? "H";
        const firsts = store === "H" ? firstOrder : firstOnline;
        if (!firsts.has(o.shopper)) firsts.set(o.shopper, o.placedAt);
        const delivery = o.fulfilment !== "PICKUP";
        const shippingPaise = delivery ? DELIVERY_PAISE : 0;
        const inter = delivery && shopper.address.state !== "Karnataka";
        const pos = delivery ? STATE_CODES[shopper.address.state] : GST.state;

        const itemIds = o.lines.map((_, k) => sid("orderitem", n, k));
        const priceOf = (l: OrderLine) => unitPaise(l.product, variantOf(l));
        const lineInputs = (qty: (k: number) => number): DocLineInput[] => [
            ...o.lines.map((l, k) => ({
                description: lineName(l.product, variantOf(l)),
                quantity: qty(k),
                unitPaise: priceOf(l),
                rateBps: rateOf(PRODUCTS[l.product]).bps,
                code: rateOf(PRODUCTS[l.product]).code,
                orderItemId: itemIds[k],
            })),
            ...(shippingPaise > 0
                ? [
                      {
                          description: "Delivery",
                          quantity: 1,
                          unitPaise: shippingPaise,
                          rateBps: GST.deliveryRateBps,
                          code: GST.deliverySac,
                      },
                  ]
                : []),
        ];
        const finalLines = lineInputs((k) => o.lines[k].qty);
        const placedLines = lineInputs((k) =>
            o.edit?.line === k ? o.edit.from : o.lines[k].qty,
        );
        const subtotalPaise = o.lines.reduce(
            (s, l) => s + l.qty * priceOf(l),
            0,
        );
        const totalPaise = subtotalPaise + shippingPaise;
        const placedTotal = placedLines.reduce(
            (s, l) => s + l.quantity * l.unitPaise,
            0,
        );

        const last = o.moves[o.moves.length - 1] as
            OrderPlan["moves"][number] | undefined;
        const stage: Stage = last?.to ?? "NEW";
        const lastTouch = lastTouchOf(o);

        w.orders.push({
            id: orderId,
            storeId: input.stores[store],
            organizationId: orgId,
            orderId: number,
            customerId: customerId(o.shopper, store),
            subtotal: rupees(subtotalPaise),
            tax: rupees(gstInside(finalLines, inter)),
            shipping: rupees(shippingPaise),
            discount: "0.00",
            total: rupees(totalPaise),
            currency: CURRENCY,
            status: STATUS_OF[stage],
            paymentStatus: o.pay === "FAILED" ? "FAILED" : "PAID",
            stage,
            fulfilment: o.fulfilment,
            deliveryName: delivery ? `${shopper.first} ${shopper.last}` : null,
            deliveryPhone: delivery ? shopper.phone : null,
            deliveryLine1: delivery ? shopper.address.line1 : null,
            deliveryLine2: delivery ? shopper.address.line2 : null,
            deliveryCity: delivery ? shopper.address.city : null,
            deliveryState: delivery ? shopper.address.state : null,
            deliveryPostalCode: delivery ? shopper.address.zip : null,
            notes: o.notes ?? null,
            trackingUrl: o.trackingUrl ?? null,
            courierName: o.courier?.name ?? null,
            trackingNumber: o.courier?.number ?? null,
            createdAt: o.placedAt,
            updatedAt: lastTouch,
        });
        // Where it left the shelf: collected, out with the rider, or handed
        // to the courier.
        const out = o.moves.find(
            (m) =>
                m.to === "COLLECTED" ||
                m.to === "OUT_FOR_DELIVERY" ||
                m.to === "HANDED_TO_COURIER",
        );
        const open =
            STATUS_OF[stage] === "PENDING" || STATUS_OF[stage] === "PROCESSING";
        o.lines.forEach((l, k) => {
            const variant = variantOf(l);
            w.items.push({
                id: itemIds[k],
                orderId,
                productId: input.productIds[l.product],
                variantId:
                    variant === null
                        ? null
                        : input.variantIds[l.product][variant],
                quantity: l.qty,
                price: rupees(priceOf(l)),
                // What it holds or sold is set from the shelves below.
                stockRow: "NONE",
            });
            stockLines.push({
                itemId: itemIds[k],
                orderId,
                product: l.product,
                variant,
                qty: l.qty,
                store,
                open,
                fulfilledAt: out?.at ?? null,
                fulfilledBy: out?.by ?? null,
                notTaken: o.notTaken,
            });
        });

        // The kitchen's steps, and the edit made while it was new.
        let stepAt: Stage = "NEW";
        const steps: Prisma.OrderEventCreateManyInput[] = [];
        if (o.edit) {
            const line = o.lines[o.edit.line];
            steps.push({
                id: sid("orderevent", n, "edit"),
                organizationId: orgId,
                orderId,
                kind: "EDIT",
                actorUserId: o.edit.by,
                fromStage: "NEW",
                toStage: "NEW",
                note: `${lineName(line.product, variantOf(line))} ${o.edit.from} → ${line.qty}`,
                amountCents: (line.qty - o.edit.from) * priceOf(line),
                createdAt: o.edit.at,
            });
        }
        o.moves.forEach((m, k) => {
            steps.push({
                id: sid("orderevent", n, k),
                organizationId: orgId,
                orderId,
                kind: "STAGE",
                actorUserId: m.by,
                fromStage: stepAt,
                toStage: m.to,
                fromStatus: STATUS_OF[stepAt],
                toStatus: STATUS_OF[m.to],
                note: null,
                createdAt: m.at,
            });
            stepAt = m.to;
        });

        // The money: online on a Razorpay intent; at the counter, recorded.
        const intentId = sid("intent", n);
        // Paid a minute after it was placed — or, just after midnight, when
        // today's board is all at midnight, at now.
        const settledAt = earliest(addMinutes(o.placedAt, 1), now);
        const paymentRef = `pay_${hex(payRng, 14)}`;
        if (o.pay !== "RECORDED") {
            const failed = o.pay === "FAILED";
            w.intents.push({
                id: intentId,
                organizationId: orgId,
                orderId,
                provider: "RAZORPAY",
                providerIntentId: `order_${hex(payRng, 14)}`,
                amountCents: placedTotal,
                currency: CURRENCY,
                status: failed ? "FAILED" : "SUCCEEDED",
                createdAt: o.placedAt,
                updatedAt: settledAt,
            });
            w.attempts.push({
                id: sid("attempt", n),
                organizationId: orgId,
                paymentIntentId: intentId,
                provider: "RAZORPAY",
                providerRef: paymentRef,
                status: failed ? "FAILED" : "CAPTURED",
                rawResponse: failed
                    ? { error: "BAD_REQUEST_ERROR", reason: "payment_failed" }
                    : undefined,
                createdAt: settledAt,
            });
        }
        if (o.pay === "FAILED") {
            w.events.push(...steps);
            return;
        }

        // The order's invoice: written when it was paid, as it was placed.
        const paidAt = o.pay === "ONLINE" ? settledAt : o.placedAt;
        const invoiceId = sid("invoice", "order", n);
        const billTo = {
            name: `${shopper.first} ${shopper.last}`,
            email: emailOf(shopper),
            gstin: null,
            state: null,
            address: delivery
                ? [
                      `${shopper.first} ${shopper.last}`,
                      shopper.address.line1,
                      shopper.address.line2,
                      `${shopper.address.city} ${shopper.address.zip}`,
                      shopper.address.state,
                  ]
                      .filter((x) => x && x.trim() !== "")
                      .join(", ")
                : null,
        };
        w.docs.push({
            id: invoiceId,
            kind: "INVOICE",
            status: "PAID",
            source: "ORDER",
            createdAt: paidAt,
            issuedAt: paidAt,
            dueAt: null,
            paidAt,
            paymentMethod: o.pay === "ONLINE" ? "ONLINE" : "RECORDED",
            paymentReference: o.pay === "ONLINE" ? paymentRef : null,
            paymentNote: `Paid on order ${number}`,
            orderId,
            billTo,
            placeOfSupply: pos,
            lines: placedLines,
            createdByUserId: null,
        });

        // An edit before preparing: the difference paid on a second intent,
        // the added units on a supplementary invoice.
        if (o.edit) {
            const line = o.lines[o.edit.line];
            const added = line.qty - o.edit.from;
            const diffIntent = sid("intent", n, "edit");
            w.intents.push({
                id: diffIntent,
                organizationId: orgId,
                orderId,
                provider: "RAZORPAY",
                providerIntentId: `order_${hex(payRng, 14)}`,
                amountCents: added * priceOf(line),
                currency: CURRENCY,
                status: "SUCCEEDED",
                idempotencyKey: `order-edit:${sid("orderevent", n, "edit")}`,
                createdAt: o.edit.at,
                updatedAt: o.edit.paidAt,
            });
            w.attempts.push({
                id: sid("attempt", n, "edit"),
                organizationId: orgId,
                paymentIntentId: diffIntent,
                provider: "RAZORPAY",
                providerRef: `pay_${hex(payRng, 14)}`,
                status: "CAPTURED",
                createdAt: o.edit.paidAt,
            });
            w.docs.push({
                id: sid("invoice", "order", n, "supplementary"),
                kind: "SUPPLEMENTARY",
                status: "PAID",
                source: "ORDER",
                createdAt: o.edit.at,
                issuedAt: o.edit.at,
                dueAt: null,
                paidAt: o.edit.paidAt,
                paymentMethod: "ORDER",
                paymentReference: null,
                paymentNote: steps[0].note ?? null,
                orderId,
                relatedInvoiceId: invoiceId,
                billTo,
                placeOfSupply: pos,
                lines: [
                    {
                        description: lineName(line.product, variantOf(line)),
                        quantity: added,
                        unitPaise: priceOf(line),
                        rateBps: rateOf(PRODUCTS[line.product]).bps,
                        code: rateOf(PRODUCTS[line.product]).code,
                        orderItemId: itemIds[o.edit.line],
                    },
                ],
                createdByUserId: o.edit.by,
            });
        }

        // A line refund: the refund, the lines it covers, a step on the
        // timeline and a credit note for that line.
        if (o.refund) {
            const line = o.lines[o.refund.line];
            const amount = o.refund.qty * priceOf(line);
            const refundId = sid("refund", n);
            w.refunds.push({
                id: refundId,
                organizationId: orgId,
                paymentIntentId: intentId,
                amountCents: amount,
                currency: CURRENCY,
                status: "SUCCEEDED",
                providerRefundId: `rfnd_${hex(payRng, 14)}`,
                reason: o.refund.reason,
                idempotencyKey: `seed-refund-${n}`,
                createdAt: o.refund.at,
                updatedAt: addMinutes(o.refund.at, 2),
            });
            w.refundLines.push({
                id: sid("refundline", n, 0),
                organizationId: orgId,
                paymentRefundId: refundId,
                orderItemId: itemIds[o.refund.line],
                quantity: o.refund.qty,
                amountCents: amount,
                createdAt: o.refund.at,
            });
            steps.push({
                id: sid("orderevent", n, "refund"),
                organizationId: orgId,
                orderId,
                kind: "REFUND",
                actorUserId: o.refund.by,
                note: o.refund.reason,
                amountCents: amount,
                createdAt: o.refund.at,
            });
            w.docs.push({
                id: sid("invoice", "order", n, "credit"),
                kind: "CREDIT_NOTE",
                status: "ISSUED",
                source: "ORDER",
                createdAt: addMinutes(o.refund.at, 2),
                issuedAt: addMinutes(o.refund.at, 2),
                dueAt: null,
                paidAt: null,
                paymentMethod: null,
                paymentReference: null,
                paymentNote: o.refund.reason,
                orderId,
                relatedInvoiceId: invoiceId,
                paymentRefundId: refundId,
                billTo,
                placeOfSupply: pos,
                lines: [
                    {
                        description: lineName(line.product, variantOf(line)),
                        quantity: o.refund.qty,
                        unitPaise: priceOf(line),
                        rateBps: rateOf(PRODUCTS[line.product]).bps,
                        code: rateOf(PRODUCTS[line.product]).code,
                        orderItemId: itemIds[o.refund.line],
                    },
                ],
                createdByUserId: null,
            });
        }
        w.events.push(...steps);
    });

    // --- store customers: exist a while before their first order
    const peopleRng = rngFor("people");
    SHOPPERS.forEach((s, i) => {
        const first = firstOrder.get(i);
        const at = first
            ? addMinutes(first, -peopleRng.int(60, 20 * 24 * 60))
            : istAt(now, -peopleRng.int(10, 60), 11 * 60);
        w.customers.push({
            id: customerId(i),
            storeId,
            organizationId: orgId,
            email: emailOf(s),
            firstName: s.first,
            lastName: s.last,
            phone: s.phone,
            country: "India",
            state: s.address.state,
            city: s.address.city,
            zipCode: s.address.zip,
            createdAt: at,
            updatedAt: at,
        });
    });
    // Online's customers: the people who have ordered there.
    SHOPPERS.forEach((s, i) => {
        const first = firstOnline.get(i);
        if (!first) return;
        const at = addMinutes(first, -peopleRng.int(5, 3 * 24 * 60));
        w.customers.push({
            id: customerId(i, "O"),
            storeId: input.stores.O,
            organizationId: orgId,
            email: emailOf(s),
            firstName: s.first,
            lastName: s.last,
            phone: s.phone,
            country: "India",
            state: s.address.state,
            city: s.address.city,
            zipCode: s.address.zip,
            createdAt: at,
            updatedAt: at,
        });
    });

    // --- the Sourdough subscribers
    const subRng = rngFor("subscriptions");
    const subscribers: {
        key: string;
        shopper: number | null;
        plan: 0 | 1;
        daysAgo: number;
        state: "ACTIVE" | "PAUSED" | "FAILED" | "CHANGING";
        skip?: number[];
    }[] = [
        {
            key: "priya",
            shopper: SHOPPER.priya,
            plan: 0,
            daysAgo: 61,
            state: "ACTIVE",
        },
        {
            key: "meera",
            shopper: SHOPPER.meera,
            plan: 0,
            daysAgo: 45,
            state: "ACTIVE",
            skip: [0],
        },
        {
            key: "dev",
            shopper: SHOPPER.dev,
            plan: 0,
            daysAgo: 88,
            state: "CHANGING",
        },
        {
            key: "arjun",
            shopper: SHOPPER.arjun,
            plan: 1,
            daysAgo: 42,
            state: "FAILED",
        },
        {
            key: "kavya",
            shopper: SHOPPER.kavya,
            plan: 0,
            daysAgo: 50,
            state: "PAUSED",
        },
        {
            key: "sana",
            shopper: SHOPPER.sana,
            plan: 1,
            daysAgo: 72,
            state: "ACTIVE",
            skip: [1],
        },
        {
            key: "lakshmi",
            shopper: null,
            plan: 0,
            daysAgo: 20,
            state: "ACTIVE",
            skip: [0],
        },
        {
            key: "farhan",
            shopper: null,
            plan: 1,
            daysAgo: 103,
            state: "ACTIVE",
        },
    ];
    const nextSaturdays = (() => {
        const out: number[] = [];
        for (let d = 1; out.length < 3; d++) {
            if (istWeekday(now, d) === SATURDAY) out.push(d);
        }
        return out;
    })();
    /** The first Saturday morning after `at`, when the loaf is collected and paid. */
    const collectedAfter = (at: Date) => {
        const base = dayOf(now, at);
        for (let d = 0; d <= 7; d++) {
            if (istWeekday(now, base + d) !== SATURDAY) continue;
            const when = istAt(now, base + d, 7 * 60 + 30 + subRng.int(0, 60));
            if (when > at) return when;
        }
        return istAt(now, base + 7, 8 * 60);
    };
    const firstSeen = new Map<string, Date>();
    subscribers.forEach((s) => {
        const plan = PLANS[s.plan];
        const interval = plan.interval;
        const anchor = istAt(now, -s.daysAgo, 0);
        const subscribedAt = istAt(
            now,
            -s.daysAgo,
            subRng.int(9 * 60, 12 * 60),
        );
        const at = (k: number) => boundary(anchor, interval, TIMEZONE, k);
        const pausedAt =
            s.state === "PAUSED" ? istAt(now, -5, 11 * 60 + 20) : null;
        const until = pausedAt ?? now;
        let n = 0;
        while (at(n + 1) <= until) n += 1;
        const subId = sid("sub", s.key);
        const contact = contactId(s.key);
        const person =
            s.shopper !== null
                ? SHOPPERS[s.shopper]
                : SUBSCRIBERS_ONLY.find((x) => x.key === s.key);
        if (!person) throw new Error(`No person for subscriber ${s.key}`);
        firstSeen.set(s.key, subscribedAt);
        let lastTouch = subscribedAt;
        for (let k = 0; k <= n; k++) {
            const period = { start: at(k), end: at(k + 1) };
            const issuedAt =
                k === 0
                    ? subscribedAt
                    : earliest(
                          addMinutes(period.start, subRng.int(1, 55)),
                          now,
                      );
            const failed = s.state === "FAILED" && k === n;
            const collected = collectedAfter(issuedAt);
            const paid =
                !failed && collected <= addMinutes(now, -5)
                    ? { at: collected, ...counterPayment(subRng) }
                    : null;
            lastTouch =
                paid && paid.at > lastTouch
                    ? paid.at
                    : issuedAt > lastTouch
                      ? issuedAt
                      : lastTouch;
            w.docs.push({
                id: sid("invoice", "sub", s.key, k),
                kind: "INVOICE",
                status: paid ? "PAID" : "ISSUED",
                source: "SUBSCRIPTION",
                createdAt: issuedAt,
                issuedAt,
                dueAt: new Date(issuedAt.getTime() + 7 * DAY),
                paidAt: paid?.at ?? null,
                paymentMethod: paid?.method ?? null,
                paymentReference: paid?.reference ?? null,
                paymentNote: null,
                contactId: contact,
                subscriptionId: subId,
                period,
                billTo: {
                    name: `${person.first} ${person.last}`,
                    email: emailOf(person),
                    gstin: null,
                    state: null,
                    address: null,
                },
                placeOfSupply: GST.state,
                lines: [
                    {
                        description: `${plan.name} · ${periodLabel(period, TIMEZONE)}`,
                        quantity: 1,
                        unitPaise: plan.pricePaise,
                        rateBps: null,
                        code: null,
                    },
                ],
                createdByUserId: k === 0 ? owner : null,
            });
        }
        w.subscriptions.push({
            id: subId,
            organizationId: orgId,
            planId: input.planIds[s.plan],
            contactId: contact,
            status: s.state === "PAUSED" ? "PAUSED" : "ACTIVE",
            price: rupees(plan.pricePaise),
            currency: CURRENCY,
            interval,
            timezone: TIMEZONE,
            anchorAt: anchor,
            currentPeriodStart: at(n),
            currentPeriodEnd: at(n + 1),
            pausedAt,
            cancelAtPeriodEnd: false,
            cancelledAt: null,
            createdByUserId: owner,
            collectionWeekday: SATURDAY_ISO,
            collectionNote: "One large sourdough loaf",
            pendingPlanId: s.state === "CHANGING" ? input.planIds[1] : null,
            // Bread plans include no classes (D10).
            classesPerPeriod: null,
            classesPerPeriodSetAt: at(n),
            createdAt: subscribedAt,
            updatedAt: pausedAt && pausedAt > lastTouch ? pausedAt : lastTouch,
        });
        for (const k of s.skip ?? []) {
            const d = nextSaturdays[k];
            const local = new Date(istAt(now, d, 12 * 60).getTime() + IST);
            const skippedAt = istAt(
                now,
                -subRng.int(0, 2),
                subRng.int(8 * 60, 20 * 60),
            );
            w.skips.push({
                id: sid("skip", s.key, k),
                organizationId: orgId,
                subscriptionId: subId,
                date: new Date(
                    Date.UTC(
                        local.getUTCFullYear(),
                        local.getUTCMonth(),
                        local.getUTCDate(),
                    ),
                ),
                createdByUserId: owner,
                createdAt: earliest(skippedAt, addMinutes(now, -30)),
            });
        }
    });

    // --- hand-written trade invoices
    const tradeRng = rngFor("trade");
    const cafe = (key: string) => {
        const c = CAFES.find((x) => x.key === key);
        if (!c) throw new Error(`No café ${key}`);
        return c;
    };
    const tradeLine = (
        slug: string,
        qty: number,
        unit: number,
    ): DocLineInput => {
        const p = PRODUCTS[P[slug]];
        return {
            description: `${p.name} (trade)`,
            quantity: qty,
            unitPaise: unit * 100,
            rateBps: rateOf(p).bps,
            code: rateOf(p).code,
        };
    };
    /** A payment on a trade invoice (DEC-173): rupees, days ago, how. */
    interface TradePayment {
        daysAgo: number;
        rupees: number;
        method: LedgerMethod;
        cheque?: {
            number: string;
            bank: string;
            status: "WAITING" | "CLEARED" | "BOUNCED";
            /** When it cleared or bounced. */
            daysAgo?: number;
            reason?: string;
        };
    }
    const band: PaperSpec = { style: "BAND", colour: RYE_COLOUR };
    const trade: {
        cafe: string;
        issuedDaysAgo: number | null;
        createdDaysAgo: number;
        /** Paid in full before the ledger: the backfill writes its payment. */
        paidDaysAgo?: number;
        method?: string;
        lines: DocLineInput[];
        /** Its ledger (#1129): part payments and cheques. */
        payments?: TradePayment[];
        shares?: {
            daysAgo: number;
            channel: ShareSpec["channel"];
            kind: ShareSpec["kind"];
        }[];
        emails?: {
            daysAgo: number;
            template: "INVOICE_SENT" | "INVOICE_REMINDER";
        }[];
        /** The look it went out in; absent is Classic in ink (before styles). */
        paper?: PaperSpec;
        /** "Cancel and write a correct one": credited in full, then. */
        credited?: { daysAgo: number; reason: string };
        /** The trade invoice (by index) this one was written again from. */
        rewriteOf?: number;
    }[] = [
        {
            cafe: "kiln",
            createdDaysAgo: 38,
            issuedDaysAgo: 38,
            paidDaysAgo: 30,
            method: "BANK_TRANSFER",
            lines: [
                tradeLine("sourdough-loaf", 20, 400),
                tradeLine("butter-croissant", 40, 150),
            ],
        },
        {
            cafe: "fern",
            createdDaysAgo: 27,
            issuedDaysAgo: 27,
            paidDaysAgo: 19,
            method: "UPI",
            lines: [
                tradeLine("baguette", 30, 130),
                tradeLine("cinnamon-bun", 24, 100),
            ],
        },
        {
            // Overdue a week: due ten days after it went out, and not paid.
            // Emailed when it went out, reminded by email, then on WhatsApp.
            cafe: "fern",
            createdDaysAgo: 21,
            issuedDaysAgo: 21,
            lines: [
                tradeLine("seeded-multigrain-loaf", 15, 350),
                tradeLine("almond-croissant", 20, 300),
            ],
            emails: [
                { daysAgo: 21, template: "INVOICE_SENT" },
                { daysAgo: 3, template: "INVOICE_REMINDER" },
            ],
            shares: [{ daysAgo: 1, channel: "WHATSAPP", kind: "REMINDER" }],
        },
        {
            cafe: "kiln",
            createdDaysAgo: 10,
            issuedDaysAgo: 10,
            paidDaysAgo: 4,
            method: "BANK_TRANSFER",
            lines: [
                tradeLine("sourdough-loaf", 20, 400),
                tradeLine("pain-au-chocolat", 30, 180),
            ],
            paper: band,
        },
        {
            // To Goa: IGST. A long trade order, on the Compact paper.
            cafe: "saltpan",
            createdDaysAgo: 8,
            issuedDaysAgo: 8,
            paidDaysAgo: 2,
            method: "BANK_TRANSFER",
            lines: [
                tradeLine("sourdough-loaf", 30, 400),
                tradeLine("almond-croissant", 24, 300),
                {
                    description: "Delivery to Panaji, chilled van",
                    quantity: 1,
                    unitPaise: 150_000,
                    rateBps: GST.deliveryRateBps,
                    code: GST.deliverySac,
                },
            ],
            paper: { style: "COMPACT", colour: RYE_COLOUR },
        },
        {
            // Due: out this week, shared on WhatsApp as it went.
            cafe: "brew",
            createdDaysAgo: 4,
            issuedDaysAgo: 4,
            lines: [
                tradeLine("sourdough-loaf", 12, 400),
                tradeLine("butter-croissant", 24, 150),
            ],
            shares: [{ daysAgo: 4, channel: "WHATSAPP", kind: "NEW" }],
            paper: band,
        },
        {
            // A draft for next week's standing order: the business's look.
            cafe: "brew",
            createdDaysAgo: 1,
            issuedDaysAgo: null,
            lines: [
                tradeLine("rye-caraway-loaf", 10, 450),
                tradeLine("cinnamon-bun", 30, 100),
            ],
        },
        {
            // Partly paid ₹1,000 of ₹2,500, not due yet; the receipt
            // shared on WhatsApp.
            cafe: "kiln",
            createdDaysAgo: 9,
            issuedDaysAgo: 9,
            lines: [
                tradeLine("sourdough-loaf", 5, 400),
                tradeLine("cinnamon-bun", 5, 100),
            ],
            payments: [{ daysAgo: 3, rupees: 1_000, method: "UPI" }],
            shares: [
                { daysAgo: 9, channel: "WHATSAPP", kind: "NEW" },
                { daysAgo: 3, channel: "WHATSAPP", kind: "RECEIPT" },
            ],
            paper: band,
        },
        {
            // Partly paid in cash and overdue a fortnight; reminded on
            // WhatsApp. Printed on the Classic paper in Rye's colour.
            cafe: "fern",
            createdDaysAgo: 30,
            issuedDaysAgo: 30,
            lines: [
                tradeLine("seeded-multigrain-loaf", 9, 350),
                tradeLine("butter-croissant", 21, 150),
            ],
            payments: [{ daysAgo: 20, rupees: 3_000, method: "CASH" }],
            emails: [{ daysAgo: 30, template: "INVOICE_SENT" }],
            shares: [{ daysAgo: 2, channel: "WHATSAPP", kind: "REMINDER" }],
            paper: { style: "CLASSIC", colour: RYE_COLOUR },
        },
        {
            // Paid by cheque, not in the bank yet: ₹8,400.
            cafe: "brew",
            createdDaysAgo: 12,
            issuedDaysAgo: 12,
            lines: [
                tradeLine("sourdough-loaf", 12, 400),
                tradeLine("butter-croissant", 24, 150),
            ],
            payments: [
                {
                    daysAgo: 2,
                    rupees: 8_400,
                    method: "CHEQUE",
                    cheque: {
                        number: "004512",
                        bank: "HDFC Bank",
                        status: "WAITING",
                    },
                },
            ],
            shares: [{ daysAgo: 12, channel: "WHATSAPP", kind: "NEW" }],
            paper: band,
        },
        {
            // The second cheque waiting for the bank: ₹5,600.
            cafe: "kiln",
            createdDaysAgo: 6,
            issuedDaysAgo: 6,
            lines: [
                tradeLine("sourdough-loaf", 8, 400),
                tradeLine("butter-croissant", 16, 150),
            ],
            payments: [
                {
                    daysAgo: 1,
                    rupees: 5_600,
                    method: "CHEQUE",
                    cheque: {
                        number: "118230",
                        bank: "Canara Bank",
                        status: "WAITING",
                    },
                },
            ],
            emails: [{ daysAgo: 6, template: "INVOICE_SENT" }],
            paper: band,
        },
        {
            // A cheque that bounced: owed again, a month late, reminded
            // by email and on WhatsApp since.
            cafe: "fern",
            createdDaysAgo: 45,
            issuedDaysAgo: 45,
            lines: [
                tradeLine("almond-croissant", 6, 300),
                tradeLine("sourdough-loaf", 6, 400),
            ],
            payments: [
                {
                    daysAgo: 36,
                    rupees: 4_200,
                    method: "CHEQUE",
                    cheque: {
                        number: "220871",
                        bank: "State Bank of India",
                        status: "BOUNCED",
                        daysAgo: 33,
                        reason: "Insufficient funds",
                    },
                },
            ],
            emails: [
                { daysAgo: 45, template: "INVOICE_SENT" },
                { daysAgo: 5, template: "INVOICE_REMINDER" },
            ],
            shares: [{ daysAgo: 1, channel: "WHATSAPP", kind: "REMINDER" }],
        },
        {
            // Long overdue: to Goa, nearly two months late, reminded twice.
            cafe: "saltpan",
            createdDaysAgo: 70,
            issuedDaysAgo: 70,
            lines: [
                tradeLine("sourdough-loaf", 10, 400),
                tradeLine("almond-croissant", 10, 300),
            ],
            emails: [
                { daysAgo: 70, template: "INVOICE_SENT" },
                { daysAgo: 40, template: "INVOICE_REMINDER" },
                { daysAgo: 12, template: "INVOICE_REMINDER" },
            ],
        },
        {
            // A cheque that went into the bank; its receipt shared then.
            cafe: "kiln",
            createdDaysAgo: 26,
            issuedDaysAgo: 26,
            lines: [tradeLine("sourdough-loaf", 15, 400)],
            payments: [
                {
                    daysAgo: 22,
                    rupees: 6_000,
                    method: "CHEQUE",
                    cheque: {
                        number: "118102",
                        bank: "Canara Bank",
                        status: "CLEARED",
                        daysAgo: 19,
                    },
                },
            ],
            shares: [{ daysAgo: 19, channel: "WHATSAPP", kind: "RECEIPT" }],
        },
        {
            // Billed 12 croissants for 18: cancelled with a credit note…
            cafe: "brew",
            createdDaysAgo: 16,
            issuedDaysAgo: 16,
            lines: [tradeLine("butter-croissant", 12, 150)],
            credited: {
                daysAgo: 15,
                reason: "Billed 12 croissants; 18 went out.",
            },
            paper: band,
        },
        {
            // …and written again, correct, and paid.
            cafe: "brew",
            createdDaysAgo: 15,
            issuedDaysAgo: 15,
            lines: [tradeLine("butter-croissant", 18, 150)],
            payments: [{ daysAgo: 7, rupees: 2_700, method: "UPI" }],
            rewriteOf: 14,
            paper: band,
        },
    ];
    // Times after it went out come from their own stream, so the paper
    // above keeps the times it always had.
    const trailRng = rngFor("trade-trail");
    const latest = (a: Date, b: Date) => (a > b ? a : b);
    /** A time `daysAgo` days back, after `after` and before now. */
    const trailAt = (daysAgo: number, after: Date) =>
        earliest(
            latest(
                istAt(now, -daysAgo, trailRng.int(10 * 60, 18 * 60)),
                addMinutes(after, trailRng.int(15, 50)),
            ),
            addMinutes(now, -5),
        );
    const credits = new Map<number, Date>();
    trade.forEach((t, k) => {
        const c = cafe(t.cafe);
        const id = sid("invoice", "trade", k);
        let createdAt = istAt(
            now,
            -t.createdDaysAgo,
            tradeRng.int(10 * 60, 12 * 60),
        );
        // Written again after the credit note that cancelled the first.
        const creditedAt =
            t.rewriteOf === undefined ? undefined : credits.get(t.rewriteOf);
        if (t.rewriteOf !== undefined && !creditedAt) {
            throw new Error(`Trade invoice ${k} rewrites one never credited`);
        }
        if (creditedAt)
            createdAt = latest(createdAt, addMinutes(creditedAt, 10));
        const issuedAt =
            t.issuedDaysAgo === null
                ? null
                : addMinutes(createdAt, tradeRng.int(5, 40));
        const paidAt =
            issuedAt && t.paidDaysAgo !== undefined
                ? istAt(now, -t.paidDaysAgo, tradeRng.int(11 * 60, 17 * 60))
                : null;
        const paymentReference =
            paidAt && t.method === "BANK_TRANSFER"
                ? `NEFT ${digits(tradeRng, 10)}`
                : paidAt
                  ? `UPI ref ${digits(tradeRng, 12)}`
                  : null;
        const billTo = {
            name: `${c.first} ${c.last}`,
            email: c.email,
            gstin: gstin(c.state, c.pan),
            state: c.state,
            address: c.address,
        };

        let trail: InvoiceTrail | undefined;
        if (issuedAt && (t.payments || t.shares || t.emails)) {
            const ledger: LedgerSpec[] = [];
            for (const p of t.payments ?? []) {
                const receivedAt = trailAt(p.daysAgo, issuedAt);
                ledger.push({
                    amountPaise: p.rupees * 100,
                    method: p.method,
                    receivedAt,
                    reference:
                        p.method === "UPI"
                            ? `UPI ref ${digits(trailRng, 12)}`
                            : p.method === "BANK_TRANSFER"
                              ? `NEFT ${digits(trailRng, 10)}`
                              : null,
                    cheque: p.cheque
                        ? {
                              number: p.cheque.number,
                              bank: p.cheque.bank,
                              status: p.cheque.status,
                              settledAt:
                                  p.cheque.daysAgo === undefined
                                      ? undefined
                                      : trailAt(p.cheque.daysAgo, receivedAt),
                              reason: p.cheque.reason,
                          }
                        : undefined,
                    recordedById: trailRng.chance(0.6)
                        ? owner
                        : input.counterUserId,
                });
            }
            trail = {
                ledger,
                shares: (t.shares ?? []).map((s) => ({
                    channel: s.channel,
                    kind: s.kind,
                    at: trailAt(s.daysAgo, issuedAt),
                    byUserId: owner,
                })),
                emails: (t.emails ?? []).map((e) => ({
                    template: e.template,
                    at: trailAt(e.daysAgo, issuedAt),
                    byUserId: owner,
                })),
            };
        }

        const credit =
            issuedAt && t.credited
                ? trailAt(t.credited.daysAgo, issuedAt)
                : null;
        if (credit) credits.set(k, credit);
        w.docs.push({
            id,
            kind: "INVOICE",
            status: !issuedAt
                ? "DRAFT"
                : credit
                  ? "CREDITED"
                  : paidAt
                    ? "PAID"
                    : "ISSUED",
            source: "MANUAL",
            createdAt,
            issuedAt,
            dueAt: issuedAt ? new Date(issuedAt.getTime() + 15 * DAY) : null,
            paidAt,
            paymentMethod: paidAt ? (t.method ?? "BANK_TRANSFER") : null,
            paymentReference,
            paymentNote: null,
            contactId: contactId(c.key),
            billTo,
            placeOfSupply: c.state,
            lines: t.lines,
            createdByUserId: owner,
            ...(t.rewriteOf !== undefined
                ? { reissuedFromId: sid("invoice", "trade", t.rewriteOf) }
                : {}),
            ...(trail ? { trail } : {}),
            ...(issuedAt && t.paper ? { paper: t.paper } : {}),
        });
        if (credit && t.credited) {
            // The credit note for all of it (`issueCreditNote`): its own
            // RCCN number, the same lines, the reason as its note.
            w.docs.push({
                id: sid("invoice", "trade", k, "credit"),
                kind: "CREDIT_NOTE",
                status: "ISSUED",
                source: "MANUAL",
                createdAt: credit,
                issuedAt: credit,
                dueAt: null,
                paidAt: null,
                paymentMethod: null,
                paymentReference: null,
                paymentNote: t.credited.reason,
                contactId: contactId(c.key),
                relatedInvoiceId: id,
                billTo,
                placeOfSupply: c.state,
                lines: t.lines,
                createdByUserId: owner,
            });
        }
        const seen = firstSeen.get(c.key);
        if (!seen || createdAt < seen) firstSeen.set(c.key, createdAt);
    });

    // --- CRM contacts: subscribers, the cafés, and one walk-in
    const contactRng = rngFor("contacts");
    const addContact = (
        key: string,
        person: { first: string; last: string; phone: string },
        email: string,
        company: string | null,
        source: string,
    ) => {
        const seen = firstSeen.get(key);
        const at = seen
            ? addMinutes(seen, -contactRng.int(60, 3 * 24 * 60))
            : istAt(
                  now,
                  -contactRng.int(12, 40),
                  contactRng.int(10 * 60, 18 * 60),
              );
        w.contacts.push({
            id: contactId(key),
            organizationId: orgId,
            email,
            firstName: person.first,
            lastName: person.last,
            phone: person.phone,
            company,
            source,
            createdAt: at,
            updatedAt: at,
        });
    };
    for (const s of subscribers) {
        const person =
            s.shopper !== null
                ? SHOPPERS[s.shopper]
                : SUBSCRIBERS_ONLY.find((x) => x.key === s.key);
        if (!person) continue;
        addContact(
            s.key,
            person,
            emailOf(person),
            null,
            s.shopper !== null ? "WEBSITE" : "WALK_IN",
        );
    }
    for (const c of CAFES) {
        addContact(c.key, c, c.email, c.company, "REFERRAL");
    }
    // Rohan came to a tasting and was added by hand; he also shops online
    // under the same email. Nobody has linked the two: a possible match.
    addContact(
        "rohan",
        SHOPPERS[SHOPPER.rohan],
        emailOf(SHOPPERS[SHOPPER.rohan]),
        null,
        "WALK_IN",
    );

    // --- identity links: each subscriber's contact to their store customer
    for (const s of subscribers) {
        if (s.shopper === null) continue;
        const contact = w.contacts.find((c) => c.id === contactId(s.key));
        const customer = w.customers.find(
            (c) => c.id === customerId(s.shopper ?? 0),
        );
        const at = [contact?.createdAt, customer?.createdAt]
            .filter((x): x is Date => x instanceof Date)
            .reduce((a, b) => (a > b ? a : b));
        w.links.push({
            id: sid("link", s.key),
            organizationId: orgId,
            contactId: contactId(s.key),
            customerId: customerId(s.shopper),
            linkedByUserId: owner,
            createdAt: earliest(addMinutes(at, 45), addMinutes(now, -10)),
        });
    }

    // --- notes: Priya's sesame allergy, and how she collects
    const noteAt = (daysAgo: number, minute: number) =>
        istAt(now, -daysAgo, minute);
    w.notes.push(
        {
            id: sid("note", "priya", 0),
            organizationId: orgId,
            contactId: contactId("priya"),
            body: "Allergic to sesame — use the plain bun tray.",
            createdByUserId: input.counterUserId,
            updatedByUserId: input.counterUserId,
            createdAt: noteAt(11, 8 * 60 + 15),
            updatedAt: noteAt(11, 8 * 60 + 15),
        },
        {
            id: sid("note", "priya", 1),
            organizationId: orgId,
            contactId: contactId("priya"),
            body: "Collects on Saturdays before 8. Likes the dark end of the loaf.",
            createdByUserId: owner,
            updatedByUserId: owner,
            createdAt: noteAt(21, 18 * 60 + 40),
            updatedAt: noteAt(21, 18 * 60 + 40),
        },
    );
    // The allergy itself is on her Needs attention: what the order screens
    // read (B15). The note is only its text (Z2a).
    w.attention.push({
        id: sid("attention", "priya", 0),
        organizationId: orgId,
        contactId: contactId("priya"),
        kind: "ALLERGY",
        label: "Sesame",
        detail: "Use the plain bun tray.",
        allergenId: input.allergenId.Sesame,
        sensitive: false,
        source: "STAFF",
        status: "ACTIVE",
        createdByUserId: input.counterUserId,
        createdAt: noteAt(11, 8 * 60 + 15),
        updatedAt: noteAt(11, 8 * 60 + 15),
    });

    // --- what the lines hold and sold, and the stock log they write
    const stock = planStock({
        now,
        today: todayClock(now),
        orgId,
        stores: input.stores,
        productIds: input.productIds,
        variantIds: input.variantIds,
        shelfIds: input.shelfIds,
        owner,
        nisha: input.counterUserId,
        lines: stockLines,
    });
    for (const item of w.items) {
        const held = stock.items.get(item.id ?? "");
        if (held) Object.assign(item, held);
    }
    return { ...w, stock };
}

// --- Writing ------------------------------------------------------------------------

async function writeWorld(prisma: Db, orgId: string, w: World) {
    await prisma.customer.createMany({ data: w.customers });
    await prisma.contact.createMany({ data: w.contacts });
    await prisma.order.createMany({ data: w.orders });
    await prisma.orderItem.createMany({ data: w.items });
    await prisma.orderEvent.createMany({ data: w.events });
    await prisma.paymentIntent.createMany({ data: w.intents });
    await prisma.paymentAttempt.createMany({ data: w.attempts });
    await prisma.paymentRefund.createMany({ data: w.refunds });
    await prisma.paymentRefundLine.createMany({ data: w.refundLines });
    await prisma.customerSubscription.createMany({ data: w.subscriptions });
    await prisma.subscriptionSkip.createMany({ data: w.skips });
    await prisma.customerIdentityLink.createMany({ data: w.links });
    await prisma.contactNote.createMany({ data: w.notes });
    await prisma.contactAttention.createMany({ data: w.attention });
    await writeDocuments(prisma, orgId, w.docs);
}

/** The financial year of an instant, in Kolkata: 23 Sep 2026 → "26-27". */
function financialYear(at: Date): string {
    const local = new Date(at.getTime() + IST);
    const start =
        local.getUTCMonth() >= 3
            ? local.getUTCFullYear()
            : local.getUTCFullYear() - 1;
    const yy = (y: number) => String(y % 100).padStart(2, "0");
    return `${yy(start)}-${yy(start + 1)}`;
}

/**
 * Number every issued document in its series, in the order it was issued,
 * and write the invoices, their lines and the sequences. An invoice someone
 * issued by hand here keeps its number; the seed refuses rather than hand the
 * same number out twice.
 */
async function writeDocuments(prisma: Db, orgId: string, docs: DocSpec[]) {
    const seriesOf = (d: DocSpec, at: Date) =>
        `${GST.prefix}${d.kind === "CREDIT_NOTE" ? "CN" : ""}/${financialYear(at)}`;
    const issued = docs
        .filter((d) => d.issuedAt)
        .sort(
            (a, b) =>
                (a.issuedAt?.getTime() ?? 0) - (b.issuedAt?.getTime() ?? 0) ||
                a.id.localeCompare(b.id),
        );
    const last = new Map<string, number>();
    const numbers = new Map<string, string>();
    for (const d of issued) {
        const key = seriesOf(d, d.issuedAt ?? new Date(0));
        const n = (last.get(key) ?? 0) + 1;
        last.set(key, n);
        numbers.set(d.id, `${key}/${String(n).padStart(4, "0")}`);
    }

    const byHand = await prisma.invoice.findMany({
        where: {
            organizationId: orgId,
            number: { not: null },
            NOT: { id: { startsWith: RYE.prefix } },
        },
        select: { number: true },
    });
    const handLast = new Map<string, number>();
    for (const { number } of byHand) {
        const m = /^(.*)[/-](\d+)$/.exec(number ?? "");
        if (!m) continue;
        const key = m[1];
        const n = Number(m[2]);
        if (n <= (last.get(key) ?? 0)) {
            throw new Error(
                `${NAME} has an invoice issued by hand (${number}) that holds a number ` +
                    `the showcase needs. Clear it with db:showcase-businesses --clear-test-data (or db:seed:reset on this machine), then seed again.`,
            );
        }
        handLast.set(key, Math.max(n, handLast.get(key) ?? 0));
    }

    const invoices: Prisma.InvoiceCreateManyInput[] = [];
    const lines: Prisma.InvoiceLineCreateManyInput[] = [];
    const trails = emptyTrailRows();
    for (const d of docs) {
        const inter = d.placeOfSupply !== GST.state;
        const taxed = d.lines.map((l) => taxLine(l, inter));
        const sum = (pick: (l: DocLine) => number) =>
            taxed.reduce((s, l) => s + pick(l), 0);
        const total = sum((l) => l.amountPaise);
        const cgst = sum((l) => l.cgstPaise);
        const sgst = sum((l) => l.sgstPaise);
        const igst = sum((l) => l.igstPaise);
        const tax = cgst + sgst + igst;
        const isIssued = d.issuedAt !== null;
        const number = numbers.get(d.id) ?? null;
        // Paid from its ledger (DEC-173): status and the paid columns are
        // the ledger's, as the API settles them.
        const ledger =
            d.trail?.ledger && d.trail.ledger.length > 0
                ? ledgerColumns(d.id, total, d.trail.ledger)
                : null;
        const paid = ledger ?? {
            status: d.status,
            paidCents: 0,
            paidAt: d.paidAt,
            paymentMethod: d.paymentMethod,
            paymentReference: d.paymentReference,
            paymentNote: d.paymentNote,
        };
        if (d.trail && number) {
            addTrailRows(trails, {
                orgId,
                invoiceId: d.id,
                currency: CURRENCY,
                trail: d.trail,
                number,
                business: NAME,
                to: {
                    name: d.billTo.name,
                    email: d.billTo.email,
                    contactId: d.contactId ?? null,
                },
                idFor: (...parts) => `${d.id}_${parts.join("_")}`,
            });
        }
        invoices.push({
            id: d.id,
            organizationId: orgId,
            number,
            status: paid.status,
            kind: d.kind,
            relatedInvoiceId: d.relatedInvoiceId ?? null,
            orderId: d.orderId ?? null,
            paymentRefundId: d.paymentRefundId ?? null,
            contactId: d.contactId ?? null,
            // Name and email are copied on issue; GST details from the draft.
            billToName: isIssued ? d.billTo.name : null,
            billToEmail: isIssued ? d.billTo.email : null,
            billToGstin: d.billTo.gstin,
            billToState: d.billTo.state,
            billToAddress: d.billTo.address,
            sellerGstin: RYE_GSTIN,
            sellerState: GST.state,
            sellerAddress: RYE_ADDRESS_PRINTED,
            // Frozen at issue, as the API writes them (DEC-082); a draft
            // prints today's settings.
            sellerName: isIssued ? NAME : null,
            sellerLegalName: isIssued ? LEGAL_NAME : null,
            sellerEmail: isIssued ? CONTACT_EMAIL : null,
            placeOfSupply: d.placeOfSupply,
            taxType: inter ? "INTER" : "INTRA",
            cgst: rupees(cgst),
            sgst: rupees(sgst),
            igst: rupees(igst),
            currency: CURRENCY,
            subtotal: rupees(total - tax),
            tax: rupees(tax),
            total: rupees(total),
            issuedAt: d.issuedAt,
            dueAt: d.dueAt,
            paidAt: paid.paidAt,
            paymentMethod: paid.paymentMethod,
            paymentReference: paid.paymentReference,
            paymentNote: paid.paymentNote,
            paidCents: paid.paidCents,
            paperStyle: d.paper?.style ?? null,
            paperColour: d.paper?.colour ?? null,
            reissuedFromId: d.reissuedFromId ?? null,
            source: d.source,
            subscriptionId: d.subscriptionId ?? null,
            periodStart: d.period?.start ?? null,
            periodEnd: d.period?.end ?? null,
            createdByUserId: d.createdByUserId,
            createdAt: d.createdAt,
            updatedAt: paid.paidAt ?? d.issuedAt ?? d.createdAt,
        });
        taxed.forEach((l, position) => {
            lines.push({
                id: `${d.id}_line_${position}`,
                organizationId: orgId,
                invoiceId: d.id,
                position,
                description: l.description,
                quantity: l.quantity,
                unitPrice: rupees(l.unitPaise),
                amount: rupees(l.amountPaise),
                discount: "0.00",
                hsnSac: l.code,
                gstRate: l.rateBps === null ? null : bpsToRate(l.rateBps),
                taxableValue: rupees(l.taxablePaise),
                cgst: rupees(l.cgstPaise),
                sgst: rupees(l.sgstPaise),
                igst: rupees(l.igstPaise),
                orderItemId: l.orderItemId ?? null,
            });
        });
    }
    // Originals before the corrections that point at them.
    await prisma.invoice.createMany({
        data: invoices.filter((i) => !i.relatedInvoiceId),
    });
    await prisma.invoice.createMany({
        data: invoices.filter((i) => i.relatedInvoiceId),
    });
    await prisma.invoiceLine.createMany({ data: lines });
    // What happened after they went out: payments, shares, emails (#1129).
    await writeTrailRows(prisma, trails);

    // Each series' counter at its last number, so the API's next follows on.
    await prisma.invoiceSequence.deleteMany({
        where: { organizationId: orgId },
    });
    const keys = Array.from(
        new Set(Array.from(last.keys()).concat(Array.from(handLast.keys()))),
    );
    await prisma.invoiceSequence.createMany({
        data: keys.sort().map((series) => ({
            organizationId: orgId,
            series,
            lastNumber: Math.max(
                last.get(series) ?? 0,
                handLast.get(series) ?? 0,
            ),
        })),
    });
}
