// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChangeQuote } from "@/lib/saroh-billing/plan-view";

import { OrgProvider } from "@/lib/query/org";

import { addressProblems, ChangePlanDialog } from "./change-plan-dialog";
import { EMPTY_DETAILS } from "./invoice-details";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
    usePathname: () => "/settings/billing/plans",
}));
const quoteChangeAction = vi.fn();
const changePlanAction = vi.fn();
const billingProfileViewAction = vi.fn();
const confirmCheckoutAction = vi.fn();
const openRazorpayWindow = vi.fn();
vi.mock("@/lib/saroh-billing/razorpay-window", async (original) => ({
    ...(await original<Record<string, unknown>>()),
    openRazorpayWindow: (...args: unknown[]) =>
        openRazorpayWindow(...args) as unknown,
}));
vi.mock("@/lib/saroh-billing/billing-actions", () => ({
    billingProfileViewAction: (...args: unknown[]) =>
        billingProfileViewAction(...args) as unknown,
    chooseBillingProfileAction: vi.fn(),
    createBillingProfileAction: vi.fn(),
    updateBillingProfileAction: vi.fn(),
    changePlanAction: (...args: unknown[]) =>
        changePlanAction(...args) as unknown,
    confirmCheckoutAction: (...args: unknown[]) =>
        confirmCheckoutAction(...args) as unknown,
    quoteChangeAction: (...args: unknown[]) =>
        quoteChangeAction(...args) as unknown,
}));

const tellMeWhenPaidPlans = vi.fn();
vi.mock("@/lib/saroh-billing/paid-plans-actions", () => ({
    tellMeWhenPaidPlans: (...args: unknown[]) =>
        tellMeWhenPaidPlans(...args) as unknown,
}));
vi.mock("@/lib/query/invalidate", () => ({ afterSettingsSave: vi.fn() }));

/**
 * The change-plan dialog's note on add-ons that end with the change
 * (DEC-157): said before Confirm, from the API's quote, and never drawn
 * when none ends. Drawn with `react-dom/client` + `act` on the real dialog.
 * Made-up plans, add-ons and prices.
 */

const quote = (over: Partial<ChangeQuote> = {}): ChangeQuote => ({
    plan: { id: "c", name: "Plan C", version: 3 },
    cycle: "month",
    kind: "UPGRADE",
    pricePaise: 33_300,
    gstPaise: 5_994,
    totalPaise: 39_294,
    chargeNowPaise: 1_110,
    chargeNowGstPaise: 200,
    chargeNowTotalPaise: 1_310,
    startAt: "2027-03-21T00:00:00.000Z",
    effectiveAt: null,
    trialEndsAt: null,
    coupon: null,
    firstChargePaise: 33_300,
    firstChargeGstPaise: 5_994,
    firstChargeTotalPaise: 39_294,
    payment: "AUTOPAY",
    termCharges: 12,
    payNowTotalPaise: 1_310,
    mandateCheck: "PAID",
    ...over,
});

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
    (
        globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    quoteChangeAction.mockReset();
    changePlanAction.mockReset();
    billingProfileViewAction.mockReset();
    confirmCheckoutAction.mockReset();
    openRazorpayWindow.mockReset();
    billingProfileViewAction.mockResolvedValue({
        ok: true,
        data: {
            current: null,
            mine: [
                {
                    id: "bprof_1",
                    legalName: "Asha Foods LLP",
                    gstin: null,
                    gstState: "29",
                    addressLine1: "3 Hill Road",
                    addressLine2: null,
                    city: "Bengaluru",
                    postalCode: "560038",
                    billingEmail: "accounts@example.com",
                    phone: null,
                    businesses: 1,
                },
            ],
            businessesOnCurrent: null,
        },
    });
});

afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
});

/** The dialog open on Plan C, once its quote has landed. */
async function open(q: unknown) {
    quoteChangeAction.mockResolvedValue({ ok: true, data: q });
    await act(async () => {
        root.render(
            <ChangePlanDialog
                picked={{ planId: "c", name: "Plan C", cycle: "month" }}
                coupon=""
                currentPlan="Plan B"
                onCouponRefused={vi.fn()}
                onClose={vi.fn()}
                onChanged={vi.fn()}
            />,
        );
        await Promise.resolve();
    });
    const dialog = document.querySelector('[role="dialog"]');
    if (!dialog) throw new Error("the dialog didn't open");
    return dialog;
}

const notes = (dialog: Element) =>
    Array.from(dialog.querySelectorAll('[role="note"]'), (n) => n.textContent);

describe("ChangePlanDialog: add-ons that end with the change", () => {
    it("says which add-ons end, how many, and that the new plan's own can be added after", async () => {
        const dialog = await open(
            quote({
                addonsEnding: [
                    {
                        id: "person-b",
                        name: "One more person",
                        quantity: 2,
                        onNewPlan: "One more person on C",
                    },
                    {
                        id: "bills",
                        name: "Bills on their own",
                        quantity: 1,
                        onNewPlan: null,
                    },
                ],
            }),
        );
        expect(notes(dialog)).toEqual([
            "These add-ons end with Plan B: One more person × 2, Bills on their own. After the change you can add One more person on C on Plan C, from Add-ons on this page. Nothing is added for you.",
        ]);
        // Said before the business confirms, with the way on still there.
        expect(dialog.textContent).toContain("Continue to payment");
        // No price for an add-on it hasn't chosen.
        expect(notes(dialog).join(" ")).not.toContain("₹");
    });

    it("draws nothing when no add-on ends", async () => {
        const dialog = await open(quote({ addonsEnding: [] }));
        expect(dialog.textContent).toContain("Upgrade to Plan C");
        expect(notes(dialog)).toEqual([]);
    });

    it("an API from before the field reads as none ending", async () => {
        const { addonsEnding: _none, ...older } = quote();
        const dialog = await open(older);
        expect(dialog.textContent).toContain("Upgrade to Plan C");
        expect(notes(dialog)).toEqual([]);
    });
});

