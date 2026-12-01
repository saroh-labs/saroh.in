import { ForbiddenException, NotFoundException } from "@nestjs/common";

// Mock the database package so the service never touches a real Postgres.
jest.mock("@saroh/database", () => ({
    prisma: {
        // The role's own permissions, read alongside the membership since
        // roles became rows. `null` means the business has invented nothing,
        // so the shipped map decides — which is what these tests assert.
        organizationRole: {
            findUnique: jest.fn().mockResolvedValue(null),
            findMany: jest.fn().mockResolvedValue([]),
        },
        membership: {
            findUnique: jest.fn(),
            findMany: jest.fn(),
        },
        organization: {
            findUnique: jest.fn(),
        },
    },
}));

import { prisma } from "@saroh/database";

import { OrganizationContextService } from "./organization-context.service";

const membershipFindUnique = prisma.membership.findUnique as jest.Mock;
const membershipFindMany = prisma.membership.findMany as jest.Mock;
const organizationFindUnique = prisma.organization.findUnique as jest.Mock;

describe("OrganizationContextService.resolve", () => {
    const service = new OrganizationContextService();

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it("resolves an invented role from what the business stored", async () => {
        membershipFindUnique.mockResolvedValue({
            organization: { lifecycleStatus: "ACTIVE" },
            role: "stock-clerk",
        });
        (prisma.organizationRole.findUnique as jest.Mock).mockResolvedValueOnce(
            { actions: ["order:read", "order:write"] },
        );

        const ctx = await service.resolve("user_1", "org_1");

        // `role` is the floor, which is fail-safe for anything still reading a
        // role name; `actions` is what actually decides.
        expect(ctx.role).toBe("MEMBER");
        expect(ctx.roleKey).toBe("stock-clerk");
        expect(ctx.actions?.has("order:write")).toBe(true);
        expect(ctx.actions?.has("member:read")).toBe(false);
    });

    it("adds a person's extra permissions to their role, with implied holds (F17)", async () => {
        membershipFindUnique.mockResolvedValue({
            organization: { lifecycleStatus: "ACTIVE" },
            role: "MEMBER",
            extraActions: ["order:refund", "not:real", "org:delete"],
        });

        const ctx = await service.resolve("user_1", "org_1");

        expect(ctx.actions?.has("order:refund")).toBe(true);
        // A refund shows the order it refunds.
        expect(ctx.actions?.has("order:read")).toBe(true);
        expect(ctx.actions?.has("order:edit")).toBe(false);
        // Unknown and owner-only strings never resolve.
        expect(ctx.actions?.has("org:delete")).toBe(false);
        // The role is still whole.
        expect(ctx.actions?.has("order:stage")).toBe(true);
    });

    it("lists a person's businesses with their extras counted (F17)", async () => {
        membershipFindMany.mockResolvedValue([
            {
                role: "MEMBER",
                extraActions: ["payment:read"],
                organization: {
                    lifecycleStatus: "ACTIVE",
                    id: "org_1",
                    name: "Rye",
                    slug: "rye",
                    createdAt: new Date("2026-11-01T00:00:00Z"),
                    lifecycleStatus: "ACTIVE",
                },
            },
        ]);

        const [org] = await service.listForUser("user_1");

        expect(org?.createdAt).toBe("2026-11-01T00:00:00.000Z");
        expect(org?.actions).toContain("payment:read");
        expect(org?.actions).not.toContain("payment:manage");
    });

    it("returns a context when the user is a member", async () => {
        membershipFindUnique.mockResolvedValue({
            organization: { lifecycleStatus: "ACTIVE" },
            role: "ADMIN",
        });

        const ctx = await service.resolve("user_1", "org_1");

        expect(ctx).toMatchObject({
            organizationId: "org_1",
            userId: "user_1",
            role: "ADMIN",
            roleKey: "ADMIN",
        });
        // Resolved from the shipped map, because this business has stored no
        // role of its own — ADMIN is everything except closing the business.
        expect(ctx.actions?.has("org:update")).toBe(true);
        expect(ctx.actions?.has("org:delete")).toBe(false);
        expect(membershipFindUnique).toHaveBeenCalledWith({
            where: {
                organizationId_userId: {
                    organizationId: "org_1",
                    userId: "user_1",
                },
            },
            // The id: a paused team member is refused by it (#800). The
            // business's state: a deleted one is closed to them (#921).
            select: {
                id: true,
                role: true,
                extraActions: true,
                organization: {
                    select: { lifecycleStatus: true, edition: true },
                },
            },
        });
        // Success path is a single query — no org existence lookup.
        expect(organizationFindUnique).not.toHaveBeenCalled();
    });

    it.each(["OWNER", "ADMIN", "MEMBER"])(
        "refuses a %s of a deleted business (#921)",
        async (role) => {
            membershipFindUnique.mockResolvedValue({
                id: "m_1",
                role,
                organization: { lifecycleStatus: "DELETED_RETAINED" },
            });
            await expect(
                service.resolve("user_1", "org_1"),
            ).rejects.toMatchObject({
                response: { error: "ORGANIZATION_DELETED" },
            });
        },
    );

    it("lets a member into a business inside its deletion window (#921)", async () => {
        membershipFindUnique.mockResolvedValue({
            id: "m_1",
            role: "OWNER",
            organization: { lifecycleStatus: "PENDING_DELETION" },
        });
        await expect(service.resolve("user_1", "org_1")).resolves.toMatchObject(
            { organizationId: "org_1" },
        );
    });

    it("leaves a deleted business out of the person's list (#921)", async () => {
        membershipFindMany.mockResolvedValue([
            {
                id: "m_1",
                role: "OWNER",
                extraActions: [],
                organization: {
                    id: "org_live",
                    name: "Live",
                    slug: "live",
                    createdAt: new Date("2026-11-01T00:00:00Z"),
                    lifecycleStatus: "ACTIVE",
                },
            },
            {
                id: "m_2",
                role: "OWNER",
                extraActions: [],
                organization: {
                    id: "org_gone",
                    name: "Gone",
                    slug: "gone",
                    createdAt: new Date("2026-11-01T00:00:00Z"),
                    lifecycleStatus: "DELETED_RETAINED",
                },
            },
        ]);
        const listed = await service.listForUser("user_1");
        expect(listed.map((o) => o.id)).toEqual(["org_live"]);
    });

    it("throws NotFound when the organization does not exist", async () => {
        membershipFindUnique.mockResolvedValue(null);
        organizationFindUnique.mockResolvedValue(null);

        await expect(
            service.resolve("user_1", "missing"),
        ).rejects.toBeInstanceOf(NotFoundException);
    });

    it("throws Forbidden when the org exists but the user is not a member", async () => {
        membershipFindUnique.mockResolvedValue(null);
        organizationFindUnique.mockResolvedValue({ id: "org_1" });

        await expect(service.resolve("user_1", "org_1")).rejects.toBeInstanceOf(
            ForbiddenException,
        );
    });

    it("narrows a valid role string to OrgRole", async () => {
        membershipFindUnique.mockResolvedValue({
            organization: { lifecycleStatus: "ACTIVE" },
            role: "OWNER",
        });
        const ctx = await service.resolve("user_1", "org_1");
        expect(ctx.role).toBe("OWNER");
    });

    it("fails closed to MEMBER for an unknown role value", async () => {
        membershipFindUnique.mockResolvedValue({
            organization: { lifecycleStatus: "ACTIVE" },
            role: "SUPERUSER",
        });
        const ctx = await service.resolve("user_1", "org_1");
        expect(ctx.role).toBe("MEMBER");
    });
});

