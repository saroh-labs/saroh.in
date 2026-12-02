// @vitest-environment jsdom
/**
 * The Invoices list (DEC-173, U8 #1120, INVListAC): the search goes into
 * the address, each figure of the strip is a filter, the cheques view
 * shows the cheques, and the states are told apart: no invoices yet, a
 * search that found none, totals that couldn't be read (the list still
 * loads) and a role without money (counts only). The overdue banner is
 * gone: the strip says it.
 */
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stage } from "@/components/commerce/product-settings/test-kit";
import type { ListQuery } from "@/lib/invoices/list-view";
import type { Invoice } from "@/lib/invoices/service";
import type { InvoiceSummary } from "@/lib/invoices/summary";

import { InvoicesScreen } from "./invoices-screen";

// The router never moves the list: the address changes in place (DEC-259).
const replace = vi.fn();
let search = "";
vi.mock("next/navigation", () => ({
    useRouter: () => ({ replace, refresh: vi.fn(), push: vi.fn() }),
    usePathname: () => "/billing/invoices",
    useSearchParams: () => new URLSearchParams(search),
}));
// The details sheet has its own tests: here it is only which invoice it
// opens on, and what Previous and Next walk.
vi.mock("@/components/invoices/details/invoice-details-sheet", () => ({
    InvoiceDetailsSheet: ({
        invoiceId,
        row,
        rows,
    }: {
        invoiceId: string | null;
        row: { number: string } | null;
        rows: readonly { id: string }[];
    }) =>
        invoiceId ? (
            <div role="dialog" data-details-sheet={invoiceId}>
                {row?.number}
                <span data-walks={rows.map((r) => r.id).join(",")} />
            </div>
        ) : null,
}));
// Remind many's sheet and a row's share sheet have their own tests: here
// it is what they are opened on.
const remind = vi.hoisted(() => ({ rowShare: vi.fn() }));
vi.mock("@/components/invoices/bulk-remind/bulk-remind-sheet", () => ({
    BulkRemindSheet: ({
        open,
        rows,
        ticked,
    }: {
        open: boolean;
        rows: readonly { invoiceId: string }[];
        ticked?: readonly string[];
    }) =>
        open ? (
            <div
                role="dialog"
                data-remind-sheet={rows.map((r) => r.invoiceId).join(",")}
                data-ticked={ticked?.join(",") ?? "all"}
            />
        ) : null,
}));
vi.mock("./row-share", () => ({
    useRowShare: () => ({
        open: remind.rowShare,
        loading: null,
        overlays: null,
    }),
}));
vi.mock("@/lib/gst-rates/actions", () => ({ saveGstRates: vi.fn() }));
vi.mock("@/components/gst-rates/gst-rates-sheet", () => ({
    GstRatesSheet: () => null,
}));

const DAY = 86_400_000;
// Pinned to midday: "13 days late" counts calendar days, so a real clock
// just past midnight reads 12.
const NOW = new Date().setHours(12, 0, 0, 0);
vi.setSystemTime(NOW);

function invoice(id: string, over: Partial<Invoice> = {}): Invoice {
    return {
        id,
        number: `RC/26-27/${id}`,
        status: "ISSUED",
        standing: "ISSUED",
        kind: "INVOICE",
        related: null,
        corrections: [],
        order: null,
        contact: {
            id: `c_${id}`,
            name: "Vivek Nair",
            email: "vivek@example.com",
        },
        billTo: { name: "Vivek Nair", email: "vivek@example.com" },
        currency: "INR",
        subtotal: "8400.00",
        tax: "0.00",
        total: "8400.00",
        leftToPay: "8400.00",
        paidSoFar: "0.00",
        partlyPaid: false,
        chequeWaiting: false,
        issuedAt: new Date(NOW - 28 * DAY).toISOString(),
        dueAt: new Date(NOW + 5 * DAY).toISOString(),
        paidAt: null,
        voidedAt: null,
        voidReason: null,
        payment: null,
        source: "MANUAL",
        subscriptionId: null,
        periodStart: null,
        periodEnd: null,
        courseEnrollmentId: null,
        packPurchaseId: null,
        reissuedFromId: null,
        reissuedAsId: null,
        issuedAutomatically: false,
        createdAt: new Date(NOW - 28 * DAY).toISOString(),
        updatedAt: new Date(NOW - 28 * DAY).toISOString(),
        summary: { description: "Sourdough loaf", quantity: 1, lineCount: 1 },
        ...over,
    };
}

