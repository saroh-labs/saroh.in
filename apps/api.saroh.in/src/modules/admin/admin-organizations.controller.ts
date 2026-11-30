import { Body, Delete, Get, Param, Post, Put, Query } from "@nestjs/common";
import { prisma } from "@saroh/database";
import type { Edition } from "@saroh/edition";

import type { PlatformAdminInfo } from "../../common/decorators/platform-admin-context.decorator";
import { PlatformAdminContext } from "../../common/decorators/platform-admin-context.decorator";
import { RequireAdminPermission } from "../../common/decorators/require-admin-permission.decorator";
import { IdempotencyService } from "../../common/idempotency/idempotency.service";
import { NOT_CATALOGUE_PLAN } from "../billing/plans.service";
import { AdminAccessService } from "./admin-access.service";
import { AdminAuditOutcome, AdminAuditService } from "./admin-audit.service";
import { AdminBusinessModulesService } from "./admin-business-modules.service";
import { ServedEdition } from "./admin-edition";
import { AdminLifecycleService } from "./admin-lifecycle.service";
import { AdminMediaService } from "./admin-media.service";
import { AdminOrganizationViewService } from "./admin-organization-view.service";
import { AdminOrganizationsService } from "./admin-organizations.service";
import { AdminOverridesService } from "./admin-overrides.service";
import { AdminPermission } from "./admin-permissions";
import { AdminRoutes } from "./admin-routes.decorator";
import { AdminSiteTrackersService } from "./admin-site-trackers.service";
import {
    AddNoteDto,
    CatalogueMoveDto,
    ChangePlanDto,
    ListOrganizationsDto,
    ModuleOverrideDto,
    OfferPreviewDto,
    OpenAdminAccessSessionDto,
    OperatorReasonDto,
    PlanOverrideDto,
    PriceOverrideDto,
    RaiseLimitDto,
    RevokeAdminAccessSessionDto,
    ScheduleDeletionDto,
    SetModuleDto,
    ShowcaseDto,
    SuspendDto,
    TrialDto,
} from "./dto";
import { RequireOrganizationAccessSession } from "./organization-access-session.guard";

/**
 * Businesses on the instance (admin console U3–U5): the directory, the
 * business page behind a support-access session, and the operator actions
 * taken on one business.
 */
@AdminRoutes()
export class AdminOrganizationsController {
    constructor(
        private readonly organizations: AdminOrganizationsService,
        private readonly organizationView: AdminOrganizationViewService,
        private readonly lifecycle: AdminLifecycleService,
        private readonly overrides: AdminOverridesService,
        private readonly access: AdminAccessService,
        private readonly adminAudit: AdminAuditService,
        private readonly idempotency: IdempotencyService,
        private readonly siteTrackers: AdminSiteTrackersService,
        private readonly businessModules: AdminBusinessModulesService,
        private readonly media: AdminMediaService,
    ) {}

    /**
     * The directory. `?for=picker` keeps the flag screen's plain id/name/slug
     * list, which the release controls still use to pick an override target.
     */
    @Get("organizations")
    @RequireAdminPermission(AdminPermission.OrganizationRead)
    listOrganizations(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Query() query: ListOrganizationsDto,
        @ServedEdition() edition: Edition | null,
    ) {
        if (query.for === "picker") return this.organizations.picker(edition);
        return this.organizations.directory(
            {
                q: query.q,
                lifecycle: query.lifecycle,
                planKey: query.plan,
                moduleKey: query.module,
                health: query.health,
                legalHold: query.legalHold,
                kind: query.kind,
                cursor: query.cursor,
                limit: query.limit,
            },
            {
                canReadPii: staff.permissions.includes(
                    AdminPermission.OrganizationPiiRead,
                ),
            },
            edition,
        );
    }

    /** One business in the directory's shape — enough to decide to open it. */
    @Get("organizations/:organizationId/summary")
    @RequireAdminPermission(AdminPermission.OrganizationRead)
    summary(@Param("organizationId") organizationId: string) {
        return this.organizations.summary(organizationId);
    }