describe("OrganizationContextService.listForUser", () => {
    const service = new OrganizationContextService();

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it("reads only one business's row when asked for it (GET /organizations/:id/me)", async () => {
        membershipFindMany.mockResolvedValue([
            {
                role: "ADMIN",
                organization: {
                    lifecycleStatus: "ACTIVE",
                    id: "org_1",
                    name: "Acme",
                    slug: "acme",
                    createdAt: new Date("2026-11-01T00:00:00Z"),
                },
            },
        ]);

        const [row] = await service.listForUser("user_1", "org_1");

        expect(membershipFindMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { userId: "user_1", organizationId: "org_1" },
            }),
        );
        expect(row).toMatchObject({ id: "org_1", role: "ADMIN" });
        expect(row?.actions).toContain("org:update");
    });

    it("maps memberships to org summaries with the caller's role", async () => {
        membershipFindMany.mockResolvedValue([
            {
                role: "OWNER",
                organization: {
                    lifecycleStatus: "ACTIVE",
                    id: "org_1",
                    name: "Acme",
                    slug: "acme",
                    createdAt: new Date("2026-11-01T00:00:00Z"),
                },
            },
            {
                role: "MEMBER",
                organization: {
                    lifecycleStatus: "ACTIVE",
                    id: "org_2",
                    name: "Beta",
                    slug: "beta",
                    createdAt: new Date("2026-11-01T00:00:00Z"),
                    lifecycleStatus: "SUSPENDED",
                    kind: "WORK",
                    businessProfile: {
                        timezone: "Europe/London",
                        country: "GB",
                    },
                },
            },
        ]);

        const result = await service.listForUser("user_1");

        expect(result).toMatchObject([
            {
                id: "org_1",
                name: "Acme",
                slug: "acme",
                createdAt: "2026-11-01T00:00:00.000Z",
                role: "OWNER",
                // No kind on the row reads as a business (DEC-070).
                kind: "BUSINESS",
                // No profile: no zone, and the app reads India's (UX-008).
                timeZone: null,
                country: null,
            },
            {
                id: "org_2",
                name: "Beta",
                slug: "beta",
                createdAt: "2026-11-01T00:00:00.000Z",
                role: "MEMBER",
                // So the person's list can say why it is not taking changes.
                lifecycleStatus: "SUSPENDED",
                // So the switcher's words fit before it is opened.
                kind: "WORK",
                // So server-rendered times are the business's (UX-008).
                timeZone: "Europe/London",
                // So a phone field starts on +44 (#1036).
                country: "GB",
            },
        ]);
        // Each membership carries what the actor may do there, so the rail
        // renders what the API allows instead of a map compiled into it.
        expect(result[0]!.actions).toContain("org:delete");
        expect(result[1]!.actions).not.toContain("org:delete");
        expect(result[1]!.actions).toContain("member:read");
    });

    it("asks for the stored roles of every membership in one query", async () => {
        membershipFindMany.mockResolvedValue([
            {
                role: "stock-clerk",
                organization: {
                    lifecycleStatus: "ACTIVE",
                    id: "org_1",
                    name: "Acme",
                    slug: "acme",
                    createdAt: new Date("2026-11-01T00:00:00Z"),
                },
            },
        ]);
        (prisma.organizationRole.findMany as jest.Mock).mockResolvedValueOnce([
            {
                organizationId: "org_1",
                key: "stock-clerk",
                actions: ["order:read"],
            },
        ]);

        const result = await service.listForUser("user_1");

        // One round trip for the whole list, not one per organization.
        expect(prisma.organizationRole.findMany).toHaveBeenCalledTimes(1);
        expect(result[0]).toMatchObject({
            role: "MEMBER",
            roleKey: "stock-clerk",
            actions: ["order:read"],
        });
    });

    it("returns an empty list when the user has no memberships", async () => {
        membershipFindMany.mockResolvedValue([]);
        expect(await service.listForUser("user_1")).toEqual([]);
    });
});

