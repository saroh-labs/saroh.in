import { randomUUID } from "node:crypto";

import { Injectable, Logger } from "@nestjs/common";
import { outsideOrgContext, prisma } from "@saroh/database";

import {
    captureProductEvent,
    telemetryOn,
} from "../../common/observability/posthog";
import { managerCodeOf } from "../organizations/account-manager";
import { referralCodeOf } from "../organizations/referral";
import type { SignupSource } from "../organizations/signup-source";
import { signupSourceOf } from "../organizations/signup-source";
import {
    FIRST_BOOKING_CREATED_TYPE,
    FIRST_ORDER_CREATED_TYPE,
    FIRST_PAYMENT_PROVIDER_CONNECTED_TYPE,
    FIRST_PLAN_UPGRADED_TYPE,
    FIRST_PRODUCT_CREATED_TYPE,
    FIRST_SERVICE_CREATED_TYPE,
    FIRST_SITE_PUBLISHED_TYPE,
    ORGANIZATION_CREATED_TYPE,
} from "./event-contract";

/**
 * The workspace's product milestones, sent to PostHog (DEC-125, widened
 * by DEC-187: each says where the business or account came from).
 *
 * These nine events, and the two upgrade-prompt events below (DEC-187),
 * are the whole list ({@link PRODUCT_EVENTS}). Nothing else about how a
 * business uses the workspace is sent, from the server or from the browser.
 */
export const PRODUCT_MILESTONES = [
    "signed_up",
    "onboarding_finished",
    "first_product_added",
    "first_service_added",
    "site_published",
    "first_order_taken",
    "first_booking_taken",
    "payment_provider_connected",
    "plan_upgraded",
] as const;
export type ProductMilestone = (typeof PRODUCT_MILESTONES)[number];

/**
 * An upgrade prompt shown or pressed (DEC-187, #1197). Not ledger rows:
 * their own send path, `billing/upgrade-prompts.ts`, which sends "shown"
 * once per business, prompt and IST day.
 */
export const UPGRADE_PROMPT_EVENTS = [
    "upgrade_prompt_shown",
    "upgrade_prompt_pressed",
] as const;
export type UpgradePromptEvent = (typeof UPGRADE_PROMPT_EVENTS)[number];

/** The anonymous sign-up page count (DEC-187, added 24 Oct), its own send path. */
export const FUNNEL_EVENTS = ["signup_page_viewed"] as const;

/**
 * What a business does in the workspace, every time, not only the first
 * (owner, 6 Nov 2026, DEC-209): sent by the API after the write, so a
 * browser never sends a product event. Each says the plan and kind of
 * business, and at most a module key, a provider's name or an import's
 * kind and counts; never a name, an amount or anything of a customer's.
 */
export const WORKSPACE_EVENTS = [
    "product_created",
    "service_created",
    "customer_created",
    "order_created",
    "booking_created",
    "website_published",
    "provider_connected",
    "module_turned_on",
    "module_turned_off",
    "import_finished",
    "invoice_issued",
    "discount_created",
    "team_member_invited",
] as const;
export type WorkspaceEvent = (typeof WORKSPACE_EVENTS)[number];

/** The closed list: every product event the API sends; more is the owner's decision. */
export const PRODUCT_EVENTS = [
    ...PRODUCT_MILESTONES,
    ...UPGRADE_PROMPT_EVENTS,
    ...FUNNEL_EVENTS,
    ...WORKSPACE_EVENTS,
] as const;

/**
 * Which activation-ledger row is each business milestone's source. The
 * ledger stores each of these once per Organization (`dedupeKey`), so the
 * milestone is sent once: only when the row was stored, never on a repeat.
 *
 * `onboarding_finished` is the business being set up (the setup form's
 * write). The goal picker after it writes nothing of its own to tell
 * "finished" by: it only switches modules on, and may be skipped.
 */
export const MILESTONE_BY_LEDGER_TYPE: Readonly<
    Partial<Record<string, Exclude<ProductMilestone, "signed_up">>>
