import { prisma } from "@saroh/database";
import type {
    Auth as BetterAuthInstance,
    BetterAuthOptions,
} from "better-auth";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { emailOTP } from "better-auth/plugins";

import {
    CODE_ALLOWED_ATTEMPTS,
    CODE_CHALLENGE_HEADER,
    CODE_LIMIT_MAX,
    CODE_LIMIT_WINDOW_SECONDS,
    sessionCookiePrefix,
    VERIFICATION_OTP_EXPIRY_SECONDS,
    VERIFICATION_OTP_LENGTH,
} from "./constants";
import { mcpOAuthPlugins } from "./mcp-oauth";
import { getTrustedOrigins, isTrustedOrigin } from "./origins";
import { phoneSignIn } from "./phone-sign-in";
import type { OnAuthServerError } from "./server-errors";
import { serverErrorHook } from "./server-errors";

// Re-export so existing consumers (api) keep importing it from @saroh/auth.
export { getTrustedOrigins, isTrustedOrigin } from "./origins";
// Server-side callers (the api's email sender) read the expiry from here; the
// browser must import these from `@saroh/auth/constants` instead — see the note
// in that file.
export {
    CODE_ALLOWED_ATTEMPTS,
    CODE_CHALLENGE_HEADER,
    CODE_LIMIT_MAX,
    CODE_LIMIT_WINDOW_SECONDS,
    CODE_RESEND_SECONDS,
    VERIFICATION_OTP_EXPIRY_SECONDS,
    VERIFICATION_OTP_LENGTH,
} from "./constants";
export {
    businessSetKey,
    businessSetOf,
    MCP_IDLE_SECONDS,
    MCP_SCOPES,
    mcpAddressesOf,
    OAUTH_PICK_SECONDS,
    oauthPickIdentifier,
    readOAuthPick,
    verifyMcpAccessToken,
} from "./mcp-oauth";
export type { McpAddresses, McpTokenClaims } from "./mcp-oauth";
export { startPhoneSession } from "./phone-sign-in";
export type { AuthServerFault, OnAuthServerError } from "./server-errors";

const IS_PRODUCTION = process.env.NODE_ENV === "production";

/**
 * A FIXED, well-known development-only Better Auth secret. Used ONLY when
 * `BETTER_AUTH_SECRET` is unset AND we are not in production, so a fresh clone
 * boots with just `DATABASE_URL`. It is deliberately constant (not random) so
 * the api and every session-validating app derive the SAME key and
 * cross-subdomain session validation still works locally. NEVER used in
 * production — `resolveAuthSecret` throws there instead.
 */
const DEV_FALLBACK_AUTH_SECRET =
    "saroh-dev-insecure-better-auth-secret-do-not-use-in-production";

let warnedAuthSecretFallback = false;

/**
 * Resolve the Better Auth secret. Returns `BETTER_AUTH_SECRET` when set. When it
 * is absent: in production this THROWS (a real secret is mandatory); outside
 * production it falls back to {@link DEV_FALLBACK_AUTH_SECRET} with a one-time
 * warning, so local dev needs no secret configured.
 */
export function resolveAuthSecret(): string {
    const secret = process.env.BETTER_AUTH_SECRET;
    if (secret) return secret;

    if (IS_PRODUCTION) {
        throw new Error(
            "BETTER_AUTH_SECRET is not set — api hosts Better Auth and every app that validates sessions must load the same secret or session validation fails.",
        );
    }

    if (!warnedAuthSecretFallback) {
        warnedAuthSecretFallback = true;
        console.warn(
            "⚠️  BETTER_AUTH_SECRET is not set — using a fixed, INSECURE dev fallback. " +
                "Set BETTER_AUTH_SECRET for any shared/staging/prod environment.",
        );
    }
    return DEV_FALLBACK_AUTH_SECRET;
}

/** Email delivery is injected by the consuming app (accounts sends real
 *  mail; api never triggers sends). Keeping the signature here means the
 *  session-relevant config below stays identical across both apps. */
type EmailSender = (args: {
    to: string;
    url: string;
    token: string;
}) => Promise<void> | void;

