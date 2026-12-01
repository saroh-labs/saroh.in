import { Body, Get, Param, Post, Query } from "@nestjs/common";
import type { Edition } from "@saroh/edition";

import type { PlatformAdminInfo } from "../../common/decorators/platform-admin-context.decorator";
import { PlatformAdminContext } from "../../common/decorators/platform-admin-context.decorator";
import { RequireAdminPermission } from "../../common/decorators/require-admin-permission.decorator";
import { IdempotencyService } from "../../common/idempotency/idempotency.service";
import { AdminAuditOutcome, AdminAuditService } from "./admin-audit.service";
import { AdminBillingActionsService } from "./admin-billing-actions.service";
import {
    AdjustmentDto,
    CancelAdjustmentDto,
    ListBillingActionsDto,
    ListProviderEventsDto,
    RecordRefundDto,
} from "./admin-billing-controls.dto";
import { AdminBillingControlsService } from "./admin-billing-controls.service";
import { ServedEdition } from "./admin-edition";
import { AdminPermission } from "./admin-permissions";
import { AdminRoutes } from "./admin-routes.decorator";
import { tokenBillingOf } from "./admin-token-billing";
import { OperatorReasonDto } from "./dto";

/**
 * Admin › Billing's queue and controls (DEC-166). Reads need
 * `saroh-billing:read`; every write needs `saroh-billing:act` (Platform
 * Owners and Billing), a reason and an idempotency key, is a POST (never a
 * GET that changes anything) and goes on the admin ledger. The services
 * check the permission again. No support-access session: this is Saroh's
 * own billing of the business, not the business's data.
 */
@AdminRoutes()
export class AdminBillingControlsController {
    constructor(
        private readonly actions: AdminBillingActionsService,
        private readonly controls: AdminBillingControlsService,
        private readonly adminAudit: AdminAuditService,
        private readonly idempotency: IdempotencyService,
    ) {}

    @Get("billing/actions")
    @RequireAdminPermission(AdminPermission.SarohBillingRead)
    async listActions(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Query() query: ListBillingActionsDto,
        @ServedEdition() edition: Edition | null,
    ) {
        const page = await this.actions.list(staff, query, edition);
        await this.read(staff, "billing.actions.list", "billing_action", {
            state: query.state ?? "open",
            // Never the search text: it may be a name.
            ...(query.q ? { searched: true } : {}),
            resultCount: page.items.length,
        });
        return page;
    }

    @Post("billing/actions/:actionId/resolve")
    @RequireAdminPermission(AdminPermission.SarohBillingAct)
    resolveAction(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("actionId") actionId: string,
        @Body() dto: OperatorReasonDto,
    ) {
        return this.once("billing.action.resolve", staff, actionId, dto, () =>
            this.actions.resolve(staff, actionId, dto.reason),
        );
    }

    /** Issue the invoice a refused charge is owed (`issue-invoice.ts`). */
    @Post("billing/actions/:actionId/issue-invoice")
    @RequireAdminPermission(AdminPermission.SarohBillingAct)
    issueInvoice(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("actionId") actionId: string,
        @Body() dto: OperatorReasonDto,
    ) {
        return this.once("billing.invoice.issue", staff, actionId, dto, () =>
            this.actions.issueInvoice(staff, actionId, dto.reason),
        );
    }

    @Get("billing/events")
    @RequireAdminPermission(AdminPermission.SarohBillingRead)
    async listEvents(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Query() query: ListProviderEventsDto,
        @ServedEdition() edition: Edition | null,
    ) {
        const page = await this.actions.events(staff, query, edition);
        await this.read(staff, "billing.events.list", "billing_webhook_event", {
            filter: query.filter ?? "all",
            ...(query.q ? { searched: true } : {}),
            resultCount: page.items.length,
        });
        return page;
    }

    /** Board 8's read for a business on Saroh's own bills (U10). */
    @Get("billing/organizations/:organizationId/tokens")
    @RequireAdminPermission(AdminPermission.SarohBillingRead)
    async tokenBilling(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
    ) {
        const out = await tokenBillingOf(staff, organizationId);
        await this.adminAudit.recordRead({
            actorUserId: staff.userId,
            permission: AdminPermission.SarohBillingRead,
            action: "billing.tokens.read",
            targetType: "organization",
            targetId: organizationId,
            organizationId,
            outcome: AdminAuditOutcome.Success,
            metadata: { collection: out.collection },
        });
        return out;
    }

