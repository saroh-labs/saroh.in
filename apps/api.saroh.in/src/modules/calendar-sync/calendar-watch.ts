import {
    createHash,
    randomBytes,
    randomUUID,
    timingSafeEqual,
} from "node:crypto";

import { Logger } from "@nestjs/common";
import { prisma } from "@saroh/database";

import type { FeatureFlagService } from "../feature-flags/feature-flags.service";
import { apiBase } from "../payments/webhook-setup";
import type { SealedConnection } from "./calendar-access";
import { openRefreshToken } from "./calendar-access";
import { scheduleBusy } from "./calendar-jobs";
import type { GoogleCalendarPort } from "./google/google-calendar.port";
import { isGoogleError } from "./google/google-calendar.port";

/**
 * Google Calendar push notifications (`GOOGLE_CALENDAR_PUSH`): Google
 * tells Saroh when a calendar's events change, and Saroh reads that
 * connection's busy times at once instead of at the next 10-minute run.
 *
 * - **A notification means "read now", nothing more.** It carries no
 *   change, and Google says some are lost, so it only brings the
 *   connection's one waiting `calendar.busy` run forward (`scheduleBusy`):
 *   a burst is one read, and the 10-minute read stays as the net.
 * - **One channel per calendar that is checked and the person's own**
 *   (`GoogleCalendarChannel`). The events scope can't watch a calendar
 *   shared with them, and Google has no watch for free/busy: those stay on
 *   the 10-minute read. Google's refusal is kept as a row with no
 *   `resourceId`, so it is asked again in a week, not every ten minutes.
 * - **Kept in step by the busy read itself** ({@link reconcileWatches}),
 *   which already holds an access token: it opens what is missing, replaces
 *   a channel a day before it ends (the new one first, then the old one
 *   stopped; Google has no renewal) and stops what is no longer checked or
 *   no longer switched on. A paused, disconnected or lapsed connection's
 *   channels go ({@link stopWatches}); one that can't be stopped at Google
 *   (no token any more) ends by itself within the week, and its
 *   notifications find no row and are ignored.
 * - **The caller is Google when it knows the channel's token.** Each
 *   channel has its own random token, sent to Google once and kept only as
 *   a SHA-256 hash; a notification must name a channel and carry its token
 *   ({@link googleNotified}).
 *
 * Nothing here throws: the busy read, a disconnect and Google's call all
 * go on without it.
 */

/** Where Google posts: `calendar-notify.controller.ts`'s route. */
export const NOTIFY_PATH = "/public/calendar/google/notifications";

/** How long a channel is asked for: Google's own default for events, a week. */
export const WATCH_TTL_SECONDS = 7 * 86_400;

/** A channel with less than this left is replaced. */
export const RENEW_BEFORE_MS = 86_400_000;

const logger = new Logger("CalendarWatch");

const hashOf = (token: string): string =>
    createHash("sha256").update(token).digest("hex");

/** Whether `token` is the one whose hash is kept, compared in constant time. */
export function tokenMatches(
    token: string | undefined,
    tokenHash: string,
): boolean {
    if (!token) return false;
    const given = Buffer.from(hashOf(token), "hex");
    const kept = Buffer.from(tokenHash, "hex");
    return given.length === kept.length && timingSafeEqual(given, kept);
}

interface ChannelRow {
    id: string;
    calendarId: string;
    channelId: string;
    resourceId: string | null;
    expiresAt: Date;
}

const CHANNEL = {
    id: true,
    calendarId: true,
    channelId: true,
    resourceId: true,
    expiresAt: true,
} as const;

/**
 * Make this connection's channels match `wanted`, the calendars to watch
 * (none while the flag is off). With nothing to change it is one read of
 * its rows and no Google call.
 */