export interface CreateAuthOptions {
    /**
     * Deliver a one-time verification CODE. This — not the link sender below —
     * is what a signing-up user actually receives, because `emailOTP` is
     * configured with `overrideDefaultEmailVerification`, which swaps the
     * built-in link mail for a code.
     *
     * `type` distinguishes the flows that share the OTP machinery, so the mail
     * copy can say what the code is for.
     */
    sendVerificationOTP?: (args: {
        to: string;
        otp: string;
        type:
            | "sign-in"
            | "email-verification"
            | "forget-password"
            | "change-email";
    }) => Promise<void> | void;
    sendResetPassword?: EmailSender;
    /**
     * Tell the owner of an address that someone tried to sign up with it.
     *
     * With `requireEmailVerification` on, Better Auth answers a sign-up for an
     * address that already has an account exactly as it answers a new one, so
     * the screen cannot be used to find out who is registered. No code is
     * sent, though, and the person is left reading "Check your email" with
     * nothing arriving. This mail is the way out, and it reaches only the
     * mailbox's owner: it says they already have an account and offers
     * Sign in and Reset password.
     */
    sendExistingAccountNotice?: (args: {
        to: string;
        /**
         * The sign-up page's own origin, when the request named a trusted
         * one: where its Sign in and Reset password pages are.
         */
        origin?: string;
    }) => Promise<void> | void;
    /**
     * Approve an email change. Sent to the account's CURRENT address (not the
     * new one) — that is what makes the flow takeover-resistant: whoever holds
     * the existing mailbox authorizes the move. `newEmail` is included so the
     * message can name the destination.
     */
    sendChangeEmailConfirmation?: (args: {
        to: string;
        newEmail: string;
        url: string;
        token: string;
    }) => Promise<void> | void;
    /** Confirm account deletion via a one-time link, never a bare API call. */
    sendDeleteAccountVerification?: EmailSender;
    /**
     * Told just before a user's row is deleted, once the deletion is
     * allowed (they are no business's only owner), with their id only:
     * the host's chance to record what the deletion takes with it (the
     * API raises a billing notice for each business billed to one of
     * their billing profiles, DEC-167). Whatever it throws is swallowed:
     * it can't block a deletion.
     */
    onUserDeleting?: (user: { id: string }) => Promise<void> | void;
    /**
     * The address this instance answers on, when it isn't BETTER_AUTH_URL. A
     * browser takes a session cookie only for the address's own domain, so
     * one API on two domains needs one instance for each (DEC-204).
     */
    baseURL?: string;
    /**
     * Told once, after a user's row is first written (sign-up by password
     * or through a provider). Handed the id only, never the email or name,
     * and the sign-up request's `Cookie` header (null when there was no
     * request), for the API to read where the person came from (DEC-187).
     * Whatever it throws is swallowed: it can't fail a sign-up.
     */
    onUserCreated?: (user: { id: string }, cookieHeader: string | null) => void;
    /**
     * Asked before any session is made for a user, however they signed in
     * (a code, a password, a provider). False refuses the session, and with
     * it the sign-in. The API holds a person whose sign-in email Saroh staff
     * just changed (admin console U9): nobody signs in to the new address
     * until the hold ends or a second staff member confirms. A throw refuses
     * too: a hold that can't be checked is not assumed lifted.
     */
    mayStartSession?: (user: { id: string }) => Promise<boolean> | boolean;
    /**
     * Told after a session starts because the person proved their mailbox
     * with a code ({@link MAILBOX_PROOF_PATHS}), never a password or a
     * provider. The API clears a staff-marked verification then: the
     * address is now theirs by their own proof. Whatever it throws is
     * swallowed: it can't fail a sign-in.
     */
    onMailboxProven?: (user: { id: string }) => Promise<void> | void;
    /**
     * Told when Better Auth answered a request 5xx: the thrown value and the
     * status, for the host's error reporter. Never told about an expected
     * outcome (a wrong password, an unverified email, a rate limit, a failed
     * validation). Whatever it throws is swallowed: it can't fail a sign-in.
     * See `server-errors.ts`.
     */
    onServerError?: OnAuthServerError;
    /**
     * The proxies in front, as address ranges: the sign-in rate limit reads
     * the client from `X-Forwarded-For` past them, from the right, as the
     * host's own `trust proxy` does. None: only a single-address header.
     */
    trustedProxies?: string[];
    /**
     * Asked before a code or link is mailed to an address someone typed
     * ({@link CODE_MAIL_PATHS}, and a password sign-in to an unproven
     * account once the password is right), with that address, lowercased: the API's
     * per-address cap, on top of the per-caller rate limit, with the bot
     * challenge's token the page sent in {@link CODE_CHALLENGE_HEADER}. A
     * wait refuses with 429 and `X-Retry-After`, as the rate limit does;
     * `challenge` refuses with 400 `CHALLENGE`, as phone sign-in's start
     * does, and the page sends again with a token. Asked whether or not the
     * address has an account, so a refusal says nothing about that. Not
     * asked on a server-side `auth.api` call (staff's own sends).
     */
    /**
     * A sign-in with an email and a password or code was refused. The host
     * records it where it matters (a Saroh staff account, admin review B4).
     * Run in the background, never awaited by the response; a failure here
     * is swallowed.
     */
    onSignInFailed?: (email: string) => Promise<void>;
    mayMailCode?: (
        email: string,
        challenge: {
            turnstileToken: string | null;
            path: string;
            /** The API address asked (`Host`), for whose edition's check it is. */
            host: string | null;
        },
    ) => Promise<{ retryAfterSeconds: number } | { challenge: true } | null>;
    /**
     * This instance's GitHub OAuth app. GitHub allows one callback address
     * per app, so each edition's API address needs its own pair (KTD5).
     * Unset: `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET`, as before. Null: no
     * GitHub on this instance, and a GitHub sign-in is refused as an unknown
     * provider.
     */
    github?: { clientId: string; clientSecret: string } | null;
    /**
     * Null: no Google on this instance, and a Google sign-in is refused as
     * an unknown provider, as GitHub is (DEC-286: Global, until Google has
     * verified the app). Unset: `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET`.
     */
    google?: null;
    /**
     * Wrong passwords per account (A-03): `blocked` before a password
     * sign-in turns it away with a neutral 429 once the account's window is
     * used up; `failed` counts each wrong password (any 401). Keyed by the
     * address asked for, known or not, so it says nothing about whether an
     * account exists. A window, never a permanent lock.
     */
    passwordTries?: {
        blocked: (
            email: string,
        ) => Promise<{ retryAfterSeconds: number } | null>;
        failed: (email: string) => Promise<void>;
    };
    /**
     * Where the sign-in rate limit counts, shared by every API replica and
     * kept across deploys (the host's Redis, 03-M7). Unset: Better Auth's
     * own memory store, per process.
     */
    rateLimitStorage?: {
        consume: (
            key: string,
            rule: { window: number; max: number },
        ) => Promise<{ allowed: boolean; retryAfter: number | null }>;
    };
}

