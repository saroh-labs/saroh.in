/**
 * Typed registry of known feature-flag keys.
 *
 * Callers reference flags through `FlagKey.ORG_AUTHORIZATION` rather than raw
 * strings, so a typo is a compile error and the set of live flags is
 * discoverable in one place. The string values are the persisted `key` on the
 * FeatureFlag / FeatureFlagOverride rows.
 */
export const FlagKey = {
    /** Stage 1 org-authorization switch (ADR-001). */
    ORG_AUTHORIZATION: "ORG_AUTHORIZATION",

    /**
     * Per-module Saroh-side rollout switches (ADR-003). These are the *rollout*
     * gate only — the emergency/gradual kill switch Saroh controls — and are
     * deliberately distinct from an Organization *enabling* a module (an
     * installation record) and from *entitlement* (commercial rights). A module
     * is available only when its rollout flag is on AND the Organization has
     * enabled it AND entitlement AND authorization all pass. Default false, so
     * modules dark-roll out (see the modular-capabilities plan, Task 9).
     */
    MODULE_WEBSITE: "MODULE_WEBSITE",
    MODULE_CRM: "MODULE_CRM",
    MODULE_APPOINTMENTS: "MODULE_APPOINTMENTS",
    MODULE_COURSES: "MODULE_COURSES",
    /**
     * Class packs became their own module in round 2 (E12, default 44). The
     * `class-packs-module` backfill registers this flag with Appointments'
     * value, so no business that sold packs under Appointments loses them.
     */
    MODULE_CLASS_PACKS: "MODULE_CLASS_PACKS",
    MODULE_COMMERCE: "MODULE_COMMERCE",
    MODULE_PAYMENTS: "MODULE_PAYMENTS",
    MODULE_COMMUNICATIONS: "MODULE_COMMUNICATIONS",
    MODULE_AUTOMATIONS: "MODULE_AUTOMATIONS",
    MODULE_INSIGHTS: "MODULE_INSIGHTS",

    /**
     * The public shop on merchant sites (round-2 G11): `/shop`, the product
     * pages, the Product grid's live reads and the "Sells from" setting.
     * Off hides all of it. It stays off until the bag and checkout (G13)
     * ship, so no product page goes live without a way to order.
     */
    SITE_SHOP: "SITE_SHOP",

    /**
     * Posting to a customer's account thread (round-2 D17, then F4's Reply).
     * The thread is A13's, so this stays off until A13 is live in
     * production; with it off, sending an invoice offers email alone and
     * never the thread. Read in `communications/account-thread.ts`.
     */
    ACCOUNT_THREAD: "ACCOUNT_THREAD",

    /**
     * Autopay through a business's Razorpay account (round-2 D19). The
     * adapter can set up, charge and cancel mandates, but a business is
     * offered autopay through Razorpay only while this is on. It stays off
     * in production until a Razorpay test-mode run has authorised a
     * mandate and settled a charge (waves plan, boundary 6). Reading,
     * charging and cancelling a mandate already made never wait on it.
     */
    RAZORPAY_AUTOPAY: "RAZORPAY_AUTOPAY",

    /**
     * Pay links on the business's own address (DEC-069, R9): off, every
     * pay link is `saroh.app/pay/…` as before; on, `<its site>/pay/…`
     * (`invoices/pay-link-url.ts`, `payLinkUrlFor`). It goes on only once
     * the renderer serves `/pay` on a tenant host (plan L6) in production.
     */
    PAY_LINK_ON_SITE: "PAY_LINK_ON_SITE",

    /**
     * Test releases (DEC-071): making, sharing and going live with a frozen
     * version of a site, and serving it on its test host. Per business, off
     * by default. Its seven readers, once the plan's units land: the release
     * endpoints (404 when off), the test-host lookup (404 when off, so it is
     * also the host's kill switch), the scheduled go-live endpoint, the
     * "Website goes live" row in each person's alerts (T10), the editor's
     * Test releases panel, the "Publishing needs approval" settings row, and
     * the API turning that setting on (409 when off, T9: with no releases,
     * nothing but an owner's override could go live). A go-live already
     * scheduled still runs with it off.
     * Deleted with those readers one release after it is on for everyone.
     */
    SITE_TEST_RELEASES: "SITE_TEST_RELEASES",

    /**
     * Changing a business's web address (DEC-069, plan L2): off, the owner
     * can't change it (`PUT organizations/:id/web-address` answers 403) and
     * Settings shows no Change button. Two readers: that endpoint, and the
     * read's `canChange` (`organizations/web-address.service.ts`). It goes
     * on only once the renderer forwards an old address (plan L3) in
     * production, first for one business, then for everyone.
     */
    WEB_ADDRESS_CHANGE: "WEB_ADDRESS_CHANGE",

    /**
     * The plans catalogue's kill switch (OQ-4): on, a module the business's
     * plan doesn't include is unavailable (module availability's plan gate,
     * U12), and the catalogue's limits and locks are enforced and its limit
     * notices sent (`MeteringService`, U13). Off, the catalogue still
     * answers every read (`GET …/billing/access` with its usage, the limits
     * `EntitlementService` has always enforced) but locks nothing new.
     * Readers: module availability, `MeteringService` (every metered write
     * and switch) and the `plan.limit.notice` handler.
     */
    PLAN_ENFORCEMENT: "PLAN_ENFORCEMENT",

    /**
     * Looks on merchant sites (DEC-172, KD12): Folio, Quiet and Live.
     * Off, a style save can't set or change a look and a new site starts
     * Classic; keeping a look a site already has, and going back to
     * Classic, always work. On only in the development environment
     * (saroh.io) until the owner says otherwise; production stays off,
     * globally and per business. Three readers, all in
     * `sites/site-looks.ts`: style saves, site creation and the editor's
     * `looksAvailable`. The renderer never reads it.
     */
    SITE_LOOKS: "SITE_LOOKS",

    /**
     * WhatsApp sign-in codes for a business's customers (DEC-196), sent by
     * Saroh and paid from the business's messaging balance. Off for everyone
     * until the full rollout; the owner turns it on per business in admin's
     * Flags. Off, site sign-in never offers it and refuses its requests and
     * checks, and the business can't switch its ACCOUNT codes on. Email
     * codes never ask it. Readers: `site-accounts/phone-sign-in.service.ts`
     * and `messaging/verification.service.ts` (`setEnabled`).
     */
    CUSTOMER_PHONE_CODES: "CUSTOMER_PHONE_CODES",

    /**
     * A verified phone on every Saroh account (DEC-196), once WhatsApp and
     * SMS are fully rolled out. Platform-wide: read with no organization, so
     * only the global default counts. Off, the phone stays optional. On,
     * sign-in and sign-up stop at accounts' "Add your phone" step for an
     * account with no verified phone; while phone codes can't be sent the
     * step lets them through and asks again next time. One reader:
     * `account-phone/account-phone.service.ts` (`options().required`).
     */
    PHONE_REQUIRED_FOR_ACCOUNTS: "PHONE_REQUIRED_FOR_ACCOUNTS",

    /**
     * Which sender Saroh's WhatsApp messages go through (owner, 24 Nov).
     * Platform-wide: read with no organization. On, Meta's Cloud API
     * (DEC-213); off or unset, MSG91. Asked on every send, so it switches
     * at once. Matters only where `MESSAGING_PROVIDER=meta`; otherwise
     * everything is MSG91 already. SMS and the OTP widget stay on MSG91.
     * One reader: `messaging/providers/messaging-provider.factory.ts`.
     */
    WHATSAPP_VIA_META: "WHATSAPP_VIA_META",

    /**
     * Taking payment through a business's own Stripe account (DEC-208).
     * Off for everyone until a Stripe test-mode run has paid, refunded and
     * cancelled through the checkout window. Off, Stripe can't be connected,
     * and a business already connected can't take payment online through it
     * ("can't take payment online right now"), as for any provider that's
     * down. Webhooks and refunds of payments already taken never ask it.
     * Readers: the Stripe adapter's `rolloutFlag`, asked by
     * `PaymentsService.connectProvider` and its intent core.
     */
    STRIPE_PAYMENTS: "STRIPE_PAYMENTS",

    /**
     * Saroh's own plans abroad (stage 9, DEC-211): a Global business may buy
     * Grow or Pro in US dollars by card. On in local development and on the
     * development environment, off in production until the owner opens it.
     * Off, every purchase from a Global business is the same refusal as
     * before (`saroh-billing-unavailable`); leaving, moving to Free and
     * editing its billing profile stay open to one already paying.
     * Readers: `SarohBillsService` (every Saroh billing entry point) and
     * `GET /billing/offered`, which the workspace asks before it shows plans.
     */
    SAROH_BILLING_GLOBAL: "SAROH_BILLING_GLOBAL",

    /**
     * Saroh billing by autopay tokens (U3, billing map): new Saroh checkouts
     * collect by Razorpay tokens and Saroh's own bills, not Razorpay
     * Subscriptions. Off everywhere by default; read as the global value.
     * Readers: catalogue publish (`catalogue-writes.service.ts`, no provider
     * plans while no SUBSCRIPTIONS subscription is live in the edition), the
     * token checkout and the token adapter.
     */
    SAROH_BILLING_TOKENS: "SAROH_BILLING_TOKENS",

    /**
     * Emergency stop for Saroh's own renewal charges (billing map U8, R38).
     * Off (the default everywhere): no renewal order or debit is made and
     * every renewal is a bill to pay with a pay link (`KILL_SWITCH`); a
     * charge already claimed is left to its look-up. Read per business,
     * before any provider call. Readers: the renewal freeze, the T-2 charge
     * step, PREPARE and DEBIT (`billing/tokens/renewal*.ts`).
     */
    SAROH_BILLING_TOKEN_CHARGES: "SAROH_BILLING_TOKEN_CHARGES",

    /**
     * Choosing a website template (DEC-216, DEC-135): the API half of the
     * workspace's `NEXT_PUBLIC_TEMPLATES`. On in local development, CI and
     * the development environment; off in production until MCP testing
     * ends. Off, an AI app's `create_site_from_template` starts from the
     * kind's default template whatever it asked for, and `list_templates`
     * says templates aren't chosen yet. Readers: `mcp/tools/site.tools.ts`.
     */
    SITE_TEMPLATE_CHOICE: "SITE_TEMPLATE_CHOICE",

    /**
     * The public API's kill switches (plan 2026-11-10-001), one per surface,
     * each off for everyone until the release turns it on (U18); a business's
     * override turns one on or off for it alone. Off, that surface answers
     * 404. Global's keys and webhooks are held back by the plan gate, not
     * here. Readers so far: `api-keys/api-keys.service.ts` (making or rolling
     * a secret or publishable key). The surfaces' own guards come in U6–U13.
     */
    API_MCP: "API_MCP",
    API_SECRET: "API_SECRET",
    API_STOREFRONT: "API_STOREFRONT",
    API_WEBHOOKS: "API_WEBHOOKS",

    /**
     * Ask AI (DEC-220): the rollout switch, off for everyone until the owner
     * opens it, a business's override first (Saroh's own test business).
     * Not the Saroh-wide halt: that is an AI setting the spend alarm sets,
     * checked before this and ignoring overrides. Not `API_MCP` either, so
     * switching off outside AI apps leaves Ask AI alone, and the reverse.
     * Readers: none yet; the AI module asks it at turn start, before every
     * provider round and at Confirm (plan 2026-11-13-001, U3–U5).
     */
    ASK_AI: "ASK_AI",

    /**
     * Saroh Social (plan saroh-social 2026-11-18-001): connecting
     * Instagram, a Facebook Page and Threads, and posts Saroh publishes to
     * them. Off for everyone until the owner opens it, a business's
     * override first (Saroh's own). Not a registry module: free Share
     * stays under Website on every plan, and the plan gate is the
     * catalogue's `social` row. Off, every Social route answers 404 and
     * scheduled posts wait; nothing already posted is touched. Readers:
     * `social/access/social-access.ts`.
     */
    MODULE_SOCIAL: "MODULE_SOCIAL",
    /**
     * Google Calendar sync and Meet links (#1047, #1048): off for everyone
     * until the owner opens it, a business's override first. Off, connecting
     * is refused, `calendar.sync` and `calendar.busy` do nothing, and slots
     * ignore Google. Readers: `calendar-sync/calendar-connect.service.ts`,
     * `calendar-sync/calendar-sync.handler.ts`,
     * `calendar-sync/calendar-busy.handler.ts`.
     */
    GOOGLE_CALENDAR: "GOOGLE_CALENDAR",
    /**
     * Google Calendar push notifications: Google tells Saroh when a
     * person's calendar changes and their busy times are read at once,
     * beside the 10-minute read. Only means anything where
     * `GOOGLE_CALENDAR` is on. Off, Saroh opens no channel at Google, the
     * notification address answers 200 and does nothing, and the next busy
     * read closes any channel left open. Readers:
     * `calendar-sync/calendar-busy.handler.ts`,
     * `calendar-sync/calendar-watch.ts`.
     */
    GOOGLE_CALENDAR_PUSH: "GOOGLE_CALENDAR_PUSH",
} as const;

