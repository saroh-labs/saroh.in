// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    bill,
    must,
    NOW,
    tokens,
} from "@/lib/saroh-billing/token-fixtures.test-data";
import { autopayRow } from "@/lib/saroh-billing/token-view";

import { AutopayRow } from "./autopay-row";

vi.mock("@/lib/query/invalidate", () => ({ afterSettingsSave: vi.fn() }));
vi.mock("@/lib/saroh-billing/billing-actions", () => ({
    confirmCheckoutAction: vi.fn(),
}));
const turnOff = vi.fn();
const setUp = vi.fn();
vi.mock("@/lib/saroh-billing/token-actions", () => ({
    turnOffAutopayAction: () => turnOff() as unknown,
    setUpAutopayAction: (m: unknown) => setUp(m) as unknown,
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
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    vi.clearAllMocks();
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = "";
});

const row = (next = tokens()) =>
    must(
        autopayRow(next, {
            planName: "Plan B",
            topStepPaise: 60_000,
            now: NOW,
        }),
    );

describe("AutopayRow (U11, board 1, 12)", () => {
    it("on: the method, the masked hint, the limit and R27; Turn off", () => {
        act(() => root.render(<AutopayRow row={row()} canChange />));
        const text = String(host.textContent);
        expect(text).toContain(
            "Autopay on · UPI ••••@okaxis · up to ₹200 a month",
        );
        expect(text).toContain(
            "You approve up to ₹200 a month. We only ever charge your bill.",
        );
        expect(text).toContain("Turn off");
    });

    it("Turn off asks first, in board 12's words, then turns it off", async () => {
        turnOff.mockResolvedValue({ ok: true, data: { ok: true } });
        act(() => root.render(<AutopayRow row={row()} canChange />));
        const button = must(
            Array.from(host.querySelectorAll("button")).find(
                (b) => b.textContent === "Turn off",
            ),
        );
        act(() => button.click());
        const dialog = String(document.body.textContent);
        expect(dialog).toContain(
            "Autopay stops now. Plan B stays, and on 16 Jul we'll email you a bill to pay. To stop the plan, choose Free.",
        );
        const confirm = must(
            Array.from(document.querySelectorAll("button")).find(
                (b) => b.textContent === "Turn off autopay",
            ),
        );
        await act(async () => {
            confirm.click();
            await new Promise((r) => setTimeout(r, 0));
        });
        expect(turnOff).toHaveBeenCalledTimes(1);
    });

    it("off: Set up autopay, UPI first", () => {
        const off = row(
            tokens({
                plan: bill({
                    autopay: {
                        state: "OFF",
                        canCharge: false,
                        replacing: false,
                    },
                }),
                token: null,
            }),
        );
        act(() => root.render(<AutopayRow row={off} canChange />));
        expect(host.textContent).toContain(
            "Autopay is off. We'll email you a bill to pay on 16 Jul.",
        );
        const button = must(
            Array.from(host.querySelectorAll("button")).find(
                (b) => b.textContent === "Set up autopay",
            ),
        );
        act(() => button.click());
        const rows = Array.from(document.querySelectorAll("label")).filter(
            (l) => l.querySelector('[role="radio"]'),
        );
        expect(rows[0]?.textContent).toContain("UPI");
        expect(
            rows[0]
                ?.querySelector('[role="radio"]')
                ?.getAttribute("aria-checked"),
        ).toBe("true");
    });

    it("someone who can't change billing reads it, with no button", () => {
        act(() => root.render(<AutopayRow row={row()} canChange={false} />));
        expect(host.querySelectorAll("button")).toHaveLength(0);
    });
});
