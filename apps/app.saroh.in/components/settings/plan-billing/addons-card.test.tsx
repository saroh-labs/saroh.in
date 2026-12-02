// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AddonRow } from "@/lib/saroh-billing/plan-view";
import type { TokenQuote } from "@/lib/saroh-billing/quote-words-tokens";

import { AddonsCard } from "./addons-card";
import { CheckoutPending } from "./checkout-pending";

vi.mock("@/lib/query/invalidate", () => ({ afterSettingsSave: vi.fn() }));
vi.mock("@/lib/settings/use-settings", () => ({
    useSettingsSave: () => ({ orgId: undefined }),
    asOrg: () => [],
}));
const setAddon = vi.fn();
const confirmCheckout = vi.fn();
const abandon = vi.fn();
vi.mock("@/lib/saroh-billing/billing-actions", () => ({
    setAddonAction: (...a: unknown[]) => setAddon(...a) as unknown,
    abandonCheckoutAction: (...a: unknown[]) => abandon(...a) as unknown,
    confirmCheckoutAction: (...a: unknown[]) =>
        confirmCheckout(...a) as unknown,
}));
const openWindow = vi.fn();
vi.mock("@/lib/saroh-billing/razorpay-window", () => ({
    NOT_FINISHED: "Payment not finished. Nothing was charged.",
    openRazorpayWindow: (...a: unknown[]) => openWindow(...a) as unknown,
}));
vi.mock("@saroh/ui/toast", () => ({
    showError: vi.fn(),
    showSuccess: vi.fn(),
    showInfo: vi.fn(),
}));

/**
 * The Add-ons card's pack checkout (Saroh's own bills): the − n + control
 * opens a checkout and shows its bill; Cancel gives that checkout up, so
 * "Your plan" doesn't say a move is waiting for its payment. Made-up
 * prices.
 */

const packs: TokenQuote = {
    collection: "TOKENS",
    kind: "CHANGE",
    plan: { id: "b", name: "Plan B", version: 3 },
    cycle: "month",
    bill: {
        lines: [
            {
                kind: "CHARGE",
                ref: "more-things",
                description: "More things × 2, 1 Oct to 31 Oct",
                quantity: 2,
                unitPaise: 3_300,
                discountPaise: 0,
                taxablePaise: 6_600,
                gstRateBps: 1_800,
                amountPaise: 7_788,
            },
        ],
        totals: { taxPaise: 1_188, totalPaise: 7_788 },
        cycleStart: "2030-10-01",
        cycleLast: "2030-10-31",
    },
    next: null,
    collect: { by: "SETUP", stepPaise: 20_000, reason: null, problem: null },
    offer: { applied: false, endsOn: null, refusal: null },
    coupon: null,
    effectiveOn: null,
    pausesOnMove: [],
    message:
        "Packs on a yearly plan are billed monthly, from today. ₹77.88 now, then ₹77.88 every 1st by autopay.",
    then: null,
    currency: "INR",
};

const row: AddonRow = {
    id: "more-things",
    name: "More things",
    line: "₹33 a month each",
    total: "",
    isModule: false,
    quantity: 0,
    max: 5,
    available: true,
    why: null,
};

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
    setAddon.mockResolvedValue({
        ok: true,
        data: {
            payment: {
                handoff: {
                    provider: "RAZORPAY",
                    keyId: "rzp_test_1",
                    orderId: "order_1",
                },
                quote: packs,
            },
        },
    });
    abandon.mockResolvedValue({ ok: true, data: { abandoned: true } });
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
});

const settle = async () => {
    for (let i = 0; i < 4; i += 1) {
        await new Promise((r) => setTimeout(r, 0));
    }
};
const button = (words: string) =>
    Array.from(document.querySelectorAll("button")).find(
        (b) =>
            b.textContent.includes(words) ||
            b.getAttribute("aria-label") === words,
    );
function must<T>(found: T | undefined): T {
    if (found === undefined) throw new Error("Not found");
    return found;
}

async function openCheckout() {
    act(() => root.render(<AddonsCard rows={[row]} sum="" canChange />));
    await act(async () => {
        must(button("More: More things")).click();
        await settle();
    });
    expect(setAddon).toHaveBeenCalledWith("more-things", 1);
    expect(document.body.textContent).toContain(
        "More things × 2, 1 Oct to 31 Oct",
    );
}

describe("AddonsCard's pack checkout", () => {
    it("Cancel gives the open checkout up and opens no payment window", async () => {
        await openCheckout();
        const cancel = Array.from(
            document.querySelectorAll('[role="dialog"] button'),
        ).find((b) => /cancel|not now/i.test(String(b.textContent)));
        await act(async () => {
            must(cancel as HTMLButtonElement | undefined).click();
            await settle();
        });
        expect(abandon).toHaveBeenCalledTimes(1);
        expect(openWindow).not.toHaveBeenCalled();
    });

    it("Pay opens the window and gives nothing up", async () => {
        openWindow.mockResolvedValue("closed");
        await openCheckout();
        const pay = Array.from(
            document.querySelectorAll('[role="dialog"] button'),
        ).find((b) => /pay/i.test(String(b.textContent)));
        await act(async () => {
            must(pay as HTMLButtonElement | undefined).click();
            await settle();
        });
        expect(openWindow).toHaveBeenCalled();
        expect(abandon).not.toHaveBeenCalled();
    });
});

describe("Your plan's note while a pack's payment waits", () => {
    it("says the packs are waiting, never a move to the plan", async () => {
        confirmCheckout.mockResolvedValue({
            ok: true,
            data: { state: "waiting" },
        });
        await act(async () => {
            root.render(
                <CheckoutPending
                    pending={{
                        planName: "Grow",
                        addons: true,
                        expiresAt: "2026-10-08T00:00:00.000Z",
                        handoff: null,
                    }}
                />,
            );
            await settle();
        });
        const text = String(document.body.textContent);
        expect(text).toContain("Your packs are waiting for their payment.");
        expect(text).not.toContain("Your move to Grow");
    });
});

describe("addTitle", () => {
    it("keeps the board's words for a named pack and reads well for a counted one", async () => {
        const { addTitle } = await import("./addons-card");
        expect(addTitle(1, "Products pack")).toBe("Add 1 products pack");
        expect(addTitle(1, "100 more products")).toBe("Add 100 more products");
        expect(addTitle(2, "100 more products")).toBe(
            "Add 2 × 100 more products",
        );
    });
});
