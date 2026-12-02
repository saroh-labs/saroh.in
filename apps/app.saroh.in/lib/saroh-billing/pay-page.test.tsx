import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PublicBill } from "@/lib/saroh-billing/public-pay";
import { PAY_WORDS, stateOfRefusal } from "@/lib/saroh-billing/public-pay";

const read = vi.fn();
vi.mock("@/lib/api/http", () => ({
    getPublicJson: (path: string) => read(path) as unknown,
}));
vi.mock("@/lib/saroh-billing/pay-relay", () => ({
    payRelayHeaders: () => Promise.resolve({}),
}));
vi.mock("@/lib/saroh-billing/public-pay-actions", () => ({
    payLinkOrderAction: vi.fn(),
    payLinkConfirmAction: vi.fn(),
}));

import PayLinkPage from "@/app/pay/[token]/page";

/** Made up: a sample bill of 9,824 paise; no real price. */
const TOKEN = "A".repeat(40) + "b_-";
const bill = (over: Partial<PublicBill> = {}): PublicBill => ({
    businessName: "Prana Studio",
    cycle: { from: "2030-07-16", to: "2030-08-15" },
    totalPaise: 9_824,
    currency: "INR",
    payBy: "2030-07-15T18:30:00.000Z",
    dueAt: "2030-07-22T18:30:00.000Z",
    status: "OPEN",
    ...over,
});

async function draw(token = TOKEN): Promise<string> {
    const el = await PayLinkPage({ params: Promise.resolve({ token }) });
    return renderToStaticMarkup(el);
}

beforeEach(() => vi.clearAllMocks());

describe("the single-bill pay page (U11, R35, board 6 frame 3)", () => {
    it("shows the business, the bill's dates, the total and Pay, nothing else", async () => {
        read.mockResolvedValue(bill());
        const html = await draw();
        expect(read).toHaveBeenCalledWith(`/public/billing/pay/${TOKEN}`);
        expect(html).toContain("Prana Studio");
        expect(html).toMatch(/Bill 16 Jul( 2030)? to 15 Aug( 2030)?/);
        expect(html).toContain("₹98.24");
        expect(html).toContain("Pay ₹98.24");
        expect(html).not.toMatch(/GSTIN|@|Plan /);
    });

    it("paid, being collected, ended", async () => {
        read.mockResolvedValue(bill({ status: "PAID" }));
        expect(await draw()).toContain(PAY_WORDS.paid);
        read.mockResolvedValue(bill({ status: "COLLECTING" }));
        expect(await draw()).toContain(PAY_WORDS.collecting);
        read.mockResolvedValue(bill({ status: "CLOSED" }));
        const ended = await draw();
        expect(ended.replace(/&#x27;/g, "'")).toContain(
            "This link has ended. Pay from Plan and billing in Saroh, or reply to the bill's email.",
        );
        // The payer is the business: never sent to "ask the business".
        expect(ended).not.toContain("Ask the business");
        expect(ended).not.toContain("₹98.24");
    });

    it("an unknown or malformed link says it has expired, nothing more", async () => {
        read.mockResolvedValue(null);
        for (const token of [TOKEN, "short"]) {
            const html = (await draw(token)).replace(/&#x27;/g, "'");
            expect(html).toContain(PAY_WORDS.expired);
            expect(html).not.toContain("Pay ₹");
        }
        // A malformed link isn't asked of the API.
        expect(read).toHaveBeenCalledTimes(1);
    });
});

describe("stateOfRefusal", () => {
    it("reads an order's or confirm's refusal as the page's state", () => {
        expect(stateOfRefusal(410, null)).toBe("expired");
        expect(stateOfRefusal(404, null)).toBe("expired");
        expect(stateOfRefusal(409, "renewal-in-flight")).toBe("collecting");
        // Not OPEN may be cancelled or lapsed, so never "This bill is paid."
        expect(stateOfRefusal(409, "bill-closed")).toBe("expired");
        // Autopay takes this bill: nothing was attempted, so never "didn't go through".
        expect(stateOfRefusal(409, "autopay-pays")).toBe("collecting");
        expect(stateOfRefusal(429, null)).toBe("failed");
    });
});
