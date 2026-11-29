// A SAMPLE catalogue for development, tests and the seed. These are not
// Saroh's prices or limits: those live only in the database, entered and
// published through the admin console's Plans screen. The numbers here are
// made up, in the same shape (Free, Grow and Pro, amounts in paise, the plan
// shape decided on 5 Oct 2026), with Pro's limits set high so no seeded demo
// business ever meets one.
//
// Exported only through `@saroh/pricing-catalog/seed`, never the package root.

import type { Catalog, CatalogInput } from "./schema";
import { parseCatalog } from "./schema";

const C = (
    text: string,
    card = "",
    limit: number | null = null,
    per: "" | "month" = "",
    soft = false,
) => ({
    inc: true as const,
    text,
    card,
    limit,
    per,
    soft,
});
const X = (off: "locked" | "hidden" = "locked") => ({
    inc: false as const,
    off,
});

export const SEED_VERSION = 1;
export const SEED_NOTE = "Sample catalogue for development and tests.";

const input: CatalogInput = {
    plans: [
        {
            id: "free",
            name: "Free",
            pricePaise: 0,
            tagline: "For getting your business online.",
            cta: "Start free",
            featured: false,
            retired: false,
        },
        {
            id: "grow",
            name: "Grow",
            pricePaise: 20_000,
            tagline: "For one place that sells, books and bills.",
            cta: "Choose Grow",
            featured: true,
            retired: false,
            trial: { on: true, days: 30 },
            autopayStepPaise: 50_000,
        },
        {
            id: "pro",
            name: "Pro",
            pricePaise: 60_000,
            tagline: "For a business with more than one place.",
            cta: "Choose Pro",
            featured: false,
            retired: false,
            trial: { on: true, days: 30 },
            autopayStepPaise: 1_00_000,
        },
        // Shown here so development sees it; production's catalogue has it
        // hidden until the owner switches it in admin. Cells are Pro's with
        // higher limits (added below), and no yearly price.
        {
            id: "max",
            name: "Max",
            pricePaise: 1_60_000,
            tagline: "For a business that needs room to grow.",
            cta: "Choose Max",
            featured: false,
            retired: false,
            hidden: false,
            yearlyOff: true,
            autopayStepPaise: 2_00_000,
        },
    ],
    groups: [
        { id: "site", name: "Your site" },
        { id: "selling", name: "Selling" },
        { id: "money", name: "Money" },
        { id: "team", name: "Team" },
        { id: "usage", name: "Space and traffic" },
    ],
    modules: [
        {
            id: "website",
            name: "Website",
            group: "site",
            pricing: "show",
            menu: "website",
            what: "Your site, with its pages and booking page.",
            cells: {
                free: C("On name.saroh.app", "One website"),
                grow: C(
                    "On your own domain",
                    "Your website on your own domain",
                ),
                pro: C("On your own domain", "Your website on your own domain"),
            },
        },
        {
            id: "sites",
            name: "Websites",
            group: "site",
            pricing: "hidden",
            what: "How many websites the business can run.",
            cells: {
                free: C("1", "", 1),
                grow: C("1", "", 1),
                pro: C("1", "", 1),
            },
        },
        {
            id: "locations",
            name: "Places customers visit",
            group: "selling",
            pricing: "show",
            what: "Shops, studios or clinics with an address. Each one's online shop comes with it.",
            cells: {
                free: C("1, plus your online shop", "", 1),
                grow: C("1, plus your online shop", "", 1),
                pro: C(
                    "Up to 30, each with its online shop",
                    "Up to 30 places",
                    30,
                ),
            },
        },
        {
            id: "themes",
            name: "Themes, fonts and templates",
            group: "site",
            pricing: "hidden",
            what: "Change the site's theme and fonts, or pick another template.",
            cells: { free: X("hidden"), grow: X("hidden"), pro: X("hidden") },
        },
        {
            id: "review",
            name: "Required approval before changes go live",
            group: "site",
            pricing: "show",
            what: "Changes to the site wait for a teammate's approval before they go live.",
            cells: {
                free: X("locked"),
                grow: X("locked"),
                pro: C("Included", "Approval before changes go live"),
            },
        },
        {
            id: "blog",
            name: "Blog posts",
            group: "site",
            pricing: "show",
            what: "Posts on your site's journal.",
            cells: {
                free: C("3", "3 blog posts", 3),
                grow: C("No limit", ""),
                pro: C("No limit", ""),
            },
        },
        {
            id: "products",
            name: "Products",
            group: "selling",
            pricing: "show",
            menu: "sell",
            child: "Products",
            what: "Everything you sell, with sizes, prices and stock.",
            cells: {
                free: C("3", "3 products", 3),
                grow: C("60", "60 products", 60),
                pro: C("20,000", "20,000 products", 20000),
            },
        },
        {
            id: "variants",
            name: "Variants",
            group: "selling",
            pricing: "show",
            what: "The sizes, shades or colours one product comes in.",
            cells: {
                free: C("Up to 4 a product", "Up to 4 variants a product", 4),
                grow: C(
                    "Up to 40 a product",
                    "Up to 40 variants a product",
                    40,
                ),
                pro: C(
                    "Up to 150 a product",
                    "Up to 150 variants a product",
                    150,
                ),
            },
        },
        {
            id: "orders",
            name: "Orders",
            group: "selling",
            pricing: "show",
            menu: "sell",
            child: "Orders",
            what: "Every order from your site and the counter, in one list.",
            cells: {
                free: C(
                    "Up to 8 a month, at the counter",
                    "Up to 8 orders a month",
                    8,
                    "month",
                ),
                grow: C("No monthly cap", "Orders with no monthly cap"),
                pro: C("No monthly cap", "Orders with no monthly cap"),
            },
        },
        {
            id: "bookings",
            name: "Bookings and appointments",
            group: "selling",
            pricing: "show",
            menu: "bookingsx",
            what: "Classes, sessions and appointments customers book themselves.",
            cells: {
                free: C(
                    "Up to 8 a month",
                    "Up to 8 online bookings a month",
                    8,
                    "month",
                ),
                grow: C("No monthly cap", "Bookings with no monthly cap"),
                pro: C("No monthly cap", "Bookings with no monthly cap"),
            },
        },
        {
            id: "courses",
            name: "Courses",
            group: "selling",
            pricing: "show",
            what: "Courses with dated sessions that customers enrol in.",
            cells: {
                free: X("locked"),
                grow: C("Included", "Courses"),
                pro: C("Included", "Courses"),
            },
        },
        {
            id: "class-packs",
            name: "Class packs",
            group: "selling",
            pricing: "show",
            what: "Packs of classes customers buy once and use as they book.",
            cells: {
                free: X("locked"),
                grow: C("Included", "Class packs"),
                pro: C("Included", "Class packs"),
            },
        },
        {
            id: "reviews",
            name: "Product reviews",
            group: "selling",
            pricing: "show",
            what: "Customers who bought something are invited to review it.",
            cells: {
                free: C("Included"),
                grow: C("Included"),
                pro: C("Included"),
            },
        },
        {
            id: "payments",
            name: "Online payments",
            group: "money",
            pricing: "show",
            what: "Customers pay online through your own Razorpay or Cashfree account. The money goes straight to you.",
            cells: {
                free: X("locked"),
                grow: C("Included", "Online payments to your own account"),
                pro: C("Included", "Online payments to your own account"),
            },
        },
        {
            id: "subscriptions",
            name: "Memberships that renew",
            group: "money",
            pricing: "show",
            what: "Plans and memberships that renew themselves.",
            cells: {
                free: X("locked"),
                grow: C("Included", "Memberships that renew"),
                pro: C("Included", "Memberships that renew"),
            },
        },
        {
            id: "invoicing",
            name: "Invoices and GST",
            group: "money",
            pricing: "show",
            menu: "paymentsx",
            what: "GST tax invoices and bills of supply, numbered for you.",
            cells: {
                free: C("Made by hand; orders invoiced for you"),
                grow: C("Made for you: orders, renewals, packs and courses"),
                pro: C("Made for you: orders, renewals, packs and courses"),
            },
        },
        {
            id: "members",
            name: "Team members",
            group: "team",
            pricing: "show",
            what: "Everyone in your business, whatever their role, and everyone who takes bookings, with a login or without.",
            cells: {
                free: C("2", "2 team members", 2),
                grow: C("4", "4 team members", 4),
                pro: C("200", "200 team members", 200),
            },
        },
        {
            id: "roles",
            name: "Custom roles",
            group: "team",
            pricing: "show",
            what: "Roles you define, beyond Owner, Admin, Member and Reviewer.",
            cells: {
                free: X("hidden"),
                grow: X("locked"),
                pro: C("Included", "Custom roles"),
            },
        },
        {
            id: "storage",
            name: "Photos and videos",
            group: "usage",
            pricing: "show",
            what: "Space for your media. Nothing is blocked past it; we get in touch.",
            cells: {
                free: C("1 GB", "", 1, "", true),
                grow: C("4 GB", "", 4, "", true),
                pro: C("500 GB", "", 500, "", true),
            },
        },
        {
            id: "visits",
            name: "Site visits",
            group: "usage",
            pricing: "show",
            what: "Visits to your site in a month. Your site never goes down; past it, we get in touch.",
            cells: {
                free: C("3,000 a month", "", 3000, "month", true),
                grow: C("40,000 a month", "", 40000, "month", true),
                pro: C("90,00,000 a month", "", 9000000, "month", true),
            },
        },
        {
            id: "integrations",
            name: "Your own email and payment accounts",
            group: "team",
            pricing: "show",
            what: "Connect your own email provider and your Razorpay or Cashfree account.",
            cells: {
                free: X("locked"),
                grow: C("Included", "Your own email and payment accounts"),
                pro: C("Included", "Your own email and payment accounts"),
            },
        },
        {
            // A cap on each person, not the business (DEC-233). Hidden from
            // the pricing table; the published catalogue sets each plan's.
            id: "google-accounts",
            name: "Google accounts a person",
            group: "team",
            pricing: "hidden",
            what: "How many Google accounts one person can connect for their calendar.",
            // Off is one account (`accountsAllowed`); a plan that allows
            // more says how many in the published catalogue.
            cells: {
                free: X("locked"),
                grow: X("hidden"),
                pro: X("hidden"),
            },
        },
        {
            // Hidden from the pricing table until the workspace section and
            // the consent banner ship (#895, #896); the cells already gate
            // saving (DEC-108).
            id: "site-trackers",
            name: "Your own analytics and ad tracking",
            group: "site",
            pricing: "hidden",
            what: "Connect your own Google Analytics, Google Ads, Meta Pixel, PostHog, Clarity, Plausible or Umami to your website.",
            cells: {
                free: X("locked"),
                grow: C("Included", "Your own analytics and ad tracking"),
                pro: C("Included", "Your own analytics and ad tracking"),
            },
        },
        {
            // Hidden from the pricing table until the QR codes screen
            // ships; the cells already gate a branded code. A plain code
            // is on every plan and needs no row.
            id: "qr-branding",
            name: "QR codes in your own style",
            group: "site",
            pricing: "hidden",
            what: "Make QR codes in your brand's style, with print-ready files and a count of how often each is scanned.",
            cells: {
                free: X("locked"),
                grow: C("Included", "QR codes in your own style"),
                pro: C("Included", "QR codes in your own style"),
            },
        },
        // The public API (plan 2026-11-10-001): off on every sample plan, so
        // a seeded business makes keys only by an operator's grant (the
        // browser specs' `grantNorthwindApi`). Admin can only grant a row
        // the catalogue has.
        {
            id: "api-storefront",
            name: "Storefront API",
            group: "usage",
            pricing: "hidden",
            what: "Your own website reads your catalogue and takes bookings with a publishable key.",
            cells: { free: X("hidden"), grow: X("hidden"), pro: X("hidden") },
        },
        {
            id: "api-secret",
            name: "Server API",
            group: "usage",
            pricing: "hidden",
            what: "Your own server reads and writes your business with a secret key.",
            cells: { free: X("hidden"), grow: X("hidden"), pro: X("hidden") },
        },
        {
            id: "api-keys",
            name: "API keys",
            group: "usage",
            pricing: "hidden",
            what: "How many API keys the business can hold.",
            cells: { free: X("hidden"), grow: X("hidden"), pro: X("hidden") },
        },
        // Ask AI (DEC-220): locked on Free, a made-up monthly allowance
        // elsewhere, Pro's high so no browser spec meets it.
        {
            id: "ask-ai",
            name: "Ask AI",
            group: "usage",
            pricing: "hidden",
            what: "Ask questions about your business and get drafts to confirm.",
            cells: {
                free: X(),
                grow: C("50 questions a month", "", 50, "month"),
                pro: C("100,000 questions a month", "", 100000, "month"),
            },
        },
        // Saroh Social: locked on Free and on Grow until its add-on is
        // bought, which brings Pro's allowance. Made up, high on Pro so no
        // browser spec meets it.
        {
            id: "social",
            name: "Saroh Social",
            group: "usage",
            pricing: "hidden",
            what: "Saroh posts to your Instagram, Facebook Page and Threads, on time, and shows what each post brought.",
            cells: {
                free: X(),
                grow: X(),
                pro: C("100,000 posts a month", "", 100000, "month"),
            },
        },
        {
            id: "webhooks",
            name: "Webhooks",
            group: "usage",
            pricing: "hidden",
            what: "Saroh tells your own server when a booking, order, customer or enquiry changes.",
            cells: { free: X("hidden"), grow: X("hidden"), pro: X("hidden") },
        },
    ],
    yearly: { on: true, paid: 10 },
    gst: { show: "excl" },
    // Made-up autopay steps and launch offer for the token path (U3).
    autopay: { charges: 12, stepsPaise: [50_000, 1_00_000, 2_00_000] },
    offer: {
        id: "sample-launch",
        plans: {
            grow: { monthlyPaise: 15_000, yearlyPaise: 1_50_000 },
            pro: { monthlyPaise: 45_000, yearlyPaise: 4_50_000 },
            max: { monthlyPaise: 1_25_000 },
        },
        addonPercentOff: 25,
        months: 5,
        lastSignupDay: "2030-12-31",
    },
    // Which looks every business may choose (DEC-177): none beyond Classic,
    // which is always free and needs no entry (owner, 21 Oct); Quiet, Folio
    // and Live come with the `themes` row. Typefaces and colourways are
    // left to what a site always has (the visitor's system font, its own
    // template's fonts and colourway), so the rest need the `themes` row
    // until the owner ticks some in admin.
    freeStyles: {
        looks: [],
        fontPairs: [],
        colourways: [],
    },
    // One thing sold at a price and a maximum of its own on each plan
    // (DEC-157). Made up, like every number here.
    addons: [
        {
            id: "member-grow",
            kind: "members",
            name: "Extra team member",
            pricePaise: 5_000,
            mode: "unit",
            qty: 1,
            plans: ["grow"],
            max: 3,
        },
        {
            id: "social-grow",
            kind: "module",
            module: "social",
            name: "Saroh Social",
            pricePaise: 9_900,
            mode: "pack",
            qty: 1,
            plans: ["grow"],
            max: 1,
        },
        {
            id: "member-pro",
            kind: "members",
            name: "Extra team member",
            pricePaise: 4_000,
            mode: "unit",
            qty: 1,
            plans: ["pro"],
            max: 10,
        },
    ],
};