> = {
    [ORGANIZATION_CREATED_TYPE]: "onboarding_finished",
    [FIRST_PRODUCT_CREATED_TYPE]: "first_product_added",
    [FIRST_SERVICE_CREATED_TYPE]: "first_service_added",
    [FIRST_SITE_PUBLISHED_TYPE]: "site_published",
    [FIRST_ORDER_CREATED_TYPE]: "first_order_taken",
    [FIRST_BOOKING_CREATED_TYPE]: "first_booking_taken",
    [FIRST_PAYMENT_PROVIDER_CONNECTED_TYPE]: "payment_provider_connected",
    [FIRST_PLAN_UPGRADED_TYPE]: "plan_upgraded",
};

/**
 * Where a business (or an account) came from (DEC-187): the `src` and utm it
 * arrived by, and who referred it: a business by its referral code
 * (DEC-156), an account manager by theirs (DEC-169), both, or nobody. Each
 * code in a key of its own, and only on these server-side events, never a
 * browser tag (DEC-127).
 */
export interface MilestoneSource {
    signupSource: SignupSource | null;
    referrerCode: string | null;
    managerCode: string | null;
}

/**
 * What a milestone says about the business: its plan's key, what kind of
 * business it is and where it came from. Never a name, an email, a phone
 * number, an address, an amount, or anything about its customers.
 */
export interface MilestoneFacts extends MilestoneSource {
    planKey: string | null;
    businessKind: string | null;
    /** A public demo (DEC-188) or a showcase business (DEC-284) sends no milestone. */
    isDemo?: boolean;
}

/** Reads the facts. Replaced in unit tests. */
export type MilestoneFactsReader = (
    organizationId: string,
) => Promise<MilestoneFacts>;

// The referrer's code and the manager's are other rows than the business's
// own, so the reads are made outside any organization context.
const readFacts: MilestoneFactsReader = (organizationId) =>
    outsideOrgContext(async () => {
        const [organization, subscription, broughtIn] = await Promise.all([
            prisma.organization.findUnique({
                where: { id: organizationId },
                select: {
                    kind: true,
                    isDemo: true,
                    isShowcase: true,
                    signupSource: true,
                    referredByOrganization: {
                        select: { referralCode: true },
                    },
                },
            }),
            prisma.subscription.findUnique({
                where: { organizationId },
                select: { plan: { select: { key: true } } },
            }),
            // The manager who brought it in, even if another looks after it now.
            prisma.accountManagerLink.findFirst({
                where: { organizationId, kind: "BROUGHT_IN" },
                orderBy: { startedAt: "asc" },
                select: { platformAdminId: true },
            }),
        ]);
        const manager = broughtIn
            ? await prisma.staffProfile.findUnique({
                  where: { platformAdminId: broughtIn.platformAdminId },
                  select: { managerCode: true },
              })
            : null;
        return {
            planKey: subscription?.plan.key ?? null,
            businessKind: organization?.kind ?? null,
            isDemo:
                organization?.isDemo === true ||
                organization?.isShowcase === true,
            signupSource: signupSourceOf(organization?.signupSource),
            referrerCode: referralCodeOf(
                organization?.referredByOrganization?.referralCode,
            ),
            managerCode: managerCodeOf(manager?.managerCode),
        };
    });

/** The source properties every milestone carries; a code only when there is one. */
export function sourceProperties(
    source: MilestoneSource,
): Record<string, string> {
    const { signupSource, referrerCode, managerCode } = source;
    return {
        ...(signupSource?.src ? { src: signupSource.src } : {}),
        ...(signupSource?.utmSource
            ? { utm_source: signupSource.utmSource }
            : {}),
        ...(signupSource?.utmMedium
            ? { utm_medium: signupSource.utmMedium }
            : {}),
        ...(signupSource?.utmCampaign
            ? { utm_campaign: signupSource.utmCampaign }
            : {}),
        referral_channel:
            referrerCode && managerCode
                ? "both"
                : referrerCode
                  ? "business"
                  : managerCode
                    ? "account_manager"
                    : "none",
        ...(referrerCode ? { referrer_code: referrerCode } : {}),
        ...(managerCode ? { manager_code: managerCode } : {}),
    };
}

