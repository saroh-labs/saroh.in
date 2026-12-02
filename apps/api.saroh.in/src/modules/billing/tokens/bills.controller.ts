import {
    Body,
    Controller,
    Get,
    HttpCode,
    Inject,
    NotFoundException,
    Param,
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
import type { BillView, PayHandoff } from "./bill-pay.service";
import { BillPayService } from "./bill-pay.service";
import { ParseBillIdPipe, PayBillDto, SetUpAutopayDto } from "./dto";
import type { NextBills } from "./next-bill";
import type { AutopaySetUpView } from "./token-autopay";
import { TokenCheckoutService } from "./token-checkout.service";
import { tokensForNewCheckout } from "./tokens";

/**
 * Saroh's own bills to the business: Set up autopay (billing map U16),
 * the next bill, the bills, Pay now and Turn off autopay (U8). Same base path and guards as
 * `BillingController`; only the Owner holds `billing:manage` (DEC-131).
 */
@Controller("organizations/:organizationId/billing")
@UseGuards(BetterAuthGuard, OrganizationGuard)
export class BillsController {
    constructor(
        private readonly tokens: TokenCheckoutService,
        @Inject(BILLING_PROVIDER_FACTORY)
        private readonly providers: BillingProviderFactory,
        private readonly pay: BillPayService,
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

    /** The next bill, line by line (R21), per stream. */
    @Get("next-bill")
    nextBill(@OrgContext() ctx: OrganizationContext): Promise<NextBills> {
        return this.pay.nextBill(ctx);
    }

    /** Open bills, then the last 12 paid or lapsed. */
    @Get("bills")
    bills(@OrgContext() ctx: OrganizationContext): Promise<BillView[]> {
        return this.pay.bills(ctx);
    }

    /** Pay now on a bill to pay: Razorpay's window for its order. */
    @Post("bills/:billId/pay")
    @HttpCode(200)
    payBill(
        @OrgContext() ctx: OrganizationContext,
        @Param("billId", ParseBillIdPipe) billId: string,
        @Body() dto: PayBillDto,
    ): Promise<PayHandoff> {
        return this.pay.payBill(ctx, billId, dto);
    }

    /** Turn off autopay: the plan stays; the next bills come by link. */
    @Post("autopay/off")
    @HttpCode(200)
    turnOffAutopay(
        @OrgContext() ctx: OrganizationContext,
    ): Promise<{ ok: true }> {
        return this.pay.turnOffAutopay(ctx);
    }

    /** Switch point 1's family: only a business whose bills are Saroh's own. */
    private onTokens(organizationId: string): Promise<boolean> {
        return tokensForNewCheckout(prisma, organizationId, this.providers);
    }
}
