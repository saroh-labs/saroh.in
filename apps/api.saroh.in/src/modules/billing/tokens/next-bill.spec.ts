/**
 * `nextBillOf`'s "Card can't do autopay" read (F2, U9 GAP-9) against a
 * fake client: only the bank's no on a card setup whose first payment paid
 * a bill still running. Sample ids only.
 */
import { cardRefusedOf, planNowOf } from "./next-bill";

const NOW = new Date("2030-06-20T06:00:00Z");

function db(
    last: {
        status: string;
        method: string;
        failureReason: string | null;
        setupBillId: string | null;
    } | null,
    bill: { status: string; cycleEnd: Date } | null = {
        status: "PAID",
        cycleEnd: new Date("2030-07-16T00:00:00Z"),
    },
) {
    return {
        sarohMandate: { findFirst: jest.fn().mockResolvedValue(last) },
        sarohBill: { findUnique: jest.fn().mockResolvedValue(bill) },
    } as unknown as Parameters<typeof cardRefusedOf>[0];
}

const rejected = {
    status: "FAILED",
    method: "CARD",
    failureReason: "token_rejected",
    setupBillId: "bill_1",
};

describe("cardRefusedOf (F2)", () => {
    it("a card the bank rejected after paying this cycle's bill", async () => {
        await expect(cardRefusedOf(db(rejected), "org_1", NOW)).resolves.toBe(
            true,
        );
    });

    it("not for UPI, nor a setup Saroh let go (replaced, abandoned, expired)", async () => {
        await expect(
            cardRefusedOf(db({ ...rejected, method: "UPI" }), "org_1", NOW),
        ).resolves.toBe(false);
        for (const failureReason of [
            "setup_abandoned",
            "setup_replaced",
            "setup_expired",
        ]) {
            await expect(
                cardRefusedOf(db({ ...rejected, failureReason }), "org_1", NOW),
            ).resolves.toBe(false);
        }
    });

    it("not when the last setup isn't a failure, or nothing was paid with it", async () => {
        await expect(
            cardRefusedOf(
                db({ ...rejected, status: "CANCELLED" }),
                "org_1",
                NOW,
            ),
        ).resolves.toBe(false);
        await expect(
            cardRefusedOf(db({ ...rejected, setupBillId: null }), "org_1", NOW),
        ).resolves.toBe(false);
        await expect(cardRefusedOf(db(null), "org_1", NOW)).resolves.toBe(
            false,
        );
    });

    it("not once the paid cycle has ended, nor for a bill never paid", async () => {
        await expect(
            cardRefusedOf(
                db(rejected, {
                    status: "PAID",
                    cycleEnd: new Date("2030-06-16T00:00:00Z"),
                }),
                "org_1",
                NOW,
            ),
        ).resolves.toBe(false);
        await expect(
            cardRefusedOf(
                db(rejected, {
                    status: "EXPIRED",
                    cycleEnd: new Date("2030-07-16T00:00:00Z"),
                }),
                "org_1",
                NOW,
            ),
        ).resolves.toBe(false);
    });
});

describe("planNowOf", () => {
    const paidWith = (bill: unknown) =>
        ({
            sarohBill: {
                findFirst: jest.fn().mockResolvedValue(bill ? { bill } : null),
            },
        }) as unknown as Parameters<typeof planNowOf>[0];

    it("is null with no paid bill for the running cycle, or one it can't read", async () => {
        await expect(
            planNowOf(paidWith(null), "org_1", NOW),
        ).resolves.toBeNull();
        await expect(
            planNowOf(paidWith({ lines: "nope" }), "org_1", NOW),
        ).resolves.toBeNull();
    });

    it("asks for the paid plan bill whose cycle holds today, the latest first", async () => {
        const db = paidWith(null);
        await planNowOf(db, "org_1", NOW);
        expect(
            (db.sarohBill.findFirst as jest.Mock).mock.calls[0][0],
        ).toMatchObject({
            where: {
                organizationId: "org_1",
                stream: "PLAN",
                status: "PAID",
                cycleStart: { lte: NOW },
                cycleEnd: { gt: NOW },
            },
            orderBy: [{ cycleStart: "desc" }, { createdAt: "desc" }],
        });
    });
});
