jest.mock("@saroh/database", () => ({
    prisma: {
        organization: { findMany: jest.fn(), findUnique: jest.fn() },
        auditEvent: { groupBy: jest.fn(async () => []) },
        job: {
            groupBy: jest.fn(async () => []),
            // Deleted businesses whose clean-up failed (#921).
            findMany: jest.fn(async () => []),
        },
        webhookEvent: { groupBy: jest.fn(async () => []) },
        // Open billing actions (DEC-166): none unless a test says so.
        billingAction: { findMany: jest.fn(async () => []) },
        // Open inactivity signals (#1199): none unless a test says so.
        inactivitySignal: { findMany: jest.fn(async () => []) },
    },
}));
// Deletions waiting on refunds (#921): none unless a test says so.
jest.mock("./deletion-trail", () => ({
    businessesWaitingOnRefunds: jest.fn(async () => new Set()),
}));

import { ForbiddenException } from "@nestjs/common";
import { prisma } from "@saroh/database";

import type { CatalogueAccessService } from "../billing/catalogue-access.service";
import { AdminOrganizationsService } from "./admin-organizations.service";
import { businessesWaitingOnRefunds } from "./deletion-trail";

const findMany = prisma.organization.findMany as jest.Mock;
/** Real businesses: the directory's default (DEC-284). */
const REAL = { isDemo: false, isShowcase: false };
const jobGroupBy = prisma.job.groupBy as jest.Mock;

function record(id: string, overrides: Record<string, unknown> = {}) {
    return {
        id,
        name: `Business ${id}`,
        slug: id,
        lifecycleStatus: "ACTIVE",
        createdAt: new Date("2026-09-01T00:00:00.000Z"),
        _count: { memberships: 2 },
        organizationModules: [{ moduleKey: "CRM" }],
        subscription: null,
        ...overrides,
    };
}

beforeEach(() => jest.clearAllMocks());

/** The resolver: off the catalogue unless a test says otherwise. */
const resolve = jest.fn(async (): Promise<unknown> => ({
    source: "legacy",
    reason: "no-plan",
    entitlements: {},
    planEntitlements: {},
    planOverride: null,
}));
const access = { resolve } as unknown as CatalogueAccessService;

