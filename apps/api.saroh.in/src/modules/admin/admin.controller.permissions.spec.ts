jest.mock("../../common/guards/better-auth.guard", () => ({
    BetterAuthGuard: class BetterAuthGuard {},
}));
jest.mock("../../common/guards/platform-admin.guard", () => ({
    PlatformAdminGuard: class PlatformAdminGuard {},
}));
// The module now reaches Ask AI's (U8), and through it MCP's, which loads
// Better Auth (ESM, not loadable here); this reads route metadata only.
jest.mock("../mcp/mcp.module", () => ({ McpModule: class McpModule {} }));

import { PATH_METADATA } from "@nestjs/common/constants";

import { IDENTITY_ONLY } from "../../common/decorators/identity-only.decorator";
import { REQUIRE_ADMIN_PERMISSIONS } from "../../common/decorators/require-admin-permission.decorator";
import {
    AdminPermission,
    AdminRole,
    ALL_ADMIN_PERMISSIONS,
    AWAITING_ENDPOINT,
    permissionsFor,
} from "./admin-permissions";
import { AdminController } from "./admin.controller";
import { AdminModule } from "./admin.module";
import { ORGANIZATION_ACCESS_INTENT } from "./organization-access-session.guard";

/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access */

type Handler = (...args: never[]) => unknown;

/**
 * Every controller the admin module registers, read from Nest's own module
 * metadata — so a controller added to the module is covered the moment it is
 * registered, without anyone remembering to list it here.
 */
function adminControllers(): (new (...args: never[]) => unknown)[] {
    return Reflect.getMetadata("controllers", AdminModule) as (new (
        ...args: never[]
    ) => unknown)[];
}

/**
 * Every route on every admin controller, discovered from Nest's own routing
 * metadata.
 *
 * This used to be a hand-written union of eleven method names, which meant the
 * contract only covered routes somebody remembered to add to it — the twelfth
 * route would have been unprotected AND untested, silently. Reading `PATH_METADATA`
 * (the key `@Get`/`@Post`/... write) means a new route joins this list the moment
 * it is declared, whether or not anyone updates this file.
 */
function routeHandlers(): { name: string; handler: Handler }[] {
    return adminControllers().flatMap((controller) => {
        const proto = controller.prototype as unknown as Record<
            string,
            Handler
        >;
        return Object.getOwnPropertyNames(proto)
            .filter((name) => name !== "constructor")
            .map((name) => ({ name, handler: proto[name] as Handler }))
            .filter(
                ({ handler }) =>
                    Reflect.getMetadata(PATH_METADATA, handler) !== undefined,
            );
    });
}

const permissionsOf = (handler: Handler): AdminPermission[] | undefined =>
    Reflect.getMetadata(REQUIRE_ADMIN_PERMISSIONS, handler) as
        AdminPermission[] | undefined;

const isIdentityOnly = (handler: Handler): boolean =>
    Reflect.getMetadata(IDENTITY_ONLY, handler) === true;

describe("Admin console authorization contract", () => {
    it("discovers every route from the router, not from a list in this file", () => {
        const names = routeHandlers().map((r) => r.name);
        // A floor, not an exact count: this must not need editing when a route
        // is added, or it becomes the hand-maintained list it replaced.
        expect(names.length).toBeGreaterThanOrEqual(11);
        expect(adminControllers().length).toBeGreaterThanOrEqual(2);
        expect(names).toContain("me");
    });

    it.each(routeHandlers().map((r) => [r.name, r.handler] as const))(
        "%s declares its authorization explicitly",
        (name, handler) => {
            const permissions = permissionsOf(handler);
            const declared =
                (permissions !== undefined && permissions.length > 0) ||
                isIdentityOnly(handler);

            // The failure this exists to catch: a route added without either
            // decorator. Before the guard was made fail-closed, that route
            // would have been reachable by any authenticated staff member.
            expect({ route: name, declared }).toEqual({
                route: name,
                declared: true,
            });
        },
    );

    it("keeps identity-only routes deliberate and rare", () => {
        const identityOnly = routeHandlers()
            .filter(({ handler }) => isIdentityOnly(handler))
            .map(({ name }) => name);

        // `/admin/me` returns the caller's own identity and permissions, which
        // the console needs before it can render anything. Any addition here is
        // a decision worth arguing for in review.
        //
        // `/admin/search` (U10): the header search answers each part under
        // that part's own permission inside the service, and an Account
        // manager, who holds no platform-wide read, must still find the
        // businesses they look after. `admin-search.db.spec.ts` pins it.
        expect(identityOnly.sort()).toEqual(["consoleSearch", "me"]);
    });
});