/**
 * Better Auth's `emailAndPassword.onExistingUserSignUp` (1.6): called when a
 * sign-up names an address that already has an account, and only while the
 * duplicate answer is the generic one (`requireEmailVerification`).
 *
 * A failure to send must not change what the sign-up answers, or the two
 * cases could be told apart again. So it is logged here and goes no further.
 */
export function existingUserSignUpHook(
    send: CreateAuthOptions["sendExistingAccountNotice"],
) {
    return async (
        { user }: { user: { email: string } },
        request?: Request,
    ): Promise<void> => {
        if (!send) return;
        const asked = request?.headers.get("origin") ?? undefined;
        const origin = asked && isTrustedOrigin(asked) ? asked : undefined;
        try {
            await send({ to: user.email, ...(origin ? { origin } : {}) });
        } catch (error) {
            console.error(
                "[auth] The existing-account email could not be sent.",
                error instanceof Error ? error.name : "unknown error",
            );
        }
    };
}

/**
 * Refuse to delete a user who is the ONLY OWNER of an Organization.
 *
 * `Membership` cascades on user delete but `Organization` does not — nothing in
 * the schema ties an org's lifetime to a person. So deleting the last OWNER
 * would strand the tenant: the org, its stores, sites, orders and audit history
 * would all survive with no one able to reach them, and no UI to recover it.
 * Ownership must be transferred (or the org deleted) first.
 *
 * Runs inside Better Auth's `beforeDelete` hook, so throwing here aborts the
 * deletion before any row is touched.
 */
/**
 * A Saroh staff account (any `PlatformAdmin` row, revoked or not) is not
 * deleted from the account page: its grant history must stay (admin review
 * A5). The database refuses too (`onDelete: Restrict`); this says why.
 */
async function assertNotStaff(userId: string): Promise<void> {
    const grant = await prisma.platformAdmin.findUnique({
        where: { userId },
        select: { id: true },
    });
    if (!grant) return;
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- APIError extends Error at runtime; see assertNotSoleOwner
    throw new APIError("BAD_REQUEST", {
        message:
            "This account is on Saroh's team, so it can't be deleted here. Ask a Platform owner.",
    });
}

async function assertNotSoleOwner(userId: string): Promise<void> {
    const ownerships = await prisma.membership.findMany({
        where: { userId, role: "OWNER" },
        select: {
            organizationId: true,
            organization: { select: { name: true } },
        },
    });
    if (ownerships.length === 0) return;

    const stranded: string[] = [];
    for (const ownership of ownerships) {
        const otherOwners = await prisma.membership.count({
            where: {
                organizationId: ownership.organizationId,
                role: "OWNER",
                userId: { not: userId },
            },
        });
        if (otherOwners === 0) {
            stranded.push(ownership.organization.name);
        }
    }

    if (stranded.length > 0) {
        // better-auth's APIError extends Error at runtime (prototype chain
        // APIError -> InternalAPIError -> Error), and better-call declares
        // `InternalAPIError extends Error`. But it exposes APIError as a const
        // with a construct signature rather than a class, so only-throw-error
        // cannot see the inheritance and its `allow` option has no named class
        // to match. Scoped to this one throw (`phone-sign-in.ts` disables it the
        // same way). reportUnusedDisableDirectives is on, so this line will be
        // flagged as unnecessary once better-auth ships types the rule accepts.
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- see above
        throw new APIError("BAD_REQUEST", {
            message:
                `You are the only owner of ${stranded.join(", ")}. Make someone else an owner, ` +
                `or delete the business first, then delete your account.`,
        });
    }
}

/**
 * The domain the session cookie is shared across, or null for a host-only
 * cookie.
 *
 * The api sets the cookie and every other app reads it, so it has to be scoped
 * to their common parent: `.saroh.in` in production, `.saroh.localhost` in
 * development, where each app runs at its production hostname with
 * `.localhost` appended. It is DERIVED from the api's own URL rather than
 * written down per environment, so the two cannot drift — the old
 * production-only `.saroh.in` left development with a cookie that
 * `app.saroh.localhost` could never see, which plain `localhost` had hidden
 * because browsers share one cookie jar across ports. A host with no parent
 * to share with (`localhost`, an IP address, a two-label name) keeps a
 * host-only cookie.
 */
