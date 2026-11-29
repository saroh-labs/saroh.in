/**
 * The fictional business the seed builds.
 *
 * Kept as data, separate from the writing logic, so the shape of the demo can
 * be read and changed without touching Prisma calls.
 *
 * Northwind Supply is a hybrid business on purpose: it sells products AND takes
 * bookings. That is the case the modular architecture exists to serve and the
 * one that a commerce-only or bookings-only fixture would never exercise.
 */

// Whether a connection string points at this machine lives beside the
// database-target guard, so the API's local-only commands share it.
import { isThrowawayDatabase } from "../database-target";

export { isThrowawayDatabase };

/** Everything the seed writes carries this id prefix, so teardown is exact. */
export const SEED_PREFIX = "seed_";

export const OWNER_EMAIL = "demo@saroh.dev";

/**
 * The password every seeded login gets on a LOCAL or CI throwaway database
 * (its host is this machine). It is written in the docs and the repo is
 * public, so it never goes on any other database: there the seed takes
 * `SEED_PASSWORD` instead, and refuses this one (owner, 9 Oct: the dev
 * environment's demo login shared it). See {@link seedPassword}.
 */
export const FIXTURE_PASSWORD = "demo-password-123";

/**
 * The password the seed gives every login it writes.
 *
 * - `SEED_PASSWORD` when set: at least 12 characters, and never the
 *   documented fixture on a database that isn't this machine's.
 * - Otherwise the fixture, on a local or CI throwaway database only.
 * - Otherwise it refuses: a shared database (the dev environment's) must
 *   not get a password anyone can read in the repo.
 */
export function seedPassword(env: NodeJS.ProcessEnv = process.env): string {
    const own = env.SEED_PASSWORD?.trim();
    const local = isThrowawayDatabase(env.DATABASE_URL);
    if (own) {
        if (own.length < 12) {
            throw new Error("SEED_PASSWORD must be at least 12 characters.");
        }
        if (!local && own === FIXTURE_PASSWORD) {
            throw new Error(
                "SEED_PASSWORD is the documented fixture password. Choose another for a database that isn't on this machine.",
            );
        }
        return own;
    }
    if (local) return FIXTURE_PASSWORD;
    throw new Error(
        "This database isn't on this machine, so the seed won't use the documented password. Set SEED_PASSWORD (12+ characters) and keep it out of the repo.",
    );
}

/** How the seed's closing lines name the password: the fixture, or not at all. */
export function passwordHint(password: string): string {
    return password === FIXTURE_PASSWORD
        ? password
        : "the SEED_PASSWORD you set";
}

/**
 * Someone invited to look at the website and say what they think (#193, #276).
 *
 * REVIEWER is the narrowest role in the product and the hardest to see: it has
 * its own screen, its own scoping, and a list that holds only the sites it was
 * invited to. Until this row existed, looking at any of that meant writing a
 * `Membership` and a `SiteReviewer` by hand, so in practice nobody did — and
 * the one browser test that could have caught #274 had nobody to sign in as.
 *
 * Invited to Northwind's site, the only one it has (ADR-006). That a reviewer
 * sees only the sites they were granted, when a business has several, is
 * covered by the API's `reviewer-scope.spec.ts`.
 */
export const REVIEWER_EMAIL = "reviewer@saroh.dev";

/**
 * Farah, on Northwind Store's counter: on the team as "Storefront team"
 * (F16), with a Viewer's role on Northwind Store and not on Online. She
 * sees and moves Northwind Store's orders and never Online's (DEC-074);
 * the browser spec `storefront-team-orders.spec.ts` signs in as her.
 */
export const STOREFRONT_TEAM_EMAIL = "farah.storefront@saroh.dev";

/**
 * Tara, on Northwind's diary with a login: on the team as "Calendar only"
 * (#868), so she reads and changes her own bookings and nothing else of the
 * business. The browser spec `role-calendar-only.spec.ts` signs in as her
 * (`seed/calendar-only-teammate.ts`).
 */
export const CALENDAR_ONLY_EMAIL = "tara.calendar@saroh.dev";

/**
 * Someone just starting out (DEC-070, K2). Browser specs about setting up
 * ("What are you setting up?") sign in as them and make businesses of their
 * own, never touching the demo owner's. They also own one business per kind
 * with nothing turned on, for reading a first run (K3, `seed/founder.ts`).
 */
export const FOUNDER_EMAIL = "founder@saroh.dev";

/**
 * Kiran, who has just signed up: verified, in no business. Help's "Create
 * your business" shots open Set up Saroh as them, as a first-time owner
 * sees it (`e2e/marketing-shots`). Seeded on a database on this machine
 * only (`seed/newcomer.ts`).
 */
export const NEWCOMER_EMAIL = "new.owner@saroh.dev";

/**
 * Sam, Saroh staff: a Platform owner on the operator console (admin plan
 * U23), and in no business. The console's browser specs sign in as them
 * (`e2e/tests/admin-*.spec.ts`). Seeded on a database on this machine only
 * (`seed/staff.ts`).
 */
export const STAFF_EMAIL = "staff@saroh.dev";

export const ORG_SLUG = "demo-org";
export const ORG_NAME = "Northwind Supply";
/**
 * The registered address Northwind's invoices print (DEC-068). Not
 * GST-registered: its state is the address's, Karnataka. A browser spec that
 * changes it puts these values back.
 */
export const NORTHWIND_ADDRESS = {
    addressLine1: "Plot 12, Peenya Industrial Area",
    city: "Bengaluru",
    postalCode: "560058",
    gstState: "29",
} as const;
export const CURRENCY = "INR";

