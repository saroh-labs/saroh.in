import {
    Body,
    Controller,
    Get,
    Header,
    Headers,
    HttpCode,
    Param,
    Post,
} from "@nestjs/common";

import { ClientAddress } from "../../../common/decorators/client-address.decorator";
import { SITE_RELAY_HEADER, visitorKey } from "../../site-accounts/site-relay";
import type { PayHandoff, PublicBillView } from "./bill-pay.service";
import { BillPayService } from "./bill-pay.service";
import { PublicPayConfirmDto, PublicPayParams } from "./dto";

/**
 * A Saroh bill's single-bill pay link (billing map U8, R35), mounted at
 * `/public/billing/pay` with no guards: anyone with the link may pay the
 * bill. The token alone names it; the request log replaces it
 * (`common/logging/redact.ts`). The page shows the business name, the
 * amount and dates, never lines, plan, GSTIN, address or email.
 */
@Controller("public/billing/pay")
export class PublicBillPayController {
    constructor(private readonly pay: BillPayService) {}

    @Get(":token")
    @Header("Referrer-Policy", "no-referrer")
    @Header("X-Robots-Tag", "noindex, nofollow")
    @Header("Cache-Control", "no-store")
    read(
        @Param() params: PublicPayParams,
        @ClientAddress() ip: string,
        @Headers(SITE_RELAY_HEADER) relay: string | undefined,
    ): Promise<PublicBillView> {
        return this.pay.publicView(params.token, visitorKey(ip, relay));
    }

    @Post(":token/order")
    @HttpCode(201)
    @Header("Referrer-Policy", "no-referrer")
    @Header("Cache-Control", "no-store")
    order(
        @Param() params: PublicPayParams,
        @ClientAddress() ip: string,
        @Headers(SITE_RELAY_HEADER) relay: string | undefined,
    ): Promise<PayHandoff> {
        return this.pay.publicOrder(params.token, visitorKey(ip, relay));
    }

    @Post(":token/confirm")
    @HttpCode(200)
    @Header("Referrer-Policy", "no-referrer")
    @Header("Cache-Control", "no-store")
    confirm(
        @Param() params: PublicPayParams,
        @Body() dto: PublicPayConfirmDto,
        @ClientAddress() ip: string,
        @Headers(SITE_RELAY_HEADER) relay: string | undefined,
    ): Promise<{ status: "PAID" | "WAITING" | "FAILED" }> {
        return this.pay.publicConfirm(params.token, dto, visitorKey(ip, relay));
    }
}