export function sessionCookieDomain(apiUrl: string | undefined): string | null {
    if (!apiUrl) return null;
    let hostname: string;
    try {
        hostname = new URL(apiUrl).hostname;
    } catch {
        return null;
    }
    if (/^[\d.]+$/.test(hostname) || hostname.startsWith("[")) return null;
    const labels = hostname.split(".");
    if (labels.length < 3) return null;
    return `.${labels.slice(1).join(".")}`;
}

/**
 * The single source of truth for the Better Auth server config. api.saroh.in
 * is the auth host — it owns this instance, the DB, and the secret, and both
 * issues and validates sessions. accounts.saroh.in is the SSO login UI only
 * and talks to api over HTTP; it does not build an instance from this factory.
 * Keeping one factory means secret, adapter, and plugins stay identical
 * wherever it is constructed — the precondition for shared-DB cross-subdomain
 * session validation.
 *
 * Milestone 1: core only (email/password + verification + reset, GitHub +
 * Google OAuth) plus `emailOTP`. Advanced plugins are layered on per M2
 * slice.
 *
 * **A merchant signs up and signs in with an emailed code** (owner, 10 Oct
 * 2026); a password is optional and set later from the account page. Both
 * are `emailOTP`'s own endpoints, nothing of ours:
 * `POST /email-otp/send-verification-otp` with `type: "sign-in"`, then
 * `POST /sign-in/email-otp`. What makes that safe to offer is the plugin's,
 * and `sign-in-code.test.ts` runs the real library to hold it there:
 *
 * - asking for a code answers the same whether or not the address has an
 *   account, and sends the same email, so the screen can't be used to learn
 *   who is registered;
 * - a right code for a new address makes the account, already verified, and
 *   signs it in; for an existing one it only signs in, password untouched;
 * - a right code for an account whose address was never proven first removes
 *   the password and sessions it was made with
 *   (`revokeUnprovenAccountAccess`), so nobody who signed up with someone
 *   else's address keeps a way in once the owner arrives;
 * - a code is single use, hashed at rest, good for
 *   `VERIFICATION_OTP_EXPIRY_SECONDS`, and spent after
 *   `CODE_ALLOWED_ATTEMPTS` wrong tries;
 * - both endpoints are rate limited (`CODE_LIMIT_MAX` per
 *   `CODE_LIMIT_WINDOW_SECONDS`), as the verify step always was.
 *
 * `disableSignUp` stays off on purpose: with it on, a code for an unknown
 * address is never sent, and "Check your email" with nothing arriving is
 * the dead end the duplicate sign-up email was written to cover.
 *
 * The explicit `BetterAuthOptions` / `BetterAuthInstance` annotations below are
 * required, not stylistic: plugin endpoints are typed with zod schemas, so an
 * INFERRED instance type names `zod/v4/core` through a pnpm-internal
 * `.pnpm/zod@x.y.z/...` path that cannot be written down in a .d.ts (TS2742),
 * and the dts build fails. Pinning the options to the general type keeps the
 * emitted signature nameable. Nothing is lost in practice: server-side callers
 * only touch `auth.api.getSession` / `auth.handler`, and the browser gets its
 * plugin-aware types from `createAuthClient` in ./client instead.
 */
export function createAuth(opts: CreateAuthOptions = {}): BetterAuthInstance {
    return betterAuth(
        authOptions({
            ...opts,
            mayStartSession: refuseDemoOwners(opts.mayStartSession),
        }),
    );
}

/** A person's memberships, each saying whether its business is a demo. */
export type MembershipDemoReader = (
    userId: string,
) => Promise<{ organization: { isDemo: boolean; isShowcase?: boolean } }[]>;

const readMembershipDemos: MembershipDemoReader = (userId) =>
    prisma.membership.findMany({
        where: { userId },
        // `isShowcase` is read, never refused (DEC-284): the team works in
        // a showcase business as in a real one.
        select: {
            organization: { select: { isDemo: true, isShowcase: true } },
        },
    });

/**
 * Whether every business a person belongs to is a demo (DEC-188). False
 * for a person with no business yet (they are setting one up) and for one
 * who also belongs to a real business.
 */
export async function onlyDemoMemberships(
    userId: string,
    read: MembershipDemoReader = readMembershipDemos,
): Promise<boolean> {
    const rows = await read(userId);
    return rows.length > 0 && rows.every((row) => row.organization.isDemo);
}

/**
 * The host's `mayStartSession`, and then no session for a demo business's
 * owner (DEC-188): a demo is for looking at, and nobody works in it.
 * `session.create.before` runs for every way in, so a password, an emailed
 * code and Google alike get no session. A throw refuses, as any check that
 * can't be made does.
 */
export function refuseDemoOwners(
    host: CreateAuthOptions["mayStartSession"],
    read: MembershipDemoReader = readMembershipDemos,
): NonNullable<CreateAuthOptions["mayStartSession"]> {
    return async (user) => {
        if (host && !(await host(user))) return false;
        return !(await onlyDemoMemberships(user.id, read));
    };
}