/**
 * Which capabilities the org has turned on.
 *
 * Readiness is DERIVED by the API from evidence, never stored — a module is
 * ACTIVE because a publication, a pipeline or a connected provider exists, not
 * because anything here says so. The seed therefore sets up conditions and lets
 * the adapters draw their own conclusion, which means it keeps telling the truth
 * when the rules change.
 *
 * The consequence, now that the fixture also carries sites, analytics and live
 * providers: every ENABLED module below evaluates to ACTIVE, except COURSES
 * and CLASS_PACKS: Northwind runs no course and sells no pack, so each asks
 * for one (the showcase's Pulse Fitness and Prana Yoga are where courses and
 * packs are seeded — ADR-007). AUTOMATIONS is the
 * one capability left genuinely absent, and it short-circuits at the
 * "configured" gate rather than on readiness — so `SETUP_REQUIRED` and
 * `ATTENTION_REQUIRED` are no longer reachable from this fixture. Reaching them
 * again means removing evidence (drop the publications, or set every payment
 * provider to DISABLED), not adding a flag.
 */
export const MODULE_STATES: readonly {
    key: string;
    status: "ENABLED" | "DISABLED";
    why: string;
}[] = [
    { key: "COMMERCE", status: "ENABLED", why: "catalog + orders exist" },
    { key: "CRM", status: "ENABLED", why: "contacts, pipeline, leads exist" },
    {
        key: "APPOINTMENTS",
        status: "ENABLED",
        why: "services + bookings exist",
    },
    { key: "WEBSITE", status: "ENABLED", why: "a site with posts exists" },
    { key: "INSIGHTS", status: "ENABLED", why: "reads the other modules" },
    {
        key: "COURSES",
        status: "ENABLED",
        why: "switched on but no course yet, so it reads SETUP_REQUIRED; the showcase's Pulse and Prana run courses",
    },
    {
        key: "CLASS_PACKS",
        status: "ENABLED",
        why: "switched on but no pack yet, so it reads SETUP_REQUIRED and packs can be tried here; the showcase's Pulse and Prana sell them (E12)",
    },
    {
        key: "PAYMENTS",
        status: "ENABLED",
        why: "one live provider plus a retired one still on the account",
    },
    {
        key: "COMMUNICATIONS",
        status: "ENABLED",
        why: "a connected email sender exists",
    },
    {
        key: "AUTOMATIONS",
        status: "DISABLED",
        why: "left off so the nav shows a capability that is genuinely absent",
    },
];

export const CONTACTS: readonly {
    first: string;
    last: string;
    company?: string;
    source: string;
}[] = [
    {
        first: "Ananya",
        last: "Rao",
        company: "Sunrise Cafe",
        source: "WEBSITE",
    },
    {
        first: "Vikram",
        last: "Shetty",
        company: "Shetty & Co",
        source: "REFERRAL",
    },
    {
        first: "Meera",
        last: "Iyer",
        company: "Bloom Studio",
        source: "INSTAGRAM",
    },
    {
        first: "Rahul",
        last: "Nair",
        company: "Nair Interiors",
        source: "WEBSITE",
    },
    { first: "Priya", last: "Deshpande", source: "WALK_IN" },
    {
        first: "Arjun",
        last: "Kulkarni",
        company: "Kulkarni Foods",
        source: "REFERRAL",
    },
    {
        first: "Sneha",
        last: "Pillai",
        company: "Pillai Textiles",
        source: "WEBSITE",
    },
    { first: "Karthik", last: "Menon", source: "INSTAGRAM" },
    {
        first: "Divya",
        last: "Reddy",
        company: "Reddy Organics",
        source: "WEBSITE",
    },
    {
        first: "Sanjay",
        last: "Gupta",
        company: "Gupta Traders",
        source: "REFERRAL",
    },
    { first: "Nisha", last: "Verma", source: "WALK_IN" },
    {
        first: "Aditya",
        last: "Joshi",
        company: "Joshi Hardware",
        source: "WEBSITE",
    },
    {
        first: "Kavya",
        last: "Bhat",
        company: "Bhat Bakery",
        source: "INSTAGRAM",
    },
    { first: "Rohan", last: "Sharma", source: "WEBSITE" },
    {
        first: "Ishita",
        last: "Chatterjee",
        company: "Chatterjee Crafts",
        source: "REFERRAL",
    },
    {
        first: "Manish",
        last: "Agarwal",
        company: "Agarwal Steel",
        source: "WEBSITE",
    },
    { first: "Pooja", last: "Malhotra", source: "WALK_IN" },
    {
        first: "Siddharth",
        last: "Bose",
        company: "Bose Electronics",
        source: "REFERRAL",
    },
    {
        first: "Anjali",
        last: "Krishnan",
        company: "Krishnan Spices",
        source: "WEBSITE",
    },
    { first: "Varun", last: "Saxena", source: "INSTAGRAM" },
    {
        first: "Tara",
        last: "Mathew",
        company: "Mathew Farms",
        source: "WEBSITE",
    },
    {
        first: "Nikhil",
        last: "Ranganathan",
        company: "Ranga Logistics",
        source: "REFERRAL",
    },
    { first: "Lakshmi", last: "Subramanian", source: "WALK_IN" },
    {
        first: "Farhan",
        last: "Qureshi",
        company: "Qureshi Imports",
        source: "WEBSITE",
    },
];

export const PIPELINE_STAGES = [
    "New",
    "Qualified",
    "Proposal sent",
    "Negotiation",
    "Closing",
] as const;

/**
 * Leads, spread across stages. `overdueDays` puts a follow-up task in the past
 * with no completion, which is what produces Home's OVERDUE action — the seed
 * has to make that real, because a merchant reviewing Home cannot judge the
 * ranking against an empty list.
 */
