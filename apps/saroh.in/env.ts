import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

/**
 * Typed, validated environment for saroh.in (the marketing site).
 *
 * Access env through this module (`import { env } from "@/env"`) — never
 * `process.env`.
 *
 * `API_URL` is server-only, with one exception: next.config.js writes it
 * into the browser as `SAROH_API_URL`, so the header can ask the API's
 * get-session who is signed in (`lib/browser/session.ts`). Every other call
 * goes through this site's own /api routes.
 *
 * `NEXT_PUBLIC_ACCOUNTS_URL` is where "Sign in" goes — for people already
 * invited into a business while signup is still gated behind the waitlist
 * (#261). Unset, it is the production origin, as in every other app. Sign-up
 * (open mode) is the same origin's `/signup`.
 *
 * `NEXT_PUBLIC_LAUNCH_MODE` is the site's one launch switch (plan KTD-16):
 * `waitlist` sends every "start" call to action to /waitlist and says so;
 * `open` sends it to sign-up with the plan the visitor chose. Anything but
 * `open` is waitlist, so a missing or misspelled value never points visitors
 * at a sign-up that is still gated.
 *
 * `SITE_RELAY_SECRET` (server-only, 32+ characters, byte-identical to the
 * API's) signs the visitor's address into `x-saroh-relay` on /api/waitlist's
 * call (plan U30, `lib/waitlist-forward.ts`), so the API's rate limit counts
 * each visitor rather than this server. Development and test sign with the
 * API's fixed dev value; unset anywhere else, joins still go through but are
 * all counted as one, and an error is logged.
 *
 * `API_URL` also feeds the pricing pages (plan U24): `/pricing`, the plan
 * teasers and the free-plan line read `GET {API_URL}/public/pricing`. Unset,
 * they show the "Prices aren't available right now" placeholder.
 *
 * `PRICING_REVALIDATE_SECRET` (server-only, 32+ characters) is the shared
 * secret the API sends in `x-saroh-revalidate` when it calls
 * `POST /api/revalidate` after a pricing version is published or goes live
 * (KTD-10). The same value is set in the API. Unset, the hook refuses every
 * call and the pages refresh on their five-minute timer only.
 * `API_URL` also feeds the waitlist's launch offer
 * (`GET {API_URL}/public/waitlist/offer`). Unset, the page says the offer is
 * announced at launch. A production deployment refuses to build without it
 * (`next.config.js`): unset, every waitlist join is dropped, which went
 * unseen for two days after Gate W.
 *
 * `NEXT_PUBLIC_GA_MEASUREMENT_ID` turns Google Analytics on, and only on a
 * production deployment (`VERCEL_ENV`, a name kept from Vercel, which only
 * the production Worker's wrangler.jsonc sets to `production`): previews, local dev and the browser tests never load the tag,
 * even with the id in a local `.env`, so test runs never count as visitors
 * (they were most of GA's "visitors" until 5 Oct). `lib/ga.ts` decides.
 * Even there, GA loads only once a visitor accepts the cookie notice
 * (`app/site-tags.tsx`).
 *
 * `NEXT_PUBLIC_GOOGLE_ADS_ID` (`AW-…`) and `NEXT_PUBLIC_META_PIXEL_ID`
 * (digits) turn the advertising tags on (DEC-127), by the same rule: a
 * production deployment only, and only once a visitor accepts advertising
 * cookies in the notice. They are public ids, not secrets. Unset, nothing of
 * that platform's is loaded or sent. `NEXT_PUBLIC_GOOGLE_ADS_WAITLIST_LABEL`
 * and `NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL` are Google Ads' labels for the
 * two conversions; without a label Google Ads isn't told of that one
 * (`lib/tags.ts`).
 *
 * `RESOURCES_PREVIEW` (server-only, `1` or `true`) shows Resources pages and
 * changelog entries before their `publishOn` date (plan KTD-2), so a preview
 * deployment can be checked before the day. It is ignored on a production
 * deployment (`VERCEL_ENV=production`), whatever it is set to
 * (`lib/resources-context.ts`).
 *
 * `NEXT_PUBLIC_TEMPLATES` is the Templates gallery's switch (DEC-135): `on`
 * lets `/templates` and its pages be shown, from their `publishOn` day as
 * any Resources page; anything else, unset included, keeps them a 404 and
 * linked nowhere, whatever the date or `RESOURCES_PREVIEW` says. Read at
 * build. Unset counts as `on` only under `next dev`
 * (`lib/resources-context.ts`).
 *
 * `NEXT_PUBLIC_AI_APPS`, `NEXT_PUBLIC_ASK_AI`, `NEXT_PUBLIC_SOCIAL`,
 * `NEXT_PUBLIC_DEVELOPERS` and `NEXT_PUBLIC_DOCS` are the release switches
 * of plan 2026-11-13-002, by the same rule as `NEXT_PUBLIC_TEMPLATES`: `on`
 * shows that feature's pages and links (`/features/ai-apps`, …; `DOCS` says
 * docs.saroh.in is live), anything else hides them. Unset counts as `on`
 * only under `next dev`. One reader decides: `lib/feature-switches.ts`.
 * `NEXT_PUBLIC_WEBSITE_LIBRARY` is `/website-library`'s (DEC-228), by the
 * same rule.
 *
 * `NEXT_PUBLIC_CLAIM_*` are the claim switches (DEC-221): finer than a
 * release switch, each lets one claim the product can't back in production
 * yet be drawn (Saroh Social posting for you, Ask AI reading Stock, a plan
 * named beside Ask AI…). Same rule: `on` shows it, anything else hides it,
 * unset is on only under `next dev`, and a claim is off with its feature.
 * One reader decides: `claimsOff` in `lib/feature-switches.ts`.
 *
 * `NEXT_PUBLIC_WHATSAPP_CHAT` and `NEXT_PUBLIC_WHATSAPP_NUMBER` (digits
 * with the country code, no `+`) show the floating "Chat with us on
 * WhatsApp" button on the V2 pages (#1188). Both must be set, the switch to
 * `on`; anything else, unset included and under `next dev` too, shows
 * nothing. Production leaves them out until Saroh's own WhatsApp number is
 * connected (`components/shared/whatsapp/whatsapp-chat.tsx`).
 *
 * `NEXT_PUBLIC_DEMOS` shows "See a live demo" on the home, pricing and
 * solution heroes (#1191): `on` shows it; anything else, unset included and
 * under `next dev` too, shows nothing. Production leaves it out until the
 * demo script has made the demo businesses there. The button opens
 * `https://demo-salon.<NEXT_PUBLIC_SITES_DOMAIN>/book` (or `demo-gym`); the
 * domain is merchant sites' own, `saroh.app` when unset (`lib/demos.ts`).
 *
 * `SAROH_BUILT_ROUTES` is not set by anyone: `next.config.js` writes the
 * build's page routes into it (`routes.config.js`), so the Resources list links
 * only pages this build has. `SAROH_BUILT_AT` is written the same way: the
 * moment of the build, for what runs per request but must agree with pages
 * drawn at build time (`builtContext`). `SAROH_SEARCH_PAGES` is written the
 * same way: the /for/ publish list `search-pages.config.js` read from the
 * API before the build (DEC-193, `lib/search-pages.ts`).
 */
