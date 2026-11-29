import type { ReleaseSwitch } from "@saroh/marketing/feature-switches";

import { NOT_AVAILABLE_YET } from "./coming";
import type { IsoDay, PublishContext } from "./resources";
import { isLive } from "./resources";

import { formatDay } from "@/lib/format/day";

/**
 * The day this module's words last changed, the sitemap's `lastmod` for its
 * pages (`lib/site-pages.ts`). Change it with the words:
 * `pnpm check:content-dates` fails a batch that doesn't.
 */
export const UPDATED = "2026-11-29";

/**
 * The changelog (plan U4, design "Saroh Resources - Changelog" 1a): its
 * entries, dated and published by day (KTD-2), and the Coming next list.
 *
 * Every sentence in an entry describes what is built today (claims ledger,
 * `docs/architecture/MARKETING_CLAIMS.md` §12). No prices, plan limits or
 * offer lengths: the launch offer is read from the API on the page.
 */

export interface ChangelogSection {
    name: string;
    body: string;
    /** "See Orders →". Drawn only while its page is shown (`linkShown`). */
    link?: { label: string; href: string };
}

export interface ChangelogEntry {
    slug: string;
    /** The day it goes live, in India. */
    publishOn: IsoDay;
    /** What kind of entry, under its date: "Early access". */
    kind: string;
    title: string;
    /** The list's paragraph under the title. */
    summary: string;
    /** The entry's opening paragraph. */
    lead: string;
    sections: ChangelogSection[];
    signoff: string;
    /** The search result's line. */
    description: string;
    /**
     * The release switch it waits for (plan 2026-11-13-002, U11): never
     * live while that switch is off, whatever its day (`isLive`).
     */
    waitsFor?: ReleaseSwitch;
}

/** An entry written ahead of its release: no day yet. */
export type WaitingEntry = Omit<ChangelogEntry, "publishOn"> & {
    waitsFor: ReleaseSwitch;
};

export const changelogHref = (slug: string) => `/changelog/${slug}`;

