/**
 * Google Calendar push channels (`GOOGLE_CALENDAR_PUSH`) against a real
 * Postgres, with the in-memory Google: with the flag off nothing is asked
 * of Google; on, a busy read opens one channel per checked calendar,
 * replaces it a day before it ends and stops it when the calendar is no
 * longer checked, the flag goes off, or the connection is paused, lapsed
 * or disconnected; and a burst of notifications leaves one waiting read.
 * Runs in the integration project (TEST_DATABASE_URL).
 */
import { createHash, randomBytes } from "node:crypto";

import { prisma } from "@saroh/database";

import { env } from "../../env";
import type { FeatureFlagService } from "../feature-flags/feature-flags.service";
import { CalendarBusyHandler } from "./calendar-busy.handler";
import { CALENDAR_BUSY_TYPE, scheduleBusy } from "./calendar-jobs";
import { CalendarLapseService } from "./calendar-lapse.service";
import { CalendarReleaseService } from "./calendar-release.service";
import {
    googleNotified,
    MIN_READ_GAP_MS,
    NOTIFY_PATH,
    RENEW_BEFORE_MS,
} from "./calendar-watch";
import { FakeGoogleCalendar } from "./google/fake-google-calendar";
import { SCOPES } from "./google/google-calendar.port";
import { sealToken, tokenColumns } from "./sealing";

const mutableEnv = env as {
    CALENDAR_ENC_KEY?: string;
    API_PUBLIC_URL?: string;
};
const before = { ...mutableEnv };

const tag = `${process.pid}x${Date.now() % 100000}`;
let seq = 0;
const uniq = (label: string) => `${label}-${tag}-${++seq}`;

/** The two switches, each turned by a test. */
const on = { calendar: true, push: true };
const flags = {
    isEnabled: jest.fn((key: string) =>
        Promise.resolve(key === "GOOGLE_CALENDAR_PUSH" ? on.push : on.calendar),
    ),
} as unknown as FeatureFlagService;

let google: FakeGoogleCalendar;
let handler: CalendarBusyHandler;

beforeAll(() => {
    // A throwaway key for this run only, never a value in the repo.
    mutableEnv.CALENDAR_ENC_KEY = randomBytes(32).toString("base64");
    mutableEnv.API_PUBLIC_URL = "https://api.example.com";
});
afterAll(async () => {
    Object.assign(mutableEnv, before);
    await prisma.$disconnect();
});
beforeEach(() => {
    on.calendar = true;
    on.push = true;
    google = new FakeGoogleCalendar();
    handler = new CalendarBusyHandler(
        google,
        flags,
        new CalendarLapseService(),
    );
});

async function connected() {
    const org = await prisma.organization.create({
        data: { name: "Pulse Fitness", slug: uniq("gcal-watch") },
    });
    const organizationId = org.id;
    const user = await prisma.user.create({
        data: { email: `${uniq("p")}@example.com`, name: "Kabir" },
    });
    const membership = await prisma.membership.create({
        data: { organizationId, userId: user.id, role: "MEMBER" },
    });
    await prisma.staffMember.create({
        data: { organizationId, membershipId: membership.id, name: "Kabir" },
    });
    const row = await prisma.googleCalendarConnection.create({
        data: {
            organizationId,
            membershipId: membership.id,
            googleEmail: "kabir@example.com",
            scopes: Object.values(SCOPES),
        },
    });
    await prisma.googleCalendarConnection.update({
        where: { id: row.id },
        data: tokenColumns(
            sealToken("refresh-token", {
                organizationId,
                connectionId: row.id,
            }),
        ),
    });
    await prisma.googleCalendarLink.create({
        data: {
            organizationId,
            connectionId: row.id,
            calendarId: "primary-cal",
            name: "Kabir",
            writeTo: true,
            checkBusy: true,
        },
    });
    return { organizationId, connectionId: row.id };
}

type Connected = Awaited<ReturnType<typeof connected>>;

const read = (c: Connected) =>
    handler.refresh(c.organizationId, c.connectionId);
const channels = (c: Connected) =>
    prisma.googleCalendarChannel.findMany({
        where: { connectionId: c.connectionId },
        orderBy: { createdAt: "asc" },
    });
