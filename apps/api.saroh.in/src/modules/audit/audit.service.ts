import { Injectable, Logger } from "@nestjs/common";
import type { AuditEvent, Prisma } from "@saroh/database";
import { prisma } from "@saroh/database";

/**
 * The closed set of auditable actions (S1-009). Kept as a typed enum-like
 * const so call sites never pass a raw, typo-prone string. Grouped by the
 * sensitive Organization surfaces this stream covers: membership, Team,
 * Project access, profile, and security actions.
 */
export const AuditAction = {
    OrganizationOnboard: "organization.onboard",
    ProfileUpdate: "profile.update",
    MembershipInvite: "membership.invite",
    MembershipAccept: "membership.accept",
    MembershipRemove: "membership.remove",
    MembershipRoleUpdate: "membership.role.update",
    // A person's extra permissions given or taken away (F17, DEC-039),
    // naming who did it. Metadata lists the action keys and their labels
    // (`given`, `taken`, `givenLabels`, `takenLabels`) and the person's role.
    MembershipExtrasUpdate: "membership.extras.update",
    // Someone on a storefront put on the business's team as Storefront team
    // (F16, DEC-048), by accepting a storefront invite or by the backfill.
    // Written in the join's own transaction by `joinTeamFromStorefront`
    // (`@saroh/database`); metadata names the storefront and the source.
    MembershipStorefrontJoin: "membership.storefront-join",
    TeamCreate: "team.create",
    TeamUpdate: "team.update",
    TeamDelete: "team.delete",
    ProjectAccessGrant: "project.access.grant",
    ProjectAccessRevoke: "project.access.revoke",
    SecretAccess: "secret.access",
    ProductReviewInvite: "product-review.invite",
    ProductReviewReply: "product-review.reply",
    ProductReviewHide: "product-review.hide",
    ProductReviewUnhide: "product-review.unhide",
    // Written by `ModuleLifecycleService` inside its own transaction; listed
    // here so the read can ask for them.
    ModuleEnable: "organization.module.enabled",
    ModuleDisable: "organization.module.disabled",
    PlanChange: "organization.plan.changed",
    // An add-on bought, changed or removed from Settings › Plan (U16);
    // metadata: the add-on, and its quantity before and after. One a plan
    // change ended (DEC-157) says so: `reason: "plan-change"`.
    PlanAddonChange: "organization.plan.addon.changed",
    // Billing profiles from Plan & billing (DEC-167, U5): one made, one
    // edited (it applies to every business on it; `businesses` says how
    // many), and the business billed to another. Field names and ids
    // only, never a value: a profile is its owner's, and an Admin may read
    // the business's activity (R2). Not on Settings › Activity.
    BillingProfileCreate: "billing.profile.created",
    BillingProfileUpdate: "billing.profile.updated",
    BillingProfileChoose: "organization.billing_profile.chosen",
    // The business turned off its autopay to Saroh (billing map U8); the
    // plan stays and the next bills come by link. Metadata: none.
    BillingAutopayOff: "billing.autopay.off",
    StorefrontHoursUpdate: "storefront.hours.update",
    // How a storefront's orders leave, or when they count as late (B17);
    // metadata names the storefront and each change as words.
    StorefrontFulfilmentUpdate: "storefront.fulfilment.update",
    // Customers who share an email linked on their own, or left for staff
    // (DEC-055, C15); metadata names the storefront and the setting as it
    // was and became.
    StorefrontSameEmailUpdate: "storefront.same-email.update",
    // An untracked product marked Sold out by hand at a storefront, or
    // available again (#515); metadata names the product and storefront.
    ProductSoldOutMark: "product.sold-out.mark",
    ProductSoldOutClear: "product.sold-out.clear",
    // Track stock turned on or off (#515), for one product or the whole
    // business, written in the same transaction as the switch
    // (`stock/tracking.ts`). A product's names it; off says how many units
    // were counted to 0 and at how many storefronts; on says whether a
    // first count started it and how many Sold out marks it cleared.
    ProductStockTrackingOn: "product.stock-tracking.on",
    ProductStockTrackingOff: "product.stock-tracking.off",
    BusinessStockTrackingOn: "business.stock-tracking.on",
    BusinessStockTrackingOff: "business.stock-tracking.off",
    // Two customers merged into one (DEC-042, C9), written in the merge's
    // transaction with the survivor as the target. Ids and counts only,
    // never the discarded name, email or phone (DEC-035).
    CustomerMerged: "customer.merged",
    // A customer's details edited by staff (C8), written with the edit;
    // the timeline reads it as "Details changed". Metadata names the parts
    // that changed (`fields`: firstName, email, address, …), never a value.
    CustomerDetailsChanged: "customer.details.changed",
    // A customer's details removed for a privacy request (DEC-042, C11),
    // written in the removal's transaction with the contact as the target.
    // Counts only (what was deleted, blanked or cancelled), never a value.
    CustomerRemoved: "customer.removed",
    // A privacy removal refused because the business is on legal hold
    // (DEC-122): the contact as the target, DENIED, the reason as a code.
    CustomerRemovalRefused: "customer.removal.refused",
    // A customer's "Ask to remove my data" request (DEC-172, #1106): made
    // from their site account (the actor is `system:site-account`; the
    // account and contact in metadata), closed without removal by someone
    // on the team (the reason stays on the request, never here), or marked
    // done by a privacy removal, in its transaction. The request as the
    // target; ids only, never a name or an email.
    CustomerDataRequestCreated: "customer.data_request.created",
    CustomerDataRequestClosed: "customer.data_request.closed",
    CustomerDataRequestDone: "customer.data_request.done",
    // Someone changed one of their own alerts (F14): which alert, which
    // channel, and on or off as it was and became. Their own choice, about
    // no one else, so it carries the value.
    MemberAlertsUpdate: "member.alerts.update",
    // The business turned one of its automatic customer notices on or off
    // (DEC-174, U1 #1132): which kind, and on or off as it was and became.
    // The business's own setting, about no person, so it carries the value.
    CustomerNoticesSetting: "customer-notices.setting",
    // The owner changed the business's web address (DEC-069, plan L2),
    // written in the change's own transaction. Metadata: `from` and `to`,
    // the addresses — public by nature, never a person's detail.
    OrganizationAddressChanged: "organization.address_changed",
    // "Publishing needs approval" turned on or off for a site (DEC-071,
    // T9), owner only, written in the same transaction as the switch.
    // Metadata: `from` and `to`, the setting as it was and became.
    SitePublishApprovalOn: "site.publish_approval.on",
    SitePublishApprovalOff: "site.publish_approval.off",
    // An owner put a version live past "Publishing needs approval" without
    // an approval covering it (DEC-071, KTD-11), written by `putLive` with
    // the publication. Metadata: how it went live (`source`), and the test
    // release when it was one. The target is the new publication.
    SitePublishOverride: "site.publish_approval.override",
    // A publish that kept some changes in the draft (website area U8,
    // KTD-5), written by `putLive` with the publication. Metadata: the
    // site and `leftOut`, the change unit keys (ids, never content). The
    // target is the new publication.
    SitePublishLeftOut: "site.publish.left_out",
    // An approval of one change that a later edit no longer matches
    // (DEC-226, website area U9), written by the publish that found it.
    // Metadata: the change unit keys. The target is the site.
    SiteChangeApprovalVoided: "site.change_approval.voided",
    // A site's draft brought up to its template's newest version by Saroh
    // (DEC-141, `sites/template-upgrade.ts`), written in the upgrade's own
    // transaction with the site as the target and `system:template-upgrade`
    // as the actor. Metadata: the versions it moved between, whether the
    // look and the footer were applied or kept, and counts of pages and
    // sections. Never a name or a line of the site's text.
    SiteTemplateUpgrade: "site.template.upgrade",
    // A GST rate chosen for a service, a product or a course from the rates
    // sheet (the notice's list, or the ask where a payment or an invoice was
    // stopped for a missing rate). No longer written: the sheet records
    // `price.changed` like every other way a rate changes. Kept so rows
    // already written still read (`price-history.ts` `changesOf`).
    // Metadata: the item's kind and name, and the rate `from` and `to`.
    GstRateSet: "gst-rate.set",
    // Price history (owner, 12 Oct 2026; `audit/price-history.ts`): what a
    // product, one of its options, a service or a course costs, written in
    // the transaction of the change. `price.set` is the item's first entry
    // (made, copied or imported at these values), `price.changed` every
    // later one. The target is the item; an option's is its product.
    // Metadata: the kind, the name, the currency, how it was made
    // (`source`), the option when it is one, and `changes` (the typed
    // price, the MRP, the GST rate, "GST on this price": before and after).
    PriceSet: "price.set",
    PriceChanged: "price.changed",
    // "Download your data" (DEC-120): an owner asked for the business's
    // zip, and each time one made a link to download it. The target is the
    // export; metadata is counts and sizes, never a link or a key.
    DataExportRequested: "organization.data_export.requested",
    DataExportDownloaded: "organization.data_export.downloaded",
    // Booking rules (DEC-170, #1038), each written in the transaction of
    // the change. The business's: `changes` (each field before and after,
    // the approval switch and the gap included). A person's own, with the
    // staff member as the target and their name in `staff`: applied at
    // once (`via: "direct"`) or by an approval (`via: "approved"`), with
    // `changes`; and a request's moves — asked (`asked`, the values),
    // approved, turned down (with `reason` when given), withdrawn
    // (`replaced` when a new ask took its place), and replaced by a newer
    // change (`because`: "rules-changed" when the person's rules were
    // changed directly, "approval-off" when the switch went off; owner,
    // 20 Oct 2026).
    BookingRulesUpdate: "booking-rules.update",
    StaffRulesUpdate: "staff.booking-rules.update",
    StaffRulesRequested: "staff.booking-rules.requested",
    StaffRulesApproved: "staff.booking-rules.approved",
    StaffRulesTurnedDown: "staff.booking-rules.turned-down",
    StaffRulesWithdrawn: "staff.booking-rules.withdrawn",
    StaffRulesReplaced: "staff.booking-rules.replaced",
    // The invoice ledger (DEC-173, #1114), each written in the ledger
    // write's own transaction (`invoices/invoice-payment-events.ts`) with
    // the invoice as the target: a payment recorded (the event U5's receipt
    // hangs from), removed by mistake, a cheque in the bank, or bounced.
    // Metadata: the payment's id, amount, currency and method, and whether
    // the invoice is paid in full after it; never a reference, a note or a
    // cheque's number or bank.
    InvoicePaymentRecorded: "invoice.payment.recorded",
    InvoicePaymentRemoved: "invoice.payment.removed",
    InvoiceChequeCleared: "invoice.payment.cheque_cleared",
    InvoiceChequeBounced: "invoice.payment.cheque_bounced",
    // A link to share a site made, archived or brought back on Insights ›
    // Where customers come from (DEC-181, #1099), each in the write's own
    // transaction with the link as the target. Metadata: the site, and the
    // link's name and label, the business's own words for a post.
    SiteLinkCreated: "site-link.created",
    SiteLinkArchived: "site-link.archived",
    SiteLinkRestored: "site-link.restored",
    // "Use this look with its starter content" (DEC-182): a look's showcase
    // template copied into a site's draft, sample words and all, and that
    // copy undone. Each in the write's own transaction with the site as the
    // target. Metadata: the site, the template, the look and counts of the
    // pages replaced and made (or restored and removed); never a line of
    // the site's text.
    SiteStarterContentCopied: "site.starter_content.copied",
    SiteStarterContentUndone: "site.starter_content.undone",
    // DEC-182 amended (22 Oct 2026): "Bring in my details" filling sample
    // words with the business's own, a roll back to a previous version of
    // the draft, and a section brought in from one. Metadata: the site, the
    // snapshot, counts and kinds; never a line of the site's text.
    SiteDetailsFilled: "site.starter_content.filled",
    SiteDraftRolledBack: "site.draft.rolled_back",
    SiteSectionBroughtIn: "site.draft.section_brought_in",
    // One waiting change put back as it is live, History's Undo (website
    // editor plan U47a). Metadata: the site, the change's key, kind and what
    // it was; never a line of the site's text.
    SiteChangeReverted: "site.change.reverted",
    // A published version copied into the draft, History's "Restore <date>
    // as the draft" (owner, 20 Nov 2026). Metadata: the site, the version
    // and how many pages changed; never a line of the site's text.
    SiteVersionRestoredAsDraft: "site.version.restored_as_draft",
    // An owner made, renamed, edited, rolled or revoked an API key (plan
    // 2026-11-10-001, U5), with the key as the target. Metadata: its kind,
    // name and display prefix; for a rename the name before; for an edit
    // the scope, websites and AI switch before and after; and for a roll
    // the key it replaced and when that one stops. Never the token or its
    // digest.
    ApiKeyCreated: "apikey.created",
    ApiKeyRenamed: "apikey.renamed",
    ApiKeyUpdated: "apikey.updated",
    ApiKeyRolled: "apikey.rolled",
    ApiKeyRevoked: "apikey.revoked",
    // A person connected an AI app to the business by signing in, or the
    // connection was ended (U9), with the connection as the target.
    // Metadata: the app's name, whether Saroh knows it and the scopes; for
    // a disconnect, whose connection it was and why (a person, or idle).
    AiConnectionConnected: "ai_connection.connected",
    AiConnectionDisconnected: "ai_connection.disconnected",
    // An AI app changed something through an MCP write tool (U10), with
    // the connection as the target. Metadata: the tool, the connection's
    // kind, the app's name and the record it touched. Never its content.
    AiToolWrite: "ai_connection.tool_write",
    // Someone rolled back the website draft an AI connection changed, from
    // Settings, with the connection as the target. Metadata: the site and
    // the time the draft went back to.
    AiConnectionSiteRolledBack: "ai_connection.site_rolled_back",
    // A person confirmed or declined, in Saroh, a publish an AI app
    // prepared (DEC-215 as amended 12 Nov 2026), with the connection as
    // the target and the person as the actor. Metadata: the site, the
    // outcome, the app's name and whose connection asked.
    AiPublishRequestAnswered: "ai_connection.publish_request_answered",
    // A webhook endpoint made, changed, deleted or its secret rolled by
    // someone with `webhook:manage`, and switched off by Saroh after
    // repeated failed deliveries (plan 2026-11-10-001, U13; actor
    // `system:webhooks`). Metadata: the address's host, the events and the
    // failure count. Never the secret.
    WebhookEndpointCreated: "webhook.created",
    WebhookEndpointUpdated: "webhook.updated",
    WebhookEndpointDeleted: "webhook.deleted",
    WebhookSecretRolled: "webhook.secret_rolled",
    WebhookEndpointAutoDisabled: "webhook.auto_disabled",
    // An address that was off turned back on because a test got through
    // (actor `system:webhooks`). Metadata: the host and the test delivery.
    WebhookEndpointOnAfterTest: "webhook.on_after_test",
    // An owner or admin disconnected someone else's Google Calendar
    // (DEC-233), the person's membership the target. Metadata: how many
    // upcoming events stay in Google. Never the Google address.
    CalendarMemberDisconnect: "calendar.member.disconnect",
} as const;