export const CHANGELOG_ENTRIES: readonly ChangelogEntry[] = [
    /**
     * The production release of late Nov 2026 (release PR #1530): only what
     * is on by default for every merchant (ledger CL18–CL27). Google busy
     * times, Social, the Website area and Ask AI stay behind their switches
     * and are not named. `publishOn` is the release day: move it if the
     * release moves.
     */
    {
        slug: "what-needs-you-first",
        publishOn: "2026-11-30",
        kind: "Improvements",
        title: "What needs you, first",
        summary:
            "A menu grouped by what you're asking, Bookings on a calendar, free sessions, and lists that open on what needs you: who owes, which orders are late, what's short. Photos are made smaller before they upload, and screens open faster.",
        lead: "A big round of work across the workspace: where things live, Bookings, and every list that holds money or people. There's nothing to switch on: it's all there already.",
        sections: [
            {
                name: "A menu grouped by what you're asking",
                // DEC-262, #1513: Today · People · Money · What you offer ·
                // Online · Insights · Setup (nav-items.tsx); Subscriptions is
                // "Memberships" in the menu; "The menu has moved" card on
                // Home once (moments/derive.ts). DEC-279, #1516: groups fold,
                // remembered per person on each device. Ledger CL23.
                body: "The menu is grouped by what you're asking: Today, People, Money, What you offer, Online, Insights and Setup. Daily work comes first and setup last, and nothing changed address. Fold any group you don't use, and each device remembers how you left it. Home tells you once where things went.",
            },
            {
                name: "Bookings: Calendar or List",
                // DEC-257, #1447: Calendar | List switch, Today, week strip,
                // Day · Week · Agenda, "Start Bookings on" remembered per
                // device (calendar-screen.tsx). Ledger CL18.
                body: "Bookings switches between a Calendar and a List. The calendar shows a day, a week or an agenda, with a strip of the week to jump between days and Today to come back. Bookings opens on the view you left it on, on each device, or on the one you choose.",
                link: { label: "See Bookings", href: "/features/bookings" },
            },
            {
                name: "Bookings on a phone",
                // #1482: one sticky header, free stretches on the Day
                // timeline with Book (day-by-person.tsx), half-height sheets
                // that drag up. Ledger CL19.
                body: "On a phone, Calendar and List share one header that stays put while you scroll. The day's timeline shows when someone is free, and Book right there starts a booking in that time. Pickers and filters open halfway up the screen, and drag up for more.",
            },
            {
                name: "Who came, and who owes",
                // #1447, #1482, #1515 (DEC-098, DEC-272 to DEC-274): counts
                // take only bookings still on; a class is one row with "8
                // came · 1 didn't · 3 to pay" (class-row.tsx); one money rule
                // (booking-money.ts); the Money column for roles that read
                // money or take payment; first or nth visit. Ledger CL20.
                body: "Counts take only the bookings still on, and cancelled ones fold away under their day. On the List a class is one row that opens to its people, and a finished class says who came, who didn't and who still has to pay. A booking shows the same payment everywhere, and says whether it's someone's first visit. Owners, and anyone whose role sees money or takes payment, get a Money column. Everyone else never gets the amounts.",
            },
            {
                name: "Free sessions",
                // DEC-261, #1514: Free or Paid in the service editor; the
                // booking page says Free, no pay step, the button says Book,
                // FREE_BOOKED_TEXT (site-blocks booking-flow/model.ts).
                // Ledger CL24.
                body: "A service is Free or Paid. A free one shows Free where the price would be, books straight away with no pay step, and tells the customer there's nothing to pay.",
            },
            {
                name: "Money owed",
                // DEC-269 to DEC-271, #1517: Call card while money is owed
                // (phone only for roles that see contacts); one days-late
                // figure; "Not paid" until a charge is tried; Need you by
                // most days late; Invoices opens on Overdue; Send new link and
                // Record payment in the sheet. Ledger CL25.
                body: "When a bill is owed, its sheet has a Call button with the payer's number. Late bills say how many days late in one way everywhere, and Memberships' Need you list puts the most overdue first. A renewal nobody has tried to charge says Not paid, and Payment failed only means a charge really failed. Invoices opens on Overdue when anything is, and you can send a new payment link or record a payment from the sheet.",
            },
            {
                name: "Orders, stock and products",
                // DEC-265 to DEC-268, #1518, #1525: Open sorted by when each
                // turns late, rows name the products, "Late · 2 h" from the
                // due time, search matches product names; Stock opens on
                // Needs you; discount codes read-first; Products "Sold, 30
                // days" (catalogue-columns.tsx). Ledger CL26.
                body: "Orders opens on the open ones, soonest late first, and each row names what was ordered. Late counts from when the order was due, and search finds an order by the product on it. Stock opens on what's short, then out, then low. A discount code shows how often it was used and how much it gave off. Products shows what each one sold in the last 30 days.",
            },
            {
                name: "Customers",
                // DEC-275 to DEC-278, #1521: paid but unlinked people are rows
                // tagged Not linked, with Link (rows.tsx); one Owes rule; the
                // customer page leads with what they owe and Call; leads open
                // on Open with follow-ups. Ledger CL27.
                body: "Customers lists everyone who paid. Someone not yet matched to a contact is marked Not linked, with Link beside them. Each customer's page starts with what they owe, their open orders and when they last bought, with Call when there's a number. Leads open on the open ones, with who to follow up today.",
            },
            {
                name: "Photos",
                // DEC-246, #1445: re-drawn in the browser (2560 px full
                // copy, WebP 480/1200/1920), camera metadata and location
                // dropped (lib/media/prepare-photo.ts). Ledger CL21.
                body: "A photo you add is made smaller in your browser before it uploads, so it goes up faster. The location and camera details your phone saved in it are left behind.",
            },
            {
                name: "Opens faster",
                // DEC-259, React Query units: server prefetch, cached
                // reads; one permission check per page. Ledger CL22. No
                // timings claimed.
                body: "Screens draw at once and fill in, and a list you've just looked at opens straight away when you come back to it.",
            },
        ],
        signoff: "Team Saroh",
        description:
            "Saroh's menu is now grouped by what you're asking, Bookings open on a calendar, sessions can be free, and lists of orders, stock, bills and customers open on what needs you.",
    },
    /**
     * Released to production on 18 Oct 2026 (release PR #977): the products
     * audit fixes (#972) and Home's open orders (DEC-163). Only what every
     * merchant can use in production today (ledger CL11–CL17). Saroh's own
     * billing (cancel in the app, billing details, double charges) waits for
     * live billing and gets its own entry; the admin console and the demo
     * businesses are not the merchant's.
     */
    {
        slug: "products-tidied-up",
        publishOn: "2026-10-18",
        kind: "Improvements",
        title: "Products, tidied up",
        summary:
            "Products now says how many you can sell, and you restock, publish and fix things where you are. Import reads your own spreadsheet, settings are simpler, and Home lists only the orders due soon.",
        lead: "A day after opening, a round of fixes from a close look at every products screen, and one for Home. There's nothing to switch on: it's all there already.",
        sections: [
            {
                name: "What you can sell",
                // Stock cell "to sell" and the worst shelf; Needs you leaves
                // out drafts and archived products; Restock opens the quick
                // look with the Add box focused (feb2eb0a5). Ledger CL11.
                // Not "on your site": the online shop is off (SITE_SHOP).
                body: "The Products list now says how many of each thing you can sell, after what's promised to orders, and names the size, shade or location that's short. Needs you leaves out drafts and archived products, and Restock opens that product right there, ready for what you're adding.",
                link: { label: "See Products", href: "/features/products" },
            },
            {
                name: "A product's own page",
                // Header by state: Publish, Sell again, Archive in the menu;
                // stock card names what is out with Add stock (4c98c7440);
                // the stock sheet focuses its first count (7413e87fb);
                // quick look opens the page (d77955316); one word, Archive
                // (aa56f92fb). Ledger CL12.
                body: "Publish a draft, add stock or bring an archived product back from its own page. The stock card names what's out, with Add stock beside it, and the stock sheet opens on its first count, ready to type. From the quick look, one tap opens the product's page. Taking a product off sale is called Archive everywhere now, and Sell again brings it back.",
            },
            {
                name: "Adding and editing",
                // 9a5a60376: a taken name gets the next free path, a taken
                // SKU is refused naming its holder, Create draft is never
                // off. Ledger CL13. The path is not named: it is a site
                // address, and the online shop is off.
                body: "Two products can now share a name, and Saroh keeps them apart for you. A SKU another product already uses is caught when you save, and Saroh tells you which product has it. Press Create draft before the name and price are in and it shows you what's missing.",
            },
            {
                name: "Product settings",
                // Defaults card and category rows (36d8d27b4); option values
                // renamed in place, reordered, sorted A to Z (3e8bcc3ce);
                // Uncategorized and an option's count open the list
                // (c4ebfbc75, 3e8bcc3ce). Ledger CL14.
                body: "Defaults are one card: when stock counts as low for every product, then a row for each category saying only what it changes. Rename a size or shade where it stands and every product using it follows. Drag them into order, or sort them A to Z. Uncategorized, and the count beside each option, open the products they cover.",
            },
            {
                name: "Bringing products in",
                // 749df7fd9: status in any case (Live, Active, Published,
                // Hidden), amounts with a rupee sign and commas, GST with a
                // %, one line for a missing column, rows numbered as the
                // spreadsheet does, a sample file from the API's descriptor
                // for products and customers. Ledger CL15.
                body: "Import reads a spreadsheet the way a shop writes it: Live or Hidden in any case, prices with a rupee sign or commas, GST with a % after it. A column that's missing is said once, not on every row, and rows are numbered as your spreadsheet numbers them. Not sure how to lay it out? Download a sample file for products or customers and fill it in.",
            },
            {
                name: "Locations for your whole team",
                // 29dcd8996: New product, Import and Edit read the
                // business's locations for every role; Edit is read-only
                // for a role that can't change products. Ledger CL16.
                body: "Everyone on your team now sees your business's locations when they add or bring in products. Someone who can look at products but not change them opens a product read-only, instead of being told it wasn't found.",
            },
            {
                name: "Home",
                // DEC-163, f4b2052e9: late or due today or tomorrow, by the
                // location's own late times; "and N more in progress" links
                // to Orders' Open tab. Ledger CL17.
                body: "Needs you lists an open order only when it's late, or due today or tomorrow. The rest stay in Orders, and Home tells you how many more are in progress, with a link to them.",
                link: { label: "See Dashboard", href: "/features/dashboard" },
            },
        ],
        signoff: "Team Saroh",
        description:
            "Products in Saroh now say what you can sell, restock and publish where you are, read your own spreadsheet, and Home lists only orders due soon.",
    },
    {
        slug: "saroh-is-open",
        publishOn: "2026-10-17",
        kind: "Early access",
        title: "Early access is open",
        summary:
            "Orders, products and stock, bookings, monthly plans, GST invoices, payments through your own Razorpay or Cashfree account, emails to your customers, and a website with your own domain. All in one place.",
        lead: "From today anyone can start a business on Saroh, in early access: everything works, and some things may still be rough. Here's everything that's in it on day one. The name means rising together: स + आरोह. That's the plan.",
        sections: [
            {
                name: "Orders",
                // Design: "…Late ones are flagged, and every step tells the
                // customer." Not built (ledger OR1, OR11): dropped.
                body: "Orders from your site and the counter land in one list, with pick-up, delivery, shipping or visits. Late ones are flagged.",
                link: { label: "See Orders", href: "/features/orders" },
            },
            {
                name: "Products and stock",
                // Merchants read "location", never "storefront" (DEC-069).
                body: "Add a product once and it's right on your site, in orders and on invoices. Sizes with their own prices, stock for each location, and a warning before something runs out.",
                link: { label: "See Products", href: "/features/products" },
            },
            {
                name: "Bring your lists in",
                // Built 30 Aug 2026 (#175: 663375343, 324ca21e7), so it is
                // here on day one and no longer in Coming next (#816).
                // `imports/entities.ts`: products and customers only, from a
                // CSV file, with a preview before anything is written.
                // Ledger CL10.
                body: "Already keep your products or customers in a spreadsheet? Bring them in from a CSV file: match its columns, see what will be added, updated or skipped, then import.",
            },
            {
                name: "Bookings",
                // Design: "…and get a reminder email." No booking reminder
                // exists (ledger BK2): dropped.
                body: "Appointments, classes and treatments over several visits. Customers book real free times on your site, and pay a deposit if you ask for one.",
                link: { label: "See Bookings", href: "/features/bookings" },
            },
            {
                name: "Subscriptions",
                // Design: "…renew by UPI Autopay or card … a failed payment is
                // retried". Autopay is the merchant's own set-up and nothing
                // retries on its own (ledger SU2, D1): the shipped wording.
                body: "Memberships and regular orders that renew on their day. Each renewal makes its invoice, plans can renew on their own by UPI Autopay where you've set it up on your Razorpay account, and a failed payment is shown to you with a new pay link.",
                link: {
                    label: "See Subscriptions",
                    href: "/features/subscriptions",
                },
            },
            {
                name: "Billing and GST",
                // Design: "Every paid order, booking and renewal gets a
                // numbered GST tax invoice, or a bill of supply if you don't
                // charge GST." Bookings and renewals invoice with Payments
                // on, and a bill of supply is for GST-exempt sales (ledger
                // BI6, F2): the shipped wording.
                body: "Every paid order gets a numbered invoice with the right tax, and with Payments on, so do bookings paid online and every renewal. GST-exempt sales go on a bill of supply. Overdue bills are flagged, with a reminder and a pay link ready to send.",
                link: { label: "See Billing", href: "/features/billing" },
            },
            {
                name: "Payments",
                body: "Connect your own Razorpay or Cashfree account. Customers pay by UPI, card or netbanking, and the money goes straight to you. Saroh never holds it.",
                link: { label: "See Razorpay", href: "/integrations/razorpay" },
            },
            {
                name: "Emails to customers",
                // Design: "Order updates, booking reminders and invoices go
                // out by email, from your own address once you add your
                // domain." No booking reminder exists, and order updates
                // reach only a verified site account (ledger BK2, OR11):
                // what is sent is named.
                body: "Invoices and reminders to pay go to your customers by email, through your own email account, so they come from your address.",
                link: {
                    label: "See email sending",
                    href: "/integrations/email",
                },
            },
            {
                name: "QR codes",
                // Released to production on 11 Oct 2026 (#925, #932), so it is
                // here on day one and no longer in Coming next (DEC-119,
                // ledger CN2). Settings › Share and the QR button on a
                // product, an order's pay link, an invoice and the site's
                // address (`components/qr/`). The logo and colour depend on
                // the plan (`qr-style-lock.ts`) and scan counts are the
                // plan's, so neither is claimed here.
                body: "A QR code for your website, a product, a pay link or an invoice, from Settings › Share or the QR button beside it. Download it, or print it ready for the counter.",
            },
            {
                name: "Your website",
                // Design: "Start from a template made for your kind of
                // business…" with "See templates". /templates ships with
                // this entry (industry templates U13), so the link is back,
                // drawn only while the gallery is shown (`linkShown`). "Made
                // for your kind of business" is still not claimed: not every
                // kind has one yet (no salon). Ledger CL8.
                // Templates are held back for now (DEC-135; owner, 11 Oct),
                // so the sentence no longer opens with "Start from a
                // template". Put it back when the gallery returns.
                body: "Connect your own domain, and set how each page looks when it's shared on WhatsApp or Facebook.",
                link: { label: "See templates", href: "/templates" },
            },
        ],
        signoff: "Team Saroh",
        description:
            "Saroh's early access is open: orders, products and stock, bookings, monthly plans, GST invoices, payments to your own account, emails to your customers and your own website, in one place.",
    },
];