export const env = createEnv({
    client: {
        NEXT_PUBLIC_ACCOUNTS_URL: z.url().optional(),
        NEXT_PUBLIC_LAUNCH_MODE: z.enum(["waitlist", "open"]).optional(),
        NEXT_PUBLIC_TEMPLATES: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_AI_APPS: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_ASK_AI: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_SOCIAL: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_DEVELOPERS: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_DOCS: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_WEBSITE_LIBRARY: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_CLAIM_SOCIAL_POSTING: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_CLAIM_SHARE_EVERY_PLAN: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_CLAIM_ASK_AI_STOCK: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_CLAIM_ASK_AI_WEBSITE: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_CLAIM_ASK_AI_SOCIAL: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_CLAIM_ASK_AI_LANGUAGES: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_CLAIM_ASK_AI_PLANS: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_CLAIM_AI_APPS_PLANS: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_CLAIM_SITE_SHOP: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_CLAIM_SITE_TEST_RELEASES: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_CLAIM_SHARE_INSIGHTS: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_CLAIM_TOKEN_BILLING: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_WHATSAPP_CHAT: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_WHATSAPP_NUMBER: z
            .string()
            .regex(/^\d{8,15}$/)
            .optional(),
        NEXT_PUBLIC_DEMOS: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_SITES_DOMAIN: z
            .string()
            .regex(/^[a-z0-9.-]+$/)
            .optional(),
        NEXT_PUBLIC_GA_MEASUREMENT_ID: z
            .string()
            .regex(/^G-[A-Z0-9]+$/)
            .optional(),
        /** Advertising tags (DEC-127): public ids, off when unset. */
        NEXT_PUBLIC_GOOGLE_ADS_ID: z
            .string()
            .regex(/^AW-\d+$/)
            .optional(),
        NEXT_PUBLIC_GOOGLE_ADS_WAITLIST_LABEL: z
            .string()
            .regex(/^[A-Za-z0-9_-]+$/)
            .optional(),
        NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL: z
            .string()
            .regex(/^[A-Za-z0-9_-]+$/)
            .optional(),
        NEXT_PUBLIC_META_PIXEL_ID: z
            .string()
            .regex(/^\d{5,20}$/)
            .optional(),
        /**
         * PostHog (DEC-125): the project's PUBLIC key (`phc_…`) and its
         * address (the EU cloud when unset). Unset, nothing is loaded or
         * sent. The browser SDK is used for exceptions, and for session
         * replay when NEXT_PUBLIC_POSTHOG_REPLAY is "on" (off by default):
         * only after a visitor accepts the cookie notice, never for the team
         * or a browser that asks not to be tracked (`app/site-tags.tsx`).
         * NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE is optional: the share of those
         * visits recorded, from 0 to 1; unset, every one.
         */
        NEXT_PUBLIC_POSTHOG_KEY: z
            .string()
            .regex(/^phc_[A-Za-z0-9]+$/)
            .optional(),
        NEXT_PUBLIC_POSTHOG_HOST: z.url().optional(),
        NEXT_PUBLIC_POSTHOG_REPLAY: z.enum(["on", "off"]).optional(),
        /**
         * Page visits (DEC-160): which pages are opened and for how long,
         * off unless "on". Behind the same answer to the cookie notice as
         * the recording, and never for the team.
         */
        NEXT_PUBLIC_POSTHOG_ANALYTICS: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE: z
            .string()
            .regex(/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/)
            .optional(),
        /** Which environment this build is for (wrangler.jsonc, DEC-107). */
        NEXT_PUBLIC_VERCEL_ENV: z
            .enum(["development", "preview", "production"])
            .optional(),
    },
    server: {
        API_URL: z.url().optional(),
        SITE_RELAY_SECRET: z.string().min(32).optional(),
        PRICING_REVALIDATE_SECRET: z.string().min(32).optional(),
        /** Set by Next itself: "phase-production-build" while building. */
        NEXT_PHASE: z.string().optional(),
        VERCEL_ENV: z.enum(["production", "preview", "development"]).optional(),
        RESOURCES_PREVIEW: z.string().optional(),
        SAROH_BUILT_ROUTES: z.string().optional(),
        SAROH_BUILT_AT: z.string().optional(),
        SAROH_SEARCH_PAGES: z.string().optional(),
    },
    shared: {
        NODE_ENV: z.enum(["development", "test", "production"]).optional(),
    },
    runtimeEnv: {
        API_URL: process.env.API_URL,
        SITE_RELAY_SECRET: process.env.SITE_RELAY_SECRET,
        PRICING_REVALIDATE_SECRET: process.env.PRICING_REVALIDATE_SECRET,
        NEXT_PHASE: process.env.NEXT_PHASE,
        VERCEL_ENV: process.env.VERCEL_ENV,
        RESOURCES_PREVIEW: process.env.RESOURCES_PREVIEW,
        SAROH_BUILT_ROUTES: process.env.SAROH_BUILT_ROUTES,
        SAROH_BUILT_AT: process.env.SAROH_BUILT_AT,
        SAROH_SEARCH_PAGES: process.env.SAROH_SEARCH_PAGES,
        NODE_ENV: process.env.NODE_ENV,
        NEXT_PUBLIC_ACCOUNTS_URL: process.env.NEXT_PUBLIC_ACCOUNTS_URL,
        NEXT_PUBLIC_LAUNCH_MODE: process.env.NEXT_PUBLIC_LAUNCH_MODE,
        NEXT_PUBLIC_TEMPLATES: process.env.NEXT_PUBLIC_TEMPLATES,
        NEXT_PUBLIC_AI_APPS: process.env.NEXT_PUBLIC_AI_APPS,
        NEXT_PUBLIC_ASK_AI: process.env.NEXT_PUBLIC_ASK_AI,
        NEXT_PUBLIC_SOCIAL: process.env.NEXT_PUBLIC_SOCIAL,
        NEXT_PUBLIC_DEVELOPERS: process.env.NEXT_PUBLIC_DEVELOPERS,
        NEXT_PUBLIC_DOCS: process.env.NEXT_PUBLIC_DOCS,
        NEXT_PUBLIC_WEBSITE_LIBRARY: process.env.NEXT_PUBLIC_WEBSITE_LIBRARY,
        NEXT_PUBLIC_CLAIM_SOCIAL_POSTING:
            process.env.NEXT_PUBLIC_CLAIM_SOCIAL_POSTING,
        NEXT_PUBLIC_CLAIM_SHARE_EVERY_PLAN:
            process.env.NEXT_PUBLIC_CLAIM_SHARE_EVERY_PLAN,
        NEXT_PUBLIC_CLAIM_ASK_AI_STOCK:
            process.env.NEXT_PUBLIC_CLAIM_ASK_AI_STOCK,
        NEXT_PUBLIC_CLAIM_ASK_AI_WEBSITE:
            process.env.NEXT_PUBLIC_CLAIM_ASK_AI_WEBSITE,
        NEXT_PUBLIC_CLAIM_ASK_AI_SOCIAL:
            process.env.NEXT_PUBLIC_CLAIM_ASK_AI_SOCIAL,
        NEXT_PUBLIC_CLAIM_ASK_AI_LANGUAGES:
            process.env.NEXT_PUBLIC_CLAIM_ASK_AI_LANGUAGES,
        NEXT_PUBLIC_CLAIM_ASK_AI_PLANS:
            process.env.NEXT_PUBLIC_CLAIM_ASK_AI_PLANS,
        NEXT_PUBLIC_CLAIM_AI_APPS_PLANS:
            process.env.NEXT_PUBLIC_CLAIM_AI_APPS_PLANS,
        NEXT_PUBLIC_CLAIM_SITE_SHOP: process.env.NEXT_PUBLIC_CLAIM_SITE_SHOP,
        NEXT_PUBLIC_CLAIM_SITE_TEST_RELEASES:
            process.env.NEXT_PUBLIC_CLAIM_SITE_TEST_RELEASES,
        NEXT_PUBLIC_CLAIM_SHARE_INSIGHTS:
            process.env.NEXT_PUBLIC_CLAIM_SHARE_INSIGHTS,
        NEXT_PUBLIC_CLAIM_TOKEN_BILLING:
            process.env.NEXT_PUBLIC_CLAIM_TOKEN_BILLING,
        NEXT_PUBLIC_WHATSAPP_CHAT: process.env.NEXT_PUBLIC_WHATSAPP_CHAT,
        NEXT_PUBLIC_WHATSAPP_NUMBER: process.env.NEXT_PUBLIC_WHATSAPP_NUMBER,
        NEXT_PUBLIC_DEMOS: process.env.NEXT_PUBLIC_DEMOS,
        NEXT_PUBLIC_SITES_DOMAIN: process.env.NEXT_PUBLIC_SITES_DOMAIN,
        NEXT_PUBLIC_GA_MEASUREMENT_ID:
            process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID,
        NEXT_PUBLIC_GOOGLE_ADS_ID: process.env.NEXT_PUBLIC_GOOGLE_ADS_ID,
        NEXT_PUBLIC_GOOGLE_ADS_WAITLIST_LABEL:
            process.env.NEXT_PUBLIC_GOOGLE_ADS_WAITLIST_LABEL,
        NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL:
            process.env.NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL,
        NEXT_PUBLIC_META_PIXEL_ID: process.env.NEXT_PUBLIC_META_PIXEL_ID,
        NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
        NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
        NEXT_PUBLIC_POSTHOG_REPLAY: process.env.NEXT_PUBLIC_POSTHOG_REPLAY,
        NEXT_PUBLIC_POSTHOG_ANALYTICS:
            process.env.NEXT_PUBLIC_POSTHOG_ANALYTICS,
        NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE:
            process.env.NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE,
        NEXT_PUBLIC_VERCEL_ENV: process.env.NEXT_PUBLIC_VERCEL_ENV,
    },
    emptyStringAsUndefined: true,
    skipValidation: !!process.env.SKIP_ENV_VALIDATION,
});
