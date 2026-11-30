/**
 * Showcase businesses (DEC-284) against a real Postgres:
 *
 * - the directory lists real businesses by default, demos (showcase or
 *   public) on `kind=demo`, both on `kind=all`, and says which demo each is;
 * - Home's and the dashboard's counts leave out showcase businesses, public
 *   demos and the people who belong only to them;
 * - the inactivity sweep never flags one, and the product milestones read
 *   one as a demo, so no milestone is sent;
 * - unlike a public demo, a showcase business is open: no public write, no
 *   checkout and no site is refused;
 * - staff mark or clear the mark with a reason, on the admin ledger.
 *
 * Integration project (TEST_DATABASE_URL), plain and `TEST_RLS=on`. The
 * setup empties every table after each file, so the counts here are this
 * file's own.
 */
import { prisma } from "@saroh/database";

import type { PlatformAdminInfo } from "../../common/decorators/platform-admin-context.decorator";
import { ProductMilestones } from "../analytics/product-milestones";
import type { CatalogueAccessService } from "../billing/catalogue-access.service";
import type { EntitlementService } from "../billing/entitlement.service";
import type { ModuleLifecycleService } from "../capabilities/module-lifecycle.service";
import { takingNewActivity } from "../orders/checkout-paused";
import {
    assertNotDemo,
    assertOrganizationOpen,
    publicSiteOnlineFor,
} from "../organizations/organization-lifecycle.gate";
import { AdminAuditService } from "./admin-audit.service";
import { AdminHomeService } from "./admin-home.service";
import { AdminLifecycleService } from "./admin-lifecycle.service";
import { AdminMetricsService } from "./admin-metrics.service";
import { AdminOrganizationsService } from "./admin-organizations.service";
import { AdminRole, permissionsFor } from "./admin-permissions";
import { sweepInactivitySignals } from "./inactivity-signals";

const tag = `${process.pid}-${Date.now()}`;
const DAY = 86_400_000;
const longAgo = new Date(Date.now() - 60 * DAY);

const directory = new AdminOrganizationsService({
    // The effective plan isn't what this file checks: off the catalogue.
    resolve: () =>
        Promise.resolve({
            source: "legacy",
            reason: "no-plan",
            entitlements: {},
            planEntitlements: {},
            planOverride: null,
        }),
} as unknown as CatalogueAccessService);
const lifecycle = new AdminLifecycleService(
    new AdminAuditService(),
    {} as ModuleLifecycleService,
    {} as EntitlementService,
);
const operator: PlatformAdminInfo = {
    userId: `staff-${tag}`,
    platformAdminId: null,
    roles: ["PLATFORM_OWNER"],
    permissions: permissionsFor([AdminRole.PlatformOwner]),
    viaBootstrap: true,
    edition: null,
};

const ids = { real: "", showcase: "", demo: "" };

/** A business made long ago, with its one owner and one module on. */
async function business(
    label: string,
    flags: { isShowcase?: boolean; isDemo?: boolean },
) {
    const org = await prisma.organization.create({
        data: {
            name: `Showcase spec ${label}`,
            slug: `showcase-spec-${label}-${tag}`,
            createdAt: longAgo,
            ...flags,
            organizationModules: {
                create: [{ moduleKey: "APPOINTMENTS", status: "ENABLED" }],
            },
        },
    });
    const owner = await prisma.user.create({
        data: { email: `${label}-${tag}@example.com`, emailVerified: true },
    });
    await prisma.membership.create({
        data: { organizationId: org.id, userId: owner.id, role: "OWNER" },
    });
    return org.id;
}

beforeAll(async () => {
    ids.real = await business("real", {});
    ids.showcase = await business("showcase", { isShowcase: true });
    ids.demo = await business("demo", { isDemo: true });
    const plan = await prisma.plan.create({
        data: {
            key: `catalog.pro-${tag}`,
            name: "Pro",
            entitlements: {},
        },
    });
    // Both "paying": only the real one may count.
    for (const organizationId of [ids.real, ids.showcase]) {
        await prisma.subscription.create({
            data: { organizationId, planId: plan.id, status: "ACTIVE" },
        });
    }
});