    /**
     * Each module's true state for the business (U1, #989): on, off or
     * locked, the gate in the way in words and what clears it, as the
     * business's owner meets it. No support session: it carries no
     * personal data.
     */
    // TODO(U25): scope — an Account manager reads only the businesses they
    // manage (`scopeForStaff`, U18).
    @Get("organizations/:organizationId/modules/state")
    @RequireAdminPermission(AdminPermission.OrganizationRead)
    moduleState(@Param("organizationId") organizationId: string) {
        return this.businessModules.state(organizationId);
    }

    /**
     * The plans an operator can move a business to. Catalogue rows
     * (`catalog.<plan>`) are moved to from Plans & modules and the business
     * page's catalogue actions (U11), not this legacy picker.
     */
    @Get("plans")
    @RequireAdminPermission(AdminPermission.SubscriptionRead)
    plans() {
        return prisma.plan.findMany({
            where: { active: true, ...NOT_CATALOGUE_PLAN },
            select: {
                id: true,
                key: true,
                name: true,
                version: true,
                priceCents: true,
                currency: true,
                interval: true,
            },
            orderBy: [{ priceCents: "asc" }, { key: "asc" }],
        });
    }

    @Post("organizations/:organizationId/access-sessions")
    @RequireAdminPermission(AdminPermission.OrganizationViewAs)
    async openOrganizationAccess(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: OpenAdminAccessSessionDto,
    ) {
        const session = await this.access.open({
            organizationId,
            staff,
            reason: dto.reason,
            idempotencyKey: dto.idempotencyKey,
        });
        return {
            id: session.id,
            organizationId: session.organizationId,
            scope: session.scope,
            expiresAt: session.expiresAt,
        };
    }

    @Delete("organizations/:organizationId/access-sessions/:accessSessionId")
    @RequireAdminPermission(AdminPermission.OrganizationViewAs)
    async revokeOrganizationAccess(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Param("accessSessionId") accessSessionId: string,
        @Body() dto: RevokeAdminAccessSessionDto,
    ) {
        await this.access.revoke({
            sessionId: accessSessionId,
            organizationId,
            staff,
            reason: dto.reason,
            idempotencyKey: dto.idempotencyKey,
        });
        return { ok: true };
    }

    /**
     * The business page (#139, U4). Reaching it requires a session that
     * `authorize()` has just checked — right business, right staff member,
     * not revoked, not expired, not a write — and every read is recorded.
     */
    @Get("organizations/:organizationId")
    @RequireAdminPermission(AdminPermission.OrganizationViewAs)
    @RequireOrganizationAccessSession("READ")
    async viewOrganization(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
    ) {
        const view = await this.organizationView.view(organizationId, {
            canReadPii: staff.permissions.includes(
                AdminPermission.OrganizationPiiRead,
            ),
        });

        // A successful read goes through `recordRead`, which reports an audit
        // outage without failing the response. Denials take the opposite path
        // inside `authorize()` and fail the request (SEC-008).
        await this.adminAudit.recordRead({
            actorUserId: staff.userId,
            permission: AdminPermission.OrganizationViewAs,
            action: "organization.access.read",
            targetType: "organization",
            targetId: organizationId,
            organizationId,
            outcome: AdminAuditOutcome.Success,
        });

        return view;
    }

    @Post("organizations/:organizationId/suspend")
    @RequireAdminPermission(AdminPermission.OrganizationLifecycleWrite)
    suspend(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: SuspendDto,
    ) {
        return this.once(
            "organization.suspend",
            staff,
            organizationId,
            dto,
            () =>
                this.lifecycle.suspend({
                    staff,
                    organizationId,
                    reason: dto.reason,
                    confirmName: dto.confirmName,
                    legalHold: dto.legalHold,
                }),
        );
    }

