import { config as loadEnvFiles } from "dotenv";
import { z } from "zod";

import { TRUST_PROXY_MODES } from "./common/trust-proxy";

/**
 * Typed, validated environment for api.saroh.in (NestJS).
 *
 * NOTE: @t3-oss/env-core is ESM-only (`"type": "module"`, exports-map only),
 * which does not resolve/emit cleanly from this CommonJS Nest app. We therefore
 * validate with zod directly here — same contract as t3-env: values are parsed
 * once at import time, empty strings are treated as undefined, and a
 * missing/invalid required variable throws a clear error listing exactly what
 * is wrong. The Next apps use @t3-oss/env-nextjs (ESM/bundler-friendly).
 *
 * Validation runs at import time, before Nest bootstraps. Nest's ConfigModule
 * loads the same files at `NestFactory.create` time, but that is too late for
 * this module, so we mirror its `envFilePath` order here (real process.env
 * always wins — dotenv never overrides already-set vars).
 *
 * Canonical Better Auth names only: `BETTER_AUTH_SECRET` must be byte-identical
 * to the value the session-validating apps use, or session validation fails.
 */
loadEnvFiles({ path: [".env.local", ".env"] });

const envSchema = z.object({
    NODE_ENV: z
        .enum(["development", "test", "production"])
        .default("development"),
    PORT: z.coerce.number().default(3333),
    // Which proxies may say who the client is (`src/common/trust-proxy.ts`):
    // the request's IP — every rate limiter's key — is the first address in
    // `X-Forwarded-For` that is not one of them. `cloudflare` (default):
    // Cloudflare's edge plus the private network, for Cloudflare → Traefik on
    // Coolify, and portless locally. `private`: a proxy in front, no CDN.
    // `none`: the API is reached directly (`dev:app`, a bare port).
    TRUST_PROXY: z.enum(TRUST_PROXY_MODES).default("cloudflare"),

    // Data (REQUIRED — the one true prerequisite; the api cannot serve any
    // request without a database).
    DATABASE_URL: z.url(),
    // Auth secret: REQUIRED in production, OPTIONAL elsewhere. When unset in
    // dev/test the @saroh/auth layer (resolveAuthSecret) supplies a fixed,
    // insecure dev fallback with a warning, so a fresh clone boots with just
    // DATABASE_URL. Must be byte-identical across the api + session-validating
    // apps in any shared environment.
    BETTER_AUTH_SECRET: z.string().min(1).optional(),
    BETTER_AUTH_URL: z.url().optional(),
    BETTER_AUTH_TRUSTED_ORIGINS: z.string().optional(),
    // Global's development domain, on the development API only (DEC-204). It
    // stays out of the repo, which is public; `@saroh/edition` reads it.
    GLOBAL_DEV_DOMAIN: z.string().optional(),

    // OAuth providers (optional — email/password works without them).
    AUTH_GITHUB_ID: z.string().optional(),
    AUTH_GITHUB_SECRET: z.string().optional(),
    // The Global instance's own GitHub app (one callback per app, KTD5).
    // Without both, GitHub is off on Global.
    AUTH_GITHUB_GLOBAL_ID: z.string().optional(),
    AUTH_GITHUB_GLOBAL_SECRET: z.string().optional(),
    AUTH_GOOGLE_ID: z.string().optional(),
    AUTH_GOOGLE_SECRET: z.string().optional(),

    // CORS + links.
    CORS_ORIGIN: z.string().optional(),
    APP_URL: z.url().optional(),
    // The merchant-site renderer's own address (saroh.app), for links a
    // customer opens there — product review invitations. Unset: the local
    // renderer in development, the production one everywhere else.
    RENDERER_URL: z.url().optional(),
    // The sign-in app's own address (accounts), for links someone opens to
    // create their account — waitlist invitations. Unset: the local accounts
    // app in development, and no invitation link anywhere else. Also who may
    // ask for a code, with every edition's accounts in its environment
    // (`common/accounts-origins.ts`); unset, that environment comes from
    // BETTER_AUTH_URL.
    ACCOUNTS_URL: z.url().optional(),
    // The admin console's own address, for links staff open from an email —
    // a manager's daily list of quiet businesses. Unset: the local admin app
    // in development, and no links anywhere else.
    ADMIN_URL: z.url().optional(),
    // The API's own public address (e.g. https://api.saroh.in), which payment
    // providers send webhooks to. Merchants paste the address built from it
    // into their Razorpay dashboard, so it must stay stable. Unset: setup shows
    // no webhook address and says so (DEC-063); nothing is guessed.
    API_PUBLIC_URL: z.url().optional(),

    // Object storage (S2-008 — media uploads via @saroh/object-storage).
    // All optional: when the R2 credentials below are absent the media module
    // falls back to the network-free in-memory adapter for local/dev/offline.
    R2_ENDPOINT: z.string().optional(),
    R2_BUCKET: z.string().optional(),
    R2_ACCESS_KEY_ID: z.string().optional(),
    R2_SECRET_ACCESS_KEY: z.string().optional(),
    R2_PUBLIC_BASE_URL: z.string().optional(),
    // Global-edition businesses' own bucket (owner, 22 Nov 2026): same
    // account and R2_ENDPOINT, its own bucket, key and public domain. Unset,
    // Global uploads go to the main bucket as before; set, all four are
    // required together (checked below). `media/object-storage.provider.ts`.
    R2_GLOBAL_BUCKET: z.string().optional(),
    R2_GLOBAL_PUBLIC_BASE_URL: z.string().optional(),
    R2_GLOBAL_ACCESS_KEY_ID: z.string().optional(),
    R2_GLOBAL_SECRET_ACCESS_KEY: z.string().optional(),

    // Email (Nodemailer). Legacy aliases kept until callers converge.
    EMAIL_FROM: z.string().optional(),
    SENDER_EMAIL_ID: z.string().optional(),
    // Global mail's sender (KTD6). Unset: "Saroh <noreply@saroh.tech>".
    EMAIL_FROM_GLOBAL: z.string().optional(),
    SMTP_HOST: z.string().optional(),
    SMTP_HOSTNAME: z.string().optional(),
    SMTP_PORT: z.string().optional(),
    SMTP_SECURE: z.string().optional(),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    USER_ACCOUNT: z.string().optional(),
    USER_PASSWORD: z.string().optional(),

    // Sign-in codes for a business's customers on its own site (ADR-011,
    // round-2 plan A, A2). Every one is optional in the schema so dev and
    // test boot without them; `site-accounts/site-secrets.ts` checks the two
    // secrets AT USE and refuses to run on a fixed dev value anywhere but
    // development and test. Never logged.
    //
    // The shared secret that signs `x-saroh-relay` — the visitor's address
    // and the host saroh.app served. Byte-identical in api and saroh.app.
    SITE_RELAY_SECRET: z.string().min(32).optional(),
    // The key the destination email and the code are HMAC'd under, so a
    // database read reveals neither who asked nor the code.
    SITE_ACCOUNTS_CODE_SECRET: z.string().min(32).optional(),
    // The secret a public page view's visitor hash is derived from, by a
    // salt that changes every day (U15 privacy review): the hash is
    // sha256(HMAC(secret, the UTC day) : site : address), so a visitor can't
    // be followed from day to day. It also keys the phone-number and
    // address hashes the durable sign-in limits count by, so production
    // refuses to boot without it (03-M3). Unset elsewhere: a fixed public
    // value in development and test, a random one per process otherwise
    // (with a warning). Read in `modules/analytics/visitor-hash.ts`. Never
    // logged.
    ANALYTICS_IP_SALT: z.string().min(1).optional(),
    // Signs the pricing draft-preview token staff mint in the admin console
    // (plans catalogue KTD-10): at most 15 minutes, bound to one draft
    // revision. API only — saroh.in passes the token through, never checks
    // it. Read at use (`pricing/pricing-secrets.ts`): development and test
    // fall back to a fixed public value, anywhere else preview is refused
    // until it is set. Never logged.
    PRICING_PREVIEW_SECRET: z.string().min(32).optional(),
    // saroh.in's on-demand revalidation hook (plans catalogue KTD-10): after
    // a publish commits, and at a scheduled version's go-live, a job POSTs to
    // `<PRICING_SITE_URL>/api/revalidate` with the secret in `x-saroh-revalidate`. Both unset:
    // nothing is queued, and saroh.in picks the change up on its ISR timer.
    // The secret is byte-identical in saroh.in. Never logged.
    PRICING_SITE_URL: z.url().optional(),
    PRICING_REVALIDATE_SECRET: z.string().min(32).optional(),
    // saroh.in is static: a publish starts its build instead (plans catalogue
    // KTD-10). A fine-grained GitHub token allowed only to run this repo's
    // Actions, and which environment to build (`main` for production,
    // `development` for development). Both set, they win over the hook above.
    // With the token, Platform Owners deploy any Cloudflare app from the admin
    // console's Deployments page (#886), but only to this API's own
    // SITE_DEPLOY_ENVIRONMENT; unset, the console deploys nothing (DEC-107).
    // The token is never logged.
    SITE_DEPLOY_GITHUB_TOKEN: z.string().min(20).optional(),
    SITE_DEPLOY_ENVIRONMENT: z.enum(["development", "production"]).optional(),
    SITE_DEPLOY_GITHUB_REPO: z
        .string()
        .regex(/^[\w.-]+\/[\w.-]+$/)
        .optional(),
    // Custom domains' hosting (#859): a verified domain is registered as a
    // custom hostname (Cloudflare for SaaS) on the merchant-sites zone —
    // `saroh.app` in production. The token is its OWN Cloudflare API token,
    // allowed only to edit custom hostnames on that one zone (never the
    // sites' deploy token); the zone id is that zone's. Both unset (or
    // either), hosting is off: domains still verify, the read says hosting
    // isn't set up, and a WARN says so at boot. The token is never logged.
    CLOUDFLARE_HOSTNAMES_TOKEN: z.string().min(20).optional(),
    CLOUDFLARE_HOSTNAMES_ZONE_ID: z
        .string()
        .regex(/^[0-9a-f]{32}$/, "a 32-character Cloudflare zone id")
        .optional(),
    // The host a merchant's CNAME points at: the zone's fallback origin, a
    // host on that zone. Optional; set, the domain read carries the CNAME
    // record to show. Not a secret.
    CLOUDFLARE_HOSTNAMES_CNAME_TARGET: z.string().optional(),
    // TEST ONLY. `1`: custom domains run on fakes instead of DNS and
    // Cloudflare (#861's browser tests): a hostname under `.example.com`
    // verifies without a TXT record (any other is still looked up in DNS),
    // and hosting is an in-memory fake that puts each hostname in the state
    // its first label names — `live-…` ACTIVE, `problem-…` FAILED, anything
    // else PENDING. It wins over the CLOUDFLARE_HOSTNAMES_* set. Refused at
    // boot under NODE_ENV=production (below), and honoured only in a test
    // run — NODE_ENV declared `test`, or `CI` set — never under a declared
    // production (`domains/domain-fakes.ts`).
    DOMAIN_HOSTING_FAKE: z.enum(["1"]).optional(),
    // TEST ONLY. `1`: Stripe runs on a fake (U8's browser spec): any
    // restricted key connects, an intent is made up, and only the signed
    // webhook settles a payment; nothing calls Stripe. Refused at boot under
    // NODE_ENV=production (below), and honoured only in a test run, as
    // DOMAIN_HOSTING_FAKE is (`payments/providers/stripe-fake.ts`).
    STRIPE_FAKE: z.enum(["1"]).optional(),
    // TEST ONLY. `1`: Saroh's own bills on tokens run on the fake token
    // provider (billing map U11's browser journeys): a signed window return
    // is the payment, a setup is approved, customers are made up; nothing
    // calls Razorpay. Refused at boot under NODE_ENV=production (below), and
    // honoured only in a test run, as STRIPE_FAKE is
    // (`billing/providers/fake-tokens-stack.ts`).
    SAROH_TOKENS_FAKE: z.enum(["1"]).optional(),
    // TEST ONLY. `1`: Ask AI answers from a script instead of a model (the
    // Ask AI browser spec): a known question streams its scripted words, a
    // tool or a draft first where the script says; nothing calls Anthropic.
    // Refused at boot under NODE_ENV=production (below), and honoured only in
    // a test run, as STRIPE_FAKE is (`ai/providers/fake-script.ts`).
    AI_PROVIDER_FAKE: z.enum(["1"]).optional(),
    // TEST ONLY. `1`: Google Calendar sync runs on an in-memory fake Google
    // (#1047): consent, tokens, events, busy times and Meet links are made
    // up; nothing calls Google. Refused at boot under NODE_ENV=production
    // (below), and honoured only in a test run, as STRIPE_FAKE is
    // (`calendar-sync/google/google-calendar.provider.ts`).
    GOOGLE_CALENDAR_FAKE: z.enum(["1"]).optional(),
    // LOCAL ONLY. Google won't take `https://api.saroh.localhost` as a
    // redirect address, so a laptop registers `http://localhost:<PORT>` +
    // the callback path and sets it here; that bare-port hit (no session
    // cookie there) is bounced to API_PUBLIC_URL's callback. Refused at boot
    // under NODE_ENV=production (below).
    GOOGLE_CALENDAR_LOCAL_REDIRECT: z.string().url().optional(),
    // Google Calendar changes one business may ask for an hour: "Move my
    // upcoming bookings", Meet access, a booking's own link
    // (`calendar-sync/calendar-bookings.service.ts`). Past it 429. Unset: 120.
    GOOGLE_CALENDAR_CHANGES_PER_HOUR: z.coerce
        .number()
        .int()
        .min(1)
        .default(120),
    // Days a disconnected Google account's row (its address and the ids of
    // the events left in Google, for a reconnect) is kept before the hourly
    // calendar sweep deletes it. The Privacy Policy says 30. Unset: 30.
    GOOGLE_CALENDAR_DISCONNECTED_KEEP_DAYS: z.coerce
        .number()
        .int()
        .min(1)
        .default(30),
    // TEST ONLY. `1`: a business's email or WhatsApp keys are taken without
    // asking Resend or Meta (the email-setup browser spec connects one).
    // Refused at boot under NODE_ENV=production (below), and honoured only in
    // a test run, as STRIPE_FAKE is (`communications/provider-keys.ts`).
    COMMS_KEYS_FAKE: z.enum(["1"]).optional(),
    // Cloudflare Turnstile, the bot challenge a code needs past a shared
    // ceiling. Unset: no challenge is ever asked (and an ERROR says when one
    // would have been), so a customer is never stuck on a widget that can't load.
    TURNSTILE_SITE_KEY: z.string().optional(),
    TURNSTILE_SECRET_KEY: z.string().optional(),
    // The code email's own sending address and stream, apart from workspace
    // sign-in mail. The SMTP_* set below is the fallback transport.
    SITE_CODES_EMAIL_FROM: z.email().optional(),
    // Global sites' code sender (KTD6). Unset: codes@saroh.tech.
    SITE_CODES_EMAIL_FROM_GLOBAL: z.email().optional(),
    SITE_CODES_SMTP_HOST: z.string().optional(),
    SITE_CODES_SMTP_PORT: z.string().optional(),
    SITE_CODES_SMTP_USER: z.string().optional(),
    SITE_CODES_SMTP_PASS: z.string().optional(),
    // `true` / `false`: whether that SMTP connection starts in TLS. Unset,
    // the port decides — 465 is TLS, anything else STARTTLS.
    SITE_CODES_SMTP_SECURE: z.enum(["true", "false"]).optional(),
    // With no SMTP: `log` prints the code (development's default) and leaves
    // it where a local browser test reads it; `fail` makes every send fail,
    // to see the "couldn't send" path and alert. Development, or named
    // outright off production (the CI browser stack); never in production.
    SITE_CODES_EMAIL_FAKE: z.enum(["log", "fail"]).optional(),
    // Saroh's own MSG91 account (DEC-191): the platform sender of customer
    // verification codes on WhatsApp, never a merchant's credentials. The
    // auth key, the integrated WhatsApp number and the approved
    // authentication template's name. Unset (any of the three) outside
    // production, codes go to the in-memory fake
    // (`messaging/providers/messaging-provider.factory.ts`); in production a
    // send fails, naming the missing variable. The key is never logged.
    // docs/architecture/MESSAGING_MSG91.md lists every name below.
    MSG91_AUTH_KEY: z.string().optional(),
    MSG91_WHATSAPP_NUMBER: z.string().optional(),
    MSG91_WHATSAPP_TEMPLATE: z.string().optional(),
    // Approved WhatsApp utility templates: `key=msg91_name` pairs, comma
    // separated. Callers name the key; an unknown key is refused.
    MSG91_WHATSAPP_UTILITY_TEMPLATES: z.string().optional(),
    // The OTP widget (SMS codes until Saroh's own DLT): its id and token are
    // public client config the browser loads the widget with.
    MSG91_WIDGET_ID: z.string().optional(),
    MSG91_WIDGET_TOKEN: z.string().optional(),
    // Which adapter sends: `msg91`, `meta` or `fake` (the fake only in
    // development and test). Unset, MSG91 when configured, else the fake in
    // dev/test. `meta` sends WhatsApp through Meta's Cloud API directly and
    // keeps SMS and the OTP widget on MSG91 (DEC-213).
    MESSAGING_PROVIDER: z.enum(["msg91", "meta", "fake"]).optional(),
    // Saroh's own WhatsApp number on Meta's Cloud API (DEC-213), read only
    // when MESSAGING_PROVIDER=meta: the number's phone number ID, a system
    // user's access token, the app secret Meta signs webhooks with, the
    // verify token typed into the app's webhook settings, and the templates'
    // language (unset, en_US). Template names are MSG91_WHATSAPP_TEMPLATE and
    // MSG91_WHATSAPP_UTILITY_TEMPLATES: the same WhatsApp account's names.
    // The token and the secret are never logged.
    META_WA_PHONE_NUMBER_ID: z.string().optional(),
    META_WA_TOKEN: z.string().optional(),
    META_APP_SECRET: z.string().optional(),
    META_WA_WEBHOOK_VERIFY_TOKEN: z.string().optional(),
    META_WA_TEMPLATE_LANG: z.string().optional(),
    // TEST ONLY in practice: where Graph API calls go, version included.
    META_GRAPH_BASE_URL: z.url().optional(),
    // Saroh Social (plan saroh-social 2026-11-18-001): one Meta app.
    // Facebook Pages and Instagram both sign in with Facebook Login for
    // Business: the app's id, its secret (META_APP_SECRET, above) and a
    // login configuration's id each (Instagram Login isn't offered to newer
    // apps). Threads has its own app id and secret inside the same Meta app.
    // Each is read when used: a missing one makes connecting that channel
    // answer 503, never a failed boot. Secrets never logged.
    META_APP_ID: z.string().optional(),
    META_FB_LOGIN_CONFIG_ID: z.string().optional(),
    META_IG_LOGIN_CONFIG_ID: z.string().optional(),
    THREADS_APP_ID: z.string().optional(),
    THREADS_APP_SECRET: z.string().optional(),
    // Seals a connected channel's token to its row (DEC-214 ring, like the
    // keys below). Checked at use; never logged, never in an example file
    // with a value.
    SOCIAL_ENC_KEY: z.string().optional(),
    // TEST ONLY. `1`: Saroh Social talks to an in-memory Meta (the browser
    // specs): connecting returns at once with a made-up account, and posts
    // are kept in memory. Refused at boot under NODE_ENV=production, and
    // honoured only in a test run (`social/meta/provider.ts`).
    SOCIAL_FAKE: z.enum(["1"]).optional(),
    // A 32-byte AES-256-GCM key (base64 or 64-hex) sealing a queued
    // WhatsApp send's number and words until the provider accepts it (a
    // retry). Its own key, never the payments one. Development and test
    // fall back to a public value; elsewhere a send fails naming it.
    MESSAGING_ENC_KEY: z.string().optional(),
    // TEST ONLY in practice: where MSG91 calls go instead of its own API.
    MSG91_BASE_URL: z.url().optional(),
    // A long random secret the owner also adds as the `x-saroh-webhook-secret`
    // header in MSG91's webhook settings; delivery reports without it are
    // refused (`messaging/msg91-webhook.controller.ts`). Unset, all are.
    MSG91_WEBHOOK_SECRET: z.string().min(32).optional(),
    // The platform-wide ceiling on Saroh-paid WhatsApp sign-in codes
    // (03-H1): past this many in an hour, or in a day, no more are sent
    // until the window turns (SMS still is), and Platform owners are
    // emailed. Unset: 100 an hour, 500 a day
    // (`account-phone/whatsapp-ceiling.ts`).
    // Invitation emails a day (A-02, `organizations/invite-send-limit.ts`):
    // sends, not live invites, so withdrawing and inviting again counts
    // each time. One budget per business (business and location invites
    // together) and one per recipient address across every business.
    INVITE_SENDS_PER_BUSINESS_PER_DAY: z.string().regex(/^\d+$/).optional(),
    INVITE_SENDS_PER_EMAIL_PER_DAY: z.string().regex(/^\d+$/).optional(),
    // Wrong passwords one account may take in a window, from any address,
    // before password sign-in for it waits for the window to turn (A-03,
    // `common/auth/password-tries.ts`).
    PASSWORD_FAILS_PER_ACCOUNT: z.string().regex(/^\d+$/).optional(),
    PASSWORD_FAIL_WINDOW_MINUTES: z.string().regex(/^\d+$/).optional(),
    // How long a write waits for its plan meter lock before a 429 (A-01,
    // `billing/metering.service.ts`), in ms.
    PLAN_METER_LOCK_WAIT_MS: z.string().regex(/^\d+$/).optional(),
    WHATSAPP_CODES_PER_HOUR: z.string().regex(/^\d+$/).optional(),
    WHATSAPP_CODES_PER_DAY: z.string().regex(/^\d+$/).optional(),
    // When account phone WhatsApp codes count as failing: at least this
    // many failures, and this percent of sends, in one 15-minute window.
    // Then `account_phone_whatsapp_failing` is logged at ERROR and Platform
    // owners are emailed, at most once an hour. Unset: 5 and 30
    // (`messaging/whatsapp-signin-health.ts`).
    WHATSAPP_FAILURES_MIN: z.string().regex(/^\d+$/).optional(),
    WHATSAPP_FAILURES_PERCENT: z.string().regex(/^\d+$/).optional(),
    // Requests a minute one signed-in person may make to the API, every
    // business together (04-F9, `common/guards/better-auth.guard.ts`).
    // Unset: 1200. 0 turns it off (the browser-test stacks, where many
    // workers share one seeded login).
    MEMBER_REQUESTS_PER_MINUTE: z.string().regex(/^\d+$/).optional(),
    // Businesses one person may set up a day (M-4, DEC-227,
    // `organizations/free-business.ts`). Unset: 5. 0 turns it off.
    BUSINESS_CREATES_PER_DAY: z.string().regex(/^\d+$/).optional(),
    // The opening-day launch offer (marketing plan U31, OQ-1): how many days
    // of the offer plan a business made through a waitlist invite gets, from
    // the moment it is made. The owner's number, set per instance, never
    // committed. Unset, no invite can be sent and none grants an offer.
    LAUNCH_OFFER_DAYS: z.coerce.number().int().min(1).max(366).optional(),
    // Web addresses kept for Saroh beyond the built-in list in
    // `sites/site-address.ts`: comma-separated, set per instance. People's
    // names (the founders' own sites) live here, not in the public repo.
    RESERVED_ADDRESSES_EXTRA: z.string().optional(),
    // The customer account area on merchant sites (round-2 plan A, A5):
    // `on` serves `public/site-accounts/me`, home and receipts; anything else
    // (unset included) answers 404, so the area stays dark until A6–A8 and
    // A13 ship with it (waves plan, release boundary 4). saroh.app has its
    // own `SITE_ACCOUNT_AREA`, which hides the header entry and the pages;
    // this one is the server half that keeps it private.
    SITE_ACCOUNT_AREA: z.enum(["on", "off"]).optional(),
    // The merchant sites' page cache (#863): `on` queues
    // `site.pages.revalidate` after a publish, a web-address or tracker
    // change, and stock and price writes, which tells the sites' Worker
    // (`RENDERER_URL`, signed with SITE_RELAY_SECRET) to stop serving the
    // pages they changed. Anything else (unset included) queues nothing.
    // Switch it on before the Worker's own `SITE_PAGE_CACHE`.
    SITE_PAGE_CACHE: z.enum(["on", "off"]).optional(),
    // Share as a post and Create post (#1375, #1378, DEC-217): `on` serves
    // the share pictures (`public/share/...`), the signed-in booking card
    // and own posts; anything else (unset included) answers 404 for all of
    // them (`share-posts/share-posts-switch.ts`). Off in production until
    // the owner opens it; the app's NEXT_PUBLIC_SHARE_POSTS hides the screens.
    SHARE_POSTS: z.enum(["on", "off"]).optional(),
    // The Website area (owner, 20-21 Nov 2026, DEC-240;
    // sites/website-area-switch.ts): the one switch, which the app asks
    // for. `on` applies the new editor's rules; `off` keeps today's. Unset
    // is on only under NODE_ENV=development.
    WEBSITE_AREA: z.enum(["on", "off"]).optional(),
    // `on` adds `X-Robots-Tag: noindex, nofollow` to every answer
    // (`src/common/robots-header.ts`): set on the dev API (api.saroh.io) so
    // search engines never list it. Unset or `off`: no header (production).
    ROBOTS_NOINDEX: z.enum(["on", "off"]).optional(),
    // Global's API behind the access key while saroh.tech isn't open (owner,
    // 16 Nov 2026; common/global-access.ts): the saroh.tech sites' key. Unset,
    // *.saroh.tech answers everyone, as at launch.
    GLOBAL_API_ACCESS_KEY: z.string().optional(),
    // TEST ONLY. Hosts the link preview tool may fetch although they resolve
    // to loopback (comma-separated, e.g. `localhost`): the browser tests
    // point it at a page served on the test machine, which the SSRF guard
    // refuses otherwise. Loopback only, never a private range. Refused at
    // boot under NODE_ENV=production (below), and honoured by the tool only
    // in a test run — NODE_ENV declared `test`, or `CI` set — never under a
    // declared production (`link-preview/ssrf-guard.ts`, `testHostsFrom`).
    LINK_PREVIEW_TEST_HOSTS: z.string().optional(),
    // Set by CI runners (GitHub sets `true`) and by `scripts/prepush.sh`'s
    // browser-test stack (`1`). Read only to mark a test run for test-only
    // switches; never set it on a deployed host.
    CI: z.string().optional(),

    // Payments (S5-002 — org merchant credential encryption at rest).
    // A 32-byte AES-256-GCM key, supplied as base64 or 64-hex. OPTIONAL in the
    // schema so dev/test can boot without payments configured; the payments
    // crypto module validates its presence + length AT USE time (the moment a
    // credential is en/decrypted) and throws a clear error if it is
    // missing/malformed. Never logged.
    PAYMENTS_ENC_KEY: z.string().optional(),
    // Staff personal data (DEC-169): seals a teammate's tax id on their
    // StaffProfile. Its own 32-byte AES-256-GCM key (base64 or 64-hex), never
    // the payments key, so one leaked key opens only one kind of value.
    // OPTIONAL at boot like PAYMENTS_ENC_KEY; `staff-profile.ts` checks it
    // the moment a tax id is sealed or its last 4 characters are read, and
    // refuses with a clear error when it is missing or malformed. Never
    // logged, never in an example file with a value.
    STAFF_PII_ENC_KEY: z.string().optional(),
    // Public API keys and webhook signing secrets (plan 2026-11-10-001, U3/U5):
    // each its own 32-byte AES-256-GCM key (base64 or 64-hex), checked at use
    // like PAYMENTS_ENC_KEY. Never logged, never in an example file with a value.
    // All five encryption keys may be a ring, `v2:<key>,v1:<key>` (DEC-214).
    APIKEY_ENC_KEY: z.string().optional(),
    WEBHOOK_SECRET_KEY: z.string().optional(),
    // Ask AI (DEC-220): seals conversation and report text. Its own 32-byte
    // key or ring, checked at use like the keys above; never logged.
    AI_TEXT_ENC_KEY: z.string().optional(),
    // Google Calendar (#1047): seals each person's Google refresh token. Its
    // own 32-byte key or ring, checked at use like the keys above; never
    // logged. The Google client itself is AUTH_GOOGLE_ID / AUTH_GOOGLE_SECRET.
    CALENDAR_ENC_KEY: z.string().optional(),
    // Ask AI's provider (DEC-220): Anthropic's API key. Optional at boot;
    // read only by `modules/ai/providers/ai-sdk.adapter.ts`, which refuses
    // a call without it. Never logged, never in an example file with a value.
    ANTHROPIC_API_KEY: z.string().optional(),
    // Durable public-API rate limits (U4, `modules/rate-limits/`). Unset, or
    // Redis down: each replica limits in process at the cap / API_REPLICAS.
    REDIS_URL: z.url().optional(),
    API_REPLICAS: z.coerce.number().int().positive().default(1),
    // The pg pool's `max` (`@saroh/database` reads it); unset keeps pg's 10.
    DB_POOL_MAX: z.coerce.number().int().positive().optional(),
    // Bounds on every database wait (A-01, `@saroh/database` pool-options),
    // in ms; 0 turns one off. Taking a connection from a full pool, one
    // statement, and a transaction left idle.
    DB_POOL_CONNECT_TIMEOUT_MS: z.string().regex(/^\d+$/).optional(),
    DB_STATEMENT_TIMEOUT_MS: z.string().regex(/^\d+$/).optional(),
    DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: z.string().regex(/^\d+$/).optional(),
    // Which Cashfree the API talks to, for merchants' payments and Saroh's own
    // billing alike: `sandbox` for test credentials, `production` (default)
    // for live ones. The API sends the mode with every checkout's client
    // parameters, so the browser drop-in opens where the order was made.
    CASHFREE_ENV: z.enum(["production", "sandbox"]).default("production"),

    // Saroh's own invoices to businesses for their plan (pricing catalogue
    // U17), read at use by `billing/saroh-seller.ts`. All optional so dev and
    // test boot without them; never hard-coded. Unset GSTIN: the paper is an
    // "Invoice", not a tax invoice, and `saroh_invoice_seller_incomplete` is
    // logged. Unset state: the GSTIN's first two digits.
    SAROH_LEGAL_NAME: z.string().optional(),
    SAROH_GSTIN: z
        .string()
        .regex(/^[0-9]{2}[A-Z0-9]{13}$/, "a 15-character GSTIN")
        .optional(),
    // GST state code of Saroh's registration ("29"): CGST + SGST for a
    // business in the same state, IGST otherwise.
    SAROH_GST_STATE: z
        .string()
        .regex(/^[0-9]{2}$/, "a two-digit GST state code")
        .optional(),
    // The registered address printed on the paper, one line.
    SAROH_REGISTERED_ADDRESS: z.string().optional(),
    // The contact address printed on the paper and the billing email's reply-to.
    SAROH_BILLING_EMAIL: z.email().optional(),
    // Razorpay TEST-mode keys for the by-hand suite only (billing map U13,
    // `test:testmode`): local, never in CI, never on a host. Never required.
    SAROH_RAZORPAY_TEST_KEY_ID: z.string().optional(),
    SAROH_RAZORPAY_TEST_KEY_SECRET: z.string().optional(),
    SAROH_RAZORPAY_TEST_WEBHOOK_SECRET: z.string().optional(),
    // Admin's dev renewal tool (U13): the route exists only when `on`, and
    // answers only with a rzp_test_ platform key. Production leaves it unset.
    SAROH_BILLING_DEV_TOOLS: z.enum(["on", "off"]).optional(),
    // Who gets Saroh billing's alert emails (billing map U14): a comma list
    // of addresses, set on the host by the owner and never committed. Unset:
    // no alert email, a WARN `billing_alert_no_recipients` instead.
    SAROH_BILLING_ALERT_EMAILS: z
        .string()
        .optional()
        .refine(
            (v) =>
                v === undefined ||
                v
                    .split(",")
                    .map((a) => a.trim())
                    .filter(Boolean)
                    .every((a) => z.email().safeParse(a).success),
            "a comma list of email addresses",
        ),
    // Who is told by email that someone made an account: a comma list of
    // addresses, set on the host by the owner and never committed (the
    // repository is public and these are Saroh's own inboxes). The email
    // names the person and their email address. Unset: no email, and
    // nothing else changes.
    SAROH_SIGNUP_ALERT_EMAILS: z
        .string()
        .optional()
        .refine(
            (v) =>
                v === undefined ||
                v
                    .split(",")
                    .map((a) => a.trim())
                    .filter(Boolean)
                    .every((a) => z.email().safeParse(a).success),
            "a comma list of email addresses",
        ),
    // The SAC printed against each line.
    SAROH_INVOICE_SAC: z
        .string()
        .regex(/^[0-9]{4,8}$/, "a 4–8 digit SAC")
        .optional(),
    // The series prefix: 1–3 capitals or digits (SA → SA/26-27/0001, DEC-162).
    SAROH_INVOICE_PREFIX: z
        .string()
        .regex(/^[A-Z0-9]{1,3}$/, "1–3 capitals or digits")
        .optional(),
    // Saroh's export invoices to Global businesses (stage 9, KTD6): their own
    // series' prefix (1–3 capitals or digits, never India's), and the LUT
    // reference and wording the CA confirms, printed as one note. No
    // default: an export invoice without them is not issued (a Needs-action
    // row says so).
    SAROH_INVOICE_PREFIX_GLOBAL: z
        .string()
        .regex(/^[A-Z0-9]{1,3}$/, "1–3 capitals or digits")
        .optional(),
    SAROH_EXPORT_LUT: z.string().max(400).optional(),

    // Saroh STAFF break-glass bootstrap (S1-012 admin). Comma-separated emails
    // that are treated as platform admins even with no PlatformAdmin row. This
    // is ONLY how the first admin is seeded (and how access is recovered if every
    // grant is revoked by mistake) — day-to-day staff live in the table, so this
    // should normally hold one break-glass address or be empty. Unset = nobody,
    // and the guard still fails closed.
    ADMIN_ALLOWLIST: z.string().optional(),
    // The admin console's session (review A2): `/admin` refuses a session
    // signed in longer ago than this many minutes (default 720, 12 hours),
    // and a dangerous admin write (grants, people, sign-in help, flags,
    // overrides, deploys) one older than ADMIN_STEP_UP_MAX_AGE_MINUTES
    // (default 60). The console sends the person to sign in again.
    ADMIN_SESSION_MAX_AGE_MINUTES: z.coerce
        .number()
        .int()
        .positive()
        .default(720),
    ADMIN_STEP_UP_MAX_AGE_MINUTES: z.coerce
        .number()
        .int()
        .positive()
        .default(60),

    // Set automatically by npm/pnpm run scripts; used for the health probe.
    // Background job worker (S3-003 — durable JobQueue outbox + worker).
    // All optional with sane defaults; the poll loop is disabled under
    // NODE_ENV=test regardless of these values.
    JOB_WORKER_POLL_MS: z.coerce.number().int().positive().default(2000),
    JOB_WORKER_BATCH: z.coerce.number().int().positive().default(10),
    // Visibility timeout: a job stuck PROCESSING longer than this (its worker
    // crashed mid-flight) is reclaimed by the next claim. Default 5 min.
    JOB_VISIBILITY_MS: z.coerce.number().int().positive().default(300_000),

    // How long a deleted business's data is kept before the retention
    // eraser removes its files and personal data (DEC-122): 180 days, as the
    // Privacy Policy says. An override can only lengthen it; a lower value
    // is refused here and floored again where it is read
    // (`organizations/retention.ts`), so a typo can never erase early.
    RETENTION_AFTER_DELETION_DAYS: z.coerce
        .number()
        .int()
        .min(180)
        .max(3650)
        .optional(),

    // PostHog (DEC-125): unhandled errors and the workspace's product
    // milestones. Off when POSTHOG_KEY is unset: every 5xx is still logged
    // and nothing leaves the process. The key is the project's PUBLIC key
    // (`phc_…`, the one browsers get), so it is a setting, not a secret.
    // One PostHog project holds development and production, and the dev
    // API runs with NODE_ENV=production too, so POSTHOG_ENVIRONMENT says
    // which this is: with a key and no environment nothing is sent. See
    // src/common/observability/posthog.ts and
    // docs/architecture/ERROR_TRACKING_AND_UPTIME.md.
    POSTHOG_KEY: z
        .string()
        .regex(/^phc_[A-Za-z0-9]+$/)
        .optional(),
    POSTHOG_HOST: z.url().optional(),
    POSTHOG_ENVIRONMENT: z.enum(["development", "production"]).optional(),

    npm_package_version: z.string().optional(),
});

