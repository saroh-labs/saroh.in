import {
    Body,
    Controller,
    Inject,
    NotFoundException,
    Post,
    UseGuards,
} from "@nestjs/common";
import { prisma } from "@saroh/database";

import { OrgContext } from "../../../common/decorators/org-context.decorator";
import { BetterAuthGuard } from "../../../common/guards/better-auth.guard";
import { OrganizationGuard } from "../../../common/guards/organization.guard";
import type { OrganizationContext } from "../../../common/types/organization-context";
import { authorize } from "../../organizations/organization-policy";
import type { BillingProviderFactory } from "../providers/billing-provider.port";
import { BILLING_PROVIDER_FACTORY } from "../providers/billing-provider.port";
import { SetUpAutopayDto } from "./dto";
import type { AutopaySetUpView } from "./token-autopay";
import { TokenCheckoutService } from "./token-checkout.service";
import { tokensForNewCheckout } from "./tokens";

/**
 * Saroh's own bills to the business (billing map U16; U8 adds next bill,
 * Pay now and Turn off autopay here). Same base path and guards as
 * `BillingController`; only the Owner holds `billing:manage` (DEC-131).
 */
@Controller("organizations/:organizationId/billing")
@UseGuards(BetterAuthGuard, OrganizationGuard)
export class BillsController {
    constructor(
        private readonly tokens: TokenCheckoutService,
        @Inject(BILLING_PROVIDER_FACTORY)
        private readonly providers: BillingProviderFactory,
    ) {}

    /** Set up or replace autopay with nothing owed (R27): the ₹1 check, refunded. */
    // No `@LifecycleWrite`: a route that names none is "new", refused to a closing or suspended business.
    @Post("autopay/set-up")
    async setUpAutopay(
        @OrgContext() ctx: OrganizationContext,
        @Body() dto: SetUpAutopayDto,
    ): Promise<AutopaySetUpView> {
        authorize(ctx, "billing:manage");
        if (!(await this.onTokens(ctx.organizationId))) {
            throw new NotFoundException("There's no autopay to set up here.");
        }
        return this.tokens.setUpAutopay(ctx, { method: dto.method });
    }

    /** Switch point 1's family: only a business whose bills are Saroh's own. */
    private onTokens(organizationId: string): Promise<boolean> {
        return tokensForNewCheckout(prisma, organizationId, this.providers);
    }
}
