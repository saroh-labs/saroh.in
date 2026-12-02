import type { Edition } from "@saroh/edition";

import { EDITION } from "@/lib/edition";
import { cache } from "react";

import { remembered, seedGate } from "@/lib/access/gate-memo";
import { ApiError } from "@/lib/api/errors";
import { toFailure } from "@/lib/api/failure";
import { apiFetch, getActiveOrgId, memberOrganizations } from "@/lib/api/http";
import { scopedOrg } from "@/lib/api/read-scope";
import { businessZone } from "@/lib/format/business-zone";
import { shownRoleLabel } from "@/lib/organizations/storefront-team";

import { pickActive } from "./choose";
import type { OrganizationKind } from "./kind";
import type { NewBillingProfileInput } from "./setup-billing";
import type { Trade } from "./trade";

/**
 * Organization data access for app.saroh.in. Organization is the tenant root
 * (ADR-001): every org-scoped API call carries the active organization id in
 * the `x-organization-id` header, resolved from the `active_org` cookie so
 * switching orgs actually changes the context server components read. Forwards
 * the session cookie to api.saroh.in, which derives the user from the session
 * and enforces membership (a non-member org → 403, handled gracefully).
 * Server-only: imports next/headers (via the shared HTTP plumbing).
 */

/**
 * REVIEWER joined the set in #276: website-only, and narrowed further to the
 * sites it was invited to. The API is the authority — this type exists so the
 * UI can name a role, not decide one.
 */
export type OrganizationRole = "OWNER" | "ADMIN" | "MEMBER" | "REVIEWER";

/** A membership row as returned by GET /organizations. */
export interface Organization {
    id: string;
    name: string;
    slug: string;
    /** When the business was made (ISO). Absent from an older API. */
    createdAt?: string;
    /** Which edition it runs under. Absent from an older API: India. */
    edition?: Edition;
    /** The currency a Global business chose at setup. */
    currency?: string | null;
    /** The built-in this maps to; MEMBER for a role the business invented. */
    role: OrganizationRole;
    /** The role as stored — a built-in name, or an invented role's key. */
    roleKey?: string;
    /** What it is called on screen. */
    roleLabel?: string | null;
    /**
     * What this actor may do here, resolved by the API.
     *
     * Optional so a cached or older response still renders: the nav falls back
     * to the built-in map when it is absent.
     */
    actions?: string[];
    /**
     * What is being set up (DEC-070); words and defaults only. Absent from
     * an API older than it — read it through `kindOf`, which calls that a
     * business.
     */
    kind?: OrganizationKind;
    /**
     * The kind of place it is (DEC-216), one of the template kinds; null
     * when never said. Absent from an API older than it, which reads as
     * none: read it through `tradeOf`.
     */
    trade?: Trade | null;
    /** The trade typed beside Other ("Bakery"); null unless trade is other. */
    tradeOther?: string | null;
    /**
     * The template picked in the public gallery before sign-up (DEC-216),
     * a template id: Turn on Website and New site start on it. Null for
     * most; absent from an older API.
     */
    startTemplate?: string | null;
    /**
     * The IANA zone the business keeps time in (UX-008). Null when never
     * set, absent from an older API: read it through `businessZone`, which
     * calls either India's.
     */
    timeZone?: string | null;
    /**
     * The business's country, an ISO code ("IN"), so a phone field starts
     * on its calling code (#1036). Null when never set, absent from an older
     * API: `PhoneInput` then starts on India's.
     */
    country?: string | null;
    /**
     * `ACTIVE`, or the state an operator put it in (`SUSPENDED`,
     * `PENDING_DELETION`, `DELETED_RETAINED`): read-only, not gone. The
     * chooser lists one that isn't open apart (UX-084). Absent from an
     * older API, which reads as open.
     */
    lifecycleStatus?: string;
    /**
     * This person's access is paused (#800): the business moved to a lower
     * plan with fewer team seats than people. The API refuses its reads
     * (`MEMBER_PAUSED`); the chooser and the shell say so instead.
     */
    paused?: boolean;
}

export interface OrganizationProfileInput {
    legalName?: string;
    type?: string;
    country?: string;
    taxId?: string;
    contactEmail?: string;
    website?: string;
    /** The IANA zone the business keeps time in (UX-008). */
    timezone?: string;
    /**
     * Setup's "Is it registered?": Registered sends true and no type, so
     * the real one is asked for before the business goes live.
     */
    registered?: boolean;
}

/** `src` and utm a business signed up from (#1190), as the API stores them. */
export interface SignupSource {
    src?: string;
    utmSource?: string;
    utmMedium?: string;
    utmCampaign?: string;
}