export type AuditAction = (typeof AuditAction)[keyof typeof AuditAction];

/**
 * Outcome of an audited action. DENIED is distinct from FAILURE: DENIED means
 * the policy refused the actor; FAILURE means the action was permitted but
 * errored while executing.
 */
export const AuditOutcome = {
    Success: "SUCCESS",
    Failure: "FAILURE",
    Denied: "DENIED",
} as const;

export type AuditOutcome = (typeof AuditOutcome)[keyof typeof AuditOutcome];

/** The shape a caller records. Ids are bare strings by design (no relations). */
export interface AuditEventInput {
    action: AuditAction;
    actorUserId: string;
    organizationId: string;
    /** Optional Project scope (Projects arrive in a later ticket). */
    projectId?: string;
    /** Kind of entity acted upon, e.g. "membership", "profile". */
    targetType?: string;
    /** Id of that entity, when applicable. */
    targetId?: string;
    outcome: AuditOutcome;
    /** Redacted, non-sensitive context. MUST NOT contain secrets or PII. */
    metadata?: Prisma.InputJsonValue;
    /**
     * The acting context's role key (`ctx.roleKey`). A Saroh operator's
     * (`platform-operator`) row is marked `byOperator`, so the business's
     * Activity shows it as Saroh support, never by the operator's name.
     */
    actorRoleKey?: string;
}