/**
 * Variables a deployed API cannot do without (NODE_ENV=production): unset,
 * it would send customers and staff links to production's sites from any
 * host (the fallbacks used to be `https://saroh.app` and
 * `https://app.saroh.in`), or mail from an address nobody chose. Required
 * at boot, so a missing one stops the deploy instead (plan
 * 2026-10-05-001, KTD-2).
 */
type EnvKey = keyof z.infer<typeof envSchema>;

const REQUIRED_IN_PRODUCTION: readonly (EnvKey | readonly EnvKey[])[] = [
    "RENDERER_URL",
    "APP_URL",
    // A list is one setting under any name the code reads; the first is the
    // one named when all are missing.
    ["EMAIL_FROM", "SENDER_EMAIL_ID"],
    // Keys every phone and address hash the durable limits count by: unset,
    // they were random per process, so phone-code limits started over on
    // every deploy and a code sent before one could never be checked (03-M3).
    "ANALYTICS_IP_SALT",
    // Saroh's own email (review 04 H3): unset, every sign-in code and
    // reset link was written to the log and the screen said "sent". Under
    // either name `common/email.ts` reads (07 F11); with no host it sends
    // through Gmail, so the host is not required.
    ["SMTP_USER", "USER_ACCOUNT"],
    ["SMTP_PASS", "USER_PASSWORD"],
];

