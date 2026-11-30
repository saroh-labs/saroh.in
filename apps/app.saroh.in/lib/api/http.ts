import { requestOrigin } from "@saroh/auth/origins";
import { cookies, headers } from "next/headers";
import { forbidden, unstable_rethrow } from "next/navigation";
import { cache } from "react";

import { ApiError } from "@/lib/api/errors";
import { toFailure } from "@/lib/api/failure";
import { readOnce, scopedOrg } from "@/lib/api/read-scope";
import { roleDeniedMessage } from "@/lib/api/role-denied";
import type { Said } from "@/lib/api/unreached";
import {
    SAID_HEADER,
    SIGNED_OUT,
    UNREACHED,
    WRITE_TIMEOUT_MS,
} from "@/lib/api/unreached";
import type { PlanRefusal } from "@/lib/billing/refusal";
import { EDITION } from "@/lib/edition";
import type { RateItem } from "@/lib/gst-rates/missing";
import type { BusinessDetail } from "@/lib/organizations/business-details";
import { pickActive } from "@/lib/organizations/choose";
import type { Organization } from "@/lib/organizations/service";

import { env } from "@/env";

/**
 * Canonical org-scoped HTTP plumbing for every app.saroh.in data-access client
 * (S3-005 CRM, stores, products, orders, sites, forms, members, content,
 * notifications, analytics, …). This is the single source of the fetch
 * plumbing: services import `apiFetch`/`getActiveOrgId`/`orgBase`/`getJson`/
 * `getList` from here instead of re-declaring their own copies.
 *
 * Every call forwards the request's session cookie so api.saroh.in derives the
 * user and enforces org membership + the relevant role policy. Org-scoped calls
 * additionally carry the active organization id (from the `active_org` cookie)
 * both in the path (`/organizations/:organizationId/...`) and as the
 * `x-organization-id` header — switching orgs actually changes the context
 * server components read. Server-only: imports next/headers, so it must never
 * reach a client component. The app never imports @saroh/database — these
 * clients reach data only through the API.
 */

const API_URL =
    env.API_URL ??
    env.NEXT_PUBLIC_API_URL ??
    env.NEXT_PUBLIC_BETTER_AUTH_URL ??
    "https://api.saroh.in";

/** Cookie holding the active organization id (readable server-side). */
export const ACTIVE_ORG_COOKIE = "active_org";

/** Discriminated result so a client component can surface a message inline. */
export type CrmResult<T> =
    | { ok: true; data: T }
    | {
          ok: false;
          error: string;
          /** The field the API says the refusal is about (`failure.ts`). */
          field?: string;
          /** What the business must add first (DEC-068); see `failure.ts`. */
          missing?: BusinessDetail[];
          /** Its plan refused it (U13); shown as the notice (`reportFailure`). */
          plan?: PlanRefusal;
          /** What has no GST rate; asked for in place (`failure.ts`). */
          rates?: RateItem[];
          /** Refused by role (`role-denied.ts`): a notice, not an error. */
          denied?: true;
          /**
           * The session ended (a 401). `error` is the signed-out sentence,
           * which the toast shows with its "Sign in" button (`unreached.ts`).
           */
          expired?: true;
          /** It never got an answer: offline, or 20 seconds went by. */
          unreached?: true;
      };

/**
 * The caller's businesses as the API lists them, this deployment's edition
 * only, or null when the list can't be read. ONE call per request: the
 * active business below and the chrome's list (`organizationsOnce`) both
 * read it from here. A bare `fetch`, not `apiFetch`: `apiFetch` resolves
 * the active business through this, and going through it would recurse.
 * Only for a render; a Server Action that has just changed the list reads
 * it fresh (`listOrganizations`).
 */
export const memberOrganizations = cache(
    async (): Promise<Organization[] | null> => {
        const cookie = (await headers()).get("cookie") ?? "";
        const res = await readOnce(`${API_URL}/organizations`, {
            headers: { "content-type": "application/json", cookie },
            cache: "no-store",
        });
        if (!res.ok) return null;
        const orgs = (await res.json().catch(() => null)) as
            Organization[] | null;
        // This deployment's businesses only (DEC-204): otherwise a person
        // in both editions, with no business chosen, saw one business's
        // name over another's data.
        return Array.isArray(orgs)
            ? orgs.filter((o) => (o.edition ?? "INDIA") === EDITION)
            : null;
    },
);