export type FlagKey = (typeof FlagKey)[keyof typeof FlagKey];

/** All registered flag keys, for iteration / validation. */
export const FLAG_KEYS: FlagKey[] = Object.values(FlagKey);

const KEY_SET: ReadonlySet<string> = new Set(FLAG_KEYS);

/** True when `key` is a known, registered flag key. */
export function isKnownFlagKey(key: string): key is FlagKey {
    return KEY_SET.has(key);
}

/**
 * What each flag is for, who owns it, and when it should go (admin console
 * U10, R16). A flag is a debt: it forks behaviour until someone removes it.
 * Every registered key must say why it exists and by when it will be
 * reviewed for deletion — `flags.spec.ts` fails a key that does not, so a
 * flag cannot be added without a plan to take it away.
 */
/**
 * What kind of release a flag is, for the console's grouped list: a module's
 * rollout switch, a one-off feature, a kill switch kept for safety, or a
 * migration between two code paths.
 */
export type FlagGroup = "module" | "feature" | "safety" | "migration";

export interface FlagMetadata {
    /**
     * The name a business sees for what this flag controls ("Payments",
     * "Shop on your website"), so staff can find the release a merchant
     * names. A module's is its label, so the two cannot drift.
     */
    shownAs: string;
    group: FlagGroup;
    /** What turning it on does, in a sentence an operator can act on. */
    purpose: string;
    /** Who decides when it changes — a role, not a person. */
    owner: string;
    /** ISO date by which it is reviewed for deletion. */
    reviewBy: string;
    /** What has to be true before it can be deleted. */
    removeWhen: string;
}

