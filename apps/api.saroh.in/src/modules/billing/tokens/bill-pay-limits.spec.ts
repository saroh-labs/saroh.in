/**
 * The security review's limits on Saroh's own bills (30 Nov 2026), with no
 * database: signed-in payments started per business, and a closed bill's
 * pay link going quiet after a week.
 */
import type { OrganizationContext } from "../../../common/types/organization-context";
import type { BillingProviderFactory } from "../providers/provider.factory";
import type { SarohInvoicesService } from "../saroh-invoices.service";
import { BillPayService, payLinkRetired } from "./bill-pay.service";
import { limitPaymentStarts, STARTS_PER_WINDOW } from "./payment-starts";

const NOW = new Date("2030-07-20T06:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const ctx: OrganizationContext = {
    organizationId: "org_1",
    userId: "user_1",
    role: "OWNER",
    edition: "INDIA",
};

describe("limitPaymentStarts", () => {
    it("keys the window by business and answers 429 past it", async () => {
        const seen: string[] = [];
        let left = STARTS_PER_WINDOW;
        const limiter = {
            take: (key: string) => {
                seen.push(key);
                return left-- > 0;
            },
            retryAfterSeconds: () => 60,
        };
        for (let i = 0; i < STARTS_PER_WINDOW; i += 1) {
            await limitPaymentStarts(limiter, "org_1", NOW);
        }
        await expect(
            limitPaymentStarts(limiter, "org_1", NOW),
        ).rejects.toMatchObject({ status: 429 });
        expect(new Set(seen)).toEqual(new Set(["org:org_1"]));
        expect(STARTS_PER_WINDOW).toBe(10);
    });

    it("Pay now is refused with 429 before anything is read or made", async () => {
        const closed = { take: () => false, retryAfterSeconds: () => 60 };
        const open = { take: () => true, retryAfterSeconds: () => 0 };
        const get = jest.fn();
        const pay = new BillPayService(
            { get } as unknown as BillingProviderFactory,
            {} as SarohInvoicesService,
            undefined,
            undefined,
            open,
            open,
            closed,
        );
        await expect(
            pay.payBill(ctx, "cbill000000000000000000001", {}, NOW),
        ).rejects.toMatchObject({ status: 429 });
        expect(get).not.toHaveBeenCalled();
    });
});

describe("payLinkRetired", () => {
    const bill = (
        over: Partial<Parameters<typeof payLinkRetired>[0]> = {},
    ): Parameters<typeof payLinkRetired>[0] => ({
        status: "PAID",
        paidAt: new Date(NOW.getTime() - 3 * DAY),
        voidedAt: null,
        lapsedAt: null,
        updatedAt: NOW,
        ...over,
    });

    it("an open bill's link always answers", () => {
        expect(
            payLinkRetired(
                bill({ status: "OPEN", paidAt: null, updatedAt: new Date(0) }),
                NOW,
            ),
        ).toBe(false);
    });

    it("paid: says so for a week, then names nothing", () => {
        expect(payLinkRetired(bill(), NOW)).toBe(false);
        expect(
            payLinkRetired(
                bill({ paidAt: new Date(NOW.getTime() - 8 * DAY) }),
                NOW,
            ),
        ).toBe(true);
    });

    it("void, lapsed or expired: a week from closing (expired by its last update)", () => {
        const old = new Date(NOW.getTime() - 8 * DAY);
        expect(
            payLinkRetired(
                bill({ status: "VOID", paidAt: null, voidedAt: old }),
                NOW,
            ),
        ).toBe(true);
        expect(
            payLinkRetired(
                bill({ status: "LAPSED", paidAt: null, lapsedAt: old }),
                NOW,
            ),
        ).toBe(true);
        expect(
            payLinkRetired(
                bill({ status: "EXPIRED", paidAt: null, updatedAt: old }),
                NOW,
            ),
        ).toBe(true);
        expect(
            payLinkRetired(
                bill({ status: "EXPIRED", paidAt: null, updatedAt: NOW }),
                NOW,
            ),
        ).toBe(false);
    });
});
