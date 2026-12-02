import { safeDestination as trustedDestination } from "@saroh/auth/origins";

import { env } from "@/env";

import { getAppUrl } from "./app-urls";
import { onboardingForPlan } from "./plan-link";

/**
 * Where to send someone after they sign in (#222).
 *
 * The trust decision itself lives in `@saroh/auth/origins` beside
 * `isTrustedOrigin`, where it is tested. What belongs here is only this app's
 * answer to "and if there is nowhere to return to?".
 *
 * Called from SERVER components and the proxy. `safeDestination` reads
 * `BETTER_AUTH_TRUSTED_ORIGINS`, which the browser never sees; in a client
 * component every development origin would be rejected against the hard-coded
 * production list.
 */

/** The trusted destination, kept to this build's edition (the session is per edition). */
export function safeDestination(
    redirect: string | string[] | undefined,
): string | null {
    return trustedDestination(redirect, env.NEXT_PUBLIC_EDITION ?? "INDIA");
}

/**
 * Where someone lands when there is nowhere better to send them: Saroh
 * itself. Its front door already knows the rest (no business yet goes to
 * setup, one business opens its Home, several asks which), so nothing here
 * repeats that. It used to be `/apps`, a list of Saroh's own hosts that only
 * Saroh staff have a use for (UX audit, 10 Oct).
 */
export function defaultDestination(): string {
    return getAppUrl();
}

/** The pages only someone signed out has a use for. */
export const SIGNED_OUT_PAGES = [
    "/login",
    "/signup",
    "/forgot-password",
    "/reset-password",
] as const;

function isSignedOutPage(path: string): boolean {
    const pathname = path.split(/[?#]/)[0] ?? path;
    return (
        pathname === "/" ||
        SIGNED_OUT_PAGES.some(
            (page) => pathname === page || pathname.startsWith(`${page}/`),
        )
    );
}

/**
 * Where someone who is ALREADY signed in goes when they open a sign-in page:
 * the place the link was taking them, when it is one they may follow, else
 * Saroh. A `redirect` back to a sign-in page is dropped, since following it
 * would bring them straight back here.
 */
export function signedInDestination(
    redirect: string | string[] | null | undefined,
): string {
    const destination = safeDestination(redirect ?? undefined);
    if (!destination) return defaultDestination();
    if (destination.startsWith("/") && isSignedOutPage(destination)) {
        return defaultDestination();
    }
    return destination;
}

/**
 * Where the proxy sends someone already signed in who opens a sign-in page.
 * A `redirect` wins; else a plan picked on saroh.in (`?plan=&cycle=`) goes
 * to onboarding, which sends an owner on to Plan and billing with it picked
 * (owner, 1 Dec 2026); else Saroh.
 */
export function signedInLanding(params: URLSearchParams): string {
    const redirect = params.get("redirect");
    if (redirect) return signedInDestination(redirect);
    return (
        onboardingForPlan(
            params.get("plan") ?? undefined,
            params.get("cycle") ?? undefined,
        ) ?? defaultDestination()
    );
}
