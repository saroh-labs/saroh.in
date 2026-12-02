// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { OrgProvider } from "@/lib/query/org";
import type { PlansScreen } from "@/lib/saroh-billing/queries";

import { ChangePlanView } from "./change-plan-screen";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
    usePathname: () => "/settings/billing/plans",
    useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/saroh-billing/billing-actions", () => ({}));
// A server action file: it reads server env when loaded, which a browser test has none of.
vi.mock("@/lib/saroh-billing/paid-plans-actions", () => ({
    tellMeWhenPaidPlans: vi.fn(),
}));

/**
 * The plan picker starts over per business (security review, 2 Dec 2026):
 * what it holds in memory, the coupon and the details kept after Escape
 * (DEC-285), never follows the person into another business opened in place.
 */
it("a business opened in place gets a fresh picker: nothing typed for the last one is left", () => {
    (
        globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const screen = {
        kind: "ok",
        rows: { month: [], year: [] },
        yearly: { on: false },
        cycle: "month",
        currentPlan: "Plan B",
        offerRefused: null,
        pending: null,
    } as unknown as PlansScreen;
    const draw = (orgId: string) =>
        act(() =>
            root.render(
                <OrgProvider orgId={orgId}>
                    <ChangePlanView screen={screen} canChange />
                </OrgProvider>,
            ),
        );
    const code = () => {
        const el = host.querySelector<HTMLInputElement>(
            'input[aria-label="Coupon code"]',
        );
        if (!el) throw new Error("no coupon field");
        return el;
    };
    draw("org_x");
    act(() => {
        Reflect.set(HTMLInputElement.prototype, "value", "XCODE", code());
        code().dispatchEvent(new Event("input", { bubbles: true }));
    });
    // The same business drawn again keeps it.
    draw("org_x");
    expect(code().value).toBe("XCODE");
    draw("org_y");
    expect(code().value).toBe("");
    act(() => root.unmount());
});