    @Post("billing/subscriptions/:subscriptionId/end-autopay")
    @RequireAdminPermission(AdminPermission.SarohBillingAct)
    endAutopay(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("subscriptionId") subscriptionId: string,
        @Body() dto: OperatorReasonDto,
    ) {
        return this.once(
            "billing.autopay.end",
            staff,
            subscriptionId,
            dto,
            () => this.controls.endAutopay(staff, subscriptionId, dto.reason),
        );
    }

    @Post("billing/organizations/:organizationId/adjustments")
    @RequireAdminPermission(AdminPermission.SarohBillingAct)
    addAdjustment(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: AdjustmentDto,
    ) {
        return this.once(
            "billing.adjustment.add",
            staff,
            organizationId,
            dto,
            () =>
                this.controls.addAdjustment(staff, organizationId, {
                    direction: dto.direction,
                    amountPaise: dto.amountPaise,
                    reason: dto.reason,
                }),
        );
    }

    @Post("billing/adjustments/:adjustmentId/cancel")
    @RequireAdminPermission(AdminPermission.SarohBillingAct)
    cancelAdjustment(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("adjustmentId") adjustmentId: string,
        @Body() dto: CancelAdjustmentDto,
    ) {
        return this.once(
            "billing.adjustment.cancel",
            staff,
            adjustmentId,
            dto,
            () =>
                this.controls.cancelAdjustment(staff, adjustmentId, dto.reason),
        );
    }

    @Post("billing/bills/:billId/send-pay-link")
    @RequireAdminPermission(AdminPermission.SarohBillingAct)
    sendPayLink(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("billId") billId: string,
        @Body() dto: OperatorReasonDto,
    ) {
        return this.once("billing.paylink.send", staff, billId, dto, () =>
            this.controls.sendPayLink(staff, billId, dto.reason),
        );
    }

    @Post("billing/refunds/:providerPaymentId/recheck")
    @RequireAdminPermission(AdminPermission.SarohBillingAct)
    recheckRefund(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("providerPaymentId") providerPaymentId: string,
        @Body() dto: OperatorReasonDto,
    ) {
        return this.once(
            "billing.refund.recheck",
            staff,
            providerPaymentId,
            dto,
            () =>
                this.controls.recheckRefund(
                    staff,
                    providerPaymentId,
                    dto.reason,
                ),
        );
    }

    @Post("billing/organizations/:organizationId/customer/sync")
    @RequireAdminPermission(AdminPermission.SarohBillingAct)
    syncCustomer(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: OperatorReasonDto,
    ) {
        return this.once(
            "billing.profile.sync",
            staff,
            organizationId,
            dto,
            () => this.controls.syncCustomer(staff, organizationId, dto.reason),
        );
    }

    @Post("billing/invoices/:invoiceId/refunds")
    @RequireAdminPermission(AdminPermission.SarohBillingAct)
    recordRefund(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("invoiceId") invoiceId: string,
        @Body() dto: RecordRefundDto,
    ) {
        return this.once("billing.refund.record", staff, invoiceId, dto, () =>
            this.controls.recordRefund(staff, invoiceId, {
                providerPaymentId: dto.providerPaymentId,
                providerRefundId: dto.providerRefundId,
                amountPaise: dto.amountPaise,
                reason: dto.reason,
            }),
        );
    }

    /** A successful read on the admin ledger; an audit outage is logged. */
    private read(
        staff: PlatformAdminInfo,
        action: string,
        targetType: string,
        metadata: Record<string, unknown>,
    ) {
        return this.adminAudit.recordRead({
            actorUserId: staff.userId,
            permission: AdminPermission.SarohBillingRead,
            action,
            targetType,
            outcome: AdminAuditOutcome.Success,
            metadata,
        });
    }

    /** One write per idempotency key; a retry replays its answer. */
    private once<T, P extends { idempotencyKey: string }>(
        scope: string,
        staff: PlatformAdminInfo,
        target: string,
        payload: P,
        run: () => Promise<T>,
    ) {
        const { idempotencyKey, ...fingerprint } = payload;
        return this.idempotency.run(
            {
                scope: `admin.${scope}`,
                key: idempotencyKey,
                actorUserId: staff.userId,
            },
            { target, ...fingerprint },
            run,
        );
    }
}