describe("ChangePlanDialog: when the change starts (DEC-159)", () => {
    const description = (dialog: Element) =>
        dialog.querySelector("p")?.textContent ?? "";

    it("a dearer plan chosen during the first month: starts today, the amount now, and the month ends", async () => {
        const dialog = await open(
            quote({
                kind: "NEW",
                firstMonth: "NOW",
                chargeNowPaise: 0,
                chargeNowGstPaise: 0,
                chargeNowTotalPaise: 0,
                startAt: null,
                payNowTotalPaise: 39_294,
            }),
        );
        expect(dialog.textContent).toContain("Upgrade to Plan C");
        const rows = Array.from(dialog.querySelectorAll("dl > div"), (r) => [
            r.querySelector("dt")?.textContent,
            r.querySelector("dd")?.textContent,
        ]);
        expect(rows[0]).toEqual(["Starts today", "₹392.94 now (incl. GST)"]);
        expect(description(dialog)).toContain(
            "your first month on Plan B ends now",
        );
        expect(description(dialog)).toContain("isn't refunded");
        expect(description(dialog)).not.toMatch(/^From /);
        expect(dialog.textContent).toContain("Continue to payment");
    });

    it("a cheaper plan: from the date, with the plan kept until then", async () => {
        const dialog = await open(
            quote({
                kind: "SCHEDULED",
                firstMonth: "AT_END",
                plan: { id: "a2", name: "Plan A2", version: 3 },
                chargeNowPaise: 0,
                chargeNowGstPaise: 0,
                chargeNowTotalPaise: 0,
                startAt: "2099-03-21T00:00:00.000Z",
                effectiveAt: "2099-03-21T00:00:00.000Z",
                payNowTotalPaise: 0,
                mandateCheck: "REFUNDED",
            }),
        );
        expect(description(dialog)).toMatch(
            /^From .*2099: you keep Plan B until then\. Your first month runs to its end first, and nothing more is charged for Plan B\./,
        );
        expect(dialog.textContent).toContain("Continue to payment");
    });

    it("Free: from the date, the plan kept, nothing more charged, and no payment", async () => {
        const dialog = await open(
            quote({
                kind: "TO_FREE",
                plan: { id: "a", name: "Plan A", version: 3 },
                chargeNowPaise: 0,
                chargeNowGstPaise: 0,
                chargeNowTotalPaise: 0,
                startAt: null,
                effectiveAt: "2099-03-21T00:00:00.000Z",
                payNowTotalPaise: 0,
                mandateCheck: "NONE",
            }),
        );
        expect(description(dialog)).toMatch(
            /^From .*2099: you keep Plan B until then\. Nothing more is charged\./,
        );
        expect(dialog.textContent).toContain("Move to Plan A");
        expect(dialog.textContent).not.toContain("Continue to payment");
    });
});

/** Type into a controlled input as a person would. */
function type(input: HTMLInputElement, value: string) {
    act(() => {
        // The prototype's own setter, so React sees the change.
        Reflect.set(HTMLInputElement.prototype, "value", value, input);
        input.dispatchEvent(new Event("input", { bubbles: true }));
    });
}

const field = (dialog: Element, id: string) => {
    const el = dialog.querySelector<HTMLInputElement>(`#${id}`);
    if (!el) throw new Error(`no #${id}`);
    return el;
};

async function press(dialog: Element, label: string) {
    const button = Array.from(dialog.querySelectorAll("button")).find(
        (b) => b.textContent === label,
    );
    if (!button) throw new Error(`no ${label} button`);
    await act(async () => {
        button.click();
        await Promise.resolve();
    });
}

