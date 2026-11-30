import { claimEnv } from "@saroh/marketing/claim-env";
import type {
    ClaimSwitch,
    ReleaseSwitch,
} from "@saroh/marketing/feature-switches";
import {
    claimsOffSet,
    switchedOffSet,
} from "@saroh/marketing/feature-switches";

/**
 * Every switch this site reads, each name read literally so Next inlines
 * the value into browser code too (alphabetical).
 */
const switchEnv = () => ({
    ...claimEnv(),
    NEXT_PUBLIC_AI_APPS: process.env.NEXT_PUBLIC_AI_APPS,
    NEXT_PUBLIC_ASK_AI: process.env.NEXT_PUBLIC_ASK_AI,
    NEXT_PUBLIC_DEVELOPERS: process.env.NEXT_PUBLIC_DEVELOPERS,
    NEXT_PUBLIC_DOCS: process.env.NEXT_PUBLIC_DOCS,
    NEXT_PUBLIC_SOCIAL: process.env.NEXT_PUBLIC_SOCIAL,
    NEXT_PUBLIC_TEMPLATES: process.env.NEXT_PUBLIC_TEMPLATES,
    NODE_ENV: process.env.NODE_ENV,
});

/**
 * The release switches this build has off (plan 2026-11-13-002, U1), by
 * saroh.in's rule: the only thing that decides whether a feature page shows
 * here (a feature's `state` never hides one). Production leaves them unset,
 * which is off, until Global's launch steps (ticket 10).
 */
export function featuresOff(): ReleaseSwitch[] {
    return switchedOffSet(switchEnv());
}

/**
 * The claim switches this build has off (DEC-221), by saroh.in's rule: a
 * claim is drawn only while its switch and its feature's are on. Production
 * leaves them unset, which is off.
 */
export function claimsOff(): ClaimSwitch[] {
    return claimsOffSet(switchEnv());
}
