import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

/**
 * Typed, validated environment for app.saroh.in (the merchant dashboard).
 *
 * Server data-access modules (lib/**\/service.ts) forward the session cookie to
 * api.saroh.in; the api origin is resolved from `API_URL` (server-only) with
 * the public `NEXT_PUBLIC_*` origins as fallbacks. `NGROK_URL` is a dev-only
 * tunnel origin. Everything the browser needs is NEXT_PUBLIC_*.
 *
 * Access env through this module (`import { env } from "@/env"`) — never
 * `process.env`.
 */
export const env = createEnv({
    shared: {
        NODE_ENV: z
            .enum(["development", "test", "production"])
            .default("development"),
    },
    server: {
        API_URL: z.url().optional(),
        NGROK_URL: z.url().optional(),
        /**
         * Server-only, 32+ characters, byte-identical to the API's. Signs
         * the visitor's address into `x-saroh-relay` on a Saroh bill's pay
         * link (`/pay/[token]`), so the API's per-visitor limit counts each
         * visitor rather than this server (`lib/saroh-billing/pay-relay.ts`).
         * Development and test sign with the API's fixed dev value; unset
         * anywhere else, every visitor shares one limit and an error is logged.
         */
        SITE_RELAY_SECRET: z.string().min(32).optional(),
    },
    client: {
        NEXT_PUBLIC_ACCOUNTS_URL: z.url().optional(),
        NEXT_PUBLIC_API_URL: z.url().optional(),
        NEXT_PUBLIC_BETTER_AUTH_URL: z.url().optional(),
        NEXT_PUBLIC_EDITION: z.enum(["INDIA", "GLOBAL"]).optional(),
        /**
         * The host a merchant's subdomain hangs off — `saroh.app`, not the
         * marketing site. The sites index used to build that address from a
         * hardcoded `.saroh.in`, which meant the one place in the product that
         * tells a merchant where their website lives was a string literal in a
         * component, unrelated to the value the renderer actually resolves
         * tenants by. It is the same variable saroh.app reads, so the two
         * cannot disagree.
         */
        NEXT_PUBLIC_ROOT_DOMAIN: z.string().optional(),
        /**
         * The hostname a merchant's own domain should CNAME to once verified
         * (#200). Shown as the routing record on the settings screen.
         */
        NEXT_PUBLIC_CUSTOM_DOMAIN_TARGET: z.string().optional(),
        NEXT_PUBLIC_VERCEL_ENV: z
            .enum(["development", "preview", "production"])
            .optional(),
        /**
         * PostHog (DEC-125): the project's PUBLIC key (`phc_…`) and its
         * address (the EU cloud when unset). Unset, nothing is loaded or
         * sent. The browser SDK is used for exceptions only, and for the
         * workspace's session replay when NEXT_PUBLIC_POSTHOG_REPLAY is "on"
         * (off by default). NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE is optional:
         * the share of allowed sessions recorded, from 0 to 1; unset, every
         * one (`REPLAY_SAMPLE_RATE`).
         */
        /**
         * Whether a new website may be started from a chosen template
         * (DEC-135): `on` shows the template picker on `/sites/new` and in
         * the Turn on sheet; anything else, unset included, hides it and the
         * site starts from the one for what is being set up
         * (`lib/sites/templates-switch.ts`).
         */
        NEXT_PUBLIC_TEMPLATES: z.enum(["on", "off"]).optional(),
        /**
         * Settings › API and AI apps (plan 2026-11-10-001): `on` shows the
         * tab, its search hits and the page; anything else, unset included,
         * hides them (`lib/settings/api-area-switch.ts`). Off in production
         * until the area ships (#1357).
         */
        NEXT_PUBLIC_API_AREA: z.enum(["on", "off"]).optional(),
        /**
         * Share as a post and Create post (DEC-217): `on` shows the Share
         * buttons, the Social rail row and its page; anything else, unset
         * included, hides them (`lib/share-item/share-posts-switch.ts`).
         * Off in production until the owner opens it; the API's
         * `SHARE_POSTS` is the half that keeps it private.
         */
        NEXT_PUBLIC_SHARE_POSTS: z.enum(["on", "off"]).optional(),
        /**
         * Ask AI (DEC-220): `on` shows its button, panel and Settings tab;
         * anything else, unset included, hides them
         * (`lib/ask-ai/ask-ai-switch.ts`). Off in production until the
         * owner opens it; the API's `ASK_AI` flag decides who may ask.
         */
        NEXT_PUBLIC_ASK_AI: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_POSTHOG_KEY: z
            .string()
            .regex(/^phc_[A-Za-z0-9]+$/)
            .optional(),
        NEXT_PUBLIC_POSTHOG_HOST: z.url().optional(),
        NEXT_PUBLIC_POSTHOG_REPLAY: z.enum(["on", "off"]).optional(),
        /**
         * Page visits (DEC-160): which screens are opened and for how
         * long, off unless "on". The same people as replay, and the same
         * choice: someone who shares usage and has been told.
         */
        NEXT_PUBLIC_POSTHOG_ANALYTICS: z.enum(["on", "off"]).optional(),
        NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE: z
            .string()
            .regex(/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/)
            .optional(),
        /**
         * Saroh's own plans in the workspace (DEC-136): Settings › Plan and
         * billing and every plan prompt. Shown only when "on"; unset or
         * "off", the page is a 404 and nothing names a plan. Read through
         * `lib/saroh-billing/plans-shown.ts`, nowhere else.
         */
        NEXT_PUBLIC_PLANS: z.enum(["on", "off"]).optional(),
    },
    runtimeEnv: {
        NODE_ENV: process.env.NODE_ENV,
        API_URL: process.env.API_URL,
        NGROK_URL: process.env.NGROK_URL,
        SITE_RELAY_SECRET: process.env.SITE_RELAY_SECRET,
        NEXT_PUBLIC_ACCOUNTS_URL: process.env.NEXT_PUBLIC_ACCOUNTS_URL,
        NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
        NEXT_PUBLIC_BETTER_AUTH_URL: process.env.NEXT_PUBLIC_BETTER_AUTH_URL,
        NEXT_PUBLIC_EDITION: process.env.NEXT_PUBLIC_EDITION,
        NEXT_PUBLIC_ROOT_DOMAIN: process.env.NEXT_PUBLIC_ROOT_DOMAIN,
        NEXT_PUBLIC_CUSTOM_DOMAIN_TARGET:
            process.env.NEXT_PUBLIC_CUSTOM_DOMAIN_TARGET,
        NEXT_PUBLIC_VERCEL_ENV: process.env.NEXT_PUBLIC_VERCEL_ENV,
        NEXT_PUBLIC_TEMPLATES: process.env.NEXT_PUBLIC_TEMPLATES,
        NEXT_PUBLIC_API_AREA: process.env.NEXT_PUBLIC_API_AREA,
        NEXT_PUBLIC_SHARE_POSTS: process.env.NEXT_PUBLIC_SHARE_POSTS,
        NEXT_PUBLIC_ASK_AI: process.env.NEXT_PUBLIC_ASK_AI,
        NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
        NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
        NEXT_PUBLIC_POSTHOG_REPLAY: process.env.NEXT_PUBLIC_POSTHOG_REPLAY,
        NEXT_PUBLIC_POSTHOG_ANALYTICS:
            process.env.NEXT_PUBLIC_POSTHOG_ANALYTICS,
        NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE:
            process.env.NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE,
        NEXT_PUBLIC_PLANS: process.env.NEXT_PUBLIC_PLANS,
    },
    emptyStringAsUndefined: true,
    skipValidation: !!process.env.SKIP_ENV_VALIDATION,
});