/**
 * Entries written ahead of their feature's release (plan 2026-11-13-002,
 * U11). None carries a day: no date for unreleased work is in the repo. The
 * release commit moves an entry into `CHANGELOG_ENTRIES` with that day's
 * `publishOn`, keeping its `waitsFor`, so it shows with the first deploy
 * that has both the day and the switch on.
 *
 * Each line is the approved feature page's (`content/features.ts`, boards
 * VF*), already held to the claims ledger; the release commit reads them
 * again against what ships. Ask AI's is written from its page before its
 * screens exist (plan 2026-11-13-001): check every line against them first.
 */
export const WAITING_ENTRIES: readonly WaitingEntry[] = [
    {
        slug: "use-saroh-from-your-ai-assistant",
        waitsFor: "ai-apps",
        kind: "New",
        title: "Use Saroh from your AI assistant",
        summary:
            "Connect Claude, ChatGPT or another AI app to your business, then ask in your own words: add a product, look up today's bookings, move one, or draft a page on your site.",
        lead: "Saroh now works from the AI assistant you already use. Add Saroh as a connector, sign in, pick your businesses, and ask.",
        sections: [
            {
                name: "Ask in your own words",
                // MCP tools (apps/api.saroh.in/src/modules/mcp/tools/).
                body: "Add a product, change your opening hours, find a free time, make or move a booking, move an order along, or look up a customer. It can do only what you can do in Saroh.",
                link: { label: "See AI apps", href: "/features/ai-apps" },
            },
            {
                name: "Your website stays a draft",
                // DEC-215, publish-requests.ts.
                body: "It can build and change pages, sections and the look, but it can't publish. It gives you a link into Saroh, and you choose whether it goes live.",
            },
            {
                name: "Everything on record",
                // AI assistants in Settings › API and AI apps (ai-apps.tsx).
                body: "Settings › API and AI apps lists each app you connected and every change it made. Roll the website draft back, or disconnect it from a business, at any time.",
                link: { label: "Connect Claude", href: "/integrations/claude" },
            },
        ],
        signoff: "Team Saroh",
        description:
            "Use Saroh from Claude, ChatGPT or another AI app: add products, move bookings and draft pages by asking. Website changes wait for you to publish.",
    },
    {
        slug: "share-and-posts",
        waitsFor: "social",
        kind: "New",
        title: "Share what you sell as a post",
        summary:
            "Press Share on a product, service, class, offer, blog post or your booking page, and get a ready post in your website's look, with its caption.",
        lead: "Anything with a page on your site can now become a post in a minute, drawn in your website's own colours, fonts and logo.",
        sections: [
            {
                name: "Pick a card and a size",
                body: "Photo, Price tag, Offer or Simple, as a post, a square or a story. A card only shows what the item has: no live offer, no Offer card.",
                link: {
                    label: "See Share and posts",
                    href: "/features/social",
                },
            },
            {
                name: "You post it, from your own accounts",
                body: "On a phone, Saroh copies the caption and opens your phone's share sheet with the picture. On a computer, download it, copy the caption, or send it on WhatsApp or Facebook. There's nothing to connect and no password to give.",
            },
            {
                name: "Or make your own",
                body: "In Social, Create post takes a headline, your own photo or both, and a link to any page on your site. Your own posts are saved, so you can share them again.",
            },
        ],
        signoff: "Team Saroh",
        description:
            "Share and posts in Saroh: turn a product, service, offer or page into a post in your website's look, and share it from your phone or computer.",
    },
    {
        slug: "api-keys-and-webhooks",
        waitsFor: "developers",
        kind: "New",
        title: "API keys and webhooks",
        summary:
            "Owners can make API keys for a developer or agency, and webhooks tell your own systems the moment an order is paid or a booking is made.",
        lead: "Your business's data can now reach the tools you build or pay for, with keys you control.",
        sections: [
            {
                name: "Keys you control",
                // docs.saroh.in/api/keys.
                body: "In Settings › API and AI apps, an owner makes a secret key for a server, choosing what it may do, or a publishable key for a website, which only reads. Roll a key and the old one keeps working for 24 hours. Revoke one to stop it at once.",
                link: { label: "See the API", href: "/developers" },
            },
            {
                name: "Webhooks",
                // docs.saroh.in/api/webhooks.
                body: "Pick events like order.paid or booking.created, and Saroh sends each one to your address, signed so your server can check it came from Saroh, and tried again if it doesn't answer.",
            },
        ],
        signoff: "Team Saroh",
        description:
            "Saroh API keys and webhooks: secret and publishable keys an owner controls, and signed webhooks for orders, bookings and enquiries.",
    },
    {
        slug: "ask-ai",
        waitsFor: "ask-ai",
        kind: "New",
        title: "Ask AI: ask about your business",
        summary:
            "Ask in English, Hinglish or Hindi how the week went, what's selling or who hasn't come back, and get the answer from your own records.",
        lead: "Ask AI sits at the top of Saroh. Ask a question about your business and it answers from your own bookings, orders, customers and products.",
        sections: [
            {
                name: "Answers from your own records",
                body: "It says where each answer came from and links to that screen, in the same figures Home and Insights show. It answers only from what your role lets you see.",
                link: { label: "See Ask AI", href: "/features/ask-ai" },
            },
            {
                name: "Nothing saved without you",
                body: "Ask it to add or change something and it fills in a card for you to check. Nothing is saved until you confirm. It never deletes, cancels or refunds.",
            },
        ],
        signoff: "Team Saroh",
        description:
            "Ask AI in Saroh: ask about your bookings, orders and customers in English, Hinglish or Hindi, answered from your own records.",
    },
];

