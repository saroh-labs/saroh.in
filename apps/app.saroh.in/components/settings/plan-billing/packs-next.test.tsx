// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TokenQuote } from "@/lib/saroh-billing/quote-words-tokens";

import { PacksNext } from "./packs-next";

vi.mock("@/lib/query/invalidate", () => ({ afterSettingsSave: vi.fn() }));
const setAddon = vi.fn();
const confirmCheckout = vi.fn();
vi.mock("@/lib/saroh-billing/billing-actions", () => ({
    setAddonAction: (...a: unknown[]) => setAddon(...a) as unknown,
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
 * A yearly plan's packs, offered straight after its payment (U16 Y1, Y3;
 * F2). Sample catalogue: the pack 3,300, 3,894 with GST.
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
                description: "More things × 2, 1 Oct to 31 Oct 2030",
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

function must<T>(found: T | undefined): T {
    if (found === undefined) throw new Error("Not found");
    return found;
}

const button = (words: string) =>
    Array.from(document.querySelectorAll("button")).find((b) =>
        b.textContent.includes(words),
    );

describe("PacksNext (U16 Y1, Y3: the packs bill after a yearly payment)", () => {
    it("shows the packs bill, the API's words, how to pay each month, Pay and Not now", () => {
        act(() => root.render(<PacksNext quote={packs} onDone={vi.fn()} />));
        const text = String(document.body.textContent);
        expect(text).toContain("Pay for your packs");
        expect(text).toContain(
            "Packs on a yearly plan are billed monthly, from today.",
        );
        expect(text).toContain("More things × 2, 1 Oct to 31 Oct 2030");
        expect(text).toContain("UPI autopay");
        expect(button("Pay ₹77.88")).toBeDefined();
        expect(button("Not now")).toBeDefined();
    });

    it("Pay starts the packs bill with a held pack at its quantity, then opens the window", async () => {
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
        openWindow.mockResolvedValue("paid");
        confirmCheckout.mockResolvedValue({
            ok: true,
            data: { state: "completed", message: "Done." },
        });
        const onDone = vi.fn();
        act(() => root.render(<PacksNext quote={packs} onDone={onDone} />));
        await act(async () => {
            must(button("Pay ₹77.88")).click();
            await new Promise((r) => setTimeout(r, 0));
            await new Promise((r) => setTimeout(r, 0));
        });
        expect(setAddon).toHaveBeenCalledWith(
            "more-things",
            2,
            undefined,
            "UPI",
        );
        expect(onDone).toHaveBeenCalled();
        expect(openWindow).toHaveBeenCalled();
        expect(confirmCheckout).toHaveBeenCalled();
    });

    it("a refusal stays in the dialog with its reason, nothing opened", async () => {
        setAddon.mockResolvedValue({
            ok: false,
            error: "Card autopay needs a phone number on Who Saroh bills.",
        });
        const onDone = vi.fn();
        act(() => root.render(<PacksNext quote={packs} onDone={onDone} />));
        await act(async () => {
            must(button("Pay ₹77.88")).click();
            await new Promise((r) => setTimeout(r, 0));
        });
        expect(document.body.textContent).toContain(
            "Card autopay needs a phone number on Who Saroh bills.",
        );
        expect(onDone).not.toHaveBeenCalled();
        expect(openWindow).not.toHaveBeenCalled();
    });

    it("nothing to start (no pack in the quote): no dialog", () => {
        act(() =>
            root.render(
                <PacksNext quote={{ ...packs, bill: null }} onDone={vi.fn()} />,
            ),
        );
        expect(document.body.textContent).not.toContain("Pay for your packs");
    });
});