    /**
     * Place a legal hold on a business already suspended or on its way out
     * (DEC-122): nothing deletes or erases its data until it is lifted.
     */
    @Post("organizations/:organizationId/legal-hold")
    @RequireAdminPermission(AdminPermission.OrganizationLifecycleWrite)
    placeLegalHold(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: OperatorReasonDto,
    ) {
        return this.once(
            "organization.legal-hold.place",
            staff,
            organizationId,
            dto,
            () =>
                this.lifecycle.placeLegalHold({
                    staff,
                    organizationId,
                    reason: dto.reason,
                }),
        );
    }

    /** Lift a legal hold. Platform Owners only (DEC-122). */
    @Post("organizations/:organizationId/legal-hold/lift")
    @RequireAdminPermission(AdminPermission.OrganizationLegalHoldLift)
    liftLegalHold(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: OperatorReasonDto,
    ) {
        return this.once(
            "organization.legal-hold.lift",
            staff,
            organizationId,
            dto,
            () =>
                this.lifecycle.liftLegalHold({
                    staff,
                    organizationId,
                    reason: dto.reason,
                }),
        );
    }

    /**
     * Mark a business a showcase, or clear the mark (DEC-284): the
     * dashboards then count it, or stop counting it, as a real business.
     */
    @Post("organizations/:organizationId/showcase")
    @RequireAdminPermission(AdminPermission.OrganizationLifecycleWrite)
    setShowcase(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: ShowcaseDto,
    ) {
        return this.once(
            "organization.showcase",
            staff,
            organizationId,
            dto,
            () =>
                this.lifecycle.setShowcase({
                    staff,
                    organizationId,
                    reason: dto.reason,
                    showcase: dto.showcase,
                }),
        );
    }

    /** Lift a suspension or cancel a scheduled deletion. */
    @Post("organizations/:organizationId/reinstate")
    @RequireAdminPermission(AdminPermission.OrganizationLifecycleWrite)
    reinstate(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: OperatorReasonDto,
    ) {
        return this.once(
            "organization.reinstate",
            staff,
            organizationId,
            dto,
            () =>
                this.lifecycle.reinstate({
                    staff,
                    organizationId,
                    reason: dto.reason,
                }),
        );
    }

    @Post("organizations/:organizationId/schedule-deletion")
    @RequireAdminPermission(AdminPermission.OrganizationLifecycleWrite)
    scheduleDeletion(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: ScheduleDeletionDto,
    ) {
        return this.once(
            "organization.schedule-deletion",
            staff,
            organizationId,
            dto,
            () =>
                this.lifecycle.scheduleDeletion({
                    staff,
                    organizationId,
                    reason: dto.reason,
                    confirmName: dto.confirmName,
                    retentionDays: dto.retentionDays,
                }),
        );
    }

    @Put("organizations/:organizationId/plan")
    @RequireAdminPermission(AdminPermission.SubscriptionOverride)
    changePlan(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: ChangePlanDto,
    ) {
        return this.once("organization.plan", staff, organizationId, dto, () =>
            this.lifecycle.changePlan({
                staff,
                organizationId,
                reason: dto.reason,
                planId: dto.planId,
            }),
        );
    }

    @Post("organizations/:organizationId/trial")
    @RequireAdminPermission(AdminPermission.SubscriptionOverride)
    trial(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: TrialDto,
    ) {
        return this.once("organization.trial", staff, organizationId, dto, () =>
            this.lifecycle.trial({
                staff,
                organizationId,
                reason: dto.reason,
                days: dto.days,
                planId: dto.planId,
            }),
        );
    }

    @Post("organizations/:organizationId/limits")
    @RequireAdminPermission(AdminPermission.SubscriptionOverride)
    raiseLimit(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: RaiseLimitDto,
    ) {
        return this.once("organization.limit", staff, organizationId, dto, () =>
            this.lifecycle.raiseLimit({
                staff,
                organizationId,
                reason: dto.reason,
                key: dto.key,
                value: dto.value,
                days: dto.days,
            }),
        );
    }

