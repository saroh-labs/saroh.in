import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { prisma } from "@saroh/database";
import { catalogPlanIdForKey } from "@saroh/pricing-catalog";

import type { OrganizationContext } from "../../common/types/organization-context";
import { CommissionQueue } from "../commission/commission-queue";
import { FixedWindowRateLimiter } from "../enquiry/rate-limiter";
import { authorize } from "../organizations/organization-policy";
import { isOneTime } from "./billing-term";
import { BillingWebhookService } from "./billing-webhook.service";
import { CATALOGUE_BILLING_PROVIDER } from "./provider-plan-sync.service";
import type {
    BillingProviderFactory,
    ParsedBillingEvent,
} from "./providers/billing-provider.port";
import {
    BILLING_PROVIDER_FACTORY,
    BillingProviderError,
} from "./providers/billing-provider.port";
import { assertSarohKeeps } from "./saroh-bills";
import { SarohInvoicesService } from "./saroh-invoices.service";
import type { CheckoutReturn, ConfirmView } from "./tokens/token-confirm";
import { confirmTokenCheckout } from "./tokens/token-confirm";
import { tokensForNewCheckout } from "./tokens/tokens";

export type { ConfirmView } from "./tokens/token-confirm";

/**
 * Coming back from paying Saroh (DEC-093, UX-003): the plan moves as soon
 * as the provider says it's paid, without waiting for the webhook. The
 * business's OPEN checkout is looked up at the provider (its subscription,
 * or a yearly plan's order) and what the provider says is reconciled by
 * the webhook's own rule (`BillingWebhookService.reconcileCheckout`), so
 * the two can never disagree, and whichever lands second changes nothing.
 *
 * Only the business's own checkout is ever asked about: the org comes from
 * the request's context, the provider reference from Saroh's row.
 */
/** Provider lookups a minute per business: the page polls, briefly. */
export const CONFIRM_TRIES_PER_ORG = 20;

@Injectable()
export class CheckoutConfirmService {
    private readonly logger = new Logger(CheckoutConfirmService.name);
    private readonly tries = new FixedWindowRateLimiter(
        CONFIRM_TRIES_PER_ORG,
        60_000,
    );

    constructor(
        @Inject(BILLING_PROVIDER_FACTORY)
        private readonly providers: BillingProviderFactory,
        private readonly webhooks: BillingWebhookService,
        @Optional() private readonly invoices?: SarohInvoicesService,
        @Optional() private readonly commission?: CommissionQueue,
    ) {}

    async confirm(
        ctx: OrganizationContext,
        now: Date = new Date(),
        returned: CheckoutReturn = {},
    ): Promise<ConfirmView> {
        authorize(ctx, "billing:manage");
        await assertSarohKeeps(ctx, now);
        // Switch point 2 (billing map U7): a token checkout is confirmed by its order.
        const tokens = await this.tokensFor(ctx.organizationId);
        if (tokens && this.invoices) {
            return confirmTokenCheckout(ctx, returned, now, {
                tokens,
                invoices: this.invoices,
                commission: this.commission,
                allowed: this.tries.take(
                    `org:${ctx.organizationId}`,
                    now.getTime(),
                ),
            });
        }
        const open = await prisma.billingCheckout.findFirst({
            where: { organizationId: ctx.organizationId, status: "OPEN" },
            include: { plan: { select: { key: true, name: true } } },
        });
        if (!open) return { state: "none", plan: null, startAt: null };
        const plan = {
            id: catalogPlanIdForKey(open.plan.key) ?? open.plan.key,
            name: open.plan.name,
        };
        const provider = this.providers.get(open.provider);
        // Past the limit, the answer is "still waiting"; the webhook decides.
        const allowed = this.tries.take(
            `org:${ctx.organizationId}`,
            now.getTime(),
        );
        if (!provider.statuses || !allowed) {
            return { state: "waiting", plan, startAt: null };
        }
        const ref = open.providerSubscriptionId;
        let said;
        try {
            said = await provider.statuses.checkoutStatus(ref, isOneTime(open));
        } catch (error) {
            // Not answered: still waiting, and the webhook still decides.
            this.logger.warn(
                `billing_confirm_provider_failed org=${ctx.organizationId}: ${
                    error instanceof BillingProviderError
                        ? error.message
                        : "unknown"
                }`,
            );
            return { state: "waiting", plan, startAt: null };
        }
        const event: ParsedBillingEvent = {
            type: `confirm.${said.phase}`,
            providerEventId: `confirm:${ref}:${said.phase}`,
            providerSubscriptionId: ref,
            status: said.status,
            phase: said.phase,
            eventAt: null,
            ...(said.currentPeriodEnd !== undefined
                ? { currentPeriodEnd: said.currentPeriodEnd }
                : {}),
            providerPaymentId: said.providerPaymentId ?? null,
            providerCustomerId: said.providerCustomerId ?? null,
        };
        await this.webhooks.reconcileCheckout(open.id, event, now);
        const after = await prisma.billingCheckout.findUnique({
            where: { id: open.id },
            select: { status: true, startAt: true },
        });
        switch (after?.status) {
            case "COMPLETED":
                return { state: "completed", plan, startAt: null };
            case "SCHEDULED":
                return {
                    state: "scheduled",
                    plan,
                    startAt: after.startAt?.toISOString() ?? null,
                };
            case "CANCELLED":
                return { state: "failed", plan, startAt: null };
            default:
                return { state: "waiting", plan, startAt: null };
        }
    }

    /** The token adapter when this business checks out on tokens, or has a token checkout open. */
    private async tokensFor(organizationId: string) {
        if (!this.invoices) return null;
        let tokens;
        try {
            tokens = this.providers.get(CATALOGUE_BILLING_PROVIDER).tokens;
        } catch {
            return null;
        }
        if (!tokens) return null;
        const open = await prisma.sarohBill.count({
            where: {
                organizationId,
                status: "OPEN",
                kind: { in: ["FIRST", "CHANGE"] },
            },
        });
        return open > 0 ||
            (await tokensForNewCheckout(prisma, organizationId, this.providers))
            ? tokens
            : null;
    }
}