/**
 * The role key every context an operator acts through carries — the admin
 * console's people, module and domain changes (DEC-035).
 */
export const PLATFORM_OPERATOR_ROLE_KEY = "platform-operator";

/**
 * The metadata an audit row is written with. A change a Saroh operator
 * made gains `byOperator: true` — whichever service writes the row, through
 * `record` or its own transaction — which is what the Activity read goes by
 * to show Saroh support instead of the operator (DEC-035).
 */
export function auditMetadata(
    actorRoleKey: string | undefined,
    metadata?: Prisma.InputJsonValue,
): Prisma.InputJsonValue | undefined {
    if (actorRoleKey !== PLATFORM_OPERATOR_ROLE_KEY) return metadata;
    // InputJsonValue has no null (Prisma writes that as JsonNull).
    const base =
        typeof metadata === "object" && !Array.isArray(metadata)
            ? (metadata as Prisma.InputJsonObject)
            : metadata === undefined
              ? {}
              : { value: metadata };
    return { ...base, byOperator: true };
}

/**
 * Append-only audit writer for sensitive Organization actions (S1-009).
 *
 * `record` performs a SINGLE `prisma.auditEvent.create` — there is no update or
 * delete path anywhere in this service, which is what makes the stream
 * immutable by convention.
 *
 * TRADEOFF — auditing must never break the audited action. `record` therefore
 * NEVER throws into the caller's business path: a failed audit write is caught,
 * logged via the Nest `Logger`, and swallowed. We accept that a lost audit row
 * is preferable to a business operation (e.g. onboarding) failing because the
 * audit insert hiccuped. Callers `await` it purely for ordering; it always
 * resolves.
 */