/**
 * {@link createAuth}'s options, on their own so a test can run the real
 * library on them with a database of its own (`sign-in-code.test.ts`).
 */
/**
 * Better Auth's user hooks for what the host asked to be told: a user's
 * first write (`onUserCreated`). Exported for its test; nothing here can
 * fail the write.
 */
export function userDatabaseHooks(
    opts: Pick<
        CreateAuthOptions,
        "onUserCreated" | "mayStartSession" | "onMailboxProven"
    >,
): Pick<BetterAuthOptions, "databaseHooks"> {
    const hooks: NonNullable<BetterAuthOptions["databaseHooks"]> = {};
    const user: NonNullable<
        NonNullable<BetterAuthOptions["databaseHooks"]>["user"]
    > = {};
    if (opts.onUserCreated) {
        const told = opts.onUserCreated;
        user.create = {
            after: (
                row: { id: string },
                context: { headers?: Headers } | null,
            ) => {
                try {
                    told(
                        { id: row.id },
                        context?.headers?.get("cookie") ?? null,
                    );
                } catch {
                    // Never a sign-up's problem.
                }
                return Promise.resolve();
            },
        };
    }
    if (Object.keys(user).length > 0) hooks.user = user;
    const session = sessionHooks(opts);
    if (session) hooks.session = session;
    return Object.keys(hooks).length > 0 ? { databaseHooks: hooks } : {};
}

/**
 * The endpoints whose session is the person's own proof of their mailbox:
 * signing in with an emailed code, and verifying an address with one.
 * Never a password or a provider's sign-in.
 */
/** The endpoints that mail a code or link to the `email` in their body. */
export const CODE_MAIL_PATHS: readonly string[] = [
    "/email-otp/send-verification-otp",
    "/email-otp/request-password-reset",
    "/forget-password/email-otp",
    "/send-verification-email",
    "/request-password-reset",
    // A sign-up mails the address a code, or the existing-account notice.
    // A password sign-in to an unproven account mails a code too, but is
    // asked only once the password is right (`signInCodeMailHook`).
    "/sign-up/email",
];

/** One check run by the host's `hooks.before`; it throws to refuse. */
type BeforeCheck = (ctx: {
    request?: Request;
    path?: string;
    body?: unknown;
    headers?: Headers;
}) => Promise<void>;

/** The address a password sign-in names, lower-cased; null if none. */
function signInEmail(ctx: { path?: string; body?: unknown }): string | null {
    if (ctx.path !== "/sign-in/email") return null;
    const email: unknown = (ctx.body as { email?: unknown } | undefined)?.email;
    return typeof email === "string" && email.trim()
        ? email.trim().toLowerCase()
        : null;
}

/** `hooks.before` for {@link CreateAuthOptions.passwordTries}. */
function passwordTriesBefore(
    tries: NonNullable<CreateAuthOptions["passwordTries"]>,
): BeforeCheck {
    return async (ctx) => {
        const email = ctx.request ? signInEmail(ctx) : null;
        if (!email) return;
        const wait = await tries.blocked(email);
        if (!wait) return;
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- APIError extends Error at runtime; see assertNotSoleOwner
        throw new APIError(
            "TOO_MANY_REQUESTS",
            {
                code: "TOO_MANY_REQUESTS",
                message:
                    "Too many sign-in tries. Wait a while, then try again.",
            },
            { "X-Retry-After": String(wait.retryAfterSeconds) },
        );
    };
}

/** `hooks.after` for {@link CreateAuthOptions.passwordTries}. */
function passwordTriesAfter(
    tries: NonNullable<CreateAuthOptions["passwordTries"]>,
) {
    return createAuthMiddleware(async (ctx) => {
        const email = ctx.request ? signInEmail(ctx) : null;
        if (!email) return;
        const returned: unknown = ctx.context.returned;
        if (returned instanceof APIError && returned.statusCode === 401)
            await tries.failed(email);
    });
}

/** The sign-ins that name an address and can be refused. */
const SIGN_IN_PATHS: readonly string[] = [
    "/sign-in/email",
    "/sign-in/email-otp",
];

/** Better Auth's `hooks.after` for {@link CreateAuthOptions.onSignInFailed}. */
function signInFailedHook(
    told: NonNullable<CreateAuthOptions["onSignInFailed"]>,
) {
    // eslint-disable-next-line @typescript-eslint/require-await -- the hook must return a promise; the work is left running on purpose (07 F6)
    return createAuthMiddleware(async (ctx) => {
        if (!SIGN_IN_PATHS.includes(ctx.path)) return;
        // A refusal comes back as an APIError (by name across copies).
        const returned = ctx.context.returned as { name?: unknown } | undefined;
        if (returned?.name !== "APIError") return;
        const email: unknown = (ctx.body as { email?: unknown } | undefined)
            ?.email;
        if (typeof email !== "string" || !email.trim()) return;
        // In the background: awaited, the extra lookups for a known or staff
        // account would show in the response time (07 F6). Never a
        // sign-in's problem if it fails.
        void Promise.resolve()
            .then(() => told(email.trim().toLowerCase()))
            .catch(() => undefined);
    });
}