describe("ChangePlanDialog: the registered address for Saroh's invoice (Rule 46(e))", () => {
    const newPlan = (over: Partial<ChangeQuote> = {}) =>
        quote({ kind: "NEW", startAt: null, ...over });

    const label = (dialog: Element, id: string) =>
        dialog.querySelector(`label[for="${id}"]`)?.textContent;

    it("asks nothing when the business has it all", async () => {
        const dialog = await open(
            newPlan({
                registeredAddress: true,
                billingDetails: { missing: [], phone: true },
            }),
        );
        expect(dialog.querySelector("#bill-address-line1")).toBeNull();
        expect(dialog.querySelector("#bill-phone")).toBeNull();
        expect(dialog.textContent).toContain(
            "Details for Saroh's invoice (optional)",
        );
        expect(dialog.querySelector("details")?.open).toBe(false);
    });

    it("asks for what is missing before the payment opens, open from the start; the rest is optional", async () => {
        const dialog = await open(
            newPlan({
                registeredAddress: false,
                billingDetails: {
                    missing: ["email", "address", "state"],
                    phone: false,
                },
            }),
        );
        expect(dialog.querySelector("details")?.open).toBe(true);
        expect(dialog.querySelector("summary")?.textContent).toBe(
            "Details for Saroh's invoice",
        );
        expect(label(dialog, "bill-email")).toBe("Email for invoices");
        expect(label(dialog, "bill-address-line1")).toBe("Address line 1");
        expect(label(dialog, "bill-state")).toBe(
            "State your business is registered in",
        );
        expect(label(dialog, "bill-gstin")).toBe("GSTIN (optional)");
        expect(label(dialog, "bill-phone")).toBe("Phone (optional)");
        // The name is the business's: not asked.
        expect(dialog.querySelector("#bill-name")).toBeNull();
    });

    it("says on each field what is missing, and sends nothing", async () => {
        const dialog = await open(
            newPlan({
                registeredAddress: false,
                billingDetails: {
                    missing: ["name", "email", "address", "state"],
                    phone: false,
                },
            }),
        );
        await press(dialog, "Continue to payment");
        expect(changePlanAction).not.toHaveBeenCalled();
        for (const id of [
            "bill-name",
            "bill-email",
            "bill-address-line1",
            "bill-city",
            "bill-pin",
            "bill-state",
        ]) {
            expect(field(dialog, id).getAttribute("aria-invalid")).toBe("true");
        }
        expect(dialog.textContent).toContain(
            "Add the business's registered address: it prints on Saroh's invoice.",
        );
        expect(dialog.textContent).toContain(
            "Choose the state your business is registered in.",
        );
        expect(field(dialog, "bill-phone").getAttribute("aria-invalid")).toBe(
            null,
        );
    });

    it("a GSTIN gives the state, and what was typed is sent", async () => {
        changePlanAction.mockResolvedValue({ ok: false, error: "stop" });
        const dialog = await open(
            newPlan({
                registeredAddress: false,
                billingDetails: { missing: ["address", "state"], phone: false },
            }),
        );
        type(field(dialog, "bill-gstin"), "29AABCI1234A1Z7");
        type(field(dialog, "bill-address-line1"), "4 Mill Road");
        type(field(dialog, "bill-city"), "Pune");
        type(field(dialog, "bill-pin"), "411001");
        // The button waits for the GSTIN's own quote.
        await act(() => Promise.resolve());
        type(field(dialog, "bill-phone"), "+91 98450 12345");
        // The button waits for the GSTIN's own quote.
        await act(() => Promise.resolve());
        await press(dialog, "Continue to payment");
        expect(changePlanAction).toHaveBeenCalledWith(
            expect.objectContaining({
                gstin: "29AABCI1234A1Z7",
                phone: "+919845012345",
                registeredAddress: {
                    line1: "4 Mill Road",
                    line2: "",
                    city: "Pune",
                    postalCode: "411001",
                },
            }),
        );
    });

    it("quotes again with a whole, valid GSTIN, never a part-typed one", async () => {
        const dialog = await open(
            newPlan({
                registeredAddress: false,
                billingDetails: { missing: ["address", "state"], phone: false },
            }),
        );
        type(field(dialog, "bill-gstin"), "29AAAAA0000A1Z");
        await act(() => Promise.resolve());
        const sent = quoteChangeAction.mock.calls.map(
            (c) => (c[0] as { gstin?: string }).gstin,
        );
        expect(sent.filter(Boolean)).toEqual([]);
        type(field(dialog, "bill-gstin"), "29AAAAA0000A1ZY");
        await act(() => Promise.resolve());
        expect(quoteChangeAction).toHaveBeenLastCalledWith(
            expect.objectContaining({ gstin: "29AAAAA0000A1ZY" }),
        );
    });

    it("puts the API's refusal on the field it names", async () => {
        changePlanAction.mockResolvedValue({
            ok: false,
            error: "That email doesn't look right.",
            field: "billingEmail",
        });
        const dialog = await open(
            newPlan({
                registeredAddress: true,
                billingDetails: { missing: ["email"], phone: true },
            }),
        );
        type(field(dialog, "bill-email"), "owner@example.com");
        await press(dialog, "Continue to payment");
        expect(changePlanAction).toHaveBeenCalledWith(
            expect.objectContaining({ billingEmail: "owner@example.com" }),
        );
        expect(field(dialog, "bill-email").getAttribute("aria-invalid")).toBe(
            "true",
        );
        expect(dialog.textContent).toContain("That email doesn't look right.");
    });

    it("an API from before the billing details asks for a missing address, required", async () => {
        const dialog = await open(newPlan({ registeredAddress: false }));
        expect(label(dialog, "bill-address-line1")).toBe("Address line 1");
        await press(dialog, "Continue to payment");
        expect(changePlanAction).not.toHaveBeenCalled();
    });
});

describe("addressProblems", () => {
    const none = {
        addressLine1: "",
        addressLine2: "",
        city: "",
        postalCode: "",
    };

    it("is nothing for no address without a GSTIN", () => {
        expect(addressProblems(none, false)).toEqual({});
    });

    it("names each missing part, and a PIN that isn't six digits", () => {
        expect(Object.keys(addressProblems(none, true))).toEqual([
            "addressLine1",
            "city",
            "postalCode",
        ]);
        expect(
            addressProblems(
                {
                    ...none,
                    addressLine1: "4 Mill Road",
                    city: "Pune",
                    postalCode: "4110",
                },
                false,
            ),
        ).toEqual({ postalCode: "A PIN code is six digits, like 560038." });
        expect(
            addressProblems(
                {
                    ...none,
                    addressLine1: "4 Mill Road",
                    city: "Pune",
                    postalCode: "411 001",
                },
                true,
            ),
        ).toEqual({});
    });
});