@Injectable()
export class AuditService {
    private readonly logger = new Logger(AuditService.name);

    async record(event: AuditEventInput): Promise<void> {
        try {
            await prisma.auditEvent.create({
                data: {
                    action: event.action,
                    actorUserId: event.actorUserId,
                    organizationId: event.organizationId,
                    projectId: event.projectId,
                    targetType: event.targetType,
                    targetId: event.targetId,
                    outcome: event.outcome,
                    metadata: auditMetadata(event.actorRoleKey, event.metadata),
                },
            });
        } catch (error) {
            // Swallow: an audit write failing must not break the audited action.
            this.logger.error(
                `Failed to record audit event "${event.action}" ` +
                    `(outcome=${event.outcome}) for organization ` +
                    `${event.organizationId}`,
                error instanceof Error ? error.stack : String(error),
            );
        }
    }

    /**
     * Read an Organization's audit events, newest first. Paginated/limited so a
     * long-lived tenant's history can't be fetched unbounded. Ordered by the
     * `[organizationId, createdAt]` index.
     *
     * `actions` narrows the stream to those actions (Settings › Activity reads
     * only the settings ones, not a review being hidden).
     *
     * Each event carries who did it — and, for a membership or an invitation,
     * who it was about — as they are NOW, with their current role: the row
     * stores bare ids by design, so names and roles are looked up at read
     * time, in one query per kind, never written into the append-only
     * stream. Its `metadata` comes back as recorded: the fields a settings
     * save touched, and for newer saves their values before and after. The reader already holds
     * `audit:read` (Owner/Admin), who see the same names and invited
     * addresses on the Team page.
     *
     * A change a Saroh operator made (`metadata.byOperator`) is Saroh
     * support's: the operator's own name and login email are never looked
     * up, and their user id is left out, so none of it reaches the business.
     */
    async listForOrganization(
        organizationId: string,
        options: {
            limit?: number;
            cursor?: string;
            actions?: readonly AuditAction[];
        } = {},
    ): Promise<{ events: AuditEventView[]; nextCursor: string | null }> {
        const take = clampLimit(options.limit);
        const events = await prisma.auditEvent.findMany({
            where: {
                organizationId,
                ...(options.actions?.length
                    ? { action: { in: [...options.actions] } }
                    : {}),
            },
            orderBy: { createdAt: "desc" },
            take: take + 1,
            ...(options.cursor
                ? { cursor: { id: options.cursor }, skip: 1 }
                : {}),
        });

        const hasMore = events.length > take;
        const page = hasMore ? events.slice(0, take) : events;
        return {
            events: await this.withPeople(organizationId, page),
            nextCursor: hasMore ? page[page.length - 1].id : null,
        };
    }

