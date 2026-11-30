import type { OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { Module } from "@nestjs/common";

import { SignInCodeSender } from "../../common/auth/sign-in-code-sender";
import { PlatformAdminGuard } from "../../common/guards/platform-admin.guard";
import { PlatformPermissionGuard } from "../../common/guards/platform-permission.guard";
import { IdempotencyService } from "../../common/idempotency/idempotency.service";
import { env } from "../../env";
import { AdminAskAiController } from "../ai/ops/ai-admin.controller";
import { AiOpsModule } from "../ai/ops/ai-ops.module";
import { BillingModule } from "../billing/billing.module";
import { CapabilitiesModule } from "../capabilities/capabilities.module";
import { DomainsModule } from "../domains/domains.module";
import { FeatureFlagModule } from "../feature-flags/feature-flags.module";
import { HealthModule } from "../health/health.module";
import { JobHandlerRegistry } from "../jobs/job-handler.registry";
import { JobsModule } from "../jobs/jobs.module";
import { MediaStorageModule } from "../media/media-storage.module";
import { AdminMessagingUsageController } from "../messaging/admin-messaging-usage.controller";
import { OrganizationsModule } from "../organizations/organizations.module";
import { AdminPricingController } from "../pricing/admin-pricing.controller";
import { CatalogueWritesService } from "../pricing/catalogue-writes.service";
import { CouponsService } from "../pricing/coupons.service";
import { PricingModule } from "../pricing/pricing.module";
import { SarohLeadsController } from "../saroh-leads/saroh-leads.controller";
import { SarohLeadsModule } from "../saroh-leads/saroh-leads.module";
import { SearchPagesController } from "../search-pages/search-pages.controller";
import { SearchPagesModule } from "../search-pages/search-pages.module";
import { StaffInvitesModule } from "../staff-invites/staff-invites.module";
import { WaitlistModule } from "../waitlist/waitlist.module";
import { WebhooksModule } from "../webhooks/webhooks.module";
import { AdminAccessService } from "./admin-access.service";
import { AdminAccountManagersController } from "./admin-account-managers.controller";
import { AdminAccountManagersService } from "./admin-account-managers.service";
import { AdminAuditService } from "./admin-audit.service";
import { AdminBillingActionsService } from "./admin-billing-actions.service";
import { AdminBillingControlsController } from "./admin-billing-controls.controller";
import { AdminBillingControlsService } from "./admin-billing-controls.service";
import { AdminBillingController } from "./admin-billing.controller";
import { AdminBillingService } from "./admin-billing.service";
import { AdminBusinessModulesService } from "./admin-business-modules.service";
import { AdminBusinessReportsController } from "./admin-business-reports.controller";
import { AdminBusinessReportsService } from "./admin-business-reports.service";
import { AdminCommissionController } from "./admin-commission.controller";
import { AdminCommissionService } from "./admin-commission.service";
import { AdminConsoleController } from "./admin-console.controller";
import { AdminContactMessagesController } from "./admin-contact-messages.controller";
import { AdminContactMessagesService } from "./admin-contact-messages.service";
import { AdminDeploymentsController } from "./admin-deployments.controller";
import { AdminDeploymentsService } from "./admin-deployments.service";
import { AdminFlagsService } from "./admin-flags.service";
import { AdminHealthService } from "./admin-health.service";
import { AdminHomeService } from "./admin-home.service";
import { AdminLifecycleService } from "./admin-lifecycle.service";
import { AdminMachineryController } from "./admin-machinery.controller";
import { AdminMachineryService } from "./admin-machinery.service";
import { AdminMediaService } from "./admin-media.service";
import { AdminMetricsService } from "./admin-metrics.service";
import { AdminOperationsService } from "./admin-operations.service";
import { AdminOrganizationOverviewController } from "./admin-organization-overview.controller";
import { AdminOrganizationOverviewService } from "./admin-organization-overview.service";
import { AdminOrganizationViewService } from "./admin-organization-view.service";
import { AdminOrganizationsController } from "./admin-organizations.controller";
import { AdminOrganizationsService } from "./admin-organizations.service";
import { AdminOverridesService } from "./admin-overrides.service";
import { AdminOwnRateService } from "./admin-own-rate.service";
import { AdminPeopleController } from "./admin-people.controller";
import { AdminPeopleService } from "./admin-people.service";
import { AdminSearchService } from "./admin-search.service";
import {
    AdminSignInHelpService,
    SIGN_IN_EMAIL_RELEASE_TYPE,
} from "./admin-sign-in-help.service";
import { AdminSiteTrackersService } from "./admin-site-trackers.service";
import { AdminStaffController } from "./admin-staff.controller";
import { AdminStaffService } from "./admin-staff.service";
import { AdminUsageController } from "./admin-usage.controller";
import { AdminUsageService } from "./admin-usage.service";
import { AdminWaitlistController } from "./admin-waitlist.controller";
import { AdminWaitlistService } from "./admin-waitlist.service";
import { AdminController } from "./admin.controller";
import { DevRenewalController } from "./dev-renewal.controller";
import {
    INACTIVITY_SWEEP_TYPE,
    InactivitySweepJob,
} from "./inactivity-sweep.job";
import {
    MANAGER_LINK_SWEEP_TYPE,
    ManagerLinkSweepJob,
} from "./manager-link-sweep.job";
import { OrganizationAccessSessionGuard } from "./organization-access-session.guard";
import {
    ORGANIZATION_DELETION_CLEANUP_TYPE,
    OrganizationDeletionCleanupHandler,
} from "./organization-deletion-cleanup.handler";
import {
    ORGANIZATION_DELETION_TYPE,
    OrganizationDeletionHandler,
} from "./organization-deletion.handler";
import {
    ORGANIZATION_RETENTION_ERASE_TYPE,
    OrganizationRetentionEraseHandler,
} from "./organization-retention-erase.handler";
import {
    SECURITY_LOG_RETENTION_TYPE,
    SecurityLogRetentionHandler,
} from "./security-log-retention.handler";
import { SignInEmailReleaseHandler } from "./sign-in-email-release.handler";

/** How often a stopped deletion chain is looked for and restarted. */
const CHAIN_CHECK_MS = 6 * 60 * 60 * 1000;

/**
 * The Saroh control plane (S1-012) — the API behind admin.saroh.in. Closes the
 * gap `FeatureFlagModule` documented when it shipped without a controller:
 * flags could be evaluated but never operated.
 */
@Module({
    imports: [
        FeatureFlagModule,
        BillingModule,
        CapabilitiesModule,
        OrganizationsModule,
        DomainsModule,
        HealthModule,
        WebhooksModule,
        PricingModule,
        WaitlistModule,
        JobsModule,
        // A deleted business's files, erased when its retention ends
        // (`organization.retention.erase`, DEC-122).
        MediaStorageModule,
        // Staff invites (U24): the service the console's invite routes use,
        // with the preview and accept a person not yet staff reaches.
        StaffInvitesModule,
        // Saroh's own sales leads (DEC-169, U20).
        SarohLeadsModule,
        // Search pages' publish records (DEC-193).
        SearchPagesModule,
        // Ask AI's console page (DEC-220, U8).
        AiOpsModule,
    ],
    controllers: [
        AdminController,
        AdminOrganizationsController,
        AdminOrganizationOverviewController,
        AdminStaffController,
        AdminPeopleController,
        AdminMachineryController,
        AdminWaitlistController,
        AdminPricingController,
        AdminDeploymentsController,
        AdminBusinessReportsController,
        AdminContactMessagesController,
        AdminUsageController,
        AdminBillingController,
        AdminBillingControlsController,
        SarohLeadsController,
        // Search pages: list, history, publish (DEC-193).
        SearchPagesController,
        // Saroh's own sender's monthly counts (messaging core).
        AdminMessagingUsageController,
        // Home and the header search (admin console redesign U10).
        AdminConsoleController,
        // Who looks after which business (DEC-169, U25).
        AdminAccountManagersController,
        // What the team is owed, and the rates (DEC-169, U21).
        AdminCommissionController,
        // Ask AI: settings, halt, overrides, Request more, reports (U8).
        AdminAskAiController,
        // Run renewal now (dev, billing map U13): only when switched on, so
        // production (unset) has no such route.
        ...(env.SAROH_BILLING_DEV_TOOLS === "on" ? [DevRenewalController] : []),
    ],
    providers: [
        IdempotencyService,
        AdminFlagsService,
        AdminAccessService,
        AdminAuditService,
        AdminMetricsService,
        AdminHomeService,
        AdminSearchService,
        AdminOrganizationViewService,
        AdminOrganizationOverviewService,
        AdminBusinessModulesService,
        AdminOrganizationsService,
        AdminLifecycleService,
        AdminOverridesService,
        AdminSiteTrackersService,
        AdminMediaService,
        AdminStaffService,
        // Account managers: assign, reassign, end, share out (U25).
        AdminAccountManagersService,
        // Commission: statements, Mark paid, earnings, rates (U21).
        AdminCommissionService,
        AdminOwnRateService,
        AdminPeopleService,
        // Sign-in help (U9): codes through Better Auth, and the end of a
        // changed sign-in email's 24-hour hold.
        AdminSignInHelpService,
        SignInCodeSender,
        SignInEmailReleaseHandler,
        AdminMachineryService,
        AdminOperationsService,
        AdminHealthService,
        AdminWaitlistService,
        AdminDeploymentsService,
        AdminBusinessReportsService,
        AdminContactMessagesService,
        AdminUsageService,
        AdminBillingService,
        AdminBillingActionsService,
        AdminBillingControlsService,
        // Pricing catalogue writes (U4): they audit through AdminAuditService.
        CatalogueWritesService,
        CouponsService,
        PlatformAdminGuard,
        PlatformPermissionGuard,
        OrganizationAccessSessionGuard,
        // The daily sweep that deletes a business past its window (#907),
        // and what a deleted business leaves behind (#921).
        OrganizationDeletionHandler,
        OrganizationDeletionCleanupHandler,
        // 180 days after deletion: files and personal data erased (DEC-122).
        OrganizationRetentionEraseHandler,
        // Security logs kept one year (DEC-122).
        SecurityLogRetentionHandler,
        // Links end with the Account manager role (DEC-169, U25).
        ManagerLinkSweepJob,
        // Daily inactivity signals and the managers' email (#1199).
        InactivitySweepJob,
    ],
})
export class AdminModule implements OnModuleInit, OnModuleDestroy {
    private chainCheck?: ReturnType<typeof setInterval>;

    constructor(
        private readonly registry: JobHandlerRegistry,
        private readonly deletion: OrganizationDeletionHandler,
        private readonly cleanup: OrganizationDeletionCleanupHandler,
        private readonly retentionErase: OrganizationRetentionEraseHandler,
        private readonly securityLogs: SecurityLogRetentionHandler,
        private readonly signInRelease: SignInEmailReleaseHandler,
        private readonly managerLinks: ManagerLinkSweepJob,
        private readonly inactivity: InactivitySweepJob,
    ) {}

    /**
     * Registers the deletion sweep and starts its chain — the renewal job's
     * shape (ADR-007): never under test, where no worker runs, and never
     * throwing, so a database not up yet cannot stop the boot.
     */
    async onModuleInit(): Promise<void> {
        this.registry.register(
            ORGANIZATION_DELETION_TYPE,
            this.deletion.handle,
        );
        this.registry.register(
            ORGANIZATION_DELETION_CLEANUP_TYPE,
            this.cleanup.handle,
        );
        this.registry.register(
            ORGANIZATION_RETENTION_ERASE_TYPE,
            this.retentionErase.handle,
        );
        this.registry.register(
            SECURITY_LOG_RETENTION_TYPE,
            this.securityLogs.handle,
        );
        this.registry.register(
            SIGN_IN_EMAIL_RELEASE_TYPE,
            this.signInRelease.handle,
        );
        this.registry.register(
            MANAGER_LINK_SWEEP_TYPE,
            this.managerLinks.handle,
        );
        this.registry.register(INACTIVITY_SWEEP_TYPE, this.inactivity.handle);
        if (env.NODE_ENV === "test") return;
        await this.deletion.schedule(new Date());
        await this.retentionErase.schedule(new Date());
        await this.securityLogs.schedule(new Date());
        await this.managerLinks.schedule(new Date());
        await this.inactivity.schedule(new Date());
        this.chainCheck = setInterval(() => {
            void this.deletion.ensureScheduled();
            void this.retentionErase.ensureScheduled();
            void this.securityLogs.ensureScheduled();
            void this.managerLinks.ensureScheduled();
            void this.inactivity.ensureScheduled();
        }, CHAIN_CHECK_MS);
        this.chainCheck.unref();
    }

    onModuleDestroy(): void {
        clearInterval(this.chainCheck);
    }
}