describe("OrganizationContextService.getSummary", () => {
    const service = new OrganizationContextService();

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it("returns the org identity, with what is being set up", async () => {
        organizationFindUnique.mockResolvedValue({
            id: "org_1",
            name: "Acme",
            slug: "acme",
            kind: "SOLO",
            trade: "coach",
        });
        expect(await service.getSummary("org_1")).toEqual({
            id: "org_1",
            name: "Acme",
            slug: "acme",
            kind: "SOLO",
            trade: "coach",
            tradeOther: null,
        });
        expect(organizationFindUnique).toHaveBeenCalledWith({
            where: { id: "org_1" },
            select: {
                id: true,
                name: true,
                slug: true,
                kind: true,
                trade: true,
                tradeOther: true,
            },
        });
    });

    it("reads a row with no kind, or an unknown one, as a business", async () => {
        organizationFindUnique.mockResolvedValue({
            id: "org_1",
            name: "Acme",
            slug: "acme",
        });
        expect((await service.getSummary("org_1")).kind).toBe("BUSINESS");
        organizationFindUnique.mockResolvedValue({
            id: "org_1",
            name: "Acme",
            slug: "acme",
            kind: "SHOP",
        });
        expect((await service.getSummary("org_1")).kind).toBe("BUSINESS");
    });

    it("throws NotFound when the org is gone", async () => {
        organizationFindUnique.mockResolvedValue(null);
        await expect(service.getSummary("missing")).rejects.toBeInstanceOf(
            NotFoundException,
        );
    });
});