    @Delete("organizations/:organizationId/limits/:overrideId")
    @RequireAdminPermission(AdminPermission.SubscriptionOverride)
    revokeLimit(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Param("overrideId") overrideId: string,
        @Body() dto: OperatorReasonDto,
    ) {
        return this.once(
            "organization.limit.revoke",
            staff,
            organizationId,
            { ...dto, overrideId },
            () =>
                this.lifecycle.revokeLimit({
                    staff,
                    organizationId,
                    reason: dto.reason,
                    overrideId,
                }),
        );
    }

    /**
     * What the offer sheet can give this business, and Take away a module…
     * can take (admin console U5, R5): each kind with why not, and what to
     * pick from. Writes nothing.
     */
    @Get("organizations/:organizationId/offers")
    @RequireAdminPermission(AdminPermission.PricingOverride)
    offers(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
    ) {
        return this.overrides.offers(staff, organizationId);
    }

    /**
     * The dry run of a custom offer or of Take away a module… (U5, R5):
     * what the write would refuse, or what the business would see. Writes
     * nothing — no override, no ledger row — so it takes no idempotency key.
     */
    @Post("organizations/:organizationId/overrides/preview")
    @RequireAdminPermission(AdminPermission.PricingOverride)
    previewOffer(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: OfferPreviewDto,
    ) {
        return this.overrides.preview(staff, organizationId, dto);
    }

    /** Grant, remove, or set the limit of one catalogue row (pricing U11). */
    @Post("organizations/:organizationId/overrides/modules")
    @RequireAdminPermission(AdminPermission.PricingOverride)
    setModuleOverride(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: ModuleOverrideDto,
    ) {
        return this.once(
            "organization.override.module",
            staff,
            organizationId,
            dto,
            () =>
                this.overrides.setModuleOverride({
                    staff,
                    organizationId,
                    reason: dto.reason,
                    kind: dto.kind,
                    moduleKey: dto.moduleKey,
                    value: dto.value,
                    expiresAt: dto.expiresAt,
                }),
        );
    }

    /** A custom monthly price: an override and a price change, so both. */
    @Post("organizations/:organizationId/overrides/price")
    @RequireAdminPermission(
        AdminPermission.PricingOverride,
        AdminPermission.PricingPublish,
    )
    setPriceOverride(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: PriceOverrideDto,
    ) {
        return this.once(
            "organization.override.price",
            staff,
            organizationId,
            dto,
            () =>
                this.overrides.setPrice({
                    staff,
                    organizationId,
                    reason: dto.reason,
                    pricePaise: dto.pricePaise,
                    expiresAt: dto.expiresAt,
                }),
        );
    }

    /** Put the business on a catalogue plan until a date, or extend it. */
    @Post("organizations/:organizationId/overrides/plan")
    @RequireAdminPermission(AdminPermission.PricingOverride)
    setPlanOverride(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: PlanOverrideDto,
    ) {
        return this.once(
            "organization.override.plan",
            staff,
            organizationId,
            dto,
            () =>
                this.overrides.setPlan({
                    staff,
                    organizationId,
                    reason: dto.reason,
                    planKey: dto.planKey,
                    expiresAt: dto.expiresAt,
                }),
        );
    }

    /** End one catalogue override (a custom price also needs publish). */
    @Delete("organizations/:organizationId/overrides/:overrideId")
    @RequireAdminPermission(AdminPermission.PricingOverride)
    removeOverride(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Param("overrideId") overrideId: string,
        @Body() dto: OperatorReasonDto,
    ) {
        return this.once(
            "organization.override.revoke",
            staff,
            organizationId,
            { ...dto, overrideId },
            () =>
                this.overrides.removeOverride({
                    staff,
                    organizationId,
                    reason: dto.reason,
                    overrideId,
                }),
        );
    }

    /** Move the business to the live catalogue version, now or at renewal. */
    @Post("organizations/:organizationId/catalogue-move")
    @RequireAdminPermission(AdminPermission.PricingOverride)
    moveToLive(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: CatalogueMoveDto,
    ) {
        return this.once(
            "organization.catalogue-move",
            staff,
            organizationId,
            dto,
            () =>
                this.overrides.moveToLive({
                    staff,
                    organizationId,
                    reason: dto.reason,
                    when: dto.when,
                }),
        );
    }