export const LEADS: readonly {
    contact: number;
    stage: number;
    title: string;
    value: number;
    status?: "OPEN" | "WON" | "LOST";
    overdueDays?: number;
    dueInDays?: number;
}[] = [
    {
        contact: 0,
        stage: 0,
        title: "Bulk order — 200 units",
        value: 4500000,
        overdueDays: 6,
    },
    { contact: 1, stage: 0, title: "Quarterly resupply", value: 1200000 },
    {
        contact: 2,
        stage: 1,
        title: "Custom packaging run",
        value: 890000,
        overdueDays: 2,
    },
    {
        contact: 3,
        stage: 1,
        title: "Fit-out materials",
        value: 3200000,
        dueInDays: 3,
    },
    {
        contact: 5,
        stage: 2,
        title: "Annual contract",
        value: 7500000,
        overdueDays: 11,
    },
    { contact: 6, stage: 2, title: "Sample request follow-up", value: 450000 },
    {
        contact: 8,
        stage: 3,
        title: "Wholesale pricing",
        value: 2100000,
        dueInDays: 1,
    },
    { contact: 9, stage: 3, title: "Distribution agreement", value: 5600000 },
    {
        contact: 11,
        stage: 4,
        title: "Renewal — Joshi Hardware",
        value: 1850000,
        dueInDays: 5,
    },
    { contact: 14, stage: 4, title: "Craft supplies contract", value: 980000 },
    { contact: 15, stage: 1, title: "Steel fittings enquiry", value: 4100000 },
    {
        contact: 17,
        stage: 2,
        title: "Electronics bundle",
        value: 2750000,
        overdueDays: 4,
    },
    { contact: 18, stage: 0, title: "Spice packaging", value: 620000 },
    { contact: 21, stage: 3, title: "Logistics partnership", value: 8900000 },
    {
        contact: 23,
        stage: 4,
        title: "Import consolidation",
        value: 3400000,
        status: "WON",
    },
    {
        contact: 4,
        stage: 1,
        title: "One-off enquiry",
        value: 150000,
        status: "LOST",
    },
];

export const SERVICES: readonly {
    name: string;
    description: string;
    minutes: number;
    priceCents: number | null;
}[] = [
    {
        name: "Product consultation",
        description: "Talk through requirements and get a tailored quote.",
        minutes: 30,
        priceCents: null,
    },
    {
        name: "Warehouse walkthrough",
        description: "See stock in person before placing a bulk order.",
        minutes: 60,
        priceCents: 50000,
    },
    {
        name: "Account review",
        description: "Quarterly review of pricing, volumes and delivery.",
        minutes: 45,
        priceCents: null,
    },
];

/** Bookings relative to today: negative is past, positive upcoming. */
export const BOOKINGS: readonly {
    service: number;
    contact: number;
    dayOffset: number;
    hour: number;
    status: "CONFIRMED" | "PENDING" | "CANCELLED";
}[] = [
    { service: 0, contact: 0, dayOffset: -12, hour: 10, status: "CONFIRMED" },
    { service: 1, contact: 3, dayOffset: -9, hour: 14, status: "CONFIRMED" },
    { service: 0, contact: 6, dayOffset: -5, hour: 11, status: "CANCELLED" },
    { service: 2, contact: 8, dayOffset: -3, hour: 16, status: "CONFIRMED" },
    { service: 0, contact: 11, dayOffset: -1, hour: 9, status: "CONFIRMED" },
    { service: 1, contact: 2, dayOffset: 1, hour: 10, status: "CONFIRMED" },
    { service: 0, contact: 14, dayOffset: 2, hour: 15, status: "PENDING" },
    { service: 2, contact: 17, dayOffset: 4, hour: 11, status: "CONFIRMED" },
    { service: 1, contact: 21, dayOffset: 6, hour: 13, status: "CONFIRMED" },
    { service: 0, contact: 23, dayOffset: 9, hour: 14, status: "PENDING" },
];

export const CATEGORIES = [
    { slug: "packaging", name: "Packaging" },
    { slug: "storage", name: "Storage" },
    { slug: "safety", name: "Safety" },
] as const;

