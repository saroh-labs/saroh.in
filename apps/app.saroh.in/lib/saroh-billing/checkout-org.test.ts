import { beforeEach, describe, expect, it, vi } from "vitest";

import {
    billingProfileViewAction,
    changePlanAction,
    confirmCheckoutAction,
    quoteChangeAction,
} from "./billing-actions";

const apiFetch = vi.fn();
vi.mock("@/lib/api/http", () => ({
    apiFetch: (...args: unknown[]) => apiFetch(...args) as unknown,
    orgBase: () =>
        Promise.resolve("https://api.example.com/organizations/org_open"),
}));
const MOVED = { ok: false, error: "moved" };
// The real check is `assert-active-org.test.ts`'s: here, only org_open is open.
vi.mock("@/lib/api/assert-active-org", () => ({
    writeAsOrg: (org: string, run: () => unknown) =>
        org === "org_open" ? run() : Promise.resolve(MOVED),
}));
vi.mock("@/lib/access/gate-memo", () => ({
    forgetGateAfter: (r: unknown) => r,
}));

/**
 * The checkout's calls carry the business it was opened for (security
 * review, 2 Dec 2026): another business open now, nothing reaches the API.
 */
describe("the checkout's actions, by the business sent", () => {
    beforeEach(() => {
        apiFetch.mockReset();
        apiFetch.mockResolvedValue(
            new Response(JSON.stringify({ state: "waiting" }), { status: 200 }),
        );
    });
    const input = { plan: "c", cycle: "month" };
    const calls: [string, (org: string) => Promise<{ ok: boolean }>][] = [
        ["quote", (org) => quoteChangeAction(input, org)],
        ["change", (org) => changePlanAction(input, org)],
        ["confirm", (org) => confirmCheckoutAction(undefined, org)],
        ["profile read", (org) => billingProfileViewAction(org)],
    ];

    it.each(calls)(
        "%s: refused for a business that isn't the open one",
        async (_n, call) => {
            await expect(call("org_other")).resolves.toEqual(MOVED);
            expect(apiFetch).not.toHaveBeenCalled();
        },
    );

    it.each(calls)("%s: goes to the API for the open one", async (_n, call) => {
        await call("org_open");
        expect(apiFetch).toHaveBeenCalledTimes(1);
    });
});