/** The value of cookie `name` in a `Cookie` header, or null. */
function cookieValue(header: string, name: string): string | null {
    for (const part of header.split(";")) {
        const at = part.indexOf("=");
        if (at < 0) continue;
        const value = part.slice(at + 1).trim();
        if (part.slice(0, at).trim() === name && value) return value;
    }
    return null;
}

/**
 * Where an account came from, from the sign-up request's cookies, which
 * saroh.in keeps on the parent domain api.saroh.in shares
 * (`apps/saroh.in/lib/referral.ts`): `saroh_src` (a query of `src` and
 * utm), `saroh_ref` (a business's code) and `saroh_am` (`<code>.<seconds>`).
 * Shape checks only, the same as setup's; a value of any other shape is
 * dropped. Whether a code names anyone is setup's to say, on the business.
 */
export function sourceFromCookies(header: string | null): MilestoneSource {
    if (!header) {
        return { signupSource: null, referrerCode: null, managerCode: null };
    }
    const query = new URLSearchParams(cookieValue(header, "saroh_src") ?? "");
    return {
        signupSource: signupSourceOf({
            src: query.get("src") ?? undefined,
            utmSource: query.get("utm_source") ?? undefined,
            utmMedium: query.get("utm_medium") ?? undefined,
            utmCampaign: query.get("utm_campaign") ?? undefined,
        }),
        referrerCode: referralCodeOf(cookieValue(header, "saroh_ref")),
        managerCode: managerCodeOf(
            cookieValue(header, "saroh_am")?.split(".")[0],
        ),
    };
}

/**
 * A person's account was created (`signed_up`). Once per user: Better Auth
 * calls this from the hook that runs when the user's row is first written
 * (`common/auth/auth.ts`), by password or through a provider, with the
 * request's `Cookie` header. The only milestone whose id is the user's:
 * there is no business yet, so it carries no plan and no kind, only where
 * the person came from (DEC-187). Never the email or the name.
 */
export function signedUp(userId: string, cookieHeader: string | null): void {
    if (!telemetryOn()) return;
    captureProductEvent(
        "signed_up",
        userId,
        sourceProperties(sourceFromCookies(cookieHeader)),
    );
}

const REFERRAL_CHANNELS = [
    "business",
    "account_manager",
    "both",
    "none",
] as const;

/** A catalogue plan id's shape (`grow`, `pro`, …); whether it exists isn't checked. */
const PLAN_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function oneOf<T extends string>(
    allowed: readonly T[],
    value: unknown,
): T | undefined {
    return allowed.find((a) => a === value);
}

/**
 * What a sign-up page view may say, from the body accounts' server sends
 * (DEC-187, amended 24 Oct): `src` and utm, the plan and cycle picked on
 * saroh.in, and whether a referral code was carried. Shape checks only; a
 * value of any other shape is dropped. Never a code, an address, a cookie
 * or anything else from the body.
 */
export function signupViewProperties(raw: unknown): Record<string, string> {
    const body = (
        typeof raw === "object" && raw !== null && !Array.isArray(raw)
            ? raw
            : {}
    ) as Record<string, unknown>;
    const { src, utmSource, utmMedium, utmCampaign } =
        signupSourceOf({
            src: body.src,
            utmSource: body.utm_source,
            utmMedium: body.utm_medium,
            utmCampaign: body.utm_campaign,
        }) ?? {};
    const plan =
        typeof body.plan === "string" && PLAN_ID.test(body.plan)
            ? body.plan
            : undefined;
    const cycle = oneOf(["month", "year"], body.cycle);
    return {
        ...(src ? { src } : {}),
        ...(utmSource ? { utm_source: utmSource } : {}),
        ...(utmMedium ? { utm_medium: utmMedium } : {}),
        ...(utmCampaign ? { utm_campaign: utmCampaign } : {}),
        ...(plan ? { plan } : {}),
        ...(cycle ? { cycle } : {}),
        referral_channel:
            oneOf(REFERRAL_CHANNELS, body.referral_channel) ?? "none",
    };
}

/**
 * Someone opened the sign-up page (`signup_page_viewed`): an anonymous
 * count, so the funnel shows who leaves before making an account. Its id is
 * new for every view: no person, no cookie, nothing to join it to
 * `signed_up` by (DEC-187, amended 24 Oct).
 */