describe("AdminController permission assignments", () => {
    const perms = (name: string) => {
        const route = routeHandlers().find((r) => r.name === name);
        return route ? permissionsOf(route.handler) : undefined;
    };

    it("guards Saroh's own bills on a business (U10): read with saroh-billing:read, each write with saroh-billing:act; never Support", () => {
        expect(perms("tokenBilling")).toEqual([
            AdminPermission.SarohBillingRead,
        ]);
        for (const write of [
            "addAdjustment",
            "cancelAdjustment",
            "sendPayLink",
            "endAutopay",
        ]) {
            expect(perms(write)).toEqual([AdminPermission.SarohBillingAct]);
        }
        const support = permissionsFor([AdminRole.Support]);
        expect(support).not.toContain(AdminPermission.SarohBillingRead);
        expect(support).not.toContain(AdminPermission.SarohBillingAct);
    });

    it("protects aggregate metrics with platform read", () => {
        expect(perms("getMetrics")).toEqual([AdminPermission.PlatformRead]);
    });

    it("protects Home's counts with platform read, like the metrics", () => {
        expect(perms("home")).toEqual([AdminPermission.PlatformRead]);
    });

    it("protects Organization targets with Organization read", () => {
        expect(perms("listOrganizations")).toEqual([
            AdminPermission.OrganizationRead,
        ]);
    });

    it.each(["listFlags", "history", "explain"] as const)(
        "protects %s with flag read",
        (method) => {
            expect(perms(method)).toEqual([AdminPermission.FlagsRead]);
        },
    );

    it("protects the platform audit ledger with audit read", () => {
        expect(perms("listAudit")).toEqual([AdminPermission.AuditRead]);
    });

    it.each(["openOrganizationAccess", "revokeOrganizationAccess"] as const)(
        "protects %s with Organization view-as",
        (method) => {
            expect(perms(method)).toEqual([AdminPermission.OrganizationViewAs]);
        },
    );

    it.each(["setGlobal", "setOverride", "clearOverride"] as const)(
        "protects %s with flag publish",
        (method) => {
            expect(perms(method)).toEqual([AdminPermission.FlagsPublish]);
        },
    );
});

describe("Admin console permission assignments", () => {
    const perms = (name: string) => {
        const route = routeHandlers().find((r) => r.name === name);
        return route ? permissionsOf(route.handler) : undefined;
    };

    it.each([
        "suspend",
        "reinstate",
        "scheduleDeletion",
        "removeUpload",
    ] as const)("protects %s with lifecycle write", (method) => {
        expect(perms(method)).toEqual([
            AdminPermission.OrganizationLifecycleWrite,
        ]);
    });

    it.each(["changePlan", "trial", "raiseLimit", "revokeLimit"] as const)(
        "protects %s with subscription override",
        (method) => {
            expect(perms(method)).toEqual([
                AdminPermission.SubscriptionOverride,
            ]);
        },
    );

    it.each(["setModule", "repairModules"] as const)(
        "protects %s with modules write",
        (method) => {
            expect(perms(method)).toEqual([
                AdminPermission.OrganizationModulesWrite,
            ]);
        },
    );

    it.each(["switchTrackersOff", "switchTrackersOn"] as const)(
        "protects %s with its own trackers permission",
        (method) => {
            expect(perms(method)).toEqual([
                AdminPermission.OrganizationTrackersWrite,
            ]);
        },
    );

    it("reads a business's module state with Organization read, no support session", () => {
        expect(perms("moduleState")).toEqual([
            AdminPermission.OrganizationRead,
        ]);
        const route = routeHandlers().find((r) => r.name === "moduleState");
        expect(
            Reflect.getMetadata(ORGANIZATION_ACCESS_INTENT, route!.handler),
        ).toBeUndefined();
    });

    it("keeps the business page behind view-as", () => {
        expect(perms("viewOrganization")).toEqual([
            AdminPermission.OrganizationViewAs,
        ]);
    });

    it.each([
        "grant",
        "claimPlatformOwner",
        "amend",
        "revoke",
        "inviteTeammate",
        "resendInvite",
        "withdrawInvite",
    ] as const)("lets only a staff granter %s staff", (method) => {
        expect(perms(method)).toEqual([AdminPermission.StaffGrant]);
    });

    it.each([
        "endSessions",
        "changeRole",
        "removeMember",
        "resendInvitation",
        "withdrawInvitation",
    ] as const)("needs personal data and people write for %s", (method) => {
        expect(perms(method)).toEqual([
            AdminPermission.OrganizationPiiRead,
            AdminPermission.OrganizationPeopleWrite,
        ]);
    });

    it.each(["changeRole", "removeMember"] as const)(
        "needs an open support session for %s, not only the screen (A4)",
        (method) => {
            const route = routeHandlers().find((r) => r.name === method);
            expect(
                Reflect.getMetadata(ORGANIZATION_ACCESS_INTENT, route!.handler),
            ).toBe("READ");
        },
    );
});

