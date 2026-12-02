// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fakeCatalog } from "@/lib/pricing.fixture";

/**
 * Launch (plan U27, KTD-16): with `NEXT_PUBLIC_LAUNCH_MODE=open`, every
 * "start" button on Home, Pricing, a feature and a solution page, and in the
 * nav, goes to sign-up on accounts with the plan it names, and none to the
 * waitlist. The waitlist page still renders: launch moves the buttons, it
 * doesn't delete the page.
 */
const ACCOUNTS = "https://accounts.example.test";

vi.mock("@/env", () => ({
    env: {
        NEXT_PUBLIC_LAUNCH_MODE: "open",
        NEXT_PUBLIC_ACCOUNTS_URL: "https://accounts.example.test",
    },
}));
vi.mock("@/lib/browser/env", () => ({
    browserEnv: {
        NEXT_PUBLIC_LAUNCH_MODE: "open",
        NEXT_PUBLIC_ACCOUNTS_URL: "https://accounts.example.test",
    },
}));
vi.mock("@/lib/pricing", () => ({
    readLivePricing: () => Promise.resolve(fakeCatalog()),
    readLivePricingVersion: () =>
        Promise.resolve({ catalog: fakeCatalog(), offers: [] }),
}));
vi.mock("next/navigation", () => ({
    usePathname: () => "/",
    notFound: () => {
        throw new Error("NEXT_NOT_FOUND");
    },
}));
vi.mock("next/link", () => ({
    default: ({
        href,
        children,
        ...props
    }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
        <a href={href} {...props}>
            {children}
        </a>
    ),
}));
vi.mock("next/font/local", () => ({
    default: () => ({ variable: "font-local", className: "font-local" }),
}));

afterEach(cleanup);

const START = /^(Start free|Choose .+|Start \d+-day trial)$/;

/** Every link on the page: its words and where it goes. */
function links(container: HTMLElement) {
    return Array.from(container.querySelectorAll("a")).map((a) => ({
        label: a.textContent.trim(),
        href: a.getAttribute("href") ?? "",
    }));
}

function expectOpen(container: HTMLElement): void {
    const all = links(container);
    expect(all.filter((l) => l.href.includes("/waitlist"))).toEqual([]);
    const starts = all.filter((l) => START.test(l.label));
    expect(starts.length).toBeGreaterThan(0);
    for (const s of starts) {
        expect(s.href.startsWith(`${ACCOUNTS}/signup?`)).toBe(true);
    }
}

const slug = (s: string) => ({ params: Promise.resolve({ slug: s }) });

describe("open mode (U27)", () => {
    it("Home: every start button goes to sign-up", async () => {
        const { default: HomePage } = await import("./page");
        const { container } = render(await HomePage());
        expectOpen(container);
    });

    it("Pricing: each plan to sign-up with its plan, and the cycle shown", async () => {
        const { default: PricingRoute } = await import("./pricing/page");
        const { container } = render(await PricingRoute());
        expectOpen(container);
        const href = (plan: string) =>
            container
                .querySelector(`[data-plan="${plan}"] a`)
                ?.getAttribute("href");
        expect(href("free")).toBe(
            `${ACCOUNTS}/signup?plan=free&src=pricing-plans`,
        );
        expect(href("grow")).toBe(
            `${ACCOUNTS}/signup?plan=grow&cycle=month&src=pricing-plans`,
        );
        fireEvent.click(screen.getByRole("radio", { name: /^Yearly/ }));
        expect(href("pro")).toBe(
            `${ACCOUNTS}/signup?plan=pro&cycle=year&src=pricing-plans`,
        );
    });

    it("a feature and a solution page: to sign-up", async () => {
        const { default: FeaturePage } = await import("./features/[slug]/page");
        expectOpen(render(await FeaturePage(slug("billing"))).container);
        cleanup();
        const { default: SolutionPage } =
            await import("./solutions/[slug]/page");
        expectOpen(render(await SolutionPage(slug("gyms"))).container);
    });

    it("the Website page: to sign-up, with what a plan has to do with a domain, and still no template", async () => {
        const { default: FeaturePage } = await import("./features/[slug]/page");
        const { container } = render(await FeaturePage(slug("website")));
        expectOpen(container);
        // Held back before launch (`Point.openNote`, DEC-136).
        expect(container.textContent).toContain(
            "Your own domain comes with a paid plan.",
        );
        expect(container.textContent).not.toMatch(/template/i);
    });

    it("the Salons page: to sign-up, with its plans, and still no template", async () => {
        const { default: SolutionPage } =
            await import("./solutions/[slug]/page");
        const { container } = render(await SolutionPage(slug("salons")));
        expectOpen(container);
        expect(
            screen.getByRole("heading", { name: "Pricing for salons" }),
        ).toBeTruthy();
        // The plans in a line and Compare plans; the cards are /pricing's.
        expect(container.querySelectorAll("[data-plan]").length).toBe(0);
        expect(
            screen.getByRole("link", { name: /Compare plans/ }),
        ).toBeTruthy();
        expect(container.querySelectorAll("[data-shot]")).toHaveLength(0);
        expect(container.textContent).not.toMatch(/template/i);
    });

    it("the nav: Start free to sign-up", async () => {
        const { SiteNav } = await import("@/components/shared/nav/site-nav");
        const { FEATURE_ITEMS, SOLUTION_ITEMS } =
            await import("@/components/shared/nav/nav-items");
        const { container } = render(
            <SiteNav features={FEATURE_ITEMS} solutions={SOLUTION_ITEMS} />,
        );
        expectOpen(container);
    });

    it("the waitlist page still renders", async () => {
        const { default: WaitlistPage } =
            await import("../(standalone)/waitlist/page");
        const page = await WaitlistPage();
        const { container } = render(page);
        expect(container.querySelector("form")).not.toBeNull();
    });
});