/**
 * Test-only switches: a deployed API refuses to boot with any of them set,
 * and each is honoured only in a test run besides (`common/test-run.ts`).
 */
const TEST_ONLY = [
    "LINK_PREVIEW_TEST_HOSTS",
    "DOMAIN_HOSTING_FAKE",
    "STRIPE_FAKE",
    "SAROH_TOKENS_FAKE",
    "AI_PROVIDER_FAKE",
    "SOCIAL_FAKE",
    "GOOGLE_CALENDAR_FAKE",
    "GOOGLE_CALENDAR_LOCAL_REDIRECT",
    "COMMS_KEYS_FAKE",
    // Where Saroh's Meta token and MSG91 key are sent: a value left in
    // production would hand them to that host (03-L8).
    "META_GRAPH_BASE_URL",
    "MSG91_BASE_URL",
] as const;

/** Global's media bucket: all of these or none (owner, 22 Nov 2026). */
const R2_GLOBAL = [
    "R2_GLOBAL_BUCKET",
    "R2_GLOBAL_PUBLIC_BASE_URL",
    "R2_GLOBAL_ACCESS_KEY_ID",
    "R2_GLOBAL_SECRET_ACCESS_KEY",
    // The same account's endpoint the main bucket uses.
    "R2_ENDPOINT",
] as const;