describe("ChangePlanDialog: a business with no billing profile (DEC-167)", () => {
    const noProfile = () =>
        quote({
            kind: "NEW",
            startAt: null,
            registeredAddress: false,
            billingDetails: {
                missing: ["profile"],
                phone: false,
                profile: null,
            },
        });
    const sheet = () =>
        Array.from(document.querySelectorAll('[role="dialog"]')).find((d) =>
            d.textContent.includes("Choose who Saroh bills for this business"),
        ) ??
        Array.from(document.querySelectorAll('[role="dialog"]')).at(-1) ??
        null;

    it("asks who Saroh bills in place of the details, and opens the sheet, sending nothing", async () => {
        const dialog = await open(noProfile());
        expect(dialog.textContent).toContain("Choose who Saroh bills");
        expect(dialog.querySelector("details")).toBeNull();
        await press(dialog, "Continue to payment");
        await act(async () => {
            await new Promise((r) => setTimeout(r, 20));
        });
        expect(changePlanAction).not.toHaveBeenCalled();
        expect(billingProfileViewAction).toHaveBeenCalled();
        expect(sheet()?.textContent).toContain("Asha Foods LLP");
        expect(sheet()?.textContent).toContain("New billing profile");
    });

    it("opens the same sheet on the API's billing-profile refusal, never a raw error", async () => {
        changePlanAction.mockResolvedValue({
            ok: false,
            error: "Choose who Saroh bills for this business first.",
            field: "billing-profile",
        });
        const dialog = await open(
            quote({
                kind: "NEW",
                startAt: null,
                registeredAddress: true,
                billingDetails: { missing: [], phone: true },
            }),
        );
        await press(dialog, "Continue to payment");
        await act(async () => {
            await new Promise((r) => setTimeout(r, 20));
        });
        expect(billingProfileViewAction).toHaveBeenCalled();
        expect(sheet()?.textContent).toContain("Asha Foods LLP");
    });
});

describe("ChangePlanDialog: a checkout that would change the billing profile (18 Oct)", () => {
    const missingAddress = () =>
        quote({
            kind: "NEW",
            startAt: null,
            registeredAddress: false,
            billingDetails: { missing: ["address", "state"], phone: false },
        });

    async function fillAndContinue(dialog: Element) {
        type(field(dialog, "bill-gstin"), "29AABCI1234A1Z7");
        type(field(dialog, "bill-address-line1"), "4 Mill Road");
        type(field(dialog, "bill-city"), "Pune");
        type(field(dialog, "bill-pin"), "411001");
        // The button waits for the GSTIN's own quote.
        await act(() => Promise.resolve());
        await press(dialog, "Continue to payment");
    }

    it("a shared profile: says the one message, and the button sends it again confirmed, with what was typed", async () => {
        changePlanAction.mockResolvedValueOnce({
            ok: false,
            error: "This changes Saroh's invoices for 3 businesses.",
            field: "billingProfile",
            profile: { code: "profile-shared", businesses: 3 },
        });
        changePlanAction.mockResolvedValueOnce({ ok: false, error: "stop" });
        const dialog = await open(missingAddress());
        await fillAndContinue(dialog);
        expect(changePlanAction).toHaveBeenCalledTimes(1);
        expect(changePlanAction.mock.calls[0]?.[0]).not.toHaveProperty(
            "confirmSharedProfile",
        );
        const alert = dialog.querySelector('[role="alert"]');
        expect(alert?.textContent).toBe(
            "This changes Saroh's invoices for 3 businesses.",
        );
        // Typed values stay.
        expect(field(dialog, "bill-address-line1").value).toBe("4 Mill Road");

        await press(dialog, "Save for 3 businesses and continue");
        expect(changePlanAction).toHaveBeenCalledTimes(2);
        expect(changePlanAction.mock.calls[1]?.[0]).toEqual(
            expect.objectContaining({
                confirmSharedProfile: true,
                gstin: "29AABCI1234A1Z7",
                registeredAddress: expect.objectContaining({
                    line1: "4 Mill Road",
                }) as unknown,
            }),
        );
    });

    it("another owner's profile: says so, and offers the Change sheet of the owner's own profiles", async () => {
        const message =
            "This billing profile is another owner's, so only they can change it. Choose one of your own profiles in Plan & billing.";
        changePlanAction.mockResolvedValue({
            ok: false,
            error: message,
            field: "billingProfile",
            profile: { code: "profile-not-yours" },
        });
        const dialog = await open(missingAddress());
        await fillAndContinue(dialog);
        const alert = dialog.querySelector('[role="alert"]');
        expect(alert?.textContent).toContain(message);
        expect(field(dialog, "bill-city").value).toBe("Pune");
        // The confirm keeps its own words: nothing to confirm here.
        expect(
            Array.from(dialog.querySelectorAll("button")).some(
                (b) => b.textContent === "Continue to payment",
            ),
        ).toBe(true);

        await press(dialog, "Choose one of my profiles");
        await act(async () => {
            await new Promise((r) => setTimeout(r, 20));
        });
        expect(billingProfileViewAction).toHaveBeenCalled();
        const sheet = Array.from(
            document.querySelectorAll('[role="dialog"]'),
        ).at(-1);
        expect(sheet?.textContent).toContain("Asha Foods LLP");
        expect(sheet?.textContent).toContain("New billing profile");
    });
});