export async function reconcileWatches(
    google: GoogleCalendarPort,
    access: string,
    connection: { id: string; organizationId: string },
    wanted: readonly string[],
    now: Date = new Date(),
): Promise<void> {
    try {
        const rows = await prisma.googleCalendarChannel.findMany({
            where: { connectionId: connection.id },
            orderBy: { createdAt: "asc" },
            select: CHANNEL,
        });
        for (const row of rows) {
            if (!wanted.includes(row.calendarId)) {
                await close(google, access, row);
            }
        }
        let address: string | null | undefined;
        for (const calendarId of wanted) {
            const mine = rows.filter((r) => r.calendarId === calendarId);
            const fresh = mine.find(
                (r) => r.expiresAt.getTime() - now.getTime() > RENEW_BEFORE_MS,
            );
            if (!fresh) {
                address ??= await notifyAddress(connection.organizationId);
                if (!address) return;
                // A try that failed is tried again at the next read.
                if (
                    !(await open(
                        google,
                        access,
                        connection,
                        calendarId,
                        address,
                        now,
                    ))
                ) {
                    continue;
                }
            }
            // The new one is open: the ones it replaces go.
            for (const row of mine) {
                if (row !== fresh) await close(google, access, row);
            }
        }
    } catch (error) {
        logger.warn(
            `google_calendar_watch_failed connection=${connection.id} reason=${reasonOf(error)}`,
        );
    }
}

/**
 * Stop every channel of a connection and forget them: it was paused,
 * disconnected, or checks no calendar now. Stopping at Google is a best
 * try (it needs the connection's token); the rows go either way.
 */
export async function stopWatches(
    google: GoogleCalendarPort | null,
    connection: SealedConnection,
): Promise<void> {
    try {
        const rows = await prisma.googleCalendarChannel.findMany({
            where: { connectionId: connection.id },
            select: CHANNEL,
        });
        if (rows.length === 0) return;
        if (google && rows.some((r) => r.resourceId)) {
            try {
                const access = await google.refresh(
                    openRefreshToken(connection),
                );
                for (const row of rows) await stopAtGoogle(google, access, row);
            } catch (error) {
                logger.warn(
                    `google_calendar_watch_stop_failed connection=${connection.id} reason=${reasonOf(error)}`,
                );
            }
        }
        await prisma.googleCalendarChannel.deleteMany({
            where: { connectionId: connection.id },
        });
    } catch (error) {
        logger.warn(
            `google_calendar_watch_stop_failed connection=${connection.id} reason=${reasonOf(error)}`,
        );
    }
}

/** What Google's notification says, from its headers. It has no body. */
export interface GoogleNotification {
    /** `X-Goog-Channel-ID`. */
    channelId?: string;
    /** `X-Goog-Channel-Token`. */
    token?: string;
    /** `X-Goog-Resource-State`: `sync`, `exists` or `not_exists`. */
    state?: string;
}

/**
 * One notification from Google. A channel Saroh holds, with its token, and
 * a state other than `sync` (Google's "this channel is open") queues that
 * connection's busy read now. Everything else is ignored, with no word on
 * why: the caller learns nothing about which channels exist.
 */
export async function googleNotified(
    n: GoogleNotification,
    flags: Pick<FeatureFlagService, "isEnabled">,
): Promise<"queued" | "ignored"> {
    // Google's limits: an id of 64 characters, a token of 256.
    if (!n.channelId || n.channelId.length > 64) return "ignored";
    if (!n.token || n.token.length > 256) return "ignored";
    const row = await prisma.googleCalendarChannel.findUnique({
        where: { channelId: n.channelId },
        select: {
            organizationId: true,
            connectionId: true,
            tokenHash: true,
            connection: { select: { busyRefreshedAt: true } },
        },
    });
    // An unknown channel pays for the same compare as a known one.
    if (!tokenMatches(n.token, row?.tokenHash ?? NO_HASH) || !row) {
        return "ignored";
    }
    if (n.state === "sync") return "ignored";
    if (!(await flags.isEnabled("GOOGLE_CALENDAR_PUSH", row.organizationId))) {
        return "ignored";
    }
    // Never sooner than a minute after the last read: someone changing an
    // event over and over (each change is a notification) gets one read a
    // minute, not a read per change on Saroh's shared Google quota.
    const last = row.connection.busyRefreshedAt?.getTime() ?? 0;
    const runAt = new Date(Math.max(Date.now(), last + MIN_READ_GAP_MS));
    await scheduleBusy(row.organizationId, row.connectionId, runAt);
    return "queued";
}