export const PRODUCTS: readonly {
    slug: string;
    name: string;
    description: string;
    price: string;
    category: number;
    variants: readonly { sku: string; title: string; price: string }[];
    stock: number;
}[] = [
    {
        slug: "kraft-mailer-box",
        name: "Kraft Mailer Box",
        description: "Recyclable corrugated mailer, ships flat.",
        price: "45.00",
        category: 0,
        variants: [
            { sku: "KMB-S", title: "Small", price: "45.00" },
            { sku: "KMB-M", title: "Medium", price: "62.00" },
            { sku: "KMB-L", title: "Large", price: "88.00" },
        ],
        stock: 420,
    },
    {
        slug: "bubble-wrap-roll",
        name: "Bubble Wrap Roll",
        description: "50m roll, 10mm bubbles, anti-static.",
        price: "780.00",
        category: 0,
        variants: [{ sku: "BWR-50", title: "50 metre", price: "780.00" }],
        stock: 85,
    },
    {
        slug: "packing-tape",
        name: "Packing Tape",
        description: "Heavy-duty acrylic tape, 48mm x 100m.",
        price: "120.00",
        category: 0,
        variants: [
            { sku: "PT-CLR", title: "Clear", price: "120.00" },
            { sku: "PT-BRN", title: "Brown", price: "120.00" },
        ],
        stock: 0,
    },
    {
        slug: "stackable-crate",
        name: "Stackable Crate",
        description: "Ventilated polypropylene crate, nests when empty.",
        price: "540.00",
        category: 1,
        variants: [
            { sku: "SC-30L", title: "30 litre", price: "540.00" },
            { sku: "SC-50L", title: "50 litre", price: "760.00" },
        ],
        stock: 140,
    },
    {
        slug: "pallet-wrap",
        name: "Pallet Wrap",
        description: "Blown stretch film, 500mm, 23 micron.",
        price: "1150.00",
        category: 1,
        variants: [{ sku: "PW-500", title: "500mm", price: "1150.00" }],
        stock: 12,
    },
    {
        slug: "shelving-unit",
        name: "Steel Shelving Unit",
        description: "Five-tier boltless shelving, 200kg per tier.",
        price: "4800.00",
        category: 1,
        variants: [{ sku: "SU-5T", title: "Five tier", price: "4800.00" }],
        stock: 26,
    },
    {
        slug: "safety-gloves",
        name: "Cut-Resistant Gloves",
        description: "Level 5 cut resistance, touchscreen compatible.",
        price: "310.00",
        category: 2,
        variants: [
            { sku: "SG-M", title: "Medium", price: "310.00" },
            { sku: "SG-L", title: "Large", price: "310.00" },
        ],
        stock: 210,
    },
    {
        slug: "hi-vis-vest",
        name: "Hi-Vis Vest",
        description: "Class 2 reflective vest, machine washable.",
        price: "260.00",
        category: 2,
        variants: [{ sku: "HVV-STD", title: "Standard", price: "260.00" }],
        stock: 95,
    },
    {
        slug: "first-aid-kit",
        name: "Workplace First Aid Kit",
        description: "25-person kit, wall-mountable case.",
        price: "1650.00",
        category: 2,
        variants: [{ sku: "FAK-25", title: "25 person", price: "1650.00" }],
        stock: 34,
    },
    {
        slug: "label-printer",
        name: "Thermal Label Printer",
        description: "Direct thermal, 104mm, USB and network.",
        price: "12500.00",
        category: 0,
        variants: [{ sku: "TLP-104", title: "104mm", price: "12500.00" }],
        stock: 7,
    },
    {
        slug: "shipping-labels",
        name: "Shipping Labels",
        description: "Thermal labels, 100x150mm, 500 per roll.",
        price: "420.00",
        category: 0,
        variants: [{ sku: "SL-500", title: "500 roll", price: "420.00" }],
        stock: 300,
    },
    {
        slug: "trolley",
        name: "Platform Trolley",
        description: "300kg capacity, folding handle, rubber wheels.",
        price: "3900.00",
        category: 1,
        variants: [{ sku: "TR-300", title: "300kg", price: "3900.00" }],
        stock: 18,
    },
];

/**
 * What Northwind's second storefront, "Online", sells and holds (#526), by
 * slug: a healthy few, one low (the first-aid kit, under its 10) and one
 * out (the hi-vis vest), so Move stock has something to move either way.
 */
export const ONLINE_STOCK: Readonly<Record<string, number>> = {
    "kraft-mailer-box": 60,
    "bubble-wrap-roll": 24,
    "safety-gloves": 80,
    "shipping-labels": 150,
    "first-aid-kit": 4,
    "hi-vis-vest": 0,
};

/**
 * Orders across every status the UI renders. The PENDING and PROCESSING ones
 * are what Home counts as open work — without them the OVERDUE branch of the
 * ranking is unreachable and cannot be reviewed.
 *
 * Each stands at the kitchen step its status means, in its type's own name
 * (B2c, DEC-045): every physical type, one of them out for delivery and one
 * with its courier, and one Digital order. Northwind sells no digital
 * product yet (B12 marks which ones are), so that order's line is a
 * physical one standing in.
 */
export const ORDERS: readonly {
    customer: number;
    dayOffset: number;
    status: "PENDING" | "PROCESSING" | "SHIPPED" | "DELIVERED" | "CANCELLED";
    paymentStatus: "UNPAID" | "PAID" | "FAILED" | "REFUNDED";
    fulfilment: "PICKUP" | "LOCAL_DELIVERY" | "SHIPPING" | "DIGITAL";
    stage:
        | "NEW"
        | "PREPARING"
        | "READY"
        | "COLLECTED"
        | "OUT_FOR_DELIVERY"
        | "HANDED_TO_COURIER"
        | "DELIVERED"
        | "SENT";
    /** Who took a shipment and its number (B2b). */
    courier?: { name: string; number: string };
    lines: readonly { product: number; quantity: number }[];
}[] = [
    {
        customer: 0,
        dayOffset: -1,
        status: "PENDING",
        paymentStatus: "PAID",
        fulfilment: "PICKUP",
        stage: "NEW",
        lines: [
            { product: 0, quantity: 50 },
            { product: 2, quantity: 10 },
        ],
    },
    {
        customer: 1,
        dayOffset: -2,
        status: "PENDING",
        paymentStatus: "UNPAID",
        fulfilment: "LOCAL_DELIVERY",
        stage: "NEW",
        lines: [{ product: 5, quantity: 2 }],
    },
    {
        customer: 2,
        dayOffset: -3,
        status: "PROCESSING",
        paymentStatus: "PAID",
        fulfilment: "SHIPPING",
        stage: "PREPARING",
        lines: [
            { product: 3, quantity: 20 },
            { product: 4, quantity: 5 },
        ],
    },
    {
        customer: 3,
        dayOffset: -5,
        status: "PROCESSING",
        paymentStatus: "PAID",
        fulfilment: "PICKUP",
        stage: "READY",
        lines: [
            { product: 9, quantity: 1 },
            { product: 10, quantity: 12 },
        ],
    },
    {
        customer: 4,
        dayOffset: -8,
        status: "SHIPPED",
        paymentStatus: "PAID",
        fulfilment: "LOCAL_DELIVERY",
        stage: "OUT_FOR_DELIVERY",
        lines: [{ product: 6, quantity: 40 }],
    },
    {
        customer: 5,
        dayOffset: -12,
        status: "DELIVERED",
        paymentStatus: "PAID",
        fulfilment: "SHIPPING",
        stage: "DELIVERED",
        courier: { name: "Blue Dart", number: "BD7730419265" },
        lines: [
            { product: 1, quantity: 6 },
            { product: 7, quantity: 25 },
        ],
    },
    {
        customer: 0,
        dayOffset: -18,
        status: "DELIVERED",
        paymentStatus: "PAID",
        fulfilment: "DIGITAL",
        stage: "SENT",
        lines: [{ product: 8, quantity: 3 }],
    },
    {
        customer: 6,
        dayOffset: -21,
        status: "CANCELLED",
        paymentStatus: "REFUNDED",
        fulfilment: "PICKUP",
        stage: "NEW",
        lines: [{ product: 11, quantity: 1 }],
    },
    {
        customer: 7,
        dayOffset: -25,
        status: "DELIVERED",
        paymentStatus: "PAID",
        fulfilment: "PICKUP",
        stage: "COLLECTED",
        lines: [{ product: 0, quantity: 120 }],
    },
    {
        customer: 2,
        dayOffset: -30,
        status: "DELIVERED",
        paymentStatus: "FAILED",
        fulfilment: "LOCAL_DELIVERY",
        stage: "DELIVERED",
        lines: [{ product: 4, quantity: 3 }],
    },
];