const asked = (op: "watchEvents" | "stopChannel") =>
    google.calls.filter((call) => call === op).length;
const waiting = (c: Connected) =>
    prisma.job.findMany({
        where: {
            type: CALENDAR_BUSY_TYPE,
            status: "PENDING",
            payload: { path: ["connectionId"], equals: c.connectionId },
        },
    });

describe("with GOOGLE_CALENDAR_PUSH off", () => {
    it("asks Google for no channel and keeps none", async () => {
        on.push = false;
        const c = await connected();
        await read(c);
        await read(c);
        expect(google.calls).not.toContain("watchEvents");
        expect(google.calls).not.toContain("stopChannel");
        expect(await channels(c)).toHaveLength(0);
        expect(google.calls).toContain("busyEvents");
    });

    it("ignores a notification for a channel opened while it was on", async () => {
        const c = await connected();
        await read(c);
        const [channel] = [...google.channels.values()];
        on.push = false;
        await expect(
            googleNotified(
                {
                    channelId: channel.channelId,
                    token: channel.token,
                    state: "exists",
                },
                flags,
            ),
        ).resolves.toBe("ignored");
        expect(await waiting(c)).toHaveLength(0);
    });

    it("stops the channels left open at the next read", async () => {
        const c = await connected();
        await read(c);
        expect(await channels(c)).toHaveLength(1);
        on.push = false;
        await read(c);
        expect(await channels(c)).toHaveLength(0);
        expect(google.channels.size).toBe(0);
    });
});

describe("a busy read with GOOGLE_CALENDAR_PUSH on", () => {
    it("opens one channel per checked calendar, once, and keeps only the token's hash", async () => {
        const c = await connected();
        await read(c);
        await read(c);
        expect(asked("watchEvents")).toBe(1);
        const [row] = await channels(c);
        const sent = google.channels.get(row.channelId);
        expect(sent).toMatchObject({
            calendarId: "primary-cal",
            address: `https://api.example.com${NOTIFY_PATH}`,
        });
        expect(row.resourceId).toBe("res-primary-cal");
        expect(row.tokenHash).not.toBe(sent?.token);
        expect(row.tokenHash).toBe(
            createHash("sha256")
                .update(sent?.token ?? "")
                .digest("hex"),
        );
        expect(row.expiresAt.getTime()).toBeGreaterThan(
            Date.now() + RENEW_BEFORE_MS,
        );
    });

    it("replaces a channel with less than a day left: the new one first, then the old one stopped", async () => {
        const c = await connected();
        await read(c);
        const [old] = await channels(c);
        await prisma.googleCalendarChannel.update({
            where: { id: old.id },
            data: { expiresAt: new Date(Date.now() + RENEW_BEFORE_MS / 2) },
        });
        google.calls.length = 0;
        await read(c);
        const rows = await channels(c);
        expect(rows).toHaveLength(1);
        expect(rows[0].channelId).not.toBe(old.channelId);
        expect(google.channels.has(old.channelId)).toBe(false);
        expect(google.channels.has(rows[0].channelId)).toBe(true);
        const order = google.calls.filter(
            (call) => call === "watchEvents" || call === "stopChannel",
        );
        expect(order).toEqual(["watchEvents", "stopChannel"]);
    });

    it("keeps the old channel when Google can't open the new one", async () => {
        const c = await connected();
        await read(c);
        const [old] = await channels(c);
        await prisma.googleCalendarChannel.update({
            where: { id: old.id },
            data: { expiresAt: new Date(Date.now() + RENEW_BEFORE_MS / 2) },
        });
        google.failNext("watchEvents", "retry");
        await expect(read(c)).resolves.toBe(true);
        const rows = await channels(c);
        expect(rows.map((r) => r.channelId)).toEqual([old.channelId]);
        expect(google.channels.has(old.channelId)).toBe(true);
    });

    it("asks once, not at every read, for a calendar that isn't the person's", async () => {
        const c = await connected();
        google.notOwned.add("primary-cal");
        await read(c);
        await read(c);
        expect(asked("watchEvents")).toBe(1);
        const rows = await channels(c);
        expect(rows).toHaveLength(1);
        expect(rows[0].resourceId).toBeNull();
        expect(google.channels.size).toBe(0);
    });

    it("opens none without the events scope", async () => {
        const c = await connected();
        await prisma.googleCalendarConnection.update({
            where: { id: c.connectionId },
            data: { scopes: [SCOPES.freeBusy, SCOPES.calendars] },
        });
        await read(c);
        expect(asked("watchEvents")).toBe(0);
        expect(await channels(c)).toHaveLength(0);
    });

    it("stops the channel of a calendar no longer checked", async () => {
        const c = await connected();
        await prisma.googleCalendarLink.create({
            data: {
                organizationId: c.organizationId,
                connectionId: c.connectionId,
                calendarId: "family-cal",
                name: "Family",
                checkBusy: true,
            },
        });
        await read(c);
        expect(await channels(c)).toHaveLength(2);
        await prisma.googleCalendarLink.updateMany({
            where: { connectionId: c.connectionId, calendarId: "family-cal" },
            data: { checkBusy: false },
        });
        await read(c);
        const rows = await channels(c);
        expect(rows.map((r) => r.calendarId)).toEqual(["primary-cal"]);
        expect(
            [...google.channels.values()].map((ch) => ch.calendarId),
        ).toEqual(["primary-cal"]);
        // And with none checked at all.
        await prisma.googleCalendarLink.updateMany({
            where: { connectionId: c.connectionId },
            data: { checkBusy: false },
        });
        await read(c);
        expect(await channels(c)).toHaveLength(0);
        expect(google.channels.size).toBe(0);
    });
});