const checkedSchema = envSchema.superRefine((value, ctx) => {
    // Some of Global's bucket set and not the rest: Global uploads would go
    // nowhere, or back into the main bucket. Refuse to boot instead.
    if (R2_GLOBAL.slice(0, 4).some((key) => value[key])) {
        for (const key of R2_GLOBAL) {
            if (!value[key]) {
                ctx.addIssue({
                    code: "custom",
                    path: [key],
                    message:
                        "required with the other R2_GLOBAL_* variables: set all four (and R2_ENDPOINT) or none",
                });
            }
        }
    }
    // Two editions never share a series (stage 9, KTD6).
    if (
        value.SAROH_INVOICE_PREFIX_GLOBAL &&
        value.SAROH_INVOICE_PREFIX_GLOBAL ===
            // India's default is DEFAULT_SAROH_INVOICE_PREFIX (saroh-seller.ts).
            (value.SAROH_INVOICE_PREFIX ?? "SA")
    ) {
        ctx.addIssue({
            code: "custom",
            path: ["SAROH_INVOICE_PREFIX_GLOBAL"],
            message: "must differ from SAROH_INVOICE_PREFIX",
        });
    }
    if (value.NODE_ENV !== "production") return;
    for (const key of TEST_ONLY) {
        if (value[key]) {
            ctx.addIssue({
                code: "custom",
                path: [key],
                message: "test only: never set when NODE_ENV=production",
            });
        }
    }
    for (const required of REQUIRED_IN_PRODUCTION) {
        const names = typeof required === "string" ? [required] : required;
        if (!names.some((name) => value[name])) {
            ctx.addIssue({
                code: "custom",
                path: [names[0] ?? ""],
                message: "required when NODE_ENV=production",
            });
        }
    }
});

