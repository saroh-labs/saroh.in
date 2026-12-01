/**
 * Pricing's own words (the Pricing design), apart from the page so the share
 * card and the metadata can read them without the page's client parts.
 * Everything about a plan comes from the catalogue (`lib/pricing.ts`), and
 * what each plan includes is set in the admin (DEC-075, D3): these lines
 * name no plan's contents.
 */
export const PRICING_COPY = {
    eyebrow: "Pricing",
    title: "Start free. Move up when you need more.",
    /** The hero's lead: this, how prices are billed (the switch's), then `introEnd` (board PRP). */
    intro: "Put your site up for nothing, and pay only once your business outgrows it.",
    introMonthly: "Every price below is a month, billed monthly.",
    /** The same, where yearly prices are listed beside the monthly ones (pricing.md). */
    introBoth: "Monthly prices, with yearly beside them.",
    introEnd: "Each plan says what it includes.",
    closer: "Start your site for free.",
    /** Below the plan cards, after Vercel's usage table (owner, 14 Oct 2026; retitled by the 22 Nov boards). */
    usageTitle: "Past your allowance",
    usageLead:
        "What each plan includes, and what more costs each billing period.",
    /** Under the cards (owner, 20 Nov 2026: an email, no call). */
    talk: "A chain of places, or something set up for you? We'll price it with you.",
    faqTitle: "Questions about paying",
} as const;

/** The search-result line: what each plan is for, never what it costs. */
export const PRICING_DESCRIPTION =
    "Start free with your site, and move to a paid plan when you need more.";

/**
 * The cost calculator's words (board PRO, owner 30 Nov 2026: PRP's page
 * plus PRO's calculator). The presets are a business's typical numbers,
 * never a plan's: what they cost comes from the catalogue.
 */
export const CALCULATOR_COPY = {
    title: "What would Saroh cost you?",
    lede: "Pick a business like yours or set your own numbers; the plan and the monthly bill update as you go, with GST shown.",
    /** The lede while a launch offer prices the answer. */
    ledeOffer:
        "Pick a business like yours or set your own numbers; the plan and the monthly bill update as you go, with the offer and GST shown.",
    /** After the offer's note: who it is for. */
    where: " For new subscriptions in India.",
    fields: {
        places: {
            label: "Places customers visit",
            hint: "Shops, studios or clinics with an address",
        },
        people: {
            label: "People who change things",
            hint: "Everyone who sells, books or edits",
        },
        orders: {
            label: "Orders a month",
            hint: "From your site and the counter",
        },
        bookings: {
            label: "Bookings a month",
            hint: "Appointments, classes and sessions",
        },
    },
    presets: [
        {
            id: "salon",
            label: "Salon, 3 stylists",
            about: "a 3-stylist salon",
            icon: "salon",
            values: { places: 1, people: 4, orders: 40, bookings: 620 },
        },
        {
            id: "shop",
            label: "Clothes shop",
            about: "a clothes shop",
            icon: "shop",
            values: { places: 1, people: 2, orders: 380, bookings: 0 },
        },
        {
            id: "gym",
            label: "Gym or studio",
            about: "a gym or studio with two places",
            icon: "gym",
            values: { places: 2, people: 8, orders: 50, bookings: 900 },
        },
        {
            id: "clinic",
            label: "Clinic",
            about: "a clinic",
            icon: "clinic",
            values: { places: 1, people: 5, orders: 10, bookings: 450 },
        },
        {
            id: "start",
            label: "Just starting",
            about: "a business just starting",
            icon: "start",
            values: { places: 1, people: 1, orders: 12, bookings: 15 },
        },
    ],
} as const;
