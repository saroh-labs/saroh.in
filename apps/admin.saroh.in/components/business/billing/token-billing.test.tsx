/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AdminTokenBilling } from "@/lib/token-billing-words";
import { collectionWords } from "@/lib/token-billing-words";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/lib/billing-actions", () => ({
    addAdjustmentAction: vi.fn(),
    cancelAdjustmentAction: vi.fn(),
    cancelTokenAutopayAction: vi.fn(),
    sendPayLinkAction: vi.fn(),
}));
vi.mock("@/lib/business-actions", () => ({}));
vi.mock("@/lib/dev-renewal-actions", () => ({
    runDevRenewalAction: vi.fn(),
}));

import { TokenBilling } from "./token-billing";

afterEach(cleanup);

const NOW = new Date("2030-07-10T06:00:00Z");
const OWN = "You belong to this business, so another admin must do this.";

/** A business on the sample catalogue, renewing 16 Jul 2030 (made-up figures). */
function tokens(over: Partial<AdminTokenBilling> = {}): AdminTokenBilling {
    return {
        collection: "TOKENS",
        subscriptionId: "sub_row_1",
        plan: {
            name: "Plan B",
            cycle: "month",
            anchorDay: 16,
            renewsAt: "2030-07-15T18:30:00.000Z",
            status: "ACTIVE",
            pendingPlanName: null,
            pendingFrom: null,
        },
        addonCycle: null,
        offer: null,
        refusedBy: null,
        nextBill: {
            plan: {
                billId: null,
                frozen: false,
                frozenAt: null,
                renewsOn: "2030-07-16",
                lines: [
                    {
                        kind: "CHARGE",
                        ref: "plan",
                        description: "Plan B, 16 Jul to 15 Aug",
                        taxablePaise: 11_100,
                    },
                ],
                totals: { taxPaise: 1_998, totalPaise: 13_098 },
                currency: "INR",
                collectBy: "AUTOPAY_EXPECTED",
                payLinkReason: null,
                payBy: null,
                dueAt: null,
                autopay: { state: "ON", canCharge: true, replacing: false },
            },
            addons: null,
        },
        autopay: {
            state: { state: "ON", canCharge: true, replacing: false },
            current: {
                id: "m1",
                status: "ACTIVE",
                method: "UPI",
                displayHint: "••••@okaxis",
                maxAmountPaise: 20_000,
                currency: "INR",
                expiresAt: null,
                providerTokenId: "token_…9f2d",
                cancelRequestedAt: null,
                cancelReason: null,
            },
            pending: null,
            lastEnded: null,
        },
        lastCharge: null,
        bills: [],
        adjustments: [],
        hints: { suggestYearly: false },
        payLinkBillId: null,
        canAct: {
            sendPayLink: false,
            adjust: true,
            cancelAutopay: true,
            reasonIfNot: null,
        },
        ...over,
    };
}

function draw(data: AdminTokenBilling, canAct = true, devTools = false) {
    return render(
        <TokenBilling
            organizationId="org_1"
            businessName="Sample Studio"
            data={data}
            canAct={canAct}
            canOffer={false}
            devTools={devTools}
            now={NOW}
        />,
    );
}

function row(id: string): HTMLElement {
    const el = document.querySelector<HTMLElement>(
        `[data-billing-row="${id}"]`,
    );
    if (!el) throw new Error(`no row ${id}`);
    return el;
}
const button = (scope: HTMLElement, name: string) =>
    within(scope).queryByRole("button", { name });