/** The host's per-address cap refused a code: 429 with the wait, or `CHALLENGE`. */
interface MailRefusal {
    status: "TOO_MANY_REQUESTS" | "BAD_REQUEST";
    body: { code: string; message: string };
    headers: Record<string, string>;
}

/** Asks the host's per-address cap; null when the code may go. */
async function mailRefusal(
    mayMailCode: NonNullable<CreateAuthOptions["mayMailCode"]>,
    email: string,
    ctx: { request?: Request; path?: string; headers?: Headers },
): Promise<MailRefusal | null> {
    const verdict = await mayMailCode(email, {
        turnstileToken: ctx.headers?.get(CODE_CHALLENGE_HEADER) ?? null,
        path: ctx.path ?? "",
        host:
            ctx.headers?.get("host") ??
            (ctx.request ? new URL(ctx.request.url).host : null),
    });
    if (!verdict) return null;
    if ("challenge" in verdict) {
        return {
            status: "BAD_REQUEST",
            body: {
                code: "CHALLENGE",
                message: "Confirm you're not a robot, then try again.",
            },
            headers: {},
        };
    }
    return {
        status: "TOO_MANY_REQUESTS",
        body: {
            code: "TOO_MANY_REQUESTS",
            message:
                "Too many codes asked for this address. Wait a while, then try again.",
        },
        headers: { "X-Retry-After": String(verdict.retryAfterSeconds) },
    };
}

/** Better Auth's `hooks.before` for {@link CreateAuthOptions.mayMailCode}. */
function codeMailHook(
    mayMailCode: NonNullable<CreateAuthOptions["mayMailCode"]>,
): BeforeCheck {
    return async (ctx) => {
        if (!ctx.request || !ctx.path || !CODE_MAIL_PATHS.includes(ctx.path))
            return;
        const email: unknown = (ctx.body as { email?: unknown } | undefined)
            ?.email;
        if (typeof email !== "string" || !email.trim()) return;
        const refusal = await mailRefusal(
            mayMailCode,
            email.trim().toLowerCase(),
            ctx,
        );
        if (!refusal) return;
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- APIError extends Error at runtime; see assertNotSoleOwner
        throw new APIError(refusal.status, refusal.body, refusal.headers);
    };
}

/**
 * `hooks.after` for a password sign-in to an account whose address is not
 * yet proven: the right password answered `EMAIL_NOT_VERIFIED`, so a code
 * goes to the address, within the host's per-address cap. Only here, after
 * the password check: a wrong password answers the same for every address,
 * with no cap asked and nothing mailed (`emailVerification.sendOnSignIn` is
 * off for that reason).
 */
function signInCodeMailHook(mayMailCode: CreateAuthOptions["mayMailCode"]) {
    return createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-in/email") return;
        const returned = ctx.context.returned as
            { name?: unknown; body?: { code?: unknown } } | undefined;
        if (
            returned?.name !== "APIError" ||
            returned.body?.code !== "EMAIL_NOT_VERIFIED"
        )
            return;
        const email = signInEmail(ctx);
        const send =
            ctx.context.options.emailVerification?.sendVerificationEmail;
        if (!email || !send) return;
        const found = await ctx.context.internalAdapter.findUserByEmail(email);
        if (!found) return;
        // Not asked on a server-side `auth.api` call, as `codeMailHook`.
        const refusal =
            mayMailCode && ctx.request
                ? await mailRefusal(mayMailCode, email, ctx)
                : null;
        if (refusal) {
            // A Response: an APIError thrown here keeps the handler's 403.
            return Response.json(refusal.body, {
                status: refusal.status === "BAD_REQUEST" ? 400 : 429,
                headers: refusal.headers,
            });
        }
        // The `emailOTP` plugin's sender: a fresh code to the verify step.
        await ctx.context.runInBackgroundOrAwait(
            send({ user: found.user, url: "", token: "" }, ctx.request),
        );
    });
}

export const MAILBOX_PROOF_PATHS: readonly string[] = [
    "/sign-in/email-otp",
    "/email-otp/verify-email",
];

function sessionHooks(
    opts: Pick<CreateAuthOptions, "mayStartSession" | "onMailboxProven">,
): NonNullable<BetterAuthOptions["databaseHooks"]>["session"] | null {
    const { mayStartSession, onMailboxProven } = opts;
    if (!mayStartSession && !onMailboxProven) return null;
    return {
        create: {
            ...(mayStartSession
                ? {
                      before: async (row: { userId: string }) => {
                          try {
                              if (await mayStartSession({ id: row.userId })) {
                                  return;
                              }
                          } catch (error) {
                              console.error(
                                  "[auth] mayStartSession failed; the session is refused.",
                                  error instanceof Error
                                      ? error.name
                                      : "unknown error",
                              );
                          }
                          return false;
                      },
                  }
                : {}),
            ...(onMailboxProven
                ? {
                      after: async (
                          row: { userId: string },
                          context: { path?: string } | null,
                      ) => {
                          if (
                              !MAILBOX_PROOF_PATHS.includes(context?.path ?? "")
                          )
                              return;
                          try {
                              await onMailboxProven({ id: row.userId });
                          } catch {
                              // Never a sign-in's problem.
                          }
                      },
                  }
                : {}),
        },
    };
}