const DUE = invoice("0105", {
    contact: { id: "c_p", name: "Priya Raman", email: "priya@example.com" },
    billTo: { name: "Priya Raman", email: "priya@example.com" },
});
const LATE = invoice("0106", {
    standing: "OVERDUE",
    // 12 days and some hours ago: "13 days late", counted in whole days.
    dueAt: new Date(NOW - 13 * DAY + 3_600_000).toISOString(),
});
const PAID = invoice("0101", {
    status: "PAID",
    standing: "PAID",
    paidAt: new Date(NOW - DAY).toISOString(),
    leftToPay: "0.00",
    paidSoFar: "8400.00",
    contact: { id: "c_a", name: "Arjun Mehta", email: "arjun@example.com" },
    billTo: { name: "Arjun Mehta", email: "arjun@example.com" },
});
const DRAFT = invoice("d1", {
    number: null,
    status: "DRAFT",
    standing: "DRAFT",
    issuedAt: null,
    billTo: null,
    contact: { id: "c_t", name: "Tara Pillai", email: "tara@example.com" },
});

const inr = (amountMinor: number) => [{ currency: "INR", amountMinor }];
const SUMMARY: InvoiceSummary = {
    zone: "Asia/Kolkata",
    monthStart: "2026-10-01",
    money: true,
    owed: { count: 2, totals: inr(1_680_000), filter: { view: "owed" } },
    overdue: { count: 1, totals: inr(840_000), filter: { view: "overdue" } },
    paidThisMonth: {
        count: 1,
        totals: inr(840_000),
        filter: { paidFrom: "2026-10-01" },
    },
    drafts: { count: 1, totals: inr(840_000), filter: { view: "draft" } },
    chequesWaiting: null,
};
const ALL: ListQuery = {
    tab: "all",
    owed: false,
    cheques: false,
    paidFrom: null,
    q: "",
    date: null,
    from: null,
    to: null,
};

const s = stage();
let moved: ReturnType<typeof vi.fn<History["replaceState"]>>;
beforeEach(() => {
    search = "";
    moved = vi.fn<History["replaceState"]>();
    vi.spyOn(window.history, "replaceState").mockImplementation(moved);
    s.mount();
});
afterEach(() => {
    s.unmount();
    vi.restoreAllMocks();
    vi.clearAllMocks();
});

function show(over: Partial<Parameters<typeof InvoicesScreen>[0]> = {}): void {
    s.render(
        <InvoicesScreen
            invoices={[DUE, LATE, PAID, DRAFT]}
            canWrite
            tax={{ registered: true, gstin: "29AAGCR4375J1ZU" }}
            query={ALL}
            timeZone="Asia/Kolkata"
            summary={SUMMARY}
            {...over}
        />,
    );
}

const rows = () =>
    Array.from(
        document.querySelectorAll<HTMLElement>("[data-invoice-row]"),
    ).map((r) => r.dataset.invoiceRow);
const figure = (key: string) =>
    document.querySelector<HTMLButtonElement>(`[data-figure="${key}"]`);
const lastAddress = () => {
    // In place, never through the router (no server render of the list).
    expect(replace).not.toHaveBeenCalled();
    const to = moved.mock.calls.at(-1)?.[2];
    return to === undefined || to === null ? undefined : String(to);
};