export interface CreateOrganizationInput {
    name: string;
    /** "What are you setting up?" (DEC-070). Absent, the API stores BUSINESS. */
    kind?: OrganizationKind;
    /** "What kind of place is it?" (DEC-216). Absent: not said. */
    trade?: Trade;
    /** The trade typed beside Other, sent only with trade "other". */
    tradeOther?: string;
    /**
     * The gallery template carried through sign-up (`?template=`, DEC-216),
     * by id or slug. The API keeps it only when it knows it.
     */
    startTemplate?: string;
    /** A Global business's one currency (DEC-204). */
    currency?: string;
    profile?: OrganizationProfileInput;
    /**
     * The `<address>.saroh.app` the business reserves — its first website is
     * served there. Absent, the API derives it from the name.
     */
    address?: string;
    /**
     * What they chose to do first on the setup screen (a goal's key from
     * `lib/modules/goals.ts`). Only words follow from it: the welcome email
     * leads with its next step. Absent: they will decide later.
     */
    goal?: string;
    /**
     * The referral code the browser carried from saroh.in (DEC-156), added
     * by the create action from its cookie, never by a form. The API
     * decides what it means.
     */
    referralCode?: string;
    /**
     * An account manager's `?am=` link the browser carried from saroh.in
     * (DEC-169), and when it was kept: added by the create action from its
     * cookie, never by a form.
     */
    managerLinkCode?: string;
    managerLinkSetAt?: string;
    /**
     * Where the business came from (#1190): `src` and utm from the
     * `saroh_src` cookie saroh.in set, added by the create action, never
     * from the form. Written once by the API.
     */
    signupSource?: SignupSource;
    /**
     * The code of the Saroh teammate helping them, typed at setup
     * (DEC-169). Optional; the API decides whether it names anyone.
     */
    managerCode?: string;
    /**
     * Who Saroh bills for it (DEC-167, R7): one of the owner's billing
     * profiles, or a new one. An owner with a profile must send one; the
     * API names `billingProfile` when they don't.
     */
    billingProfileId?: string;
    newBillingProfile?: NewBillingProfileInput;
}

/** The fields a create's refusal can be about, as the API names them. */
const CREATE_FIELDS = [
    "name",
    "address",
    // Who Saroh bills (DEC-167): the choice, and a new profile's fields.
    "billingProfile",
    "legalName",
    "billingEmail",
    "gstin",
    "gstState",
    "addressLine1",
    "addressLine2",
    "city",
    "postalCode",
] as const;
export type CreateField = (typeof CREATE_FIELDS)[number];

/** Discriminated result so the UI can surface field errors inline. */
export type OrganizationResult<T> =
    { ok: true; data: T } | { ok: false; error: string; field?: CreateField };

/** Whether an address can be reserved at setup, and why not. */
export interface AddressAvailability {
    address: string;
    available: boolean;
    reason?: string;
}

/**
 * The caller's organizations with their role. Empty on ANY failure — this
 * intentionally does NOT throw (unlike getList): it powers `AppHeader`, which
 * renders in the root layout on every authenticated page and must degrade to
 * rendering nothing rather than tripping the global error boundary when the
 * org list can't load. (#101 error-vs-empty distinction is applied to the
 * page-level reads, not this always-present chrome.)
 */
export async function listOrganizations(): Promise<Organization[]> {
    const res = await apiFetch("/organizations");
    if (!res.ok) return [];
    // Only this edition's businesses (DEC-204): the API refuses the others
    // here.
    return shown(
        ((await res.json()) as Organization[]).filter(
            (o) => (o.edition ?? "INDIA") === EDITION,
        ),
    );
}

/** The role's words on screen, not its stored name (DEC-069, L10). */
function shown(orgs: Organization[]): Organization[] {
    return orgs.map((o) => ({ ...o, roleLabel: shownRoleLabel(o.roleLabel) }));
}

/**
 * The resolved active organization: the one named by the `active_org` cookie
 * when the caller is still a member of it, otherwise the first organization
 * (a safe default that also self-heals a stale cookie). Null when the caller
 * belongs to no organization — the zero-org funnel case.
 *
 * Pass `organizations` when the caller has already fetched the list to avoid a
 * second identical round-trip (#102); otherwise it is fetched here, except
 * in a read route or a save whose business is settled, which reads only its
 * own row (`settledMembership`).
 */
export async function resolveActiveOrganization(
    organizations?: Organization[],
): Promise<Organization | null> {
    const settled = organizations ? undefined : scopedOrg();
    if (settled) return settledMembership(settled);
    const orgs = organizations ?? (await organizationsOnce());
    if (orgs.length === 0) return null;
    // One whose door is paused for them is passed over while another opens
    // (#800); with every one paused the shell says so.
    const active = pickActive(orgs, await getActiveOrgId());
    // The document's list holds the row `/me` answers: the page's own
    // reads that follow find it kept (`gate-memo.ts`).
    if (active && !active.paused) await seedGate(active.id, "me", active);
    return active;
}

/**
 * The person's own row of the business list for the business a read route
 * or a save has settled (`scopedOrg`), from `GET /organizations/:id/me`:
 * the same role, permissions and words, without reading every business
 * they belong to (DEC-259). Once per request (`readOnce`), and kept a short
 * while per person and business (`remembered`, success only). A refusal (no
 * longer a member, or a paused seat) or a failure throws, so the read
 * route answers 403 or 503 rather than a role's no. Without the endpoint
 * (404/405 during a deploy) the list answers, as before it.
 */
