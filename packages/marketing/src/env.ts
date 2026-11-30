import type { CLAIM_SWITCHES } from "./content/feature-switches";

/**
 * The package's one read of a site's env (an `env.ts`, as each app's is):
 * every claim switch's value, each name read literally so Next inlines it
 * into browser code. saroh.in and saroh.tech both spread this, so a new
 * claim is added here and in `CLAIM_SWITCHES` once (DEC-195). Everything
 * else that differs per site still comes in as props.
 */
export const claimEnv = (): Record<
    (typeof CLAIM_SWITCHES)[keyof typeof CLAIM_SWITCHES],
    string | undefined
> => ({
    NEXT_PUBLIC_CLAIM_SOCIAL_POSTING:
        process.env.NEXT_PUBLIC_CLAIM_SOCIAL_POSTING,
    NEXT_PUBLIC_CLAIM_SHARE_EVERY_PLAN:
        process.env.NEXT_PUBLIC_CLAIM_SHARE_EVERY_PLAN,
    NEXT_PUBLIC_CLAIM_ASK_AI_STOCK: process.env.NEXT_PUBLIC_CLAIM_ASK_AI_STOCK,
    NEXT_PUBLIC_CLAIM_ASK_AI_WEBSITE:
        process.env.NEXT_PUBLIC_CLAIM_ASK_AI_WEBSITE,
    NEXT_PUBLIC_CLAIM_ASK_AI_SOCIAL:
        process.env.NEXT_PUBLIC_CLAIM_ASK_AI_SOCIAL,
    NEXT_PUBLIC_CLAIM_ASK_AI_LANGUAGES:
        process.env.NEXT_PUBLIC_CLAIM_ASK_AI_LANGUAGES,
    NEXT_PUBLIC_CLAIM_ASK_AI_PLANS: process.env.NEXT_PUBLIC_CLAIM_ASK_AI_PLANS,
    NEXT_PUBLIC_CLAIM_AI_APPS_PLANS:
        process.env.NEXT_PUBLIC_CLAIM_AI_APPS_PLANS,
    NEXT_PUBLIC_CLAIM_SITE_SHOP: process.env.NEXT_PUBLIC_CLAIM_SITE_SHOP,
    NEXT_PUBLIC_CLAIM_SITE_TEST_RELEASES:
        process.env.NEXT_PUBLIC_CLAIM_SITE_TEST_RELEASES,
    NEXT_PUBLIC_CLAIM_SHARE_INSIGHTS:
        process.env.NEXT_PUBLIC_CLAIM_SHARE_INSIGHTS,
    NEXT_PUBLIC_CLAIM_TOKEN_BILLING:
        process.env.NEXT_PUBLIC_CLAIM_TOKEN_BILLING,
});
