import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A plan link for someone who already has a business (owner, 1 Dec 2026):
 * a paid plan goes to Plan and billing with that plan picked, anything else
 * to their workspace. On Global the plan follows `NEXT_PUBLIC_PLANS` alone
 * (DEC-211), not `plansShown`, which is always off there.
 */
interface State {
    orgs: { id: string }[];
    plans: string | undefined;
    edition: "INDIA" | "GLOBAL";
    catalogue: unknown;
}
const state = vi.hoisted((): State => ({
    orgs: [],
    plans: "on",
    edition: "INDIA",
    catalogue: null,
}));

vi.mock("@/env", () => ({
    env: {
        get NEXT_PUBLIC_PLANS() {
            return state.plans;
        },
    },
}));
vi.mock("@/lib/edition", async () => {
    const { editionProfile } = await import("@saroh/edition");
    return {
        get PROFILE() {
            return editionProfile(state.edition);
        },
    };
});
vi.mock("next/navigation", () => ({
    redirect: (to: string) => {
        throw new Error(`REDIRECT ${to}`);
    },
}));
vi.mock("next/headers", () => ({
    headers: () => Promise.resolve(new Headers()),
    cookies: () => Promise.resolve({ get: () => undefined }),
}));
vi.mock("@saroh/auth/next", () => ({
    getServerSession: () =>
        Promise.resolve({ user: { id: "u1", email: "a@example.com" } }),
}));
vi.mock("@/lib/session", () => ({ requireSession: () => Promise.resolve() }));
vi.mock("@/lib/organizations/service", () => ({
    organizationsOnce: () => Promise.resolve(state.orgs),
    getOrganization: () => Promise.resolve(null),
}));
vi.mock("@/lib/billing-profiles/service", () => ({
    listMyBillingProfiles: () => Promise.resolve([]),
    profileOptions: () => [],
}));
vi.mock("@/lib/saroh-billing/service", () => ({
    liveCatalogue: () => Promise.resolve(state.catalogue),
}));
vi.mock("@/lib/api/http", () => ({
    ACTIVE_ORG_COOKIE: "org",
    apiFetch: vi.fn(),
}));
vi.mock("@/lib/sites/templates-switch", () => ({
    templateChoiceOn: () => false,
}));
vi.mock("@/components/organizations/setup/business-setup-form", () => ({
    BusinessSetupForm: () => null,
}));
vi.mock("@/components/organizations/setup/setup-panel", () => ({
    SetupPanel: () => null,
}));
vi.mock("@/components/organizations/setup/setup-step-context", () => ({
    SetupStepProvider: () => null,
}));

import OnboardingPage from "./page";

const open = (query: Record<string, string>) =>
    OnboardingPage({ searchParams: Promise.resolve(query) });

beforeEach(() => {
    state.orgs = [{ id: "org_1" }];
    state.plans = "on";
    state.edition = "INDIA";
    // Unreadable: the plan goes on unchecked, and the change screen decides.
    state.catalogue = null;
});

describe("a plan link for someone with a business", () => {
    it("a paid plan opens Plan and billing on it", async () => {
        await expect(open({ plan: "grow", cycle: "year" })).rejects.toThrow(
            "REDIRECT /settings/billing?plan=grow&cycle=year",
        );
    });

    it("Free, or plans off, goes to the workspace", async () => {
        await expect(open({ plan: "free" })).rejects.toThrow(/^REDIRECT \/$/);
        state.plans = undefined;
        await expect(open({ plan: "grow", cycle: "month" })).rejects.toThrow(
            /^REDIRECT \/$/,
        );
    });

    it("on Global, follows the switch rather than plansShown", async () => {
        state.edition = "GLOBAL";
        await expect(open({ plan: "grow", cycle: "month" })).rejects.toThrow(
            "REDIRECT /settings/billing?plan=grow&cycle=month",
        );
    });
});