export function signupPageViewed(properties: Record<string, string>): void {
    if (!telemetryOn()) return;
    captureProductEvent("signup_page_viewed", randomUUID(), properties);
}

/** The properties a workspace event may carry, by name; anything else is dropped. */
const WORKSPACE_PROPERTIES = [
    "module_key",
    "provider",
    "entity",
    "created",
    "updated",
    "failed",
] as const;
type WorkspaceProperties = Partial<
    Record<(typeof WORKSPACE_PROPERTIES)[number], string | number>
>;

const FACTS_TTL_MS = 10 * 60_000;
// shortcut: one process's memory, so a plan change shows on events up to
// ten minutes late; move to the database read if that ever matters.
const factsCache = new Map<
    string,
    { at: number; facts: Promise<MilestoneFacts> }
>();

function cachedFacts(
    organizationId: string,
    read: MilestoneFactsReader,
): Promise<MilestoneFacts> {
    const now = Date.now();
    const hit = factsCache.get(organizationId);
    if (hit && now - hit.at < FACTS_TTL_MS) return hit.facts;
    if (factsCache.size > 5_000) factsCache.clear();
    const facts = read(organizationId);
    factsCache.set(organizationId, { at: now, facts });
    facts.catch(() => factsCache.delete(organizationId));
    return facts;
}

/** Test seam: forget every cached business. */
export function forgetWorkspaceFacts(): void {
    factsCache.clear();
}

const workspaceLogger = new Logger("WorkspaceEvents");

/**
 * Send one workspace event (DEC-209). Returns at once; the read and the
 * send happen after, and a failure of either is logged and goes no
 * further. A demo business (DEC-188) sends nothing.
 */
export function workspaceAction(
    event: WorkspaceEvent,
    organizationId: string,
    properties: WorkspaceProperties = {},
    read: MilestoneFactsReader = readFacts,
): void {
    if (!telemetryOn()) return;
    const kept = Object.fromEntries(
        WORKSPACE_PROPERTIES.filter((k) => properties[k] !== undefined).map(
            (k) => [k, properties[k]],
        ),
    );
    void cachedFacts(organizationId, read).then(
        (facts) => {
            if (facts.isDemo) return;
            captureProductEvent(event, organizationId, {
                ...kept,
                plan_key: facts.planKey ?? "none",
                business_kind: facts.businessKind ?? "unknown",
            });
        },
        (error: unknown) =>
            workspaceLogger.warn(
                `workspace_event_not_sent ${event} org=${organizationId}: ${
                    error instanceof Error ? error.name : "unknown"
                }`,
            ),
    );
}

@Injectable()
export class ProductMilestones {
    private readonly logger = new Logger(ProductMilestones.name);
    /** Swapped by unit tests; the real one reads the database. */
    facts: MilestoneFactsReader = readFacts;

    /**
     * Called by `ActivationEvents` when the ledger STORED a row (never for
     * a repeat). Returns at once: the read and the send happen after, and a
     * failure of either is logged and goes no further. With PostHog off,
     * nothing is read.
     */
    ledgerStored(type: string, organizationId: string): void {
        const milestone = MILESTONE_BY_LEDGER_TYPE[type];
        if (!milestone || !telemetryOn()) return;
        void this.send(milestone, organizationId);
    }

    private async send(
        milestone: ProductMilestone,
        organizationId: string,
    ): Promise<void> {
        try {
            const facts = await this.facts(organizationId);
            // A demo business (DEC-188) is no one's funnel.
            if (facts.isDemo) return;
            captureProductEvent(milestone, organizationId, {
                plan_key: facts.planKey ?? "none",
                business_kind: facts.businessKind ?? "unknown",
                ...sourceProperties(facts),
            });
        } catch (error) {
            // A degraded path: the milestone is in the ledger, and only
            // PostHog's copy is missing. WARN; a steady stream means the
            // read is broken.
            this.logger.warn(
                `product_milestone_not_sent ${milestone} org=${organizationId}: ${
                    error instanceof Error ? error.name : "unknown"
                }`,
            );
        }
    }
}
