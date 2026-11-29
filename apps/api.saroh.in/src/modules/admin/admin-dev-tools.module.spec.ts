/**
 * Admin's dev renewal tool (billing map U13) is in `AdminModule` only when
 * `SAROH_BILLING_DEV_TOOLS=on`, decided when the module is defined: unset or
 * `off` (production), the route doesn't exist, so it is a 404.
 */
function controllersWith(devTools: string | undefined): unknown[] {
    let controllers: unknown[] = [];
    jest.isolateModules(() => {
        jest.doMock("../../common/guards/better-auth.guard", () => ({
            BetterAuthGuard: class BetterAuthGuard {},
        }));
        jest.doMock("../../common/guards/platform-admin.guard", () => ({
            PlatformAdminGuard: class PlatformAdminGuard {},
        }));
        // Better Auth (ESM) through MCP; this reads module metadata only.
        jest.doMock("../mcp/mcp.module", () => ({
            McpModule: class McpModule {},
        }));
        jest.doMock("../../env", () => {
            const actual =
                jest.requireActual<typeof import("../../env")>("../../env");
            return {
                ...actual,
                env: { ...actual.env, SAROH_BILLING_DEV_TOOLS: devTools },
            };
        });
        /* eslint-disable @typescript-eslint/no-require-imports */
        const { AdminModule } =
            require("./admin.module") as typeof import("./admin.module");
        const { DevRenewalController } =
            require("./dev-renewal.controller") as typeof import("./dev-renewal.controller");
        /* eslint-enable @typescript-eslint/no-require-imports */
        controllers = (
            Reflect.getMetadata("controllers", AdminModule) as unknown[]
        ).filter((c) => c === DevRenewalController);
    });
    return controllers;
}

describe("AdminModule and the dev tools switch", () => {
    it("has no dev renewal route when the switch is unset", () => {
        expect(controllersWith(undefined)).toHaveLength(0);
    });

    it("has none when it is off", () => {
        expect(controllersWith("off")).toHaveLength(0);
    });

    it("has the route when it is on", () => {
        expect(controllersWith("on")).toHaveLength(1);
    });
});
