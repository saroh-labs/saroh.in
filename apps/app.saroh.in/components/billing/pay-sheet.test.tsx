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

import { confirmCheckoutAction } from "@/lib/saroh-billing/billing-actions";
import { showError, showInfo, showSuccess } from "@saroh/ui/toast";

import {
    BILL_WAITING,
    CARD_NEEDS_PHONE_HERE,
    PAID_SETTING_UP,
    PaidSheet,
    PaySheet,
    PHONE_HINT,
} from "./pay-sheet";

vi.mock("@/lib/query/invalidate", () => ({ afterSettingsSave: vi.fn() }));
const savePhone = vi.fn();
vi.mock("@/lib/saroh-billing/billing-actions", () => ({
    updateBillingProfileAction: (...a: unknown[]) => savePhone(...a) as unknown,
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

const paidSettingUp = vi.fn();
function openSheet(
    sheet = sheetOf(),
    hasPhone = true,
    phoneProfileId: string | null = null,
) {
    act(() =>
        root.render(
            <PaySheet
                sheet={sheet}
                hasPhone={hasPhone}
                phoneProfileId={phoneProfileId}
                onPaidSettingUp={paidSettingUp}
            />,
        ),
    );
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
        expect(text).toContain("Plan B, 16 Jul to 15 Aug");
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

    it("board 6: the title is the bill's dates", () => {
        openSheet();
        expect(document.querySelector("h2")?.textContent).toBe(
            "Bill · 16 Jul to 15 Aug",
        );
    });

    it("board 3: Pay refused while autopay collects takes the button's place, with Close, and no toast", async () => {
        pay.mockResolvedValue({
            ok: false,
            error: "Your renewal of 2030-07-16 is being collected.",
            reason: "renewal-in-flight",
        });
        openSheet();
        await act(async () => {
            submit().click();
            await new Promise((r) => setTimeout(r, 0));
        });
        const text = String(document.body.textContent);
        expect(text).toContain(
            "Your renewal is being collected. Try again after 16 Jul.",
        );
        expect(text).not.toContain("2030-07-16");
        expect(text).toContain("Plan B, 16 Jul to 15 Aug");
        expect(document.querySelector('form button[type="submit"]')).toBeNull();
        expect(
            Array.from(document.querySelectorAll("form button")).map(
                (b) => b.textContent,
            ),
        ).toContain("Close");
        expect(showError).not.toHaveBeenCalled();
    });

    it("board 6 frame 3: a card with no phone asks for it inline, saves it on who Saroh bills, then pays", async () => {
        savePhone.mockResolvedValue({ ok: true, data: {} });
        pay.mockResolvedValue({ ok: false, error: "No." });
        openSheet(sheetOf(), false, "cprofile00000000000000001");
        act(() => must(radio("Pay and set up autopay")).click());
        act(() => must(radio("Card")).click());
        const text = String(document.body.textContent);
        expect(text).toContain("Phone number");
        expect(text).toContain(PHONE_HINT);
        expect(text).not.toContain(CARD_NEEDS_PHONE_HERE);
        // Nothing typed: said on the field, nothing sent.
        await act(async () => {
            submit().click();
            await new Promise((r) => setTimeout(r, 0));
        });
        expect(savePhone).not.toHaveBeenCalled();
        expect(pay).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain(
            "Add a phone number, or choose UPI.",
        );
    });

    it("board 6 frame 4: paid with autopay being set up tells the page, with no toast", async () => {
        pay.mockResolvedValue({
            ok: true,
            data: { provider: "RAZORPAY", keyId: "k", orderId: "o" },
        });
        openWindow.mockResolvedValue("paid");
        openSheet();
        act(() => must(radio("Pay and set up autopay")).click());
        await act(async () => {
            submit().click();
            await new Promise((r) => setTimeout(r, 0));
        });
        expect(paidSettingUp).toHaveBeenCalledWith("Bill · 16 Jul to 15 Aug");
        expect(showSuccess).not.toHaveBeenCalled();
        act(() =>
            root.render(
                <PaidSheet title="Bill · 16 Jul to 15 Aug" onClose={vi.fn()} />,
            ),
        );
        expect(document.body.textContent).toContain(PAID_SETTING_UP);
        expect(
            Array.from(document.querySelectorAll("form button")).map(
                (b) => b.textContent,
            ),
        ).toContain("Done");
    });

    it("a card with no phone, billed to someone else's details, is sent to Who Saroh bills", () => {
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

    describe("after Razorpay's window says paid, only the confirm's answer is said", () => {
        async function payOnce() {
            pay.mockResolvedValue({
                ok: true,
                data: { provider: "RAZORPAY", keyId: "k", orderId: "o" },
            });
            openWindow.mockResolvedValue("paid");
            openSheet();
            await act(async () => {
                submit().click();
                await new Promise((r) => setTimeout(r, 0));
            });
        }
        const said = () =>
            [
                ...vi.mocked(showSuccess).mock.calls,
                ...vi.mocked(showError).mock.calls,
                ...vi.mocked(showInfo).mock.calls,
            ].map((c) => String(c[0]));

        it("completed: the API's one message, no second 'Paid' toast", async () => {
            vi.mocked(confirmCheckoutAction).mockResolvedValueOnce({
                ok: true,
                data: {
                    state: "completed",
                    plan: null,
                    startAt: null,
                    message: "Done. Next bill on 16 Aug.",
                },
            });
            await payOnce();
            expect(said()).toEqual(["Done. Next bill on 16 Aug."]);
        });

        it("failed (a refund): its words, never 'Paid'", async () => {
            vi.mocked(confirmCheckoutAction).mockResolvedValueOnce({
                ok: true,
                data: {
                    state: "failed",
                    plan: null,
                    startAt: null,
                    message:
                        "This checkout had closed before the payment arrived, so it will be refunded.",
                },
            });
            await payOnce();
            expect(said()).toEqual([
                "This checkout had closed before the payment arrived, so it will be refunded.",
            ]);
        });

        it("failed with no words: a bill's words, not 'choose the plan again'", async () => {
            vi.mocked(confirmCheckoutAction).mockResolvedValueOnce({
                ok: true,
                data: { state: "failed", plan: null, startAt: null },
            });
            await payOnce();
            expect(said()).toEqual([
                "The payment didn't go through, so this bill is still open.",
            ]);
        });

        it("still waiting: the waiting words, never 'Paid'", async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
            try {
                vi.mocked(confirmCheckoutAction).mockResolvedValue({
                    ok: true,
                    data: { state: "waiting", plan: null, startAt: null },
                });
                pay.mockResolvedValue({
                    ok: true,
                    data: { provider: "RAZORPAY", keyId: "k", orderId: "o" },
                });
                openWindow.mockResolvedValue("paid");
                openSheet();
                await act(async () => {
                    submit().click();
                    await vi.runAllTimersAsync();
                });
                expect(said()).toEqual([BILL_WAITING]);
            } finally {
                vi.useRealTimers();
            }
        });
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
