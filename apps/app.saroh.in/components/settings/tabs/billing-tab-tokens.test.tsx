import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { BillingScreen } from "@/lib/saroh-billing/queries";
import {
    NOW,
    STEPS,
    toPay,
    tokens,
} from "@/lib/saroh-billing/token-fixtures.test-data";
import {
    autopayRow,
    billBlocks,
    paySheet,
} from "@/lib/saroh-billing/token-view";

vi.mock("server-only", () => ({}));
vi.mock("@/env", () => ({ env: { NEXT_PUBLIC_PLANS: "on" } }));
vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
    usePathname: () => "/settings/billing",
    useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/saroh-billing/billing-actions", () => ({
    billingProfileViewAction: vi.fn(),
    chooseBillingProfileAction: vi.fn(),
    createBillingProfileAction: vi.fn(),
    updateBillingProfileAction: vi.fn(),
    confirmCheckoutAction: vi.fn(),
    changePlanAction: vi.fn(),
    quoteChangeAction: vi.fn(),
    setAddonAction: vi.fn(),
}));
vi.mock("@/lib/saroh-billing/token-actions", () => ({
    payBillAction: vi.fn(),
    turnOffAutopayAction: vi.fn(),
    setUpAutopayAction: vi.fn(),
}));

import { BillingView } from "./billing-tab";

/** Settings › Plan and billing on Saroh's own bills (U11, board 1). Made-up amounts. */
const screen = (
    t: NonNullable<Extract<BillingScreen, { kind: "plan" }>["tokens"]>,
): BillingScreen => ({
    kind: "plan",
    canChange: !t.member,
    canOpenAskAi: false,
    plan: {
        name: "Plan B",
        price: "₹111 a month + GST",
        includes: "For B.",
        next: { kind: "text", text: "" },
        status: [{ lead: "Monthly" }, { lead: "renews 16 Jul" }],
        method: null,
        footnote: "",
        notes: [],
        path: "tokens",
    },
    card: null,
    coming: null,
    askAi: null,
    notes: [],
    yearly: true,
    charges: 12,
    addons: null,
    invoices: [],
    partial: null,
    tokens: t,
});

const owner = (next = tokens()) =>
    screen({
        member: false,
        read: true,
        blocks: billBlocks(next, {
            planName: "Plan B",
            yearly: false,
            now: NOW,
        }),
        autopay: autopayRow(next, {
            planName: "Plan B",
            topStepPaise: 60_000,
            now: NOW,
        }),
        pay: paySheet(next, { steps: STEPS, now: NOW }),
        hasPhone: true,
        phoneProfileId: null,
    });

describe("BillingView on Saroh's own bills", () => {
    it("the owner: next bill, autopay, invoices and the token path's rules", () => {
        const html = renderToStaticMarkup(<BillingView screen={owner()} />);
        expect(html).toContain("Next bill · 16 Jul");
        expect(html).toContain('aria-label="Autopay"');
        expect(html).toContain("Invoices from Saroh");
        expect(html).toContain("you&#x27;re credited for the days");
        expect(html).not.toContain("monthly charges");
    });

    it("a bill to pay: Pay now on its block", () => {
        const html = renderToStaticMarkup(
            <BillingView screen={owner(tokens({ plan: toPay() }))} />,
        );
        expect(html).toContain(">Pay now<");
    });

    it("a Member reads the plan name and limits only", () => {
        const html = renderToStaticMarkup(
            <BillingView screen={screen({ member: true })} />,
        );
        expect(html).toContain("You&#x27;re on Plan B");
        expect(html).toContain(
            "Your role can read the plan but not change it.",
        );
        expect(html).not.toContain("Next bill");
        expect(html).not.toContain('aria-label="Autopay"');
        expect(html).not.toContain("Invoices from Saroh");
    });

    it("a next bill that couldn't be read says so, with Try again", () => {
        const html = renderToStaticMarkup(
            <BillingView
                screen={screen({
                    member: false,
                    read: false,
                    blocks: [],
                    autopay: null,
                    pay: null,
                    hasPhone: true,
                    phoneProfileId: null,
                })}
            />,
        );
        expect(html).toContain("Try again");
        expect(html).toContain('role="alert"');
    });
});