export const POSTS: readonly {
    slug: string;
    title: string;
    excerpt: string;
    status: "PUBLISHED" | "DRAFT";
}[] = [
    {
        slug: "choosing-the-right-mailer",
        title: "Choosing the right mailer for fragile stock",
        excerpt: "Corrugated grade, bubble weight, and when neither is enough.",
        status: "PUBLISHED",
    },
    {
        slug: "warehouse-safety-basics",
        title: "Warehouse safety basics for small teams",
        excerpt: "The five things worth getting right before you scale.",
        status: "PUBLISHED",
    },
    {
        slug: "cutting-packaging-costs",
        title: "Cutting packaging costs without cutting corners",
        excerpt: "Where the savings actually are.",
        status: "DRAFT",
    },
];

// --- Providers -----------------------------------------------------------

/**
 * A second payment provider, the one Northwind takes money through.
 *
 * The RAZORPAY row the seed already writes is DISABLED, which on its own makes
 * `/settings/integrations` report Payments as "Not working" — a true reading of a
 * merchant who has connected nothing that works. CASHFREE is a stand-in
 * connection (`stand-in-providers.ts`): CONNECTED on a throwaway database,
 * where the browser specs need Pay now, pay links and Send to work, and not
 * written at all on a shared one, where its placeholder keys could only make
 * checkout fail. Left beside the Razorpay row, it tells a story merchants
 * recognise: they switched processor and never removed the old connection.
 */
export const LIVE_PAYMENT_PROVIDER = {
    provider: "CASHFREE",
} as const;

/**
 * The org's sending identity, a stand-in connection like Cashfree's: on a
 * throwaway database Communications reads as connected; on a shared one
 * there is none, so no email is queued through keys nobody can open.
 */
export const COMMUNICATION_PROVIDER = {
    channel: "EMAIL",
    provider: "RESEND",
    fromAddress: "northwind@example.com",
} as const;

/**
 * A custom domain part-way through DNS verification — the third state the
 * provider-health surface can report, and the one a merchant hits on the day
 * they buy a domain. Left PENDING rather than VERIFIED so the screen shows
 * something other than three identical green cards.
 */
export const DOMAIN = {
    hostname: "northwindsupply.in",
    status: "PENDING",
    /** The published TXT value, not a credential — safe to keep in the fixture. */
    verificationToken: "saroh-site-verification=northwind-supply-demo",
    /** Index into {@link SITES} — the site the hostname will route to. */
    site: 0,
} as const;

// --- Website -------------------------------------------------------------

/** A field descriptor shared by an `enquiry` section and its backing Form. */
export interface SeedFormField {
    name: string;
    label: string;
    type: "text" | "email" | "tel" | "textarea";
    required?: boolean;
}

/**
 * One authored section. `enquiry` and `booking` carry a reference rather than an
 * id because the thing they point at is created by the seed itself: the seed
 * resolves `form` into a real Form id and `service` into a real Service id
 * before writing, exactly as the editor does on save.
 */
export type SeedSection =
    | {
          type: "hero";
          content: {
              heading: string;
              subheading?: string;
              cta?: {
                  label: string;
                  href: string;
                  style: "primary" | "secondary" | "link";
              };
              /** "On today" beside the headline (G18). */
              onToday?: boolean;
          };
      }
    | { type: "richText"; content: { format: "html"; value: string } }
    | {
          type: "cta";
          content: {
              label: string;
              href: string;
              style: "primary" | "secondary" | "link";
          };
      }
    | {
          type: "enquiry";
          /** Becomes a Form row; its id is written back into the section. */
          form: { name: string; fields: readonly SeedFormField[] };
          content: {
              title: string;
              description: string;
              submitLabel: string;
              successMessage: string;
          };
      }
    | {
          type: "booking";
          /** Index into {@link SERVICES}. */
          service: number;
          content: {
              title: string;
              description: string;
              submitLabel: string;
              successMessage: string;
          };
      }
    | {
          type: "features";
          content: {
              heading?: string;
              intro?: string;
              items: readonly { title: string; body?: string }[];
          };
      }
    | {
          type: "faq";
          content: {
              heading?: string;
              intro?: string;
              items: readonly { question: string; answer: string }[];
          };
      }
    | { type: "journal"; content: { title: string; count: number } }
    | {
          type: "productGrid";
          content: { title: string; source: "newest"; count: number };
      }
    | {
          type: "servicesList";
          /** Indexes into the business's services, resolved to ids on write. */
          services: readonly number[];
          content: { heading?: string; intro?: string; showPrices?: boolean };
      };