/** The host's `before` and `after` hooks, only those it asked for. */
function authHooks(opts: CreateAuthOptions): Pick<BetterAuthOptions, "hooks"> {
    const before = [
        opts.passwordTries && passwordTriesBefore(opts.passwordTries),
        opts.mayMailCode && codeMailHook(opts.mayMailCode),
    ].filter((h) => !!h);
    const after = [
        opts.passwordTries && passwordTriesAfter(opts.passwordTries),
        opts.onSignInFailed && signInFailedHook(opts.onSignInFailed),
        // Last: its refusal replaces the answer and ends the loop.
        signInCodeMailHook(opts.mayMailCode),
    ].filter((h) => !!h);
    return {
        hooks: {
            ...(before.length
                ? {
                      before: createAuthMiddleware(async (ctx) => {
                          for (const check of before) await check(ctx);
                      }),
                  }
                : {}),
            ...(after.length
                ? {
                      after: createAuthMiddleware(async (ctx) => {
                          for (const hook of after) {
                              const { response } = (await hook(ctx)) as {
                                  response?: unknown;
                              };
                              // A hook's own answer replaces the response.
                              if (response instanceof Response) return response;
                          }
                      }),
                  }
                : {}),
        },
    };
}

/**
 * Reading the session is not counted by address. The workspace and accounts
 * read it from their servers, so one address carries many people. It answers
 * nothing without a session cookie signed with the auth secret, which is
 * checked before any database read, so the cookie is the bound.
 */
const SESSION_READ_RULES = { "/get-session": false } as const;