/** The least time between two reads a notification asks for. */
export const MIN_READ_GAP_MS = 60_000;

const NO_HASH = "0".repeat(64);

/**
 * Open one channel. The row is written first, so a notification that
 * arrives before Google's own answer is already known. True when the
 * calendar is settled for now: watched, or refused by Google (not the
 * person's own) and left as a row to ask again when it "expires".
 */
async function open(
    google: GoogleCalendarPort,
    access: string,
    connection: { id: string; organizationId: string },
    calendarId: string,
    address: string,
    now: Date,
): Promise<boolean> {
    const channelId = randomUUID();
    const token = randomBytes(32).toString("base64url");
    const row = await prisma.googleCalendarChannel.create({
        data: {
            organizationId: connection.organizationId,
            connectionId: connection.id,
            calendarId,
            channelId,
            tokenHash: hashOf(token),
            expiresAt: new Date(now.getTime() + WATCH_TTL_SECONDS * 1000),
        },
        select: { id: true },
    });
    try {
        const made = await google.watchEvents(access, calendarId, {
            channelId,
            token,
            address,
            ttlSeconds: WATCH_TTL_SECONDS,
        });
        await prisma.googleCalendarChannel.update({
            where: { id: row.id },
            data: { resourceId: made.resourceId, expiresAt: made.expiresAt },
            select: { id: true },
        });
        return true;
    } catch (error) {
        if (isGoogleError(error, "refused") || isGoogleError(error, "gone")) {
            // Expected for a calendar that isn't the person's own (a shared
            // or holidays one): asked again weekly, so not a warning.
            logger.debug(
                `google_calendar_watch_refused connection=${connection.id} reason=${error.detail}`,
            );
            return true;
        }
        await prisma.googleCalendarChannel.deleteMany({
            where: { id: row.id },
        });
        logger.warn(
            `google_calendar_watch_failed connection=${connection.id} reason=${reasonOf(error)}`,
        );
        return false;
    }
}

/** Stop one channel at Google (a best try) and forget it. */
async function close(
    google: GoogleCalendarPort,
    access: string,
    row: ChannelRow,
): Promise<void> {
    await stopAtGoogle(google, access, row);
    await prisma.googleCalendarChannel.deleteMany({ where: { id: row.id } });
}

async function stopAtGoogle(
    google: GoogleCalendarPort,
    access: string,
    row: ChannelRow,
): Promise<void> {
    if (!row.resourceId) return;
    try {
        await google.stopChannel(access, row.channelId, row.resourceId);
    } catch (error) {
        // Left to end by itself: its notifications find no row.
        logger.warn(
            `google_calendar_watch_stop_failed reason=${reasonOf(error)}`,
        );
    }
}

/**
 * The address Google posts to for this business: its edition's API, as the
 * consent's redirect is. Null while `API_PUBLIC_URL` isn't set.
 */
async function notifyAddress(organizationId: string): Promise<string | null> {
    const org = await prisma.organization.findUnique({
        where: { id: organizationId },
        select: { edition: true },
    });
    const base = apiBase(org?.edition ?? null);
    return base ? `${base}${NOTIFY_PATH}` : null;
}

/** A failure in words for a log line: a kind and status, never a token. */
function reasonOf(error: unknown): string {
    if (isGoogleError(error)) return `${error.kind}:${error.detail}`;
    return error instanceof Error ? error.name : "error";
}
