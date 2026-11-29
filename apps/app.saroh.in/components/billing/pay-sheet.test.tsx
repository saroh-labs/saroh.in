// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    bill,
    must,
    NOW,
    planLine,
    STEPS,
    tokens,
    toPay,
} from "@/lib/saroh-billing/token-fixtures.test-data";
import { paySheet } from "@/lib/saroh-billing/token-view";

import { CARD_NEEDS_PHONE_HERE, PaySheet } from "./pay-sheet";

vi.mock("@/lib/query/invalidate", () => ({ afterSettingsSave: vi.fn() }));
vi.mock("@/lib/saroh-billing/billing-actions", () => ({
    confirmCheckoutAction: vi.fn(() =>
        Promise.resolve({ ok: true, data: { state: "completed" } }),
    ),
}));
const pay = vi.fn();
vi.mock("@/lib/saroh-billing/token-actions", () => ({
    payBillAction: (...a: unknown[]) => pay(...a) as unknown,
}));
const openWindow = vi.fn();
vi.mock("@/lib/saroh-billing/razorpay-window", () => ({
    openRazorpayWindow: (...a: unknown[]) => openWindow(...a) as unknown,
}));
vi.mock("@saroh/ui/toast", () => ({
    showError: vi.fn(),
    showSuccess: vi.fn(),
    showInfo: vi.fn(),
}));

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    (
        globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal(
        "matchMedia",
        () =>
            ({
                matches: false,
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            }) as unknown as MediaQueryList,
    );
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    vi.clearAllMocks();
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
});

const sheetOf = (next = tokens({ plan: toPay() })) =>
    must(paySheet(next, { steps: STEPS, now: NOW }));

function openSheet(sheet = sheetOf(), hasPhone = true) {
    act(() => root.render(<PaySheet sheet={sheet} hasPhone={hasPhone} />));
    const button = must(
        Array.from(host.querySelectorAll("button")).find(
            (b) => b.textContent === "Pay now",
        ),
    );
    act(() => button.click());
}

const radio = (label: string) =>
    Array.from(document.querySelectorAll("label"))
        .find((l) => l.textContent.includes(label))
        ?.querySelector<HTMLElement>('[role="radio"]');
const submit = () =>
    must(
        document.querySelector<HTMLButtonElement>('form button[type="submit"]'),
    );

describe("PaySheet (U11, board 6 frame 2)", () => {
    it("the bill's lines and Pay ‹total›", () => {
        openSheet();
        const text = String(document.body.textContent);
        expect(text).toContain("Plan B plan, 16 Jul to 15 Aug 2030");
        expect(text).toContain("₹98.24");
        expect(submit().textContent).toContain("Pay ₹98.24");
    });

    it("Pay and set up autopay: UPI first, R27 with the step, one payment", async () => {
        pay.mockResolvedValue({
            ok: true,
            data: {
                provider: "RAZORPAY",
                keyId: "rzp_test_1",
                orderId: "order_1",
            },
        });
        openWindow.mockResolvedValue("paid");
        openSheet();
        act(() => must(radio("Pay and set up autopay")).click());
        expect(must(radio("UPI")).getAttribute("aria-checked")).toBe("true");
        expect(document.body.textContent).toContain(
            "You approve up to ₹200 a month. We only ever charge your bill.",
        );
        expect(submit().textContent).toContain("Pay ₹98.24 and set up autopay");
        await act(async () => {
            submit().click();
            await new Promise((r) => setTimeout(r, 0));
        });
        expect(pay).toHaveBeenCalledWith("cbill000000000000000000001", {
            setUpAutopay: true,
            method: "UPI",
        });
    });

    it("a card with no phone on who Saroh bills asks for it before the button", () => {
        openSheet(sheetOf(), false);
        act(() => must(radio("Pay and set up autopay")).click());
        act(() => must(radio("Card")).click());
        expect(document.body.textContent).toContain(CARD_NEEDS_PHONE_HERE);
        expect(submit().disabled).toBe(true);
    });

    it("a 409 says its reason and leaves plain Pay", async () => {
        pay.mockResolvedValue({
            ok: false,
            error: "Pay this bill now, then set up autopay in Plan and billing.",
            reason: "set-up-autopay-after",
        });
        openSheet();
        act(() => must(radio("Pay and set up autopay")).click());
        await act(async () => {
            submit().click();
            await new Promise((r) => setTimeout(r, 0));
        });
        expect(document.body.textContent).toContain(
            "Pay this bill now, then set up autopay in Plan and billing.",
        );
        expect(radio("Pay and set up autopay")).toBeUndefined();
        expect(submit().textContent).toContain("Pay ₹98.24");
        expect(submit().textContent).not.toContain("set up autopay");
    });

    it("only an India monthly bill under the top step offers autopay", () => {
        const packs = sheetOf(
            tokens({
                plan: bill({ payLinkReason: "YEARLY" }),
                addons: toPay({ lines: [planLine({ ref: "more-things" })] }),
            }),
        );
        openSheet(packs);
        expect(radio("Pay and set up autopay")).toBeUndefined();
    });
});