export function authOptions(opts: CreateAuthOptions = {}): BetterAuthOptions {
    const secret = resolveAuthSecret();
    const baseURL = opts.baseURL ?? process.env.BETTER_AUTH_URL;
    const cookieDomain = sessionCookieDomain(baseURL);

    const options: BetterAuthOptions = {
        secret,
        baseURL,
        // `jwt()` (AI apps' sign-in) adds a session-to-JWT `/token`: nothing
        // here hands a session out as a bearer token.
        disabledPaths: ["/token"],
        rateLimit: {
            ...(opts.rateLimitStorage
                ? { customStorage: opts.rateLimitStorage }
                : {}),
            customRules: SESSION_READ_RULES,
        },
        trustedOrigins: getTrustedOrigins(),
        database: prismaAdapter(prisma, {
            provider: "postgresql",
        }),
        // Only when the host asked to be told: no hook otherwise.
        ...userDatabaseHooks(opts),
        // Only when the host asked to be told: Better Auth's own logging of
        // these errors otherwise.
        ...(opts.onServerError
            ? { onAPIError: serverErrorHook(opts.onServerError) }
            : {}),
        ...authHooks(opts),
        account: {
            accountLinking: {
                enabled: true,
                // No provider is trusted blindly (GC-17): a Google or GitHub
                // sign-in links to an account with the same address only
                // when the provider says it verified that address (Better
                // Auth reads the flag), which every normal Google account
                // has. Trusting Google outright also linked the rare
                // address Google itself marks unverified.
                trustedProviders: [],
            },
            // Sign-in tokens are kept encrypted (GC-08). Saroh never uses
            // them, and Google Calendar keeps its own, sealed under its own
            // key; this keeps a database copy from holding a live token.
            // Rows written before stay readable: Better Auth passes a
            // token through as it is unless it looks encrypted, and no
            // GitHub or Google token looks like that (they start `gho_`
            // and `ya29.`).
            encryptOAuthTokens: true,
        },
        emailAndPassword: {
            enabled: true,
            requireEmailVerification: true,
            /*
             * A reset ends every other session.
             *
             * Someone resetting a password is often doing it because something
             * felt wrong, and leaving the other sessions alive means whoever
             * they are worried about keeps their access. The screens say so
             * before the save and again after it — the warning is on the form
             * itself, not only in the panel beside it, because that panel is
             * gone below 760px.
             */
            revokeSessionsOnPasswordReset: true,
            sendResetPassword: async ({ user, url, token }) => {
                await opts.sendResetPassword?.({ to: user.email, url, token });
            },
            // A second sign-up for an address that has an account: the
            // screen says the same as for a new one, and the mailbox's owner
            // is told how to get in.
            onExistingUserSignUp: existingUserSignUpHook(
                opts.sendExistingAccountNotice,
            ),
        },
        emailVerification: {
            sendOnSignUp: true,
            // Someone who signed up, missed the code and came back to sign in
            // with the right password gets a fresh one automatically — so the
            // 403 is always actionable. The login form reads
            // EMAIL_NOT_VERIFIED and forwards them to the verify screen, where
            // that code is already waiting. Sent by `signInCodeMailHook`, not
            // here, so the per-address cap is asked only after the password.
            sendOnSignIn: false,
            // Verifying the code IS the sign-in. Without this, a user who just
            // proved mailbox control would be bounced to /login to retype the
            // password they entered ninety seconds ago — the dead end this
            // flow exists to remove.
            autoSignInAfterVerification: true,
            // `sendVerificationEmail` is deliberately NOT set here. The
            // `emailOTP` plugin installs its own through its `init` hook, and
            // Better Auth merges the two with `defu(userOptions, pluginOptions)`
            // — first argument wins — so anything defined here would silently
            // beat the plugin and mail a LINK instead of a code. Leaving it out
            // is what makes every core path that "sends a verification email"
            // (sign-up, sign-in, the send-verification-email endpoint) emit the
            // code the verify screen is built to accept.
        },
        user: {
            // A verified phone (DEC-196), read on the session so the account
            // page can show it. `input: false`: never set through
            // `/update-user`; only the API writes it, after checking the
            // OTP widget's token on the server (`account-phone/`).
            additionalFields: {
                phoneE164: { type: "string", required: false, input: false },
                phoneVerifiedAt: {
                    type: "date",
                    required: false,
                    input: false,
                },
            },
            changeEmail: {
                enabled: true,
                // Approval goes to the CURRENT address. `updateEmailWithoutVerification`
                // is deliberately left off: an unverified account must not be
                // able to move its own login identity without proving mailbox
                // control, or an unverified signup on someone else's address
                // becomes a way to squat a second one.
                sendChangeEmailConfirmation: async ({
                    user,
                    newEmail,
                    url,
                    token,
                }) => {
                    await opts.sendChangeEmailConfirmation?.({
                        to: user.email,
                        newEmail,
                        url,
                        token,
                    });
                },
            },
            deleteUser: {
                enabled: true,
                // With a verification sender configured, Better Auth requires a
                // one-time emailed link — deletion is never a single API call.
                sendDeleteAccountVerification: async ({ user, url, token }) => {
                    await opts.sendDeleteAccountVerification?.({
                        to: user.email,
                        url,
                        token,
                    });
                },
                // Last line of defence: refuse to strand a tenant (see
                // assertNotSoleOwner). Runs before any row is deleted.
                beforeDelete: async (user) => {
                    await assertNotSoleOwner(user.id);
                    await assertNotStaff(user.id);
                    try {
                        await opts.onUserDeleting?.({ id: user.id });
                    } catch (error) {
                        console.error(
                            "[auth] onUserDeleting failed:",
                            error instanceof Error
                                ? error.name
                                : "unknown error",
                        );
                    }
                },
            },
        },
        socialProviders: {
            ...(opts.github === null
                ? {}
                : {
                      github: opts.github ?? {
                          clientId: process.env.AUTH_GITHUB_ID ?? "",
                          clientSecret: process.env.AUTH_GITHUB_SECRET ?? "",
                      },
                  }),
            ...(opts.google === null
                ? {}
                : {
                      google: {
                          clientId: process.env.AUTH_GOOGLE_ID ?? "",
                          clientSecret: process.env.AUTH_GOOGLE_SECRET ?? "",
                          // Sign-in asks for name, email and photo, and its
                          // token covers only those (GC-08): never the
                          // calendar access the same Google client was given
                          // for Google Calendar.
                          includeGrantedScopes: false,
                      },
                  }),
        },
        advanced: {
            // The development environment names its cookie apart from
            // production's (`AUTH_COOKIE_PREFIX`, `constants.ts`).
            cookiePrefix: sessionCookiePrefix(),
            ipAddress: { trustedProxies: opts.trustedProxies },
            crossSubDomainCookies: cookieDomain
                ? { enabled: true, domain: cookieDomain }
                : { enabled: false },
        },
        plugins: [
            // Sign-in by a verified phone: a server-only endpoint the API
            // calls after its own check (`phone-sign-in.ts`).
            phoneSignIn(),
            emailOTP({
                // Replace the built-in verification LINK with a code. The link
                // flow could not work here: it is sent by the api, so its
                // callbackURL resolves against the api's own origin and drops
                // the user on a bare JSON host instead of back in the product.
                // A code keeps the user in the tab they started in.
                overrideDefaultEmailVerification: true,
                otpLength: VERIFICATION_OTP_LENGTH,
                expiresIn: VERIFICATION_OTP_EXPIRY_SECONDS,
                // Codes are short and guessable by construction, so the lockout
                // — not the entropy — is the control. 5 tries, then the code is
                // burned and the user must request a new one.
                allowedAttempts: CODE_ALLOWED_ATTEMPTS,
                // The plugin's own default, written down because the code
                // step's "Resend code in 30s" is worked out from it
                // (`CODE_RESEND_SECONDS`).
                rateLimit: {
                    window: CODE_LIMIT_WINDOW_SECONDS,
                    max: CODE_LIMIT_MAX,
                },
                // Never store a usable code at rest: a DB leak must not hand an
                // attacker a working second factor for every pending signup.
                storeOTP: "hashed",
                sendVerificationOTP: async ({ email, otp, type }) => {
                    await opts.sendVerificationOTP?.({ to: email, otp, type });
                },
            }),
            // Sign-in for AI apps over MCP (`mcp-oauth.ts`); the API's
            // `API_MCP` switch answers 404 for all of it while off.
            ...mcpOAuthPlugins(baseURL),
        ],
    };

    return options;
}

export type Auth = ReturnType<typeof createAuth>;