describe("InvoicesScreen: the strip's figures are filters", () => {
    it("shows every invoice, with the money said once: no overdue banner", () => {
        show();
        expect(rows()).toEqual(["0105", "0106", "0101", "d1"]);
        expect(s.text()).not.toContain("Show them");
        expect(s.text()).not.toContain("owed to you ·");
    });

    it("Overdue lists only the late ones at once, marks itself on and keeps the address", () => {
        show();
        act(() => figure("overdue")?.click());
        expect(rows()).toEqual(["0106"]);
        expect(figure("overdue")?.getAttribute("aria-pressed")).toBe("true");
        expect(lastAddress()).toBe("/billing/invoices?tab=overdue");
    });

    it("Owed lists what is issued and unpaid, late ones included", () => {
        show();
        act(() => figure("owed")?.click());
        expect(rows()).toEqual(["0105", "0106"]);
        expect(lastAddress()).toBe("/billing/invoices?view=owed");
    });

    it("Drafts and Paid this month ask for their own filters", () => {
        show();
        act(() => figure("drafts")?.click());
        expect(rows()).toEqual(["d1"]);
        expect(lastAddress()).toBe("/billing/invoices?tab=draft");
        act(() => figure("paid")?.click());
        expect(lastAddress()).toBe("/billing/invoices?paidFrom=2026-10-01");
    });

    it("pressed again, a figure shows every invoice", () => {
        search = "tab=overdue";
        show({ query: { ...ALL, tab: "overdue" } });
        expect(figure("overdue")?.getAttribute("aria-pressed")).toBe("true");
        act(() => figure("overdue")?.click());
        expect(rows()).toEqual(["0105", "0106", "0101", "d1"]);
        // Every invoice, said, so the Overdue default gives way (DEC-271).
        expect(lastAddress()).toBe("/billing/invoices?tab=all");
    });
});

describe("InvoicesScreen: search", () => {
    it("puts the term in the address once typing stops, keeping the filter", () => {
        search = "tab=due";
        show({ query: { ...ALL, tab: "due" } });
        const field = document.querySelector<HTMLInputElement>(
            'input[type="search"]',
        );
        expect(field?.placeholder).toBe("Search invoices");
        s.type(field, "0106");
        act(() => {
            field?.dispatchEvent(
                new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
            );
        });
        expect(lastAddress()).toBe("/billing/invoices?tab=due&q=0106");
    });

    it("a search that found nothing says so, with Clear search, never 'No invoices yet'", () => {
        search = "q=zzz";
        show({ invoices: [], query: { ...ALL, q: "zzz" } });
        expect(s.text()).toContain("No invoices match “zzz”");
        expect(s.text()).not.toContain("No invoices yet");
        s.press("Clear search");
        // Every invoice, said, so the Overdue default gives way (DEC-271).
        expect(lastAddress()).toBe("/billing/invoices?tab=all");
    });
});

describe("InvoicesScreen: states", () => {
    it("a business with no invoices yet is invited to write one", () => {
        show({ invoices: [] });
        expect(s.text()).toContain("No invoices yet");
        const links = Array.from(document.querySelectorAll("a")).filter(
            (a) => a.getAttribute("href") === "/billing/invoices/new",
        );
        // The header's and the empty state's.
        expect(links.length).toBeGreaterThanOrEqual(2);
    });

    it("totals that couldn't be read say so, and the list still loads", () => {
        show({ summary: null });
        expect(s.text()).toContain("Couldn't load totals");
        expect(s.text()).not.toContain("₹0");
        expect(rows()).toEqual(["0105", "0106", "0101", "d1"]);
    });

    it("a filter that leaves nothing says what, with the way back", () => {
        search = "view=owed";
        show({ invoices: [PAID, DRAFT], query: { ...ALL, owed: true } });
        expect(s.text()).toContain("No invoices owed to you");
        s.press("Show all invoices");
        // Every invoice, said, so the Overdue default gives way (DEC-271).
        expect(lastAddress()).toBe("/billing/invoices?tab=all");
    });

    it("a role without money sees counts in the strip, no amounts", () => {
        show({
            canWrite: false,
            summary: {
                ...SUMMARY,
                money: false,
                owed: { count: 2, filter: { view: "owed" } },
                overdue: { count: 1, filter: { view: "overdue" } },
                paidThisMonth: {
                    count: 1,
                    filter: { paidFrom: "2026-10-01" },
                },
                drafts: { count: 1, filter: { view: "draft" } },
            },
        });
        const strip = document.querySelector("[data-money-strip]");
        expect(strip?.textContent).not.toContain("₹");
        expect(figure("owed")?.textContent).toBe("Owed to you2invoices");
        // No New invoice for a role that can't write.
        expect(
            document.querySelector('a[href="/billing/invoices/new"]'),
        ).toBeNull();
    });
});

