// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { plansLine } from "@/lib/plan-teasers";
import { fakeCatalog } from "@/lib/pricing.fixture";

import { PricingSection } from "./pricing-section";

afterEach(cleanup);

/** A solution page's Pricing: the plans in a line, never a grid (owner, 1 Dec 2026). */
describe("PricingSection", () => {
    it("draws the plans in one line and Compare plans, no plan cards", () => {
        const { container } = render(
            <PricingSection
                title="Pricing for gyms and studios"
                line={plansLine(fakeCatalog())}
            />,
        );
        expect(container.querySelectorAll("[data-plan]").length).toBe(0);
        expect(
            screen.getByRole("heading", {
                name: "Pricing for gyms and studios",
            }),
        ).toBeTruthy();
        expect(
            screen
                .getByRole("link", { name: /Compare plans/ })
                .getAttribute("href"),
        ).toBe("/pricing");
    });
});