describe("ChangePlanDialog: Saroh's own bills (boards 2, 5, 11)", () => {
    // Sample amounts: no real price.
    const token = (over: Record<string, unknown> = {}) => ({
        collection: "TOKENS",
        kind: "NEW",
        plan: { id: "c", name: "Plan C", version: 3 },
        cycle: "month",
        bill: {
            lines: [
                {
                    kind: "CHARGE",
                    ref: "plan",
                    description: "Plan C, 16 Jun to 15 Jul",
                    quantity: 1,
                    unitPaise: 11_100,
                    discountPaise: 0,
                    taxablePaise: 11_100,
                    gstRateBps: 1_800,
                    amountPaise: 13_098,
                },
            ],
            totals: { taxPaise: 1_998, totalPaise: 13_098, discountPaise: 0 },
            cycleStart: "2030-06-16",
            cycleLast: "2030-07-15",
        },
        next: {
            renewalOn: "2030-07-16",
            renewalTotalPaise: 13_098,
            postOfferFrom: null,
            postOfferTotalPaise: null,
        },
        collect: {
            by: "SETUP",
            stepPaise: 20_000,
            reason: null,
            problem: null,
        },
        offer: { applied: false, endsOn: null, refusal: null },
        coupon: null,
        effectiveOn: null,
        pausesOnMove: [],
        message: null,
        then: null,
        currency: "INR",
        registeredAddress: true,
        billingDetails: { missing: [], phone: true },
        ...over,
    });
    const buttons = (dialog: Element) =>
        Array.from(dialog.querySelectorAll("button"), (b) => b.textContent);
    const dialogNow = () => {
        const d = document.querySelector('[role="dialog"]');
        if (!d) throw new Error("no dialog");
        return d;
    };

    it("board 2: 'How to pay each month' in the board's words", async () => {
        const dialog = await open(token());
        const text = dialog.textContent;
        expect(text).toContain(
            "UPI autopayYou approve up to ₹200 a month. We only ever charge your bill.",
        );
        expect(text).toContain(
            "Pay each month by linkPaid once now by any method, then a bill by email each month.",
        );
        expect(text).not.toMatch(/Approve it (in|with)/);
        // Said once: under its choice, not in a line of its own too.
        expect(text.split("You approve up to").length).toBe(2);
    });

    it("board 2: a renewal being collected takes the Pay button's place", async () => {
        changePlanAction.mockResolvedValue({
            ok: false,
            error: "refused",
            reason: "renewal-in-flight",
            date: "2030-07-16",
        });
        const dialog = await open(token());
        await press(dialog, "Pay ₹130.98");
        expect(dialog.textContent).toContain(
            "Your renewal is being collected. Try again after",
        );
        expect(buttons(dialog).some((b) => b.startsWith("Pay"))).toBe(false);
        expect(buttons(dialog)).toContain("Close");
        expect(dialog.textContent).not.toContain("How to pay each month");
    });

    it("board 2: a bill to pay first is the title, 'Pay now' and Close", async () => {
        changePlanAction.mockResolvedValue({
            ok: false,
            error: "refused",
            reason: "open-bill-first",
        });
        await press(await open(token()), "Pay ₹130.98");
        const dialog = dialogNow();
        expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(
            "Pay the open bill firstPay now",
        );
        expect(dialog.textContent).not.toContain("Total");
        expect(buttons(dialog).some((b) => b.startsWith("Pay ₹"))).toBe(false);
        expect(buttons(dialog)).toContain("Close");
    });

    it("board 5: Global's cards not open yet: the refusal, 'Tell me when', then 'We'll tell you'", async () => {
        changePlanAction.mockResolvedValue({
            ok: false,
            error: "the API's words",
            reason: "GLOBAL_CARDS_OFF",
        });
        tellMeWhenPaidPlans.mockResolvedValue({ ok: true });
        const dialog = await open(
            token({
                currency: "USD",
                collect: {
                    by: "ONE_TIME",
                    stepPaise: null,
                    reason: "NOT_INR",
                    problem: null,
                },
                message: "Each month we email you a bill to pay by card.",
            }),
        );
        expect(dialog.textContent).toContain("Start Plan C");
        expect(dialog.textContent).toContain("How you payCard only");
        expect(dialog.textContent).toContain("Total, paid today");
        await press(dialog, "Continue to payment");
        expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
            "Paying by card from outside India isn't open yet. We'll email you when it is.",
        );
        expect(buttons(dialog)).not.toContain("Continue to payment");
        await press(dialog, "Tell me when");
        expect(tellMeWhenPaidPlans).toHaveBeenCalledTimes(1);
        const told = Array.from(dialog.querySelectorAll("button")).find(
            (b) => b.textContent === "We'll tell you",
        );
        expect(told?.disabled).toBe(true);
        expect(buttons(dialog)).toContain("Close");
    });

    it("board 11: done is said in the dialog, with Done, in place of a toast", async () => {
        changePlanAction.mockResolvedValue({
            ok: true,
            data: { kind: "TOKENS", result: { kind: "FREE_BILL" } },
        });
        const free = token();
        free.bill.totals = { taxPaise: 0, totalPaise: 0, discountPaise: 0 };
        await press(await open(free), "Confirm");
        const dialog = dialogNow();
        expect(dialog.textContent).toContain("You're on Plan C.");
        expect(dialog.querySelector('[role="status"]')?.textContent).toBe(
            "Nothing to pay. Your new cycle starts today.",
        );
        expect(buttons(dialog)).toContain("Done");
    });

    // Board CKB (owner, 2 Dec 2026): two steps and a pinned foot.
    const missing = () =>
        token({
            registeredAddress: false,
            billingDetails: { missing: ["address", "state"], phone: false },
        });
    const alerts = (dialog: Element) =>
        Array.from(
            dialog.querySelectorAll('[role="alert"]'),
            (a) => a.textContent,
        );
    const tick = () => act(() => Promise.resolve());

    it("CKB 1: details missing: the bill and how to pay first, and the button is Continue, not Pay", async () => {
        const dialog = await open(missing());
        expect(dialog.textContent).toContain("How to pay each month");
        expect(dialog.querySelector("#bill-address-line1")).toBeNull();
        expect(buttons(dialog)).toContain("Continue");
        expect(buttons(dialog).some((b) => b.startsWith("Pay ₹"))).toBe(false);
        expect(dialog.textContent).not.toContain("Billed to");
        await press(dialog, "Continue");
        expect(changePlanAction).not.toHaveBeenCalled();
    });

    it("CKB 2: step 2 is the details alone, with the total, how it's paid, Back and Pay under them", async () => {
        const dialog = await open(missing());
        await press(dialog, "Continue");
        expect(dialog.querySelector("h2")?.textContent).toBe(
            "Details for Saroh's invoice",
        );
        expect(dialog.textContent).toContain("Step 2 of 2");
        expect(dialog.textContent).not.toContain("How to pay each month");
        expect(dialog.querySelector("details")).toBeNull();
        expect(dialog.querySelector("#bill-address-line1")).not.toBeNull();
        expect(dialog.querySelector("#bill-gstin")).not.toBeNull();
        expect(dialog.querySelector("#bill-phone")).not.toBeNull();
        expect(dialog.textContent).toContain("Total · UPI autopay₹130.98");
        expect(buttons(dialog)).toContain("Back");
        expect(buttons(dialog)).toContain("Pay ₹130.98");
        expect(buttons(dialog)).not.toContain("Cancel");
    });

    it("CKB 4: Back keeps what was typed", async () => {
        const dialog = await open(missing());
        await press(dialog, "Continue");
        type(field(dialog, "bill-address-line1"), "4 Mill Road");
        await press(dialog, "Back");
        expect(dialog.textContent).toContain("How to pay each month");
        await press(dialog, "Continue");
        expect(field(dialog, "bill-address-line1").value).toBe("4 Mill Road");
    });

    it("CKB 9: Pay with fields missing sends nothing, marks each field, and says one alert", async () => {
        const dialog = await open(missing());
        await press(dialog, "Continue");
        await press(dialog, "Pay ₹130.98");
        expect(changePlanAction).not.toHaveBeenCalled();
        for (const id of ["bill-address-line1", "bill-city", "bill-pin"]) {
            expect(field(dialog, id).getAttribute("aria-invalid")).toBe("true");
        }
        expect(dialog.textContent).toContain("Add the city.");
        expect(alerts(dialog)).toEqual([
            "4 things to fix, starting with the address.",
        ]);
    });

    it("CKB 4: details saved: one step, 'Billed to' with the profile's name and place, and Pay", async () => {
        billingProfileViewAction.mockResolvedValue({
            ok: true,
            data: {
                current: {
                    mine: true,
                    legalName: "Asha Foods LLP",
                    city: "Bengaluru",
                    postalCode: "560038",
                },
                mine: [],
                businessesOnCurrent: 1,
            },
        });
        const dialog = await open(token());
        await tick();
        expect(dialog.textContent).toContain(
            "Billed toAsha Foods LLP, Bengaluru 560038Change",
        );
        expect(buttons(dialog)).toContain("Pay ₹130.98");
        expect(buttons(dialog)).not.toContain("Continue");
        expect(dialog.querySelector("details")).toBeNull();
        // Change: the optional fields, with no step count, and back.
        await press(dialog, "Change");
        expect(dialog.querySelector("#bill-gstin")).not.toBeNull();
        expect(dialog.textContent).not.toContain("Step 2 of 2");
        await press(dialog, "Back");
        expect(dialog.textContent).toContain("Billed to");
    });

    it("CKB 3: a GSTIN that loses the offer: the foot's total changes and one line says why", async () => {
        const dialog = await open(missing());
        await press(dialog, "Continue");
        const dearer = token({
            registeredAddress: false,
            billingDetails: { missing: ["address", "state"], phone: false },
            offer: { applied: false, endsOn: null, refusal: "GSTIN" },
        });
        dearer.bill.totals = {
            taxPaise: 2_700,
            totalPaise: 17_700,
            discountPaise: 0,
        };
        quoteChangeAction.mockResolvedValue({ ok: true, data: dearer });
        type(field(dialog, "bill-gstin"), "29AAAAA0000A1ZY");
        await tick();
        expect(dialog.querySelector('[role="status"]')?.textContent).toBe(
            "The launch offer was used with this GSTIN, so this is the regular price.",
        );
        expect(dialog.textContent).toContain("Total · UPI autopay₹177.00");
        expect(buttons(dialog)).toContain("Pay ₹177.00");
        // What was typed stays through the new quote.
        expect(field(dialog, "bill-gstin").value).toBe("29AAAAA0000A1ZY");
    });

    it("CKB 10: a payment not finished is the one message above the buttons, and the dialog stays as it was", async () => {
        changePlanAction.mockResolvedValue({
            ok: true,
            data: { kind: "TOKENS", result: { kind: "SETUP", handoff: {} } },
        });
        openRazorpayWindow.mockResolvedValue("closed");
        await press(await open(token()), "Pay ₹130.98");
        await tick();
        const dialog = dialogNow();
        expect(alerts(dialog)).toEqual([
            "Payment not finished. Nothing was charged.",
        ]);
        expect(dialog.textContent).toContain("How to pay each month");
        expect(buttons(dialog)).toContain("Pay ₹130.98");
    });

    it("CKB 10: a declined payment says so above the buttons and keeps the dialog open", async () => {
        const onClose = vi.fn();
        changePlanAction.mockResolvedValue({
            ok: true,
            data: { kind: "TOKENS", result: { kind: "SETUP", handoff: {} } },
        });
        openRazorpayWindow.mockResolvedValue("paid");
        confirmCheckoutAction.mockResolvedValue({
            ok: true,
            data: { state: "failed" },
        });
        quoteChangeAction.mockResolvedValue({ ok: true, data: token() });
        await act(async () => {
            root.render(
                <ChangePlanDialog
                    picked={{ planId: "c", name: "Plan C", cycle: "month" }}
                    coupon=""
                    currentPlan="Plan B"
                    onCouponRefused={vi.fn()}
                    onClose={onClose}
                    onChanged={vi.fn()}
                />,
            );
            await Promise.resolve();
        });
        await press(dialogNow(), "Pay ₹130.98");
        await tick();
        await tick();
        expect(onClose).not.toHaveBeenCalled();
        expect(alerts(dialogNow())).toEqual([
            "The payment didn't go through. Try again or use another way to pay.",
        ]);
        expect(buttons(dialogNow())).toContain("Pay ₹130.98");
    });

    // Owner, 2 Dec 2026 (DEC-285 and the Done state).
    const render = (q: unknown, props: Record<string, unknown> = {}) => {
        quoteChangeAction.mockResolvedValue({ ok: true, data: q });
        return act(async () => {
            root.render(
                <ChangePlanDialog
                    picked={{ planId: "c", name: "Plan C", cycle: "month" }}
                    coupon=""
                    currentPlan="Plan B"
                    onCouponRefused={vi.fn()}
                    onClose={vi.fn()}
                    onChanged={vi.fn()}
                    {...props}
                />,
            );
            await Promise.resolve();
        });
    };

    it("Escape closes and the page keeps the typed details for the next opening; Cancel drops them", async () => {
        const onClose = vi.fn();
        const onKeepDetails = vi.fn();
        await render(missing(), { onClose, onKeepDetails });
        await press(dialogNow(), "Continue");
        type(field(dialogNow(), "bill-address-line1"), "4 Mill Road");
        await act(async () => {
            document.activeElement?.dispatchEvent(
                new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
            );
            await Promise.resolve();
        });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(onKeepDetails).toHaveBeenLastCalledWith(
            expect.objectContaining({ addressLine1: "4 Mill Road" }),
        );
        const keptDetails = onKeepDetails.mock.calls[0][0] as unknown;
        // The page draws a fresh dialog for the next plan picked.
        await render(missing(), {
            onClose,
            onKeepDetails,
            keptDetails,
            key: "again",
        });
        await press(dialogNow(), "Continue");
        expect(field(dialogNow(), "bill-address-line1").value).toBe(
            "4 Mill Road",
        );
        await press(dialogNow(), "Back");
        await press(dialogNow(), "Cancel");
        expect(onKeepDetails).toHaveBeenLastCalledWith(null);
    });

    it("a year paid once: Done says to which day it is paid, and the keyboard is on Done", async () => {
        changePlanAction.mockResolvedValue({
            ok: true,
            data: { kind: "TOKENS", result: { kind: "PAID", handoff: {} } },
        });
        openRazorpayWindow.mockResolvedValue("paid");
        confirmCheckoutAction.mockResolvedValue({
            ok: true,
            data: { state: "completed" },
        });
        const year = token({
            cycle: "year",
            next: {
                renewalOn: "2031-06-16",
                renewalTotalPaise: null,
                postOfferFrom: null,
                postOfferTotalPaise: null,
            },
            collect: {
                by: "ONE_TIME",
                stepPaise: null,
                reason: "YEARLY",
                problem: null,
            },
        });
        year.bill.cycleLast = "2031-06-15";
        await render(year);
        await press(dialogNow(), "Continue to payment");
        await tick();
        await tick();
        const dialog = dialogNow();
        expect(dialog.textContent).toContain("You're on Plan C.");
        expect(dialog.querySelector('[role="status"]')?.textContent).toBe(
            "Paid for 12 months, to 15 Jun 2031. No autopay.",
        );
        expect(document.activeElement?.textContent).toBe("Done");
    });

    it("an error goes as soon as it no longer applies: a GSTIN typed clears 'Choose the state'", async () => {
        await render(missing());
        const dialog = dialogNow();
        await press(dialog, "Continue");
        await press(dialog, "Pay ₹130.98");
        const state = "Choose the state your business is registered in.";
        expect(dialog.textContent).toContain(state);
        type(field(dialog, "bill-gstin"), "29AABCI1234A1Z7");
        expect(dialog.textContent).not.toContain(state);
        // Still wrong, still said.
        expect(dialog.textContent).toContain("Add the city.");
        expect(alerts(dialog)).toEqual([
            "3 things to fix, starting with the address.",
        ]);
    });

    // Security review, 2 Dec 2026.
    const GSTIN = "29AAAAA0000A1ZY";
    const kept = { ...EMPTY_DETAILS, gstin: GSTIN, billingState: "29" };
    const dearer = () => {
        const q = token({
            registeredAddress: false,
            billingDetails: { missing: ["address", "state"], phone: false },
            offer: { applied: false, endsOn: null, refusal: "GSTIN" },
        });
        q.bill.totals = {
            taxPaise: 2_700,
            totalPaise: 17_700,
            discountPaise: 0,
        };
        return q;
    };

    it("kept details the checkout never drew are not quoted with or sent", async () => {
        changePlanAction.mockResolvedValue({ ok: false, error: "stop" });
        await render(token(), { keptDetails: kept, onKeepDetails: vi.fn() });
        await press(dialogNow(), "Pay ₹130.98");
        const sent = changePlanAction.mock.calls[0][0] as Record<
            string,
            unknown
        >;
        expect(sent.gstin).toBeUndefined();
        expect(sent.billingState).toBeUndefined();
        expect(
            quoteChangeAction.mock.calls.some(
                (c) => (c[0] as { gstin?: string }).gstin,
            ),
        ).toBe(false);
        // Opened, they are drawn, and from then on they count.
        await press(dialogNow(), "Change");
        expect(field(dialogNow(), "bill-gstin").value).toBe(GSTIN);
        await tick();
        expect(quoteChangeAction).toHaveBeenLastCalledWith(
            expect.objectContaining({ gstin: GSTIN }),
        );
        await press(dialogNow(), "Pay ₹130.98");
        expect(changePlanAction).toHaveBeenLastCalledWith(
            expect.objectContaining({ gstin: GSTIN, billingState: "29" }),
        );
    });

    it("kept details not opened this time are still kept by Escape", async () => {
        const onKeepDetails = vi.fn();
        await render(token(), { keptDetails: kept, onKeepDetails });
        await act(async () => {
            document.activeElement?.dispatchEvent(
                new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
            );
            await Promise.resolve();
        });
        expect(onKeepDetails).toHaveBeenLastCalledWith(kept);
    });

    it("every call the checkout makes carries the business it was opened for", async () => {
        changePlanAction.mockResolvedValue({
            ok: true,
            data: { kind: "TOKENS", result: { kind: "SETUP", handoff: {} } },
        });
        openRazorpayWindow.mockResolvedValue("paid");
        confirmCheckoutAction.mockResolvedValue({
            ok: true,
            data: { state: "failed" },
        });
        quoteChangeAction.mockResolvedValue({ ok: true, data: token() });
        await act(async () => {
            root.render(
                <OrgProvider orgId="org_x">
                    <ChangePlanDialog
                        picked={{ planId: "c", name: "Plan C", cycle: "month" }}
                        coupon=""
                        currentPlan="Plan B"
                        onCouponRefused={vi.fn()}
                        onClose={vi.fn()}
                        onChanged={vi.fn()}
                    />
                </OrgProvider>,
            );
            await Promise.resolve();
        });
        await tick();
        await press(dialogNow(), "Pay ₹130.98");
        await tick();
        await tick();
        for (const action of [
            quoteChangeAction,
            changePlanAction,
            confirmCheckoutAction,
            billingProfileViewAction,
        ]) {
            expect(action).toHaveBeenCalled();
            for (const call of action.mock.calls) {
                expect(call[call.length - 1]).toBe("org_x");
            }
        }
    });

    it("Pay waits, busy, while a typed GSTIN is quoted again, then says the new total", async () => {
        await render(missing());
        const dialog = dialogNow();
        await press(dialog, "Continue");
        let land: (v: unknown) => void = () => undefined;
        quoteChangeAction.mockReturnValue(new Promise((r) => (land = r)));
        type(field(dialog, "bill-gstin"), GSTIN);
        await tick();
        const pay = Array.from(dialog.querySelectorAll("button")).find(
            (b) => b.getAttribute("aria-busy") === "true",
        );
        expect(pay?.textContent).toBe("Working out the price…");
        expect(buttons(dialog)).not.toContain("Pay ₹130.98");
        await act(async () => {
            pay?.click();
            await Promise.resolve();
        });
        expect(changePlanAction).not.toHaveBeenCalled();
        await act(async () => {
            land({ ok: true, data: dearer() });
            await Promise.resolve();
        });
        expect(buttons(dialog)).toContain("Pay ₹177.00");
    });

    it("an offer refused before any GSTIN was typed is said in the server's words, GSTIN or not", async () => {
        const refused = () =>
            token({
                registeredAddress: false,
                billingDetails: { missing: ["address", "state"], phone: false },
                offer: { applied: false, endsOn: null, refusal: "ACCOUNT" },
            });
        await render(refused());
        const dialog = dialogNow();
        await press(dialog, "Continue");
        type(field(dialog, "bill-gstin"), GSTIN);
        await tick();
        expect(dialog.querySelector('[role="status"]')?.textContent).toBe(
            "The launch offer has already been used on an account linked to you or your GSTIN, so this plan is at the regular price.",
        );
    });
});