describe("InvoicesScreen: the breadcrumb", () => {
    const crumbs = () =>
        document.querySelector('nav[aria-label="Breadcrumb"]')?.textContent ??
        "";

    it("draws none while Payments is on: it would only say Invoices again", () => {
        show({ invoices: [DUE], summary: SUMMARY });
        expect(crumbs()).toBe("");
    });

    it("names no Payments while it is off (DEC-070)", () => {
        show({ invoices: [DUE], summary: SUMMARY, paymentsOn: false });
        expect(crumbs()).not.toContain("Payments");
    });
});

describe("InvoicesScreen: the cheques view", () => {
    const WAITING = invoice("0110", {
        status: "PAID",
        standing: "PAID",
        chequeWaiting: true,
        leftToPay: "0.00",
        paidSoFar: "8400.00",
        paidAt: new Date(NOW - DAY).toISOString(),
    });
    const WITH_CHEQUES: InvoiceSummary = {
        ...SUMMARY,
        chequesWaiting: {
            count: 1,
            totals: inr(840_000),
            filter: { view: "cheques" },
        },
    };

    it("draws the line while a cheque waits, and filters to it", () => {
        show({ invoices: [DUE, WAITING], summary: WITH_CHEQUES });
        const line = document.querySelector<HTMLButtonElement>(
            "[data-cheques-line]",
        );
        expect(line?.textContent).toBe("Cheques not in the bank · 1 · ₹8,400");
        act(() => line?.click());
        expect(rows()).toEqual(["0110"]);
        expect(lastAddress()).toBe("/billing/invoices?view=cheques");
    });

    it("Home's link opens the cheques, the line on, each row saying its cheque", () => {
        search = "view=cheques";
        show({
            invoices: [WAITING],
            summary: WITH_CHEQUES,
            query: { ...ALL, cheques: true },
        });
        expect(
            document
                .querySelector("[data-cheques-line]")
                ?.getAttribute("aria-pressed"),
        ).toBe("true");
        expect(rows()).toEqual(["0110"]);
        expect(s.text()).toContain("Paid · cheque not in the bank");
    });

    it("no line while none waits", () => {
        show();
        expect(document.querySelector("[data-cheques-line]")).toBeNull();
    });
});

describe("InvoicesScreen: rows", () => {
    it("the phone's row says which one and how late, in one short line", () => {
        show({ invoices: [LATE] });
        const row = document.querySelector('[data-invoice-row="0106"]');
        // "0106 · 13 days late" to the eye: the number's tail, then how
        // late; the whole number is said to a screen reader.
        const tail = row?.querySelector(".font-mono[aria-hidden]");
        expect(tail?.textContent).toBe("0106");
        expect(tail?.parentElement?.textContent).toBe(
            "0106RC/26-27/0106 · 13 days late, Written by hand",
        );
        // What it was for is still told to a screen reader on a phone.
        expect(row?.textContent).toContain("Written by hand");
    });

    it("a row opens the invoice's details sheet, kept in the address (U9)", () => {
        const replaceState = vi.spyOn(window.history, "replaceState");
        show({ invoices: [LATE] });
        const row = document.querySelector<HTMLButtonElement>(
            '[data-invoice-row="0106"]',
        );
        expect(row?.getAttribute("aria-haspopup")).toBe("dialog");
        act(() => row?.click());
        expect(row?.className).toContain("bg-muted");
        const sheet = document.querySelector("[data-details-sheet]");
        expect(sheet?.textContent).toBe("RC/26-27/0106");
        expect(sheet?.getAttribute("data-details-sheet")).toBe(LATE.id);
        // `?invoice=` keeps it open on a reload, without a new list read.
        const url = String(replaceState.mock.calls.at(-1)?.[2]);
        expect(new URL(url).searchParams.get("invoice")).toBe(LATE.id);
        expect(replace).not.toHaveBeenCalled();
        replaceState.mockRestore();
    });

    it("opens on the invoice in the address after a reload", () => {
        search = `invoice=${LATE.id}`;
        show({ invoices: [LATE] });
        expect(
            document
                .querySelector("[data-details-sheet]")
                ?.getAttribute("data-details-sheet"),
        ).toBe(LATE.id);
        search = "";
    });
});