/**
 * The active organization id: the `active_org` cookie when the caller is still
 * a member of it, otherwise their first organization.
 *
 * The fallback is not cosmetic. The cookie is written ONLY when someone creates
 * an org or explicitly switches, so a user who joined by invitation (or whose
 * session outlived a membership) has none — and reading it raw made every
 * org-scoped call either silently empty (no cookie → no request) or a 403
 * (stale cookie → foreign org). Resolving against real membership here is what
 * makes the data layer agree with the chrome, which has always fallen back to
 * the first org (`resolveActiveOrganization`). A failed org-list lookup leaves
 * the cookie value untouched, so an API outage degrades exactly as before
 * rather than silently retargeting the tenant.
 */
export const getActiveOrgId = cache(async (): Promise<string | null> => {
    const settled = scopedOrg();
    if (settled) return settled;
    const cookieId = (await cookies()).get(ACTIVE_ORG_COOKIE)?.value ?? null;
    const orgs = await memberOrganizations();
    if (orgs === null) return cookieId;
    // A business whose door is paused for them (#800) is passed over while
    // another opens, the chrome's own rule (`pickActive`).
    return pickActive(orgs, cookieId)?.id ?? null;
});

/** Base path for the active org, or null when no org is active. */
export async function orgBase(): Promise<string | null> {
    const orgId = await getActiveOrgId();
    return orgId ? `/organizations/${orgId}` : null;
}

/**
 * One of this file's own two answers to a write, shaped as the API shapes
 * an error, so every caller's `readError` says the sentence unchanged.
 */
function said(what: Said): Response {
    return new Response(
        JSON.stringify({
            message: what === "unreached" ? UNREACHED : SIGNED_OUT,
        }),
        {
            status: what === "unreached" ? 503 : 401,
            headers: {
                "content-type": "application/json",
                [SAID_HEADER]: what,
            },
        },
    );
}

/** Which of the two a response is, or null for the API's own answer. */
function saidBy(res: Response): Said | null {
    const what = res.headers.get(SAID_HEADER);
    return what === "unreached" || what === "signed-out" ? what : null;
}

/** Statuses that may not carry a body (the Fetch standard). */
const NO_BODY = new Set([101, 204, 205, 304]);

/**
 * What every call to the API carries: the session cookie, where the call
 * came from, and the business open, read from the `active_org` cookie
 * against the person's memberships, never from the browser.
 */
async function apiHeaders(): Promise<Record<string, string>> {
    const incoming = await headers();
    const cookie = incoming.get("cookie") ?? "";
    // The API refuses a write with no Origin (#50); say where this came from.
    const origin = requestOrigin(incoming);
    const activeOrgId = await getActiveOrgId();
    return {
        "content-type": "application/json",
        cookie,
        ...(origin ? { origin } : {}),
        ...(activeOrgId ? { "x-organization-id": activeOrgId } : {}),
    };
}

/**
 * A call whose answer is read as it arrives (Ask AI's server-sent events):
 * {@link apiFetch}'s headers, but the response is handed back unread, so
 * nothing is buffered, and there is no 20-second limit, so a long answer
 * isn't cut. A network failure rejects; the caller says so.
 */
export async function apiStream(
    path: string,
    init: RequestInit,
): Promise<Response> {
    return fetch(`${API_URL}${path}`, {
        ...init,
        headers: { ...(await apiHeaders()), ...(init.headers ?? {}) },
        cache: "no-store",
    });
}

/**
 * A read is sent as it always was: a failure rejects, and the page's
 * failed state or boundary says so.
 *
 * A write (anything but GET or HEAD) never rejects (10 Oct 2026). It has
 * 20 seconds; a network failure or that limit answers with the unreached
 * sentence, and a 401 with the signed-out one, each as an ordinary error
 * response. So every write in the app says the same two things, whether it
 * goes through `mutate` or reads the response itself. The answer is read in
 * full inside the limit, so a body cut off at 20 seconds can't pass as a
 * save that returned nothing.
 */