// Max: Pro's cells, each cap doubled (sample limits, like every number here).
for (const m of input.modules) {
    const pro = m.cells.pro;
    m.cells.max =
        pro.inc && typeof pro.limit === "number"
            ? { ...pro, limit: pro.limit * 2 }
            : { ...pro };
}

/** Version 1, validated. */
export const SEED_CATALOG: Catalog = parseCatalog(input);

/**
 * The Global edition's starting catalogue (stage 9, KTD3b): India's sample
 * plans, rows and limits in US dollars with no tax, every price empty, so
 * the repo never holds one (R7). The owner sets the prices in the Global
 * admin console and publishes. Monthly only; no first-month offer, which a
 * plan with no price can't have.
 */
export const GLOBAL_SEED_CATALOG: Catalog = parseCatalog({
    ...input,
    currency: "USD",
    tax: "none",
    yearly: { ...input.yearly, on: false },
    // Autopay steps are rupees only; the offer is entered in admin.
    autopay: { charges: 12 },
    offer: undefined,
    plans: input.plans.map(
        ({ trial: _trial, autopayStepPaise: _step, ...p }) => ({
            ...p,
            pricePaise: 0,
        }),
    ),
    addons: (input.addons ?? []).map((a) => ({ ...a, pricePaise: 0 })),
});