const MODULE_ROLLOUT = (label: string): FlagMetadata => ({
    shownAs: label,
    group: "module",
    purpose: `Makes the ${label} module available to a business that has switched it on. Off hides it everywhere, whatever the business chose.`,
    owner: "Release manager",
    reviewBy: "2027-03-31",
    removeWhen: `${label} is on for every business on every instance and has needed no kill switch for a release.`,
});

const API_SURFACE = (shownAs: string, what: string): FlagMetadata => ({
    shownAs,
    group: "safety",
    purpose: `The kill switch for ${what}. Turn it on only after the release's security checks, Cloudflare rules and pentests have passed; off, that surface answers not found and its tab is hidden.`,
    owner: "Release manager",
    reviewBy: "2027-06-30",
    removeWhen: `${shownAs} has been on for every business on every instance for a release with no need to switch it off.`,
});

export const FLAG_METADATA: Record<FlagKey, FlagMetadata> = {
    ORG_AUTHORIZATION: {
        shownAs: "Team roles",
        group: "migration",
        purpose:
            "Authorizes a store's staff through the business's own roles (ADR-001). Off keeps the older per-store owner and staff checks.",
        owner: "Platform owner",
        reviewBy: "2026-12-31",
        removeWhen:
            "Every instance runs with it on and the fallback path has been deleted from the code.",
    },
    MODULE_WEBSITE: MODULE_ROLLOUT("Website"),
    MODULE_CRM: MODULE_ROLLOUT("CRM"),
    MODULE_APPOINTMENTS: MODULE_ROLLOUT("Bookings"),
    MODULE_COURSES: MODULE_ROLLOUT("Courses"),
    MODULE_CLASS_PACKS: MODULE_ROLLOUT("Class packs"),
    MODULE_COMMERCE: MODULE_ROLLOUT("Commerce"),
    MODULE_PAYMENTS: MODULE_ROLLOUT("Payments"),
    MODULE_COMMUNICATIONS: MODULE_ROLLOUT("Communications"),
    MODULE_AUTOMATIONS: MODULE_ROLLOUT("Automations"),
    MODULE_INSIGHTS: MODULE_ROLLOUT("Insights"),
    SITE_SHOP: {
        shownAs: "Shop on your website",
        group: "feature",
        purpose:
            "Opens the shop on a business's website: /shop, product pages and the Sells from setting. Turn it on only once the bag and checkout (G13) have shipped; off hides the shop everywhere.",
        owner: "Release manager",
        reviewBy: "2027-01-31",
        removeWhen:
            "The bag and checkout are live, the shop is on for every business on every instance, and it has needed no kill switch for a release.",
    },
    ACCOUNT_THREAD: {
        shownAs: "Messages in the customer account",
        group: "feature",
        purpose:
            "Lets Saroh post to a customer's account thread on the business's site: an invoice sent or reminded about, and later Home's Reply. Turn it on only once the message thread (A13) and its notify job (A14) are live in production; off, invoices go by email alone.",
        owner: "Release manager",
        reviewBy: "2027-01-31",
        removeWhen:
            "The account thread is live on every instance and has needed no kill switch for a release.",
    },
    RAZORPAY_AUTOPAY: {
        shownAs: "Autopay",
        group: "feature",
        purpose:
            "Offers autopay (UPI Autopay, card or bank eMandate) to the customers of a business that takes payments through Razorpay. Turn it on only after a Razorpay test-mode run has authorised a mandate and settled one charge; off, no autopay is set up or charged through Razorpay (renewals are invoiced with a pay link, as before autopay), while mandates already made can still be cancelled.",
        owner: "Release manager",
        reviewBy: "2027-01-31",
        removeWhen:
            "Razorpay autopay has run in production on every instance for a release and has needed no kill switch.",
    },
    PAY_LINK_ON_SITE: {
        shownAs: "Pay links on your web address",
        group: "feature",
        purpose:
            "Issues pay links on the business's own web address (its custom domain, else its saroh.app address) instead of saroh.app/pay. Turn it on only after the renderer serves pay pages on a business's address in production; off, every link is on saroh.app, and links already sent keep working either way.",
        owner: "Release manager",
        reviewBy: "2027-01-31",
        removeWhen:
            "It has been on for every business on every instance for a release, and the apex-only link functions have been removed.",
    },
    SITE_TEST_RELEASES: {
        shownAs: "Test releases",
        group: "feature",
        purpose:
            "Lets a business make test releases of its website: a frozen version on a test address, shared by link, that it can then put live now or at a set time, and the Publishing needs approval setting. Off hides all of it and the test address answers not found; a go-live already scheduled still runs. Turn it on only once the API that keeps test releases out of version history has been live for a release.",
        owner: "Release manager",
        reviewBy: "2027-03-31",
        removeWhen:
            "Test releases are on for every business on every instance, have needed no kill switch for a release, and the flag's seven readers (release endpoints, test-host lookup, scheduling, the Website alert row, the editor panel, the settings row and the setting's own write) have been removed.",
    },
    PLAN_ENFORCEMENT: {
        shownAs: "Plan limits",
        group: "safety",
        purpose:
            "Applies the plans catalogue: a module the business's plan doesn't include is unavailable, and the plan's limits are enforced. Turn it on only after the grandfather backfill has run on that instance; off, nothing new is locked or refused (the kill switch).",
        owner: "Release manager",
        reviewBy: "2027-06-30",
        removeWhen:
            "The catalogue has been enforced for every business on every instance for a release with no need to switch it off, and its readers no longer ask it.",
    },
    SITE_LOOKS: {
        shownAs: "Website looks",
        group: "feature",
        purpose:
            "Lets a business choose a look for its website (Folio, Quiet or Live) in Website › Style, and starts its new sites in its industry's look. On only in the development environment until the owner says so; off, no look can be set or changed and new sites start Classic, while a site that has a look keeps it and can always go back to Classic.",
        owner: "Release manager",
        reviewBy: "2027-03-31",
        removeWhen:
            "Every site has chosen a look or Classic is retired, the looks have been on for every business on every instance for a release, and the three readers in site-looks.ts no longer ask it.",
    },
    CUSTOMER_PHONE_CODES: {
        shownAs: "WhatsApp sign-in codes",
        group: "feature",
        purpose:
            "Lets a business's customers sign in on its website with a WhatsApp code that Saroh sends and the business's messaging balance pays for. Does nothing for now: Saroh sends no codes on a business's behalf (DEC-197), whatever this says. Later, turn it on per business the owner approves; off, its website offers email codes only, refuses WhatsApp code requests, and the business can't switch sign-in codes on in Messaging. Email codes are never affected.",
        owner: "Release manager",
        reviewBy: "2027-03-31",
        removeWhen:
            "WhatsApp sign-in codes are open to every business on every instance, have needed no kill switch for a release, and the two readers no longer ask it.",
    },
    PHONE_REQUIRED_FOR_ACCOUNTS: {
        shownAs: "Phone required on Saroh accounts",
        group: "feature",
        purpose:
            "Asks every Saroh account with no verified phone to add one before it goes on: after sign-up, and at its next sign-in. Platform-wide: set the global default, not a business. Turn it on once WhatsApp and SMS codes are fully rolled out; off, the phone stays optional. While phone codes can't be sent, nobody is held at the step.",
        owner: "Platform owner",
        reviewBy: "2027-06-30",
        removeWhen:
            "It has been on everywhere for a release and the phone is simply part of sign-up, with the step's one reader asking no flag.",
    },
    WHATSAPP_VIA_META: {
        shownAs: "WhatsApp through Meta",
        group: "safety",
        purpose:
            "Picks the sender for Saroh's WhatsApp messages, sign-in codes included. Platform-wide: set the global default, not a business. On, they go straight through Meta's Cloud API; off, through MSG91. Takes effect on the next message, no redeploy. Only on an API where Meta is set up (MESSAGING_PROVIDER=meta); elsewhere everything is MSG91 whatever this says. SMS always goes through MSG91.",
        owner: "Platform owner",
        reviewBy: "2027-03-31",
        removeWhen:
            "Meta has sent every WhatsApp message for a release with no switch back, and MSG91's WhatsApp path is removed.",
    },
    WEB_ADDRESS_CHANGE: {
        shownAs: "Change web address",
        group: "feature",
        purpose:
            "Lets a business's owner change its web address in Settings; the old address forwards for 90 days and stays held for the business. Turn it on only once the renderer forwards an old address in production, first for one business; off, the address can't be changed and no Change button shows.",
        owner: "Release manager",
        reviewBy: "2027-03-31",
        removeWhen:
            "Changing the address has been on for every business on every instance for a release, and its two readers (the change endpoint and the read's canChange) no longer ask it.",
    },
    STRIPE_PAYMENTS: {
        shownAs: "Stripe payments",
        group: "feature",
        purpose:
            "Lets a Global business connect its own Stripe account and take card payments through it. Turn it on only after a Stripe test-mode run has taken, refunded and cancelled a payment through the checkout window; off, Stripe can't be connected and a connected business can't take payment online through it, while webhooks and refunds of payments already taken still work.",
        owner: "Release manager",
        reviewBy: "2027-03-31",
        removeWhen:
            "Stripe payments have been on for every Global business for a release and needed no kill switch, and the adapter's rolloutFlag is removed.",
    },
    SAROH_BILLING_GLOBAL: {
        shownAs: "Saroh plans abroad",
        group: "feature",
        purpose:
            "Lets a Global business buy Saroh's paid plans in US dollars by card through Saroh's Razorpay account (DEC-211). Turn it on in production only once Razorpay has confirmed USD renewals, the purpose code is set, the CA's export wording and LUT are in the API's settings, the Global invoice prefix is set and the Global catalogue is published; off, Global stays Free-only and a business already paying can still leave or move to Free.",
        owner: "Owner",
        reviewBy: "2027-03-31",
        removeWhen:
            "Saroh's plans have been on for every Global business for a release, and SarohBillsService no longer asks it.",
    },
    SAROH_BILLING_TOKENS: {
        shownAs: "Saroh billing by autopay tokens",
        group: "migration",
        purpose:
            "New Saroh checkouts collect by Razorpay tokens and Saroh's pay page, not Razorpay Subscriptions. Renewals and webhooks follow each subscription's collection, so turning it off never strands a business already paying by token. Readers: catalogue publish (no provider plans), the token checkout and the token adapter (checked before reading keys).",
        owner: "Owner",
        reviewBy: "2027-06-30",
        removeWhen:
            "U12 has shipped and no subscription is on the Subscriptions collection.",
    },
    SAROH_BILLING_TOKEN_CHARGES: {
        shownAs: "Saroh autopay renewal charges",
        group: "safety",
        purpose:
            "Emergency stop for Saroh's own renewal charges. Off: no renewal order or debit is created; every renewal becomes a bill to pay with a pay link. A charge already claimed is left to LOOK. Checkout, pay links and refunds keep working. Readers: the renewal freeze, the T-2 charge step, PREPARE and DEBIT.",
        owner: "Owner",
        reviewBy: "2027-06-30",
        removeWhen:
            "Token renewals have run a full release with no need to stop them.",
    },
    SITE_TEMPLATE_CHOICE: {
        shownAs: "Website templates",
        group: "feature",
        purpose:
            "Lets an AI app start a website from the template it chose (DEC-216). Turn it on in production with the workspace's NEXT_PUBLIC_TEMPLATES, once MCP testing ends; off, an AI app's new site starts from the default template for what the business is, as the workspace's does.",
        owner: "Owner",
        reviewBy: "2027-03-31",
        removeWhen:
            "Templates have been on in production for a release, NEXT_PUBLIC_TEMPLATES is gone, and site.tools.ts no longer asks it.",
    },
    API_MCP: API_SURFACE(
        "AI apps (MCP)",
        "AI assistants connecting to a business over MCP",
    ),
    API_SECRET: API_SURFACE(
        "API keys",
        "the secret-key API (/v1) and making secret keys",
    ),
    API_STOREFRONT: API_SURFACE(
        "Website API keys",
        "the read-only API a business's own website calls with a publishable key, and making those keys",
    ),
    API_WEBHOOKS: API_SURFACE(
        "Webhooks",
        "webhooks to a business's own systems",
    ),
    ASK_AI: {
        shownAs: "Ask AI",
        group: "feature",
        purpose:
            "Lets a business on a paying plan ask Ask AI about its own data and get drafts to confirm (DEC-220). Turn it on for Saroh's own test business first; for merchants on Anthropic's standard API terms (no training, up to 30 days' retention, disclosed in the privacy policy, DEC-287); off, Ask AI says \"Ask AI isn't available right now\" and its button stays, history is still readable, and nothing is counted.",
        owner: "Owner",
        reviewBy: "2027-06-30",
        removeWhen:
            "Ask AI has been on for every paying business on every instance for a release with no need to switch it off, and the AI module no longer asks it (the Saroh-wide halt stays).",
    },
    MODULE_SOCIAL: {
        shownAs: "Saroh Social",
        group: "module",
        purpose:
            "Makes the Saroh Social module available: a business with it on its plan connects Instagram, a Facebook Page and Threads and Saroh posts for it. Turn it on for Saroh's own business first, once Meta's keys are set on the instance; off, Social's routes answer not found and scheduled posts wait until it is on again.",
        owner: "Owner",
        reviewBy: "2027-06-30",
        removeWhen:
            "Saroh Social has been on for every business on every instance for a release with no need to switch it off.",
    },
    GOOGLE_CALENDAR: {
        shownAs: "Google Calendar",
        group: "feature",
        purpose:
            "Lets a person who takes bookings connect their own Google Calendar: bookings copied to it with the customer invited, busy times there blocking their slots, and Google Meet links for online sessions (#1047, #1048). Turn it on for Saroh's own test business first, once the Google client and CALENDAR_ENC_KEY are set; off, connecting is refused, nothing is sent to or read from Google, and slots ignore it. Connections already made stay, and work again when it is back on.",
        owner: "Owner",
        reviewBy: "2027-06-30",
        removeWhen:
            "Google Calendar has been on for every business on every instance for a release with no need to switch it off, and the calendar-sync module no longer asks it.",
    },
    GOOGLE_CALENDAR_PUSH: {
        shownAs: "Google Calendar instant busy times",
        group: "feature",
        purpose:
            "Has Google tell Saroh the moment a connected person's calendar changes, so their busy times block slots within seconds instead of at the next 10-minute read. It only does anything where Google Calendar is on. Turn it on for Saroh's own test business first, once Google can reach the API's notification address. Off, Saroh asks Google for no notifications, ignores any that arrive, and busy times are read every 10 minutes as before.",
        owner: "Owner",
        reviewBy: "2027-06-30",
        removeWhen:
            "Instant busy times have been on for every business with Google Calendar on every instance for a release with no need to switch them off.",
    },
};