describe("AdminOrganizationsService.directory", () => {
    const service = new AdminOrganizationsService(access);

    it("refuses an email search without the PII permission", async () => {
        await expect(
            service.directory(
                { q: "owner@northwind.test" },
                { canReadPii: false },
            ),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(findMany).not.toHaveBeenCalled();
    });

    it("searches members' emails with the PII permission", async () => {
        findMany.mockResolvedValue([]);
        await service.directory(
            { q: "owner@northwind.test" },
            { canReadPii: true },
        );
        expect(findMany.mock.calls[0][0].where).toEqual({
            AND: [
                {
                    memberships: {
                        some: {
                            user: {
                                email: {
                                    contains: "owner@northwind.test",
                                    mode: "insensitive",
                                },
                            },
                        },
                    },
                },
                REAL,
            ],
        });
    });

    it("searches by id, name, slug or web address otherwise", async () => {
        findMany.mockResolvedValue([]);
        await service.directory({ q: "north" }, { canReadPii: false });
        const or = findMany.mock.calls[0][0].where.AND[0].OR;
        expect(or.slice(0, 3)).toEqual([
            { id: "north" },
            { name: { contains: "north", mode: "insensitive" } },
            { slug: { contains: "north", mode: "insensitive" } },
        ]);
        // The bare address: a site's Saroh address or a claimed host.
        expect(or).toContainEqual({
            sites: {
                some: {
                    subdomain: { contains: "north", mode: "insensitive" },
                },
            },
        });
        expect(or).toContainEqual({
            domains: {
                some: {
                    hostname: { contains: "north", mode: "insensitive" },
                },
            },
        });
    });

    it("finds a business by its custom domain, pasted as a link (#907)", async () => {
        findMany.mockResolvedValue([]);
        await service.directory(
            { q: "https://Shop.Northwind.com/products?x=1" },
            { canReadPii: false },
        );
        const or = findMany.mock.calls[0][0].where.AND[0].OR;
        expect(or).toContainEqual({
            domains: {
                some: {
                    hostname: {
                        contains: "shop.northwind.com",
                        mode: "insensitive",
                    },
                },
            },
        });
        // A custom domain names no Saroh address.
        expect(JSON.stringify(or)).not.toContain("subdomain");
    });

    it("finds a business by its Saroh address (#907)", async () => {
        findMany.mockResolvedValue([]);
        await service.directory(
            { q: "northwind.saroh.app" },
            { canReadPii: false },
        );
        const or = findMany.mock.calls[0][0].where.AND[0].OR;
        expect(or).toContainEqual({
            sites: {
                some: {
                    subdomain: { contains: "northwind", mode: "insensitive" },
                },
            },
        });
        expect(or).toContainEqual({
            slug: { equals: "northwind", mode: "insensitive" },
        });
    });

    it("pages on a cursor with a tie-breaking order, reading one extra row", async () => {
        findMany.mockResolvedValue([record("c"), record("b"), record("a")]);
        const page = await service.directory(
            { limit: 2, cursor: "d" },
            { canReadPii: false },
        );

        const args = findMany.mock.calls[0][0];
        expect(args.take).toBe(3);
        expect(args.cursor).toEqual({ id: "d" });
        expect(args.skip).toBe(1);
        expect(args.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
        expect(page.items.map((row) => row.id)).toEqual(["c", "b"]);
        expect(page.nextCursor).toBe("b");
    });

    it("says why a business needs attention", async () => {
        findMany.mockResolvedValue([
            record("a", {
                subscription: {
                    status: "PAST_DUE",
                    plan: { key: "pro", name: "Pro" },
                },
            }),
        ]);
        jobGroupBy.mockResolvedValue([
            { organizationId: "a", _count: { _all: 2 } },
        ]);

        const page = await service.directory({}, { canReadPii: false });
        expect(page.items[0]?.attention).toEqual(["PAST_DUE", "FAILED_JOBS"]);
        expect(page.items[0]?.plan).toEqual({ key: "pro", name: "Pro" });
    });

    it("flags a deleted business whose clean-up has failed (#921)", async () => {
        findMany.mockResolvedValue([
            record("gone", { lifecycleStatus: "DELETED_RETAINED" }),
        ]);
        (prisma.job.findMany as jest.Mock).mockResolvedValueOnce([
            { organizationId: "gone" },
        ]);
        const page = await service.directory({}, { canReadPii: false });
        expect(page.items[0]?.attention).toEqual(["DELETION_CLEANUP"]);
    });

    it("flags a deletion waiting on refunds, and finds it under Needs attention (#921)", async () => {
        findMany.mockResolvedValue([
            record("closing", { lifecycleStatus: "PENDING_DELETION" }),
        ]);
        (businessesWaitingOnRefunds as jest.Mock).mockResolvedValue(
            new Set(["closing"]),
        );
        const page = await service.directory(
            { health: "attention" },
            { canReadPii: false },
        );
        expect(page.items[0]?.attention).toEqual(["DELETION_WAITING_REFUNDS"]);
        const where = JSON.stringify(findMany.mock.calls[0][0].where);
        expect(where).toContain('{"id":{"in":["closing"]}}');
        (businessesWaitingOnRefunds as jest.Mock).mockResolvedValue(new Set());
    });

    it("flags a business with an open billing action, and finds it under Needs attention (DEC-166)", async () => {
        findMany.mockResolvedValue([record("owed")]);
        const actions = prisma.billingAction.findMany as jest.Mock;
        actions.mockResolvedValue([{ organizationId: "owed" }]);
        const page = await service.directory(
            { health: "attention" },
            { canReadPii: false },
        );
        expect(page.items[0]?.attention).toEqual(["BILLING_ACTION"]);
        const where = JSON.stringify(findMany.mock.calls[0][0].where);
        expect(where).toContain('{"id":{"in":["owed"]}}');
        expect(actions).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ resolvedAt: null }),
            }),
        );
        actions.mockResolvedValue([]);
    });

    it("says which inactivity signals are open, and finds them under Needs attention (#1199)", async () => {
        findMany.mockResolvedValue([record("quiet"), record("busy")]);
        const signals = prisma.inactivitySignal.findMany as jest.Mock;
        const since = new Date("2026-10-01T00:00:00.000Z");
        signals.mockResolvedValueOnce([
            { organizationId: "quiet", kind: "NO_ACTIVITY", since },
            { organizationId: "quiet", kind: "NO_TRADING", since },
            { organizationId: "quiet", kind: "PAYMENT_DISCONNECTED", since },
        ]);
        const page = await service.directory(
            { health: "attention" },
            { canReadPii: false },
        );
        expect(page.items.map((row) => row.attention)).toEqual([
            ["NO_ACTIVITY", "NO_TRADING", "PAYMENT_DISCONNECTED"],
            [],
        ]);
        // Only open ones, for this page's businesses.
        expect(signals).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    organizationId: { in: ["quiet", "busy"] },
                    clearedAt: null,
                },
            }),
        );
        expect(JSON.stringify(findMany.mock.calls[0][0].where)).toContain(
            '{"inactivitySignals":{"some":{"clearedAt":null}}}',
        );
    });

    it("lists real businesses, demos or both (DEC-284)", async () => {
        findMany.mockResolvedValue([]);
        await service.directory({ kind: "demo" }, { canReadPii: false });
        await service.directory({ kind: "all" }, { canReadPii: false });
        await service.directory({}, { canReadPii: false });
        expect(findMany.mock.calls.map((c) => c[0].where)).toEqual([
            { AND: [{ OR: [{ isDemo: true }, { isShowcase: true }] }] },
            {},
            { AND: [REAL] },
        ]);
    });

    it("says which demo a business is: showcase or public (DEC-284)", async () => {
        findMany.mockResolvedValue([
            record("a", { isShowcase: true, isDemo: false }),
            record("b", { isShowcase: false, isDemo: true }),
            record("c", { isShowcase: false, isDemo: false }),
        ]);
        const page = await service.directory(
            { kind: "all" },
            { canReadPii: false },
        );
        expect(page.items.map((row) => row.demo)).toEqual([
            "showcase",
            "public",
            null,
        ]);
    });

    it("filters to businesses without a plan", async () => {
        findMany.mockResolvedValue([]);
        await service.directory({ planKey: "none" }, { canReadPii: false });
        expect(findMany.mock.calls[0][0].where).toEqual({
            AND: [{ subscription: { is: null } }, REAL],
        });
    });

    it("shows the plan an override puts it on, with its subscription's beside it (UX-087)", async () => {
        const until = new Date("2026-12-31T18:29:59.999Z");
        findMany.mockResolvedValue([
            record("a", {
                subscription: {
                    status: "ACTIVE",
                    plan: { key: "catalog.free", name: "Free" },
                },
            }),
        ]);
        resolve.mockResolvedValueOnce({
            source: "catalogue",
            catalog: {
                plans: [
                    { id: "free", name: "Free" },
                    { id: "pro", name: "Pro" },
                ],
            },
            basePlanId: "free",
            planId: "pro",
            planName: "Pro",
            planOverride: { id: "o1", planKey: "pro", expiresAt: until },
        });

        const page = await service.directory({}, { canReadPii: false });
        expect(resolve).toHaveBeenCalledWith("a", expect.any(Date));
        expect(page.items[0]?.plan).toEqual({
            key: "catalog.free",
            name: "Free",
        });
        expect(page.items[0]?.effectivePlan).toEqual({
            id: "pro",
            name: "Pro",
            basePlanId: "free",
            basePlanName: "Free",
            override: { expiresAt: until },
        });
    });

    it("keeps the row when its plan can't be read, falling back to the subscription's", async () => {
        findMany.mockResolvedValue([record("a")]);
        resolve.mockRejectedValueOnce(new Error("db down"));

        const page = await service.directory({}, { canReadPii: false });
        expect(page.items).toHaveLength(1);
        expect(page.items[0]?.effectivePlan).toBeNull();
    });
});