describe("TokenBilling (board 8)", () => {
    it("offers Run renewal now (dev) only with saroh-billing:act and the API's dev tools on (U13)", () => {
        const dev = () => document.querySelector("[data-dev-renewal]");
        draw(tokens(), true, true);
        expect(dev()).not.toBeNull();
        expect(
            screen.getByRole("button", { name: "Run renewal now (dev)" }),
        ).toBeTruthy();
        cleanup();
        draw(tokens(), true, false);
        expect(dev()).toBeNull();
        cleanup();
        draw(tokens(), false, true);
        expect(dev()).toBeNull();
    });

    it("says each collection in board 8's words", () => {
        expect(collectionWords("TOKENS")).toBe("Saroh tokens");
        expect(collectionWords("SUBSCRIPTIONS")).toBe("Razorpay Subscriptions");
        expect(collectionWords(null)).toBe("never paid");
        draw(tokens());
        expect(row("collection").textContent).toContain("Saroh tokens");
        expect(row("plan").textContent).toContain(
            "Plan B · monthly · anchor day 16",
        );
        expect(row("next-bill").textContent).toContain(
            "not frozen yet: a preview · freezes 9 Jul · collect by autopay on 16 Jul",
        );
        expect(row("autopay").textContent).toContain(
            "UPI · ••••@okaxis · limit ₹200",
        );
    });

    it("turns Send pay link and Cancel autopay off while a renewal is collected", () => {
        draw(
            tokens({
                payLinkBillId: "bill_1",
                canAct: {
                    sendPayLink: false,
                    adjust: true,
                    cancelAutopay: false,
                    reasonIfNot: "A renewal is being collected",
                },
            }),
        );
        expect(button(row("autopay"), "Cancel autopay")).toHaveProperty(
            "disabled",
            true,
        );
        expect(row("autopay").textContent).toContain(
            "A renewal is being collected",
        );
        expect(button(row("next-bill"), "Send pay link")).toHaveProperty(
            "disabled",
            true,
        );
        expect(button(row("next-bill"), "Add credit or charge")).toHaveProperty(
            "disabled",
            false,
        );
    });

    it("turns every action off on the admin's own business, saying why", () => {
        draw(
            tokens({
                canAct: {
                    sendPayLink: false,
                    adjust: false,
                    cancelAutopay: false,
                    reasonIfNot: OWN,
                },
            }),
        );
        for (const [id, name] of [
            ["next-bill", "Add credit or charge"],
            ["autopay", "Cancel autopay"],
        ] as const) {
            expect(button(row(id), name)).toHaveProperty("disabled", true);
            expect(row(id).textContent).toContain(OWN);
        }
    });

    it("hides Send pay link with no open bill paid by link, and every action without saroh-billing:act", () => {
        draw(tokens());
        expect(button(row("next-bill"), "Send pay link")).toBeNull();
        cleanup();
        draw(tokens(), false);
        expect(screen.queryAllByRole("button")).toHaveLength(0);
    });

    it("shows the Suggest yearly hint only when the read says so", () => {
        draw(tokens());
        expect(
            document.querySelector('[data-billing-row="suggest-yearly"]'),
        ).toBeNull();
        cleanup();
        draw(tokens({ hints: { suggestYearly: true } }));
        expect(row("suggest-yearly").textContent).toContain(
            "Bills are above the RBI limit; a yearly plan pays once. Tell the business if it helps.",
        );
    });

    it.each([
        ["SAME_OWNER", "Refused: same owner"],
        ["SAME_BILLING_PERSON", "Refused: same billing person"],
        ["SAME_GSTIN", "Refused: same GSTIN"],
    ] as const)("names the offer refusal rule %s", (rule, words) => {
        draw(tokens({ refusedBy: rule }));
        expect(row("offer").textContent).toBe(`Offer${words}`);
    });

    it("lists adjustments by state and bills by kind, cycle and invoice", () => {
        draw(
            tokens({
                adjustments: [
                    {
                        id: "a1",
                        direction: "CREDIT",
                        amountPaise: 2_000,
                        currency: "INR",
                        reason: "Booking pages down",
                        createdBy: "Staff One",
                        createdAt: "2030-07-10T05:00:00.000Z",
                        billId: null,
                        billCycleStart: null,
                        invoiceNumber: null,
                        consumedAt: null,
                        cancelledAt: null,
                    },
                ],
                bills: [
                    {
                        id: "b1",
                        kind: "FIRST",
                        stream: "PLAN",
                        cycleStart: "2030-06-16",
                        cycleEnd: "2030-07-16",
                        status: "PAID",
                        voidReason: null,
                        collectBy: "SETUP",
                        totalPaise: 13_098,
                        currency: "INR",
                        invoiceId: "inv_1",
                        invoiceNumber: "TST/30-31/00001",
                    },
                ],
            }),
        );
        expect(row("adjustments").textContent).toContain(
            "WaitingCredit ₹20 · “Booking pages down” · Staff One, 10 Jul",
        );
        const bills = row("bills");
        expect(bills.textContent).toContain("First");
        expect(bills.textContent).toContain("16 Jun to 15 Jul");
        expect(bills.textContent).toContain("TST/30-31/00001");
    });
});