export async function apiFetch(
    path: string,
    init?: RequestInit,
): Promise<Response> {
    const request: RequestInit = {
        ...init,
        headers: { ...(await apiHeaders()), ...(init?.headers ?? {}) },
        cache: "no-store",
    };
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET" && !init?.headers && !init?.signal) {
        return readOnce(`${API_URL}${path}`, request);
    }
    if (method === "GET" || method === "HEAD") {
        return fetch(`${API_URL}${path}`, request);
    }
    const limit = AbortSignal.timeout(WRITE_TIMEOUT_MS);
    try {
        const res = await fetch(`${API_URL}${path}`, {
            ...request,
            signal: init?.signal
                ? AbortSignal.any([init.signal, limit])
                : limit,
        });
        if (res.status === 401) return said("signed-out");
        const body = NO_BODY.has(res.status) ? null : await res.arrayBuffer();
        return new Response(body, {
            status: res.status,
            statusText: res.statusText,
            headers: res.headers,
        });
    } catch (error) {
        // Next's own interrupts are not failures to reach the API.
        unstable_rethrow(error);
        return said("unreached");
    }
}

/**
 * Extract a human message from a JSON error body.
 *
 * Handles all three shapes we actually receive: a bare `{ message }`, a legacy
 * `{ error: "text" }`, and api.saroh.in's standard envelope
 * `{ error: { code, message, ... } }` (see AllExceptionsFilter). The last one
 * used to fall through and return the error OBJECT from a `string`-typed
 * function, so callers rendered "[object Object]" instead of the reason.
 *
 * A refusal by role (`details.code: "ROLE_DENIED"`) reads in
 * `role-denied.ts`'s words, the closer sentence for the permission it names.
 */
export function readError(
    data: {
        message?: string;
        error?: string | { message?: string };
    } | null,
    fallback: string,
): string {
    const denied = roleDeniedMessage(data);
    if (denied) return denied;
    if (typeof data?.message === "string") return data.message;
    const error = data?.error;
    if (typeof error === "string") return error;
    if (error && typeof error.message === "string") return error.message;
    return fallback;
}

/**
 * GET a single resource, distinguishing a genuine absence from a real failure
 * (#101):
 * - a 404 returns `null`, because the resource legitimately doesn't exist;
 * - a 403 calls `forbidden()`, because the caller's role doesn't reach it (#274);
 * - any other non-2xx THROWS, so the failure surfaces via the route error
 *   boundary rather than masquerading as an empty or absent resource.
 *
 * A network error rejects naturally (not caught). A 2xx returns the parsed body.
 */
export async function getJson<T>(path: string): Promise<T | null> {
    const res = await apiFetch(path);
    if (res.status === 404) return null;
    /*
     * A 403 is a role decision, not a failure, and it has to render as one in
     * production. There, Next replaces a thrown server error's message with a
     * digest, so the segment boundary could no longer read the status off an
     * ApiError and told the person to "try again" (#274). `forbidden()` throws
     * an interrupt the nearest `forbidden.tsx` catches, status intact. It needs
     * `experimental.authInterrupts` (next.config.js), and a read that may call
     * it must never sit inside a try/catch, which would swallow the interrupt.
     */
    if (res.status === 403) forbidden();
    if (!res.ok) {
        // An ApiError, not a bare Error, so the status survives the throw
        // wherever the message does: in development, and on the client. See
        // lib/api/errors.ts.
        throw new ApiError(res.status, `GET ${path}`);
    }
    return (await res.json()) as T;
}

/**
 * GET one of the API's public answers, asked with no session and no
 * business (Saroh Social's data deletion status, U8): a 404 is `null`,
 * any other failure throws to the segment boundary, as {@link getJson}.
 */