    /** Name the actor and, where it is a person, the target of each event. */
    private async withPeople(
        organizationId: string,
        events: AuditEvent[],
    ): Promise<AuditEventView[]> {
        if (events.length === 0) return [];
        const userIds = new Set<string>();
        const invitationIds = new Set<string>();
        for (const event of events) {
            if (!byOperator(event)) userIds.add(event.actorUserId);
            if (event.targetId && event.targetType === "membership") {
                userIds.add(event.targetId);
            }
            if (event.targetId && event.targetType === "invitation") {
                invitationIds.add(event.targetId);
            }
        }
        const [users, memberships, invitations] = await Promise.all([
            prisma.user.findMany({
                where: { id: { in: [...userIds] } },
                select: { id: true, name: true, email: true },
            }),
            // Their role here now — the role key, which the reader names —
            // and none for someone no longer on the team.
            prisma.membership.findMany({
                where: { organizationId, userId: { in: [...userIds] } },
                select: { userId: true, role: true },
            }),
            invitationIds.size > 0
                ? prisma.organizationInvitation.findMany({
                      // Scoped to the org: an id from another tenant names
                      // nobody.
                      where: { id: { in: [...invitationIds] }, organizationId },
                      select: { id: true, email: true },
                  })
                : Promise.resolve([]),
        ]);
        const roles = new Map(memberships.map((m) => [m.userId, m.role]));
        const people = new Map<string, AuditPerson>(
            users.map((u) => [
                u.id,
                { name: u.name, email: u.email, role: roles.get(u.id) ?? null },
            ]),
        );
        for (const invitation of invitations) {
            people.set(invitation.id, {
                name: null,
                email: invitation.email,
                role: null,
            });
        }
        return events.map((event) => ({
            ...event,
            // An operator's own user id would tell the business which staff
            // member it was, and tie their changes together across tenants.
            actorUserId: byOperator(event) ? null : event.actorUserId,
            actor: byOperator(event)
                ? SAROH_SUPPORT
                : (people.get(event.actorUserId) ?? null),
            target:
                event.targetId &&
                (event.targetType === "membership" ||
                    event.targetType === "invitation")
                    ? (people.get(event.targetId) ?? null)
                    : null,
        }));
    }
}