describe("Job cancel permissions (#907)", () => {
    const perms = (name: string) => {
        const route = routeHandlers().find((r) => r.name === name);
        return route ? permissionsOf(route.handler) : undefined;
    };

    it.each(["planCancel", "cancelJobs", "planRetry", "retry"] as const)(
        "lets the people who retry jobs %s",
        (method) => {
            expect(perms(method)).toEqual([AdminPermission.JobsRetry]);
        },
    );

    // The route reads with platform:read; the service then checks the
    // permission the operation was started under (admin-operation-cancel).
    it("cancels an operation behind platform read plus the start permission", () => {
        expect(perms("cancelOperation")).toEqual([
            AdminPermission.PlatformRead,
        ]);
    });
});

describe("Waitlist permissions", () => {
    const perms = (name: string) => {
        const route = routeHandlers().find((r) => r.name === name);
        return route ? permissionsOf(route.handler) : undefined;
    };

    it.each(["waitlistSummary", "listWaitlist"] as const)(
        "needs waitlist read for %s",
        (method) => {
            expect(perms(method)).toEqual([AdminPermission.WaitlistRead]);
        },
    );

    it.each(["invite", "removeFromWaitlist"] as const)(
        "needs waitlist read and its own permission to %s",
        (method) => {
            expect(perms(method)).toEqual([
                AdminPermission.WaitlistRead,
                AdminPermission.WaitlistInvite,
            ]);
        },
    );
});

describe("Business report permissions", () => {
    const perms = (name: string) => {
        const route = routeHandlers().find((r) => r.name === name);
        return route ? permissionsOf(route.handler) : undefined;
    };

    it("reads customers' reports with Organization read", () => {
        expect(perms("listBusinessReports")).toEqual([
            AdminPermission.OrganizationRead,
        ]);
    });

    it("needs Organization read and reports resolve to mark one done", () => {
        expect(perms("markBusinessReportDone")).toEqual([
            AdminPermission.OrganizationRead,
            AdminPermission.ReportsResolve,
        ]);
    });
});

describe("Contact message permissions", () => {
    it("reads messages from saroh.in/contact with personal data access only", () => {
        const route = routeHandlers().find(
            (r) => r.name === "listContactMessages",
        );
        expect(route ? permissionsOf(route.handler) : undefined).toEqual([
            AdminPermission.OrganizationPiiRead,
        ]);
    });

    it("marks one handled with personal data access and reports resolve", () => {
        const route = routeHandlers().find(
            (r) => r.name === "markContactMessage",
        );
        expect(route ? permissionsOf(route.handler) : undefined).toEqual([
            AdminPermission.OrganizationPiiRead,
            AdminPermission.ReportsResolve,
        ]);
    });
});

describe("Pricing permissions", () => {
    const perms = (name: string) => {
        const route = routeHandlers().find((r) => r.name === name);
        return route ? permissionsOf(route.handler) : undefined;
    };

    it.each([
        "pricingOverview",
        "pricingImpact",
        "pricingPreviewToken",
        "listCoupons",
    ] as const)("protects %s with pricing read", (method) => {
        expect(perms(method)).toEqual([AdminPermission.PricingRead]);
    });

    it.each(["saveDraft", "discardDraft"] as const)(
        "needs pricing read and pricing edit to %s",
        (method) => {
            expect(perms(method)).toEqual([
                AdminPermission.PricingRead,
                AdminPermission.PricingEdit,
            ]);
        },
    );

    // A roll back republishes a snapshot, so it needs publish like publishing
    // does: it never bypasses review.
    it.each(["publish", "cancelVersion", "rollback"] as const)(
        "needs pricing read and pricing publish to %s",
        (method) => {
            expect(perms(method)).toEqual([
                AdminPermission.PricingRead,
                AdminPermission.PricingPublish,
            ]);
        },
    );

    it.each([
        "setModuleOverride",
        "setPlanOverride",
        "removeOverride",
        "moveToLive",
    ] as const)("needs pricing override to %s", (method) => {
        expect(perms(method)).toEqual([AdminPermission.PricingOverride]);
    });

    // A custom price is a price change too: override alone is refused.
    it("needs pricing override and pricing publish to set a custom price", () => {
        expect(perms("setPriceOverride")).toEqual([
            AdminPermission.PricingOverride,
            AdminPermission.PricingPublish,
        ]);
    });

    it.each(["createCoupon", "updateCoupon", "deleteCoupon"] as const)(
        "needs pricing read and coupons manage to %s",
        (method) => {
            expect(perms(method)).toEqual([
                AdminPermission.PricingRead,
                AdminPermission.CouponsManage,
            ]);
        },
    );
});

