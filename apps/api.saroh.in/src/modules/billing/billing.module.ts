import type { OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { forwardRef, Module } from "@nestjs/common";

import { OrganizationGuard } from "../../common/guards/organization.guard";
import { env } from "../../env";
import { AnalyticsCoreModule } from "../analytics/analytics-core.module";
import { AuditModule } from "../audit/audit.module";
import { CommissionModule } from "../commission/commission.module";
import { FeatureFlagModule } from "../feature-flags/feature-flags.module";
import { FeatureFlagService } from "../feature-flags/feature-flags.service";
import { JobHandlerRegistry } from "../jobs/job-handler.registry";
import { JobsModule } from "../jobs/jobs.module";
import { OrganizationsModule } from "../organizations/organizations.module";
import { AddonsSyncHandler, BILLING_ADDONS_SYNC_TYPE } from "./addon-charges";
import { AddonsService } from "./addons.service";
import {
    BillingCustomerSyncHandler,
    BillingProfileSyncHandler,
} from "./billing-customer";
import { BILLING_CUSTOMER_SYNC_TYPE } from "./billing-customer-sync";
import { BILLING_EMAIL_TYPE, BillingEmailHandler } from "./billing-email.job";
import { alertFailedBillingRows } from "./billing-health";
import { BILLING_PROFILE_SYNC_TYPE } from "./billing-profile-sync";
import { BillingProfilesAccountService } from "./billing-profiles-account.service";
import { BillingProfilesController } from "./billing-profiles.controller";
import { BillingProfilesService } from "./billing-profiles.service";
import {
    BILLING_RECONCILE_TYPE,
    BillingReconcileHandler,
} from "./billing-reconcile.job";
import { BillingWebhookController } from "./billing-webhook.controller";
import { BillingWebhookService } from "./billing-webhook.service";
import { BillingController, PlansController } from "./billing.controller";
import { BusinessBillingProfileController } from "./business-billing-profile.controller";
import { BusinessBillingProfileService } from "./business-billing-profile.service";
import { DeletedBusinessBilling } from "./business-closing";
import { CatalogueAccessService } from "./catalogue-access.service";
import { CheckoutConfirmService } from "./checkout-confirm.service";
import { CheckoutService } from "./checkout.service";
import { BILLING_REFUND_TYPE } from "./double-charge";
import { DoubleChargeRefundHandler } from "./double-charge-refund.job";
import { EntitlementService } from "./entitlement.service";
import { BILLING_FREE_ROWS_TYPE, FreeRowsHandler } from "./free-rows.job";
import { MeteringService, PLAN_LIMIT_NOTICE_TYPE } from "./metering.service";
import {
    BILLING_MOVES_APPLY_TYPE,
    MovesApplyHandler,
} from "./moves-apply.handler";
import { OverLimitService } from "./over-limit.service";
import {
    BILLING_PAYMENT_NOTES_TYPE,
    PaymentNotesHandler,
} from "./payment-notes.job";
import {
    PLAN_CHANGE_NOTICE_TYPE,
    PlanChangeNoticeHandler,
} from "./plan-change-notice.handler";
import { PlanLimitNoticeHandler } from "./plan-limit-notice.handler";
import { PlansService } from "./plans.service";
import {
    BILLING_PROVIDER_CANCEL_TYPE,
    ProviderCancelHandler,
} from "./provider-cancel.job";
import {
    PROVIDER_PLAN_SYNC_TYPE,
    ProviderPlanSyncService,
} from "./provider-plan-sync.service";
import { BILLING_PROVIDER_FACTORY } from "./providers/billing-provider.port";
import { billingProviderFactoryProvider } from "./providers/provider.factory";
import { SarohInvoicesService } from "./saroh-invoices.service";
import { SubscriptionsService } from "./subscriptions.service";
import { BillPayService } from "./tokens/bill-pay.service";
import { BillsController } from "./tokens/bills.controller";
import { PublicBillPayController } from "./tokens/public-pay.controller";
import {
    BILLING_RENEWAL_CHARGE_TYPE,
    RenewalChargeHandler,
} from "./tokens/renewal-charge.job";
import {
    BILLING_RENEWAL_WARNINGS_TYPE,
    RenewalWarningsHandler,
} from "./tokens/renewal-warnings.job";
import {
    BILLING_RENEWAL_SWEEP_TYPE,
    RenewalSweepHandler,
} from "./tokens/renewal.job";
import {
    BILLING_TOKEN_CANCEL_TYPE,
    BILLING_TOKEN_EXPIRE_TYPE,
    catchUpTokenJobs,
    TokenCancelHandler,
    TokenSettleHandler,
} from "./tokens/token-cancel.job";
import { TokenCheckoutService } from "./tokens/token-checkout.service";
import { UpgradePromptsService } from "./upgrade-prompts";
import { UpgradePromptsController } from "./upgrade-prompts.controller";

/** How often a stopped sweep chain is looked for and restarted. */
const CHAIN_CHECK_MS = 6 * 60 * 60 * 1000;
/** Saroh billing's Health rows are checked for an alert every hour (U14). */
const HEALTH_CHECK_MS = 60 * 60 * 1000;

/**
 * Saroh SaaS billing (S7-005).
 *
 * The org-scoped surface ({@link BillingController} / {@link PlansController} +
 * their services) lets an org read the plan catalog, see its subscription, and
 * subscribe / change / cancel behind the standard double-guard
 * ({@link OrganizationsModule} supplies the `OrganizationContextService` that
 * `OrganizationGuard` needs, via forwardRef). The PUBLIC
 * {@link BillingWebhookController} + {@link BillingWebhookService} form the
 * signed, idempotent inbox for Saroh's OWN billing-provider webhooks. The
 * {@link billingProviderFactoryProvider} (real Razorpay/Cashfree platform
 * adapters in prod) backs both via `BILLING_PROVIDER_FACTORY`.
 *
 * {@link EntitlementService} is exported for other modules to call before
 * creating a limited resource (a site/member/etc.); it and
 * `GET …/billing/access` read {@link CatalogueAccessService} (plans catalogue
 * U12), exported for metering (U13). {@link MeteringService} counts and
 * enforces the catalogue's limits behind `PLAN_ENFORCEMENT` (U13), and
 * {@link PlanLimitNoticeHandler} tells a business it is near or at one,
 * and {@link PlanChangeNoticeHandler} that its plan changed (UX-041).
 *
 * Saroh's own checkout and plan changes (plans catalogue U15) are
 * {@link CheckoutService}; three jobs back them: the billing-provider plan
 * sync a publish queues, the provider cancels a change queues, and the
 * hourly sweep that applies due moves and lapses unpaid checkouts.
 *
 * Saroh's own invoices for those charges (U17) are
 * {@link SarohInvoicesService}, written by the webhook with the charge, and
 * {@link BillingEmailHandler} sends them and the failed-payment and
 * trial-ending mail.
 *
 * Trials, yearly and coupons (U16) are part of {@link CheckoutService};
 * add-ons are {@link AddonsService}, billed on the provider subscription's
 * next charge by {@link AddonsSyncHandler} (`billing.addons.sync`).
 *
 * {@link FreeRowsHandler} (`billing.free-rows.start`) gives their Free row,
 * at each go-live, to the businesses that signed up while no version was
 * live (#839).
 *
 * NOTE: this module is intentionally NOT self-registering — the app owner wires
 * it into `AppModule`.
 */
@Module({
    imports: [
        // The activation ledger: the first paid plan (DEC-125). Imports
        // nothing itself, so it adds no cycle.
        AnalyticsCoreModule,
        AuditModule,
        // Commission (DEC-169, U21): the webhook queues a line after its
        // transaction commits. Imports only the jobs module, so no cycle.
        CommissionModule,
        FeatureFlagModule,
        JobsModule,
        forwardRef(() => OrganizationsModule),
    ],
    controllers: [
        PlansController,
        BillingController,
        BillingWebhookController,
        // The caller's own billing profiles, for setting up a business.
        BillingProfilesController,
        BusinessBillingProfileController,
        // An upgrade prompt shown or pressed (#1197, DEC-187).
        UpgradePromptsController,
        // Saroh's own bills: Set up autopay (U16), next bill, Pay now, autopay off (U8).
        BillsController,
        // A Saroh bill's public single-bill pay link (billing map U8).
        PublicBillPayController,
    ],
    providers: [
        PlansService,
        SubscriptionsService,
        CatalogueAccessService,
        UpgradePromptsService,
        EntitlementService,
        MeteringService,
        OverLimitService,
        PlanLimitNoticeHandler,
        PlanChangeNoticeHandler,
        BillingWebhookService,
        CheckoutService,
        // Checkout on Saroh's own bills (billing map U7).
        TokenCheckoutService,
        // Renewals on Saroh's own bills (billing map U8): the hourly sweep,
        // each autopay charge's steps, the daily warnings, and paying a bill.
        RenewalSweepHandler,
        RenewalChargeHandler,
        RenewalWarningsHandler,
        // Tokens cancelled at Razorpay, and setups settled (billing map U9).
        TokenCancelHandler,
        TokenSettleHandler,
        BillPayService,
        CheckoutConfirmService,
        ProviderPlanSyncService,
        ProviderCancelHandler,
        DoubleChargeRefundHandler,
        MovesApplyHandler,
        PaymentNotesHandler,
        BillingCustomerSyncHandler,
        BillingProfileSyncHandler,
        BillingProfilesService,
        BusinessBillingProfileService,
        // The account's Billing profiles (DEC-167 step 2).
        BillingProfilesAccountService,
        // The daily match of what the provider took (DEC-166).
        BillingReconcileHandler,
        SarohInvoicesService,
        BillingEmailHandler,
        AddonsService,
        AddonsSyncHandler,
        FreeRowsHandler,
        // A deleted business's billing, ended by its clean-up (#921).
        DeletedBusinessBilling,
        billingProviderFactoryProvider,
        OrganizationGuard,
    ],
    exports: [
        DeletedBusinessBilling,
        // An operator ends a business's autopay the in-app way (DEC-166).
        CheckoutService,
        // A messaging top-up (#1241): the owner's return is reconciled by
        // the webhook's rule.
        BillingWebhookService,
        CatalogueAccessService,
        EntitlementService,
        MeteringService,
        OverLimitService,
        // Ask AI's Request more, granted as add-on packs (DEC-220).
        AddonsService,
        SubscriptionsService,
        PlansService,
        // Admin's dev renewal tool calls U8's own steps (billing map U13).
        RenewalSweepHandler,
        RenewalChargeHandler,
        // Admin's Issue the invoice re-runs the invoice writer (1 Dec 2026).
        SarohInvoicesService,
        BILLING_PROVIDER_FACTORY,
    ],
})
export class BillingModule implements OnModuleInit, OnModuleDestroy {
    private chainCheck?: ReturnType<typeof setInterval>;
    private healthCheck?: ReturnType<typeof setInterval>;

    constructor(
        private readonly registry: JobHandlerRegistry,
        private readonly sync: ProviderPlanSyncService,
        private readonly cancel: ProviderCancelHandler,
        private readonly sweep: MovesApplyHandler,
        private readonly limitNotice: PlanLimitNoticeHandler,
        private readonly planChange: PlanChangeNoticeHandler,
        private readonly billingEmail: BillingEmailHandler,
        private readonly addonsSync: AddonsSyncHandler,
        private readonly freeRows: FreeRowsHandler,
        private readonly refund: DoubleChargeRefundHandler,
        private readonly paymentNotes: PaymentNotesHandler,
        private readonly customerSync: BillingCustomerSyncHandler,
        private readonly profileSync: BillingProfileSyncHandler,
        private readonly reconcile: BillingReconcileHandler,
        private readonly renewals: RenewalSweepHandler,
        private readonly renewalCharge: RenewalChargeHandler,
        private readonly renewalWarnings: RenewalWarningsHandler,
        private readonly tokenCancel: TokenCancelHandler,
        private readonly tokenSettle: TokenSettleHandler,
        private readonly flags: FeatureFlagService,
    ) {}

    /**
     * Registers the jobs and starts the sweeps' chains — the renewal
     * job's shape (ADR-007): never under test, where no worker runs, and
     * never throwing, so a database not up yet cannot stop the boot.
     */
    async onModuleInit(): Promise<void> {
        this.registry.register(PROVIDER_PLAN_SYNC_TYPE, this.sync.handle);
        this.registry.register(
            BILLING_PROVIDER_CANCEL_TYPE,
            this.cancel.handle,
        );
        this.registry.register(BILLING_MOVES_APPLY_TYPE, this.sweep.handle);
        this.registry.register(PLAN_LIMIT_NOTICE_TYPE, this.limitNotice.handle);
        this.registry.register(PLAN_CHANGE_NOTICE_TYPE, this.planChange.handle);
        this.registry.register(BILLING_EMAIL_TYPE, this.billingEmail.handle);
        this.registry.register(
            BILLING_ADDONS_SYNC_TYPE,
            this.addonsSync.handle,
        );
        this.registry.register(BILLING_FREE_ROWS_TYPE, this.freeRows.handle);
        this.registry.register(BILLING_REFUND_TYPE, this.refund.handle);
        this.registry.register(
            BILLING_PAYMENT_NOTES_TYPE,
            this.paymentNotes.handle,
        );
        // DEC-165's per-business job, kept to drain into the profile's.
        this.registry.register(
            BILLING_CUSTOMER_SYNC_TYPE,
            this.customerSync.handle,
        );
        this.registry.register(
            BILLING_PROFILE_SYNC_TYPE,
            this.profileSync.handle,
        );
        this.registry.register(BILLING_RECONCILE_TYPE, this.reconcile.handle);
        this.registry.register(
            BILLING_RENEWAL_SWEEP_TYPE,
            this.renewals.handle,
        );
        this.registry.register(
            BILLING_RENEWAL_CHARGE_TYPE,
            this.renewalCharge.handle,
        );
        this.registry.register(
            BILLING_RENEWAL_WARNINGS_TYPE,
            this.renewalWarnings.handle,
        );
        this.registry.register(
            BILLING_TOKEN_CANCEL_TYPE,
            this.tokenCancel.handle,
        );
        this.registry.register(
            BILLING_TOKEN_EXPIRE_TYPE,
            this.tokenSettle.handle,
        );
        if (env.NODE_ENV === "test") return;
        await this.sweep.schedule(new Date());
        // Tokens marked or set up before their chains existed (U9), once.
        await catchUpTokenJobs(new Date());
        await this.reconcile.ensureScheduled();
        // The token renewal chains start only once a business is on tokens.
        await this.renewals.ensureScheduled();
        await this.renewalWarnings.ensureScheduled();
        this.chainCheck = setInterval(() => {
            void this.sweep.ensureScheduled();
            void this.reconcile.ensureScheduled();
            void this.renewals.ensureScheduled();
            void this.renewalWarnings.ensureScheduled();
        }, CHAIN_CHECK_MS);
        this.chainCheck.unref();
        // A failed billing Health row emails the alert list (U14).
        this.healthCheck = setInterval(() => {
            void alertFailedBillingRows(this.flags);
        }, HEALTH_CHECK_MS);
        this.healthCheck.unref();
    }

    onModuleDestroy(): void {
        clearInterval(this.chainCheck);
        clearInterval(this.healthCheck);
    }
}