export async function getPublicJson<T>(
    path: string,
    headers?: Record<string, string>,
): Promise<T | null> {
    const res = await fetch(`${API_URL}${path}`, {
        cache: "no-store",
        ...(headers ? { headers } : {}),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new ApiError(res.status, `GET ${path}`);
    return (await res.json()) as T;
}

/**
 * POST to one of the API's public routes, with no session and no business
 * (a Saroh bill's pay link, billing map U11): the status and the body as
 * answered, for the caller to say. Throws only when the API can't be asked.
 */
export async function postPublicJson(
    path: string,
    body: unknown,
    headers?: Record<string, string>,
): Promise<{ status: number; body: unknown }> {
    const res = await fetch(`${API_URL}${path}`, {
        method: "POST",
        cache: "no-store",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
}

/**
 * GET a collection: like {@link getJson} but 404/absent → `[]`. A 5xx or
 * network failure THROWS (never a silent empty list), so an outage renders the
 * error boundary instead of an indistinguishable "no items yet" empty state.
 */
export async function getList<T>(path: string): Promise<T[]> {
    const v = await getJson<T[]>(path);
    return v ?? [];
}

/**
 * POST/PATCH helper returning a {@link CrmResult}. Forwards the session cookie
 * + active-org header; a non-2xx response becomes `{ ok: false, error }`.
 *
 * It never throws to the caller: a write that didn't reach the API, or
 * wasn't answered in 20 seconds, is `{ ok: false, unreached: true }` with
 * the one sentence for it, and a 401 is `{ ok: false, expired: true }`
 * with the signed-out sentence (`unreached.ts`).
 */
export async function mutate<T>(
    path: string,
    method: "POST" | "PATCH" | "PUT",
    body: unknown,
    fallback: string,
): Promise<CrmResult<T>> {
    try {
        const base = await orgBase();
        if (!base)
            return {
                ok: false,
                error: "No business is open. Choose one and try again.",
            };
        const res = await apiFetch(`${base}${path}`, {
            method,
            body: JSON.stringify(body),
        });
        const data = (await res.json().catch(() => null)) as
            (T & { message?: string; error?: string }) | null;
        if (res.ok) {
            return { ok: true, data: (data ?? {}) as T };
        }
        const by = saidBy(res);
        const { field, missing, plan, rates, denied } = toFailure(
            data,
            fallback,
        );
        return {
            ok: false,
            // An API 5xx says only "Internal server error": the action's own sentence reads better.
            error:
                res.status >= 500 && !by ? fallback : readError(data, fallback),
            ...(field ? { field } : {}),
            ...(missing ? { missing } : {}),
            ...(plan ? { plan } : {}),
            ...(rates ? { rates } : {}),
            ...(denied ? { denied } : {}),
            ...(by === "signed-out" ? { expired: true as const } : {}),
            ...(by === "unreached" ? { unreached: true as const } : {}),
        };
    } catch (error) {
        return unreachedResult(error);
    }
}

/**
 * What a write says when something on the way to the API threw (the read
 * of which business is open, most likely): the unreached sentence. One of
 * Next's own interrupts (a redirect, `forbidden()`) is passed on untouched.
 */
function unreachedResult(error: unknown): {
    ok: false;
    error: string;
    unreached: true;
} {
    unstable_rethrow(error);
    return { ok: false, error: UNREACHED, unreached: true };
}

/**
 * DELETE helper returning a {@link CrmResult}, the counterpart to `mutate`.
 *
 * Lived privately in `organizations/members.ts` while it had two callers; the
 * roles screen made a third, and a third copy is how three error messages come
 * to disagree about what a failed delete says. A 204 has no body, which is
 * why an empty object stands in for `data`.
 */
export async function destroy<T>(
    path: string,
    fallback: string,
): Promise<CrmResult<T>> {
    try {
        const base = await orgBase();
        if (!base)
            return {
                ok: false,
                error: "No business is open. Choose one and try again.",
            };
        const res = await apiFetch(`${base}${path}`, { method: "DELETE" });
        const data = (await res.json().catch(() => null)) as
            (T & { message?: string }) | null;
        if (res.ok) return { ok: true, data: (data ?? {}) as T };
        const by = saidBy(res);
        const { denied } = toFailure(data, fallback);
        return {
            ok: false,
            // An API 5xx says only "Internal server error": the action's own sentence reads better.
            error:
                res.status >= 500 && !by ? fallback : readError(data, fallback),
            ...(denied ? { denied } : {}),
            ...(by === "signed-out" ? { expired: true as const } : {}),
            ...(by === "unreached" ? { unreached: true as const } : {}),
        };
    } catch (error) {
        // Never thrown to the caller, as `mutate`.
        return unreachedResult(error);
    }
}