/** One website: its pages and whether it is live. */
export interface SeedSite {
    slug: string;
    name: string;
    /** A {@link SIDE_BUSINESSES} key; absent for Northwind's own site. */
    business?: string;
    subdomain: string | null;
    /** Published sites get a Publication and a live pointer; drafts do not. */
    published: boolean;
    /** Days before today the site was created, so the list is not all "just now". */
    createdDaysAgo: number;
    pages: readonly {
        path: string;
        title: string;
        isHome?: boolean;
        /**
         * A module page (G14): a Journal or Shop page, made as the editor's
         * Add page makes one ({@link journalPage}, {@link shopPage}), so a
         * publish from the editor keeps it in the menu. Absent: a free page.
         */
        kind?: "JOURNAL" | "SHOP";
        sections: readonly SeedSection[];
    }[];
    /**
     * Module pages after the pages (G14): its journal's or its shop's page,
     * in the menu after the rest, as the editor's Add page makes them.
     */
    modulePages?: readonly ("SHOP" | "JOURNAL")[];
    /**
     * Bumped when what the published site shows changes, so a database
     * seeded before gets a new Publication (one is never rewritten).
     */
    revision?: string;
}

/**
 * What came in through the website's enquiry form (#385): the raw entries
 * behind some of the WEBSITE-sourced contacts, so the Forms screen has real
 * rows. `contact` indexes CONTACTS; the entry links to that contact's first
 * lead, the way a live submission opens one. One contact has no lead in the
 * fixture, so one entry shows as a lead since deleted.
 */
export const SUBMISSIONS: readonly {
    contact: number;
    daysAgo: number;
    phone?: string;
    message: string;
}[] = [
    {
        contact: 0,
        daysAgo: 12,
        phone: "+91 00000 00064",
        message:
            "We open a second cafe next month. Can you quote 200 units of the 12oz cups with lids, delivered to Indiranagar?",
    },
    {
        contact: 3,
        daysAgo: 10,
        message:
            "Fitting out a showroom in HSR. Need corner guards, stretch film and about 40 cartons in mixed sizes. Is there a trade rate?",
    },
    {
        contact: 8,
        daysAgo: 8,
        phone: "+91 00000 00094",
        message:
            "Looking for wholesale pricing on food-safe pouches for dry goods, roughly 5,000 a month.",
    },
    {
        contact: 13,
        daysAgo: 4,
        message:
            "Do you deliver to Hosur? Just need a few rolls of tape and gloves for a small workshop.",
    },
    {
        contact: 15,
        daysAgo: 3,
        phone: "+91 00000 00079",
        message:
            "Enquiring about steel fittings and pallet strapping for a plant in Peenya. Can someone call?",
    },
    {
        contact: 18,
        daysAgo: 1,
        message:
            "We pack spices in 100g and 250g. Please share options for printed pouches and your minimum order.",
    },
];

/** The enquiry form Northwind uses everywhere it asks a visitor for details. */
export const ENQUIRY_FIELDS: readonly SeedFormField[] = [
    { name: "name", label: "Your name", type: "text", required: true },
    { name: "email", label: "Email", type: "email", required: true },
    { name: "phone", label: "Phone", type: "tel" },
    { name: "company", label: "Business name", type: "text" },
    {
        name: "message",
        label: "What do you need?",
        type: "textarea",
        required: true,
    },
];

/**
 * Other businesses the demo owner runs, each with its own website.
 *
 * A business has one website for now (ADR-006), so Northwind keeps its own
 * site and the other two the fixture has always carried — a live campaign site
 * and a draft still being written — each belong to a business of their own.
 * They show both site states, and give the business switcher something to
 * switch between. Website only, besides `modules`: nothing else is seeded
 * for them.
 *
 * Whitefield also has Insights on and has never taken money (DEC-075):
 * Insights' first run, "No takings yet", read by `insights.spec.ts`.
 */
export const SIDE_BUSINESSES: readonly {
    key: string;
    slug: string;
    name: string;
    /** Modules on beside Website, with their rollout overrides. */
    modules?: readonly "INSIGHTS"[];
}[] = [
    { key: "monsoon", slug: "monsoon", name: "Monsoon Stock-Up" },
    {
        key: "whitefield",
        slug: "trade-counter-whitefield",
        name: "Trade Counter Whitefield",
        modules: ["INSIGHTS"],
    },
];

/**
 * The websites, one per business.
 *
 * Northwind's own comes first and is the one with posts, a reviewer and a
 * domain. The other two belong to {@link SIDE_BUSINESSES}: one live on a
 * saroh.app subdomain and one still being written, which is why it has no
 * subdomain — the card falls back to the slug, and a merchant should see both
 * renderings rather than identical ones.
 *
 * Only the bare label is stored ("northwind"), never the full host. The suffix
 * is composed at render time from NEXT_PUBLIC_ROOT_DOMAIN, which is why moving
 * tenants from saroh.in to saroh.app needed no data migration at all.
 *
 * No section here carries an image. `starter@1` pointed at
 * `/templates/starter/*.jpg`, files no app's `public/` has, so seeding its
 * sections would have put broken images in the editor. `starter@2` (DEC-070,
 * what a new site starts from) carries no image at all. These sites are
 * written from explicit sections, not from a template, so neither version
 * changes them.
 */
/**
 * A site's Journal page (G14), with the section the editor's Add page gives
 * one (`module-page-sections.ts`): the business's posts, in the menu.
 */