function settledMembership(orgId: string): Promise<Organization | null> {
    return remembered(orgId, "me", () => readMembership(orgId));
}

async function readMembership(orgId: string): Promise<Organization | null> {
    const path = `/organizations/${encodeURIComponent(orgId)}/me`;
    const res = await apiFetch(path);
    // An API not yet deployed with `/me` (the app ships first): this
    // business's own row of the list, never another's.
    if (res.status === 404 || res.status === 405) {
        const orgs = await organizationsOnce();
        return orgs.find((o) => o.id === orgId && !o.paused) ?? null;
    }
    if (!res.ok) throw new ApiError(res.status, `GET ${path}`);
    const org = (await res.json()) as Organization;
    // This deployment's businesses only (DEC-204), as the list.
    return (org.edition ?? "INDIA") === EDITION
        ? { ...org, roleLabel: shownRoleLabel(org.roleLabel) }
        : null;
}

/**
 * The chrome's two reads, once per request: the caller's businesses, and
 * the one they are in. The shell draws from them and its layout writes the
 * tab's title from them (`generateMetadata`), and React's `cache` makes
 * those one call to the API rather than two. Only for a render: a Server
 * Action that has just changed the list reads it fresh
 * (`listOrganizations`).
 */
export const organizationsOnce = cache(async (): Promise<Organization[]> =>
    // The same call the active business is resolved from (`getActiveOrgId`),
    // so a render asks the API for the list once.
    shown((await memberOrganizations()) ?? []),
);
export const activeOrganizationOnce = cache(() => resolveActiveOrganization());

/**
 * The active business's time zone, for a server component that writes a
 * time into a string (UX-008); client components read `useBusinessZone`.
 * India's when there is no business or it never set one.
 */
export async function activeBusinessZone(): Promise<string> {
    return businessZone(await resolveActiveOrganization());
}

/** The resolved context for an org (requires membership); null on 403/404. */
export async function getOrganization(
    organizationId: string,
): Promise<Organization | null> {
    const res = await apiFetch(`/organizations/${organizationId}`);
    // 403 (non-member) is a legitimate "not accessible", not a server failure:
    // return null rather than throwing so a stale/foreign id degrades cleanly.
    if (res.status === 403 || res.status === 404) return null;
    if (!res.ok) {
        throw new Error(
            `GET /organizations/${organizationId} failed: ${res.status}`,
        );
    }
    return (await res.json()) as Organization;
}

/**
 * Who at Saroh looks after the business (DEC-169, U26): their name and the
 * work email on their staff profile, never the email they sign in with, and
 * no phone. Both can be null, never both at once.
 */
export interface AccountManager {
    name: string | null;
    workEmail: string | null;
}

/**
 * The business's Saroh contact for the account menu, or null while no
 * manager is linked. An aid like the shell's other reads: null too when it
 * can't be read, and the menu then simply doesn't show the card.
 */
export async function accountManagerOrNull(
    organizationId: string,
): Promise<AccountManager | null> {
    try {
        const res = await apiFetch(`/organizations/${organizationId}`);
        if (!res.ok) return null;
        const read = (await res.json()) as {
            accountManager?: AccountManager | null;
        };
        const manager = read.accountManager;
        if (!manager || (!manager.name && !manager.workEmail)) return null;
        return { name: manager.name, workEmail: manager.workEmail };
    } catch {
        return null;
    }
}

/**
 * Onboarding: create an organization. The caller becomes OWNER (ownership is
 * derived from the session server-side, never trusted from the client).
 */
export async function createOrganization(
    input: CreateOrganizationInput,
): Promise<OrganizationResult<{ id: string; slug: string }>> {
    const res = await apiFetch("/organizations", {
        method: "POST",
        body: JSON.stringify(input),
    });
    const data = (await res.json().catch(() => null)) as {
        id?: string;
        slug?: string;
    } | null;

    if (res.ok && data?.id && data.slug) {
        return { ok: true, data: { id: data.id, slug: data.slug } };
    }
    // The API's envelope is `{ error: { message, details } }`.
    const failure = toFailure(data, "That didn't go through. Try again.");
    return {
        ok: false,
        error: failure.error,
        field: (CREATE_FIELDS as readonly string[]).includes(
            failure.field ?? "",
        )
            ? (failure.field as CreateField)
            : undefined,
    };
}

/**
 * Whether an address is free to reserve. Null when the API could not be asked
 * — the form then says nothing rather than guessing, and the create checks it
 * again anyway.
 */
export async function checkOrganizationAddress(
    address: string,
): Promise<AddressAvailability | null> {
    const res = await apiFetch(
        `/organizations/address-availability?address=${encodeURIComponent(address)}`,
    );
    if (!res.ok) return null;
    return (await res.json()) as AddressAvailability;
}