describe("Team permissions (DEC-169)", () => {
    const perms = (name: string) => {
        const route = routeHandlers().find((r) => r.name === name);
        return route ? permissionsOf(route.handler) : undefined;
    };

    it("reads a teammate's profile with team read", () => {
        expect(perms("profile")).toEqual([AdminPermission.TeamRead]);
    });

    // The tax id inside a save also needs team:pay, which the service checks.
    it("saves a teammate's profile with team write", () => {
        expect(perms("saveProfile")).toEqual([AdminPermission.TeamWrite]);
    });

    // Saroh's own leads (U20): the service scopes each through scopeForStaff.
    it.each([
        ["leadsBoard", AdminPermission.SarohLeadsRead],
        ["leadDetail", AdminPermission.SarohLeadsRead],
        ["leadLog", AdminPermission.SarohLeadsRead],
        ["leadWonCandidates", AdminPermission.SarohLeadsRead],
        ["leadManagers", AdminPermission.SarohLeadsWrite],
        ["addLead", AdminPermission.SarohLeadsWrite],
        ["updateLead", AdminPermission.SarohLeadsWrite],
        ["moveLeadStage", AdminPermission.SarohLeadsWrite],
        ["assignLead", AdminPermission.SarohLeadsWrite],
        ["logLeadContact", AdminPermission.SarohLeadsWrite],
        // A member page's Log a call with a business (U22), scoped the same.
        ["logBusinessContact", AdminPermission.SarohLeadsWrite],
        // A member page (U22): the route admits accounts:read (the Account
        // manager too); the service opens anyone's to team:read, one's own
        // to the rest (admin-team-member.db.spec.ts).
        ["member", AdminPermission.AccountsRead],
        // Account managers (U25): Support and Platform owner only.
        ["managerCandidates", AdminPermission.AccountsAssign],
        ["assignManager", AdminPermission.AccountsAssign],
        ["endManager", AdminPermission.AccountsAssign],
        ["shareOut", AdminPermission.AccountsAssign],
    ])("%s needs %s", (name, permission) => {
        expect(perms(name)).toEqual([permission]);
    });
});

/**
 * Every permission is a promise an endpoint keeps (admin-permissions.ts).
 * The Team permissions were added ahead of their routes in U18, each listed
 * in AWAITING_ENDPOINT with the unit that wires it; nothing else may wait.
 */
describe("Every permission is required by some route", () => {
    const required = new Set(
        routeHandlers().flatMap(({ handler }) => permissionsOf(handler) ?? []),
    );

    it("leaves no permission unused but those awaiting a later unit", () => {
        const unused = ALL_ADMIN_PERMISSIONS.filter(
            (permission) => !required.has(permission),
        ).sort();
        expect(unused).toEqual(Object.keys(AWAITING_ENDPOINT).sort());
    });
});

describe("AdminController staff identity", () => {
    it("returns the server-resolved roles and permissions to the admin shell", () => {
        const controller = new AdminController(
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
        );

        expect(
            controller.me(
                { id: "user_1", email: "staff@example.test" } as never,
                {
                    userId: "user_1",
                    platformAdminId: "platform_admin_1",
                    roles: ["AUDITOR"],
                    permissions: [AdminPermission.AuditRead],
                    viaBootstrap: false,
                },
            ),
        ).toEqual({
            userId: "user_1",
            // Their own team record, for the console's Your page (U22).
            platformAdminId: "platform_admin_1",
            email: "staff@example.test",
            roles: ["AUDITOR"],
            permissions: [AdminPermission.AuditRead],
            viaBootstrap: false,
        });
    });
});