describe("InvoicesScreen: Remind many (U12)", () => {
    const sheet = () =>
        document.querySelector<HTMLElement>("[data-remind-sheet]");
    const ticks = () =>
        Array.from(
            document.querySelectorAll<HTMLButtonElement>(
                'button[role="checkbox"][aria-label^="Pick"]',
            ),
        ).map((b) => b.getAttribute("aria-label"));

    it("Overdue has Remind all N, which opens the three steps on every overdue one", () => {
        search = "tab=overdue";
        show({ query: { ...ALL, tab: "overdue" } });
        const all = s.button("Remind all 1");
        expect(all).toBeTruthy();
        act(() => all?.click());
        expect(sheet()?.dataset.remindSheet).toBe("0106");
        expect(sheet()?.dataset.ticked).toBe("all");
    });

    it("Remind all is drawn on Overdue only", () => {
        show();
        expect(s.text()).not.toContain("Remind all");
    });

    it("each overdue row has its own Remind: the share sheet on the reminder", () => {
        search = "tab=overdue";
        show({ query: { ...ALL, tab: "overdue" } });
        const own = s.button("Remind RC/26-27/0106");
        act(() => own?.click());
        expect(remind.rowShare).toHaveBeenCalledWith("0106", "REMINDER");
    });

    it("owed rows can be ticked at a desk; the bar's Remind opens the steps on those", () => {
        show();
        // Due and overdue only: paid and draft ones have no tick.
        expect(ticks()).toEqual([
            "Pick RC/26-27/0105 to remind",
            "Pick RC/26-27/0106 to remind",
        ]);
        const box = document.querySelector<HTMLButtonElement>(
            'button[aria-label="Pick RC/26-27/0105 to remind"]',
        );
        act(() => box?.click());
        expect(s.text()).toContain("1 invoice ticked");
        act(() => s.button("Remind 1")?.click());
        expect(sheet()?.dataset.remindSheet).toBe("0105");
        expect(sheet()?.dataset.ticked).toBe("0105");
    });

    it("a role without write gets no Remind, no ticks and no bar", () => {
        search = "tab=overdue";
        show({ canWrite: false, query: { ...ALL, tab: "overdue" } });
        expect(s.text()).not.toContain("Remind");
        expect(ticks()).toEqual([]);
    });
});

describe("InvoicesScreen: the issued date (Orders' ?date=)", () => {
    it("sits beside the status, and a custom range brings its two days", () => {
        show({
            query: {
                ...ALL,
                date: "custom",
                from: "2026-08-01",
                to: "2026-10-31",
            },
        });
        const issued = document.querySelector('[aria-label="Issued"]');
        expect(issued?.textContent).toContain("Custom range…");
        expect(document.querySelector('[aria-label="From"]')).not.toBeNull();
        expect(document.querySelector('[aria-label="To"]')).not.toBeNull();
    });

    it("combines with a status: the rows the API sent are narrowed by it", () => {
        show({
            query: { ...ALL, tab: "paid", date: "month" },
        });
        expect(rows()).toEqual(["0101"]);
    });

    it("an empty range says the days, and Clear filters drops them", () => {
        search = "date=custom&from=2026-08-01&to=2026-08-31";
        show({
            invoices: [],
            query: {
                ...ALL,
                date: "custom",
                from: "2026-08-01",
                to: "2026-08-31",
            },
        });
        expect(s.text()).toContain(
            "No invoices issued between 1 Aug and 31 Aug",
        );
        expect(s.text()).not.toContain("No invoices yet");
        const clear = Array.from(
            document.querySelectorAll<HTMLButtonElement>("button"),
        ).find((b) => b.textContent.trim() === "Clear filters");
        act(() => clear?.click());
        // Every invoice, said, so the Overdue default gives way (DEC-271).
        expect(lastAddress()).toBe("/billing/invoices?tab=all");
    });
});