/** A person an event names, as they are now; `null` when they are gone. */
export interface AuditPerson {
    name: string | null;
    /** Null for Saroh support, whose operator is not named. */
    email: string | null;
    /**
     * Their role key in this business now ("ADMIN", or one it invented);
     * null for someone no longer on the team, or an invitation.
     */
    role: string | null;
    /** A Saroh operator's change: shown as Saroh support, never by name. */
    operator?: true;
}

/** Who an operator's change is shown as. */
const SAROH_SUPPORT: AuditPerson = {
    name: "Saroh support",
    email: null,
    role: null,
    operator: true,
};

/** Whether a Saroh operator made the change (`auditMetadata` marks it). */
function byOperator(event: AuditEvent): boolean {
    const meta = event.metadata;
    return (
        typeof meta === "object" &&
        meta !== null &&
        !Array.isArray(meta) &&
        (meta as Record<string, unknown>).byOperator === true
    );
}

/**
 * An audit row as the read endpoint returns it: the row, and who it names.
 * `actorUserId` is null for a Saroh operator's change.
 */
export type AuditEventView = Omit<AuditEvent, "actorUserId"> & {
    actorUserId: string | null;
    actor: AuditPerson | null;
    target: AuditPerson | null;
};

const AUDIT_ACTIONS: ReadonlySet<string> = new Set(Object.values(AuditAction));

/**
 * `actions=profile.update,membership.invite` as the typed list; anything
 * that is not an action this stream records is dropped, and nothing left
 * means no filter.
 */
export function parseAuditActions(
    value: string | undefined,
): AuditAction[] | undefined {
    if (!value) return undefined;
    const actions = value
        .split(",")
        .map((a) => a.trim())
        .filter((a): a is AuditAction => AUDIT_ACTIONS.has(a));
    return actions.length > 0 ? actions : undefined;
}

/** Default and hard-cap page size, so reads are always bounded. */
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

function clampLimit(limit?: number): number {
    if (limit === undefined || !Number.isFinite(limit) || limit <= 0) {
        return DEFAULT_LIMIT;
    }
    return Math.min(Math.floor(limit), MAX_LIMIT);
}