describe("a connection that stops syncing", () => {
    it("has its channels stopped when it is paused", async () => {
        const c = await connected();
        await read(c);
        on.calendar = false;
        await expect(read(c)).resolves.toBe(false);
        expect(await channels(c)).toHaveLength(0);
        expect(google.channels.size).toBe(0);
    });

    it("has its channels stopped at Google when it is disconnected, before the token goes", async () => {
        const c = await connected();
        await read(c);
        google.calls.length = 0;
        await new CalendarReleaseService(google).release(
            c.organizationId,
            c.connectionId,
        );
        expect(await channels(c)).toHaveLength(0);
        expect(google.channels.size).toBe(0);
        expect(asked("stopChannel")).toBe(1);
    });

    it("forgets its channels when Google refuses its token", async () => {
        const c = await connected();
        await read(c);
        google.failNext("refresh", "lapsed");
        await expect(read(c)).resolves.toBe(false);
        expect(await channels(c)).toHaveLength(0);
        // Nothing could be stopped at Google: the notification finds no row.
        const [left] = [...google.channels.values()];
        await expect(
            googleNotified(
                {
                    channelId: left.channelId,
                    token: left.token,
                    state: "exists",
                },
                flags,
            ),
        ).resolves.toBe("ignored");
    });
});

describe("notifications from Google", () => {
    it("leave exactly one read waiting, within a minute, however many arrive", async () => {
        const c = await connected();
        await read(c);
        const [channel] = [...google.channels.values()];
        const n = {
            channelId: channel.channelId,
            token: channel.token,
            state: "exists",
        };
        // The connection's own next run, ten minutes on.
        await scheduleBusy(
            c.organizationId,
            c.connectionId,
            new Date(Date.now() + 600_000),
        );
        const results = await Promise.all([
            googleNotified(n, flags),
            googleNotified(n, flags),
            googleNotified(n, flags),
        ]);
        expect(results).toEqual(["queued", "queued", "queued"]);
        const jobs = await waiting(c);
        expect(jobs).toHaveLength(1);
        // Brought forward from ten minutes on, to no sooner than a minute
        // after the read just made (`MIN_READ_GAP_MS`).
        expect(jobs[0].runAt.getTime()).toBeLessThanOrEqual(
            Date.now() + MIN_READ_GAP_MS,
        );
    });

    it("queue nothing for the sync message or a wrong token", async () => {
        const c = await connected();
        await read(c);
        const [channel] = [...google.channels.values()];
        await googleNotified(
            {
                channelId: channel.channelId,
                token: channel.token,
                state: "sync",
            },
            flags,
        );
        await googleNotified(
            {
                channelId: channel.channelId,
                token: "not-the-token",
                state: "exists",
            },
            flags,
        );
        expect(await waiting(c)).toHaveLength(0);
    });
});
