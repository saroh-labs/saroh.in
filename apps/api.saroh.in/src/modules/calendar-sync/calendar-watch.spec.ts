import { createHash } from "node:crypto";

import { CalendarNotifyController } from "./calendar-notify.controller";
import { googleNotified, tokenMatches } from "./calendar-watch";

const findUnique = jest.fn();
const scheduleBusy = jest.fn().mockResolvedValue(true);

jest.mock("@saroh/database", () => ({
    prisma: {
        googleCalendarChannel: {
            findUnique: (...args: unknown[]) => findUnique(...args),
        },
    },
}));
jest.mock("./calendar-jobs", () => ({
    scheduleBusy: (...args: unknown[]) => scheduleBusy(...args),
}));

const hash = (token: string) =>
    createHash("sha256").update(token).digest("hex");

const row = {
    organizationId: "org_1",
    connectionId: "conn_1",
    tokenHash: hash("right-token"),
    connection: { busyRefreshedAt: null as Date | null },
};
const on = { isEnabled: jest.fn().mockResolvedValue(true) };
const off = { isEnabled: jest.fn().mockResolvedValue(false) };

beforeEach(() => {
    jest.clearAllMocks();
    findUnique.mockResolvedValue(row);
});

describe("a channel's token", () => {
    it("matches only the token whose hash is kept", () => {
        expect(tokenMatches("right-token", row.tokenHash)).toBe(true);
        expect(tokenMatches("wrong-token", row.tokenHash)).toBe(false);
        expect(tokenMatches("", row.tokenHash)).toBe(false);
        expect(tokenMatches(undefined, row.tokenHash)).toBe(false);
        // A kept value that isn't a hash never matches, and never throws.
        expect(tokenMatches("right-token", "not-a-hash")).toBe(false);
    });
});

describe("a notification from Google", () => {
    const from = (state: string | undefined, token = "right-token") => ({
        channelId: "chan-1",
        token,
        state,
    });

    it("queues the connection's busy read now for a change", async () => {
        const before = Date.now();
        await expect(googleNotified(from("exists"), on)).resolves.toBe(
            "queued",
        );
        expect(findUnique).toHaveBeenCalledWith(
            expect.objectContaining({ where: { channelId: "chan-1" } }),
        );
        expect(scheduleBusy).toHaveBeenCalledTimes(1);
        const [organizationId, connectionId, runAt] = scheduleBusy.mock
            .calls[0] as [string, string, Date];
        expect([organizationId, connectionId]).toEqual(["org_1", "conn_1"]);
        expect(runAt.getTime()).toBeGreaterThanOrEqual(before);
        expect(on.isEnabled).toHaveBeenCalledWith(
            "GOOGLE_CALENDAR_PUSH",
            "org_1",
        );
    });

    it("waits a minute after the last read, so a change a second is one read a minute", async () => {
        const lastRead = new Date(Date.now() - 5_000);
        findUnique.mockResolvedValueOnce({
            ...row,
            connection: { busyRefreshedAt: lastRead },
        });
        await googleNotified(from("exists"), on);
        const runAt = (
            scheduleBusy.mock.calls.at(-1) as [string, string, Date]
        )[2];
        expect(runAt.getTime()).toBe(lastRead.getTime() + 60_000);
    });

    it("reads now for not_exists too", async () => {
        await expect(googleNotified(from("not_exists"), on)).resolves.toBe(
            "queued",
        );
    });

    it("ignores Google's sync message", async () => {
        await expect(googleNotified(from("sync"), on)).resolves.toBe("ignored");
        expect(scheduleBusy).not.toHaveBeenCalled();
    });

    it("ignores a wrong token and an unknown channel", async () => {
        await expect(
            googleNotified(from("exists", "wrong-token"), on),
        ).resolves.toBe("ignored");
        findUnique.mockResolvedValue(null);
        await expect(googleNotified(from("exists"), on)).resolves.toBe(
            "ignored",
        );
        expect(scheduleBusy).not.toHaveBeenCalled();
        expect(on.isEnabled).not.toHaveBeenCalled();
    });

    it("looks nothing up without a channel id and a token of Google's size", async () => {
        for (const n of [
            { token: "right-token", state: "exists" },
            { channelId: "chan-1", state: "exists" },
            { channelId: "c".repeat(65), token: "right-token" },
            { channelId: "chan-1", token: "t".repeat(257) },
        ]) {
            await expect(googleNotified(n, on)).resolves.toBe("ignored");
        }
        expect(findUnique).not.toHaveBeenCalled();
    });

    it("does nothing while the flag is off", async () => {
        await expect(googleNotified(from("exists"), off)).resolves.toBe(
            "ignored",
        );
        expect(scheduleBusy).not.toHaveBeenCalled();
    });
});

describe("the notification address", () => {
    const limiter = (ok: boolean) => ({
        take: jest.fn().mockResolvedValue(ok),
    });
    const controller = (flags: typeof on, ok = true) => {
        const c = new CalendarNotifyController(flags as never);
        Object.assign(c, { perCaller: limiter(ok) });
        return c;
    };

    it("answers with nothing, whatever it was sent", async () => {
        await expect(
            controller(on).notified("chan-1", "right-token", "exists"),
        ).resolves.toBeUndefined();
        expect(scheduleBusy).toHaveBeenCalledTimes(1);
        await expect(
            controller(on).notified(undefined, undefined, undefined),
        ).resolves.toBeUndefined();
        await expect(
            controller(off).notified("chan-1", "right-token", "exists"),
        ).resolves.toBeUndefined();
        expect(scheduleBusy).toHaveBeenCalledTimes(1);
    });

    it("never answers with a server error", async () => {
        findUnique.mockRejectedValue(new Error("database is away"));
        await expect(
            controller(on).notified("chan-1", "right-token", "exists"),
        ).resolves.toBeUndefined();
    });

    it("refuses a caller past the limit with 429", async () => {
        await expect(
            controller(on, false).notified("chan-1", "right-token", "exists"),
        ).rejects.toMatchObject({ status: 429 });
        expect(findUnique).not.toHaveBeenCalled();
    });
});