export function journalPage(): SeedSite["pages"][number] {
    return {
        path: "/journal",
        title: "Journal",
        kind: "JOURNAL",
        sections: [
            { type: "journal", content: { title: "Journal", count: 6 } },
        ],
    };
}

/** A site's Shop page (G14), as the editor's Add page makes one. */
export function shopPage(): SeedSite["pages"][number] {
    return {
        path: "/shop",
        title: "Shop",
        kind: "SHOP",
        sections: [
            {
                type: "productGrid",
                content: { title: "All products", source: "newest", count: 12 },
            },
        ],
    };
}

export const SITES: readonly SeedSite[] = [
    {
        slug: "northwind-supply",
        name: "Northwind Supply",
        subdomain: "northwind",
        published: true,
        createdDaysAgo: 213,
        pages: [
            {
                path: "/",
                title: "Home",
                isHome: true,
                sections: [
                    {
                        type: "hero",
                        content: {
                            heading: "Packaging, storage and safety supplies",
                            subheading:
                                "Cartons, tape, crates and protective kit for workshops and warehouses across Karnataka. Order by 2pm and stocked lines go out the same day.",
                            cta: {
                                label: "Browse the catalogue",
                                href: "/products",
                                style: "primary",
                            },
                        },
                    },
                    {
                        type: "richText",
                        content: {
                            format: "html",
                            value:
                                "<h2>What we hold</h2>" +
                                "<p>Around nine hundred lines across packaging, storage and safety, " +
                                "kept in our Peenya warehouse rather than ordered in when you ask. " +
                                "Bulk and custom runs are quoted within one working day.</p>" +
                                "<h2>Trade accounts</h2>" +
                                "<p>Businesses ordering monthly can open a 30-day account. Tiered " +
                                "pricing applies from the second order onwards, and your rates stay " +
                                "on the account rather than needing to be asked for each time.</p>",
                        },
                    },
                    {
                        type: "cta",
                        content: {
                            label: "Open a trade account",
                            href: "/contact",
                            style: "primary",
                        },
                    },
                ],
            },
            {
                path: "/about",
                title: "About",
                sections: [
                    {
                        type: "hero",
                        content: {
                            heading: "About Northwind Supply",
                            subheading:
                                "Family-run since 2014, supplying the small manufacturers around us.",
                        },
                    },
                    {
                        type: "richText",
                        content: {
                            format: "html",
                            value:
                                "<h2>Our story</h2>" +
                                "<p>Northwind began as a single-shutter shop on Tumkur Road selling " +
                                "cartons to the workshops either side of it. Ten years on we hold " +
                                "nine hundred lines in Peenya and deliver across the state, but the " +
                                "way we work has not changed: real stock on the shelf, lead times we " +
                                "can actually meet, and someone who answers the phone.</p>",
                        },
                    },
                ],
            },
            {
                path: "/contact",
                title: "Contact",
                sections: [
                    {
                        type: "hero",
                        content: {
                            heading: "Tell us what you need",
                            subheading:
                                "Send the sizes and quantities and we will come back with stock and pricing within one working day.",
                        },
                    },
                    {
                        type: "enquiry",
                        form: {
                            name: "Website enquiry",
                            fields: ENQUIRY_FIELDS,
                        },
                        content: {
                            title: "Send an enquiry",
                            description:
                                "Rough quantities are fine — we will tell you what is on the shelf and what needs a lead time.",
                            submitLabel: "Send enquiry",
                            successMessage:
                                "Thanks — we will be in touch within one working day.",
                        },
                    },
                ],
            },
            {
                // Not /book: that address is the booking page's (G14), which
                // always answered there, so a page at it was never seen.
                path: "/walkthrough",
                title: "Book a walkthrough",
                sections: [
                    {
                        type: "hero",
                        content: {
                            heading: "See the stock before you commit",
                            subheading:
                                "Worth an hour if you are placing a bulk order for the first time.",
                        },
                    },
                    {
                        type: "booking",
                        service: 1 /* Warehouse walkthrough */,
                        content: {
                            title: "Book a warehouse walkthrough",
                            description:
                                "An hour at the Peenya warehouse with someone from the trade counter. Bring your specifications.",
                            submitLabel: "Request a slot",
                            successMessage:
                                "Slot requested — we will confirm by email once it is in the diary.",
                        },
                    },
                ],
            },
        ],
    },
    {
        slug: "monsoon-stock-up-2026",
        name: "Monsoon Stock-Up 2026",
        business: "monsoon",
        subdomain: "monsoon",
        published: true,
        createdDaysAgo: 41,
        pages: [
            {
                path: "/",
                title: "Monsoon stock-up",
                isHome: true,
                sections: [
                    {
                        type: "hero",
                        content: {
                            heading: "Stock up before the rains",
                            subheading:
                                "Moisture-resistant cartons, sealed crates and desiccant packs, ordered together and delivered together.",
                            cta: {
                                label: "See what is in the bundle",
                                href: "#bundle",
                                style: "primary",
                            },
                        },
                    },
                    {
                        type: "richText",
                        content: {
                            format: "html",
                            value:
                                "<h2>Why now</h2>" +
                                "<p>Damp gets into stock through the packaging long before it gets " +
                                "into the building. Every year we watch customers lose cartons that " +
                                "were fine in March, so we put the three lines that actually prevent " +
                                "it into one order.</p>" +
                                "<h2>In the bundle</h2>" +
                                "<ul>" +
                                "<li>Stackable crates with sealed lids, 30 and 50 litre</li>" +
                                "<li>Pallet wrap, 23 micron, one metre longer per pass than standard</li>" +
                                "<li>Silica desiccant packs, sized for a full crate</li>" +
                                "</ul>",
                        },
                    },
                    {
                        type: "enquiry",
                        form: {
                            name: "Monsoon stock-up enquiry",
                            fields: ENQUIRY_FIELDS,
                        },
                        content: {
                            title: "Reserve a bundle",
                            description:
                                "Tell us how many pallets you are protecting and we will size it for you.",
                            submitLabel: "Reserve a bundle",
                            successMessage:
                                "Reserved — we will call to confirm quantities before dispatch.",
                        },
                    },
                ],
            },
        ],
    },
    {
        slug: "trade-counter-whitefield",
        name: "Trade Counter — Whitefield",
        business: "whitefield",
        subdomain: null,
        published: false,
        createdDaysAgo: 9,
        pages: [
            {
                path: "/",
                title: "Trade counter",
                isHome: true,
                sections: [
                    {
                        type: "hero",
                        content: {
                            heading: "Trade counter, Whitefield",
                            subheading:
                                "Walk-in collection for the lines people run out of mid-job.",
                        },
                    },
                    {
                        type: "richText",
                        content: {
                            format: "html",
                            value:
                                "<h2>Opening this quarter</h2>" +
                                "<p>Off Whitefield Main Road, five minutes from the industrial " +
                                "estate. Tape, stretch film, gloves and the common carton sizes on " +
                                "the shelf; everything else on next-day transfer from Peenya.</p>" +
                                "<p>Opening hours and the exact address go here once the lease is " +
                                "signed.</p>",
                        },
                    },
                ],
            },
        ],
    },
];