/** Parse an environment the way the API does at boot (exported for tests). */
export function parseEnv(
    source: Record<string, string | undefined>,
): ReturnType<typeof checkedSchema.safeParse> {
    return checkedSchema.safeParse(source);
}

function loadEnv(): z.infer<typeof envSchema> {
    if (process.env.SKIP_ENV_VALIDATION) {
        return process.env as unknown as z.infer<typeof envSchema>;
    }

    // Mirror t3-env's `emptyStringAsUndefined`: an unset var and an empty one
    // are treated identically, so optional-with-default behaves as expected.
    const source: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(process.env)) {
        source[key] = value === "" ? undefined : value;
    }

    const parsed = parseEnv(source);
    if (!parsed.success) {
        const issues = parsed.error.issues
            .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
            .join("\n");
        console.error(`❌ Invalid environment variables:\n${issues}`);
        throw new Error(
            "Invalid environment variables — see the list above. Copy .env.example to .env and fill in the required values.",
        );
    }
    return parsed.data;
}

export const env = loadEnv();

/**
 * `NODE_ENV` as the process was actually given it — the shell, the run
 * script or `.env` — before the schema's `development` default. A gate that
 * hands out something unsafe outside development (the public site-secret
 * fallbacks, the fake code email) reads this, never `env.NODE_ENV`, so a
 * host that forgot to set `NODE_ENV` stays closed (review A-4).
 */
export const declaredNodeEnv: string | undefined =
    process.env.NODE_ENV === "" ? undefined : process.env.NODE_ENV;