    @Put("organizations/:organizationId/modules/:moduleKey")
    @RequireAdminPermission(AdminPermission.OrganizationModulesWrite)
    setModule(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Param("moduleKey") moduleKey: string,
        @Body() dto: SetModuleDto,
    ) {
        return this.once(
            "organization.module",
            staff,
            organizationId,
            { ...dto, moduleKey },
            () =>
                this.lifecycle.setModule({
                    staff,
                    organizationId,
                    reason: dto.reason,
                    moduleKey,
                    enabled: dto.enabled,
                }),
        );
    }

    @Post("organizations/:organizationId/modules/repair")
    @RequireAdminPermission(AdminPermission.OrganizationModulesWrite)
    repairModules(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: OperatorReasonDto,
    ) {
        return this.once(
            "organization.modules.repair",
            staff,
            organizationId,
            dto,
            () =>
                this.lifecycle.repairModules({
                    staff,
                    organizationId,
                    reason: dto.reason,
                }),
        );
    }

    /**
     * Take one of a business's uploads down (owner, 22 Nov 2026): the object,
     * its smaller copies, then the row. The same permission as suspending:
     * both act on a business for what it put on Saroh.
     */
    @Delete("organizations/:organizationId/media/:mediaId")
    @RequireAdminPermission(AdminPermission.OrganizationLifecycleWrite)
    removeUpload(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Param("mediaId") mediaId: string,
        @Body() dto: OperatorReasonDto,
    ) {
        return this.once(
            "media.remove",
            staff,
            organizationId,
            { ...dto, mediaId },
            () =>
                this.media.remove({
                    staff,
                    organizationId,
                    mediaId,
                    reason: dto.reason,
                }),
        );
    }

    /**
     * Staff kill switch (#897): no tracker loads on this site until staff
     * switch it back on, whatever the plan. The reason goes to the ledger.
     */
    @Post("organizations/:organizationId/sites/:siteId/trackers/switch-off")
    @RequireAdminPermission(AdminPermission.OrganizationTrackersWrite)
    switchTrackersOff(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Param("siteId") siteId: string,
        @Body() dto: OperatorReasonDto,
    ) {
        return this.once(
            "site.trackers.off",
            staff,
            organizationId,
            { ...dto, siteId },
            () =>
                this.siteTrackers.switchOff({
                    staff,
                    organizationId,
                    siteId,
                    reason: dto.reason,
                }),
        );
    }

    /** Let the site's trackers load again (only staff can). */
    @Post("organizations/:organizationId/sites/:siteId/trackers/switch-on")
    @RequireAdminPermission(AdminPermission.OrganizationTrackersWrite)
    switchTrackersOn(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Param("siteId") siteId: string,
        @Body() dto: OperatorReasonDto,
    ) {
        return this.once(
            "site.trackers.on",
            staff,
            organizationId,
            { ...dto, siteId },
            () =>
                this.siteTrackers.switchOn({
                    staff,
                    organizationId,
                    siteId,
                    reason: dto.reason,
                }),
        );
    }

    @Post("organizations/:organizationId/notes")
    @RequireAdminPermission(AdminPermission.OrganizationViewAs)
    addNote(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: AddNoteDto,
    ) {
        return this.lifecycle.addNote(staff, organizationId, dto.body);
    }

    /**
     * Run an operator write at most once per (scope, key, operator). A retry
     * with the same key replays the first answer; the same key with a
     * different payload is a conflict, never a silent drop.
     */
    private once<T, P extends { idempotencyKey: string }>(
        scope: string,
        staff: PlatformAdminInfo,
        organizationId: string,
        payload: P,
        run: () => Promise<T>,
    ) {
        const { idempotencyKey, ...fingerprint } = payload;
        return this.idempotency.run(
            {
                scope: `admin.${scope}`,
                key: idempotencyKey,
                actorUserId: staff.userId,
                organizationId,
            },
            { organizationId, ...fingerprint },
            run,
        );
    }
}