// --- Analytics -----------------------------------------------------------

/**
 * How far back the daily aggregates go. The dashboard's widest quick range is
 * 90 days, so anything shorter leaves that button showing a truncated chart.
 */
export const ANALYTICS_DAYS = 90;

/**
 * Paths the traffic is split across, weighted. Every one of these is somewhere
 * this business actually publishes — a seeded CMS page, a seeded product, or a
 * seeded post — so the top-pages table cannot name a page that does not exist.
 *
 * There are exactly ten because the table shows the top ten; an eleventh would
 * be written and never read.
 *
 * The weights sum to 1 and the seed hands the rounding remainder to `/`, so the
 * paths always add up to the day's total views rather than drifting past it.
 */
export const ANALYTICS_PATHS: readonly { path: string; weight: number }[] = [
    { path: "/", weight: 0.3 },
    { path: "/products", weight: 0.17 },
    { path: "/products/kraft-mailer-box", weight: 0.11 },
    { path: "/products/stackable-crate", weight: 0.08 },
    { path: "/products/safety-gloves", weight: 0.07 },
    { path: "/contact", weight: 0.07 },
    { path: "/about", weight: 0.06 },
    { path: "/blog/warehouse-safety-basics", weight: 0.05 },
    { path: "/book", weight: 0.05 },
    { path: "/blog/choosing-the-right-mailer", weight: 0.04 },
];

/**
 * The `--site-*` custom properties a publish writes for a site whose merchant
 * has not opened the Style panel (#265).
 *
 * NOT invented here. This is the exact output of
 * `siteStyleVariables(defaultSiteStyle())` in
 * `apps/api.saroh.in/src/modules/sites/site-style.ts`, captured by running it —
 * `parseSiteStyle(null)` returns the defaults, so this is what publish resolves
 * for every site in this fixture. `--site-body`, `--site-muted` and
 * `--site-border` are DERIVED by mixing the ground and text rather than chosen,
 * which is why they are captured rather than hand-written.
 *
 * WHY THE SEED HAS TO WRITE THEM. A snapshot is self-contained: the renderer
 * reads `styleVariables` and never resolves a palette itself. The seed used to
 * write a snapshot carrying only `name` and `slug`, so `SiteTheme` fell through
 * to its hardcoded stone defaults — and, on a machine whose OS prefers dark, to
 * a black ground. The editor meanwhile resolved the real defaults. The two
 * disagreed for every seeded site, and not for any reason a merchant would ever
 * hit: publish always writes these.
 *
 * To regenerate after a palette change:
 *
 *   pnpm exec tsx -e "import {defaultSiteStyle,siteStyleVariables} from \
 *     './apps/api.saroh.in/src/modules/sites/site-style'; \
 *     console.log(JSON.stringify(siteStyleVariables(defaultSiteStyle()),null,4))"
 */
export const SEEDED_STYLE_VARIABLES: Readonly<Record<string, string>> = {
    "--site-bg": "0 0% 100%",
    "--site-surface": "0 0% 100%",
    "--site-fg": "24 10% 10%",
    "--site-body": "24 6.1% 45.1%",
    "--site-muted": "24 4.9% 55.9%",
    "--site-border": "24 1.1% 90.1%",
    "--site-accent": "18 45% 45%",
    "--site-accent-fg": "0 0% 98%",
    "--site-hero-bg": "0 0% 100%",
    "--site-cta-bg": "18 45% 45%",
    "--site-cta-fg": "0 0% 98%",
    "--site-footer-bg": "18 30% 30%",
    "--site-footer-fg": "0 0% 98%",
    "--site-hero-fg": "24 10% 10%",
    "--site-page-margin": "38px",
    "--site-section-padding": "52px",
    "--site-grid-gap": "14px",
    "--site-radius": "2px",
    "--site-heading-scale": "1",
};

/**
 * The footer a seeded site publishes.
 *
 * Text rather than HTML: publish sanitizes an HTML footer on the way into the
 * snapshot, and a fixture that shipped pre-sanitized markup would be asserting
 * the sanitizer's output rather than exercising it. `SiteFooter` renders
 * nothing at all when a site has none, which is why every seeded site had a
 * page that simply stopped.
 */
export const SEEDED_FOOTER = {
    format: "text" as const,
    value: "Northwind Supply · Peenya, Bengaluru · Mon–Sat, 9am–7pm",
};