export const CHANGELOG = {
    title: "Changelog",
    sub: "What's new in Saroh, written for the people who use it.",
    signupLabel: "Get one email when something ships",
    /** The one consent line under the email field (KTD-5). */
    // It joins the waitlist's list (KTD-5), so the early access invite
    // reaches it too, and the line says so.
    signupNote:
        "Only email about Saroh: what ships, and an invite to early access. Write to contact@saroh.in to be taken off the list.",
    signupDone: "Done. We'll email you when something ships.",
    comingTitle: "Planned",
    comingSub:
        "None of these is available yet. Times are rough and can move. When one ships, it gets its own entry above.",
    notYet: NOT_AVAILABLE_YET,
    readMore: "Read the full note",
    metaTitle: "Changelog and product updates · Saroh",
    metaDescription:
        "Changelog for Saroh, business software for small businesses in India: every release in plain words, and what's coming next.",
} as const;

/** The entries live now, newest first. */
export function liveEntries(ctx: PublishContext): ChangelogEntry[] {
    return CHANGELOG_ENTRIES.filter((e) => isLive(e, ctx)).sort((a, b) =>
        b.publishOn.localeCompare(a.publishOn),
    );
}

/** The first entry's day: the pre-launch state names it (R15). */
export function firstEntryDay(): IsoDay | null {
    const days = CHANGELOG_ENTRIES.map((e) => e.publishOn).sort();
    return days[0] ?? null;
}

/** "17 Oct 2026", as the list's date column writes it. */
export const entryDate = (day: IsoDay) =>
    formatDay(day, { month: "short", year: true });

/** "17 October", as the pre-launch line writes it. */
export const entryDayLong = (day: IsoDay) => formatDay(day, { month: "long" });

export function findEntry(slug: string): ChangelogEntry | undefined {
    return CHANGELOG_ENTRIES.find((e) => e.slug === slug);
}

/** What `/changelog` shows: its entries, or before the first one, the day it comes. */
export type ChangelogView =
    | { state: "entries"; entries: ChangelogEntry[] }
    | { state: "pre-launch"; firstDay: IsoDay | null };

export function changelogView(ctx: PublishContext): ChangelogView {
    const entries = liveEntries(ctx);
    return entries.length > 0
        ? { state: "entries", entries }
        : { state: "pre-launch", firstDay: firstEntryDay() };
}
