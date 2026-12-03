import {
    Controller,
    Headers,
    HttpCode,
    HttpException,
    Logger,
    Post,
} from "@nestjs/common";

import { hashClientIp } from "../../common/client-ip";
import { ClientAddress } from "../../common/decorators/client-address.decorator";
import { FeatureFlagService } from "../feature-flags/feature-flags.service";
import { SharedRateLimiter } from "../rate-limits/shared-window";
import { googleNotified } from "./calendar-watch";

/**
 * Google's servers share a few addresses for every channel Saroh holds, so
 * the limit is wide. Past it a notification is dropped, which the
 * 10-minute busy read covers.
 */
const NOTIFICATIONS_PER_CALLER = 600;
const WINDOW_MS = 60_000;

/**
 * PUBLIC: where Google posts when a watched calendar changes
 * (`NOTIFY_PATH`, `calendar-watch.ts`), with NO guards. The request has no
 * body; only three headers are read, and none is logged.
 *
 * The answer is always an empty 200, whether the channel is known or not:
 * Google's guide counts 200, 201, 202, 204 and 102 as received, retries
 * only 500, 502, 503 and 504, and names no answer that closes a channel,
 * so a channel Saroh no longer holds can't be told to stop here. It ends
 * when it expires, and a 200 for everything tells a stranger nothing
 * about which channels exist.
 */
@Controller("public/calendar/google")
export class CalendarNotifyController {
    private readonly logger = new Logger(CalendarNotifyController.name);
    private readonly perCaller = new SharedRateLimiter(
        "calendar-google-notify-caller",
        NOTIFICATIONS_PER_CALLER,
        WINDOW_MS,
    );

    constructor(private readonly flags: FeatureFlagService) {}

    @Post("notifications")
    @HttpCode(200)
    async notified(
        @Headers("x-goog-channel-id") channelId?: string,
        @Headers("x-goog-channel-token") token?: string,
        @Headers("x-goog-resource-state") state?: string,
        @ClientAddress() ip?: string,
    ): Promise<void> {
        if (!(await this.perCaller.take(hashClientIp(ip) ?? "unknown"))) {
            throw new HttpException("Too many requests.", 429);
        }
        try {
            await googleNotified({ channelId, token, state }, this.flags);
        } catch (error) {
            // Never a 5xx: Google would send it again, and the 10-minute
            // busy read covers a notification Saroh couldn't act on.
            this.logger.warn(
                `google_calendar_notify_failed reason=${error instanceof Error ? error.name : "error"}`,
            );
        }
    }
}