const mine = (rows: { id: string }[]) =>
    rows
        .map((r) => r.id)
        .filter((id) => Object.values(ids).includes(id))
        .sort();

describe("showcase businesses (DB, DEC-284)", () => {
    it("the directory lists real businesses unless asked for demos", async () => {
        const caller = { canReadPii: false };
        const real = await directory.directory({ limit: 100 }, caller);
        const demos = await directory.directory(
            { kind: "demo", limit: 100 },
            caller,
        );
        const all = await directory.directory(
            { kind: "all", limit: 100 },
            caller,
        );
        expect(mine(real.items)).toEqual([ids.real]);
        expect(mine(demos.items)).toEqual([ids.showcase, ids.demo].sort());
        expect(mine(all.items)).toEqual(Object.values(ids).sort());
        const kindOf = new Map(all.items.map((r) => [r.id, r.demo]));
        expect(kindOf.get(ids.real)).toBeNull();
        expect(kindOf.get(ids.showcase)).toBe("showcase");
        expect(kindOf.get(ids.demo)).toBe("public");
    });

    it("Home counts real businesses and real paying ones only", async () => {
        const home = await new AdminHomeService().home({
            permissions: permissionsFor([AdminRole.PlatformOwner]),
        });
        expect(home.counts.businesses).toBe(1);
        expect(home.counts.paying).toBe(1);
    });

    it("the dashboard counts real businesses, their people and their modules", async () => {
        const metrics = await new AdminMetricsService().summary();
        expect(metrics.organizations.total).toBe(1);
        // The showcase's and the demo's owners belong only to demos.
        expect(metrics.users.total).toBe(1);
        expect(
            metrics.moduleAdoption.find((m) => m.moduleKey === "APPOINTMENTS")
                ?.organizations,
        ).toBe(1);
    });

    it("the inactivity sweep never flags a showcase business", async () => {
        await sweepInactivitySignals({
            organizationIds: [ids.real, ids.showcase],
        });
        const open = await prisma.inactivitySignal.findMany({
            where: { organizationId: { in: [ids.real, ids.showcase] } },
            select: { organizationId: true },
        });
        expect(open.length).toBeGreaterThan(0);
        expect(open.every((s) => s.organizationId === ids.real)).toBe(true);
    });

    it("a showcase business sends no product milestone", async () => {
        const facts = new ProductMilestones().facts;
        expect((await facts(ids.showcase)).isDemo).toBe(true);
        expect((await facts(ids.real)).isDemo).toBe(false);
    });

    it("unlike a public demo, a showcase business is open to every write", async () => {
        await expect(assertOrganizationOpen(ids.showcase)).resolves.toBe(
            undefined,
        );
        await expect(assertNotDemo(ids.showcase)).resolves.toBe(undefined);
        await expect(takingNewActivity(ids.showcase)).resolves.toBe(true);
        await expect(publicSiteOnlineFor(ids.showcase)).resolves.toBe(true);
        await expect(assertOrganizationOpen(ids.demo)).rejects.toThrow();
    });

    it("staff mark and clear the mark with a reason, on the ledger", async () => {
        const mark = (showcase: boolean) =>
            lifecycle.setShowcase({
                staff: operator,
                organizationId: ids.real,
                reason: "Team test business",
                showcase,
            });
        await expect(mark(true)).resolves.toEqual({ ok: true, changed: true });
        await expect(mark(true)).resolves.toEqual({
            ok: true,
            changed: false,
        });
        expect(
            (
                await prisma.organization.findUniqueOrThrow({
                    where: { id: ids.real },
                })
            ).isShowcase,
        ).toBe(true);
        await expect(mark(false)).resolves.toEqual({ ok: true, changed: true });
        const ledger = await prisma.adminAuditEvent.findMany({
            where: { organizationId: ids.real },
            orderBy: { createdAt: "asc" },
            select: { action: true, reason: true, permission: true },
        });
        expect(ledger).toEqual([
            {
                action: "organization.showcase.marked",
                reason: "Team test business",
                permission: "organization:lifecycle:write",
            },
            {
                action: "organization.showcase.cleared",
                reason: "Team test business",
                permission: "organization:lifecycle:write",
            },
        ]);
    });
});
