/**
 * `billing.renewal.charge` (billing map U8): PREPARE's re-checks and
 * cutoff, DEBIT's one guarded claim, LOOK and `lookChargeOnce`, against a
 * real Postgres through the fake billing provider (no Razorpay call).
 * Sample catalogue only; integration project, and under TEST_RLS=on.
 */
import { prisma } from "@saroh/database";

import { sampleIndiaCatalog } from "../../../../test/fixtures/bill-catalog";
import type { TokenBusiness } from "../../../../test/fixtures/token-bills";
import { installCatalogue } from "../../../../test/fixtures/token-bills";
import type { RenewalWorld } from "../../../../test/fixtures/token-renewals";
import {
    chargeJobs,
    chargesFlag,
    ist,
    liveToken,
    monthlyOnTokens,
    RENEWAL,
    renewalBills,
    renewalWorld,
} from "../../../../test/fixtures/token-renewals";
import { TOKEN_RAZORPAY_RETRIES } from "./renewal-charge.job";

const VERSION = 821;
const T2 = ist("2030-07-14");
const AFTER = new Date(RENEWAL.getTime() + 60_000);
let rows: Map<string, string>;
let w: RenewalWorld;

beforeAll(async () => {
    rows = await installCatalogue(VERSION, sampleIndiaCatalog());
});

beforeEach(() => {
    w = renewalWorld();
});

/** A b business on a token, frozen at T-7 and charged at T-2: the CREATED charge. */
async function charged(method: "UPI" | "CARD" = "CARD", max = 20_000) {
    const b = await monthlyOnTokens(rows.get("b:month")!);
    const token = await liveToken(w, b, max, { method });
    await chargesFlag(b.organizationId, true);
    for (const now of [ist("2030-07-09", 1), T2]) {
        w.setNow(now);
        await w.sweep.sweep(now);
    }
    const [bill] = await renewalBills(b.organizationId);
    return { b, token, bill: bill!, charge: bill!.charges[0]! };
}

const chargeOf = (id: string) =>
    prisma.sarohCharge.findUniqueOrThrow({ where: { id } });
const billOf = (id: string) =>
    prisma.sarohBill.findUniqueOrThrow({ where: { id } });
const calls = (op: string) => w.fake.tokens.calls.filter((c) => c.op === op);

async function ordered(method: "UPI" | "CARD" = "CARD") {
    const made = await charged(method);
    await w.charges.prepare(made.charge.id, T2);
    return made;
}

describe("PREPARE (billing map U8)", () => {
    it.each([
        ["replaced", "AUTOPAY_OFF"],
        ["paused", "AUTOPAY_OFF"],
        ["below the amount", "ABOVE_TOKEN"],
    ] as const)(
        "the token %s: the bill to pay (%s), the charge abandoned, no order",
        async (how, reason) => {
            const { token, bill, charge } = await charged();
            await prisma.sarohMandate.update({
                where: { id: token.id },
                data:
                    how === "replaced"
                        ? {
                              isCurrent: false,
                              cancelRequestedAt: T2,
                              cancelReason: "REPLACED",
                          }
                        : how === "paused"
                          ? { status: "PAUSED" }
                          : { maxAmountPaise: 1_000 },
            });
            await w.charges.prepare(charge.id, T2);
            expect(await billOf(bill.id)).toMatchObject({
                collectBy: "PAY_LINK",
                payLinkReason: reason,
            });
            expect(await chargeOf(charge.id)).toMatchObject({
                status: "ABANDONED",
            });
            expect(calls("prepareCharge")).toEqual([]);
        },
    );

    it("past the cutoff: a bill to pay (FAILED) and the stuck line", async () => {
        const { bill, charge } = await charged();
        await w.charges.prepare(charge.id, ist("2030-07-15", 0));
        expect(await billOf(bill.id)).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "FAILED",
        });
        expect(calls("prepareCharge")).toEqual([]);
    });

    it("no answer twice, then an answer: one order (asked again by its receipt)", async () => {
        const { b, charge } = await charged("UPI");
        w.fake.tokens.failNext("prepareCharge", "UNKNOWN");
        await w.charges.prepare(charge.id, T2, 0);
        w.fake.tokens.failNext("prepareCharge", "UNKNOWN");
        await w.charges.prepare(charge.id, T2, 1);
        expect(
            (await chargeJobs(b.organizationId)).filter(
                (j) => j.step === "PREPARE",
            ),
        ).toHaveLength(3);
        await w.charges.prepare(charge.id, T2, 2);
        expect(await chargeOf(charge.id)).toMatchObject({ status: "ORDERED" });
        expect(w.fake.tokens.merchant.mandateCharges.size).toBe(1);
    });

    it("refused as above the token's limit: ABOVE_TOKEN", async () => {
        const { bill, charge } = await charged();
        w.fake.tokens.failNext("prepareCharge", "ABOVE_LIMIT");
        await w.charges.prepare(charge.id, T2);
        expect(await billOf(bill.id)).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "ABOVE_TOKEN",
        });
    });
});

describe("DEBIT (billing map U8)", () => {
    it.each([
        ["bill closed", "bill_closed"],
        ["cycle moved", "cycle_moved"],
        ["token not current", "not_current"],
        ["max below", "above_max"],
    ] as const)(
        "refused when the %s: no debit call, the charge abandoned",
        async (how) => {
            const { b, token, bill, charge } = await ordered();
            if (how === "bill closed") {
                await prisma.sarohBill.update({
                    where: { id: bill.id },
                    data: {
                        status: "VOID",
                        voidedAt: T2,
                        voidReason: "PLAN_ENDED",
                    },
                });
            } else if (how === "cycle moved") {
                await prisma.subscription.update({
                    where: { id: b.subscriptionId },
                    data: { currentPeriodEnd: ist("2030-08-16") },
                });
            } else if (how === "token not current") {
                await prisma.sarohMandate.update({
                    where: { id: token.id },
                    data: {
                        isCurrent: false,
                        cancelRequestedAt: T2,
                        cancelReason: "CUSTOMER",
                    },
                });
            } else {
                await prisma.sarohMandate.update({
                    where: { id: token.id },
                    data: { maxAmountPaise: 1_000 },
                });
            }
            await w.charges.debit(charge.id, AFTER);
            expect(calls("charge")).toEqual([]);
            expect(await chargeOf(charge.id)).toMatchObject({
                status: "ABANDONED",
            });
        },
    );

    it("NOT_YET: DEBIT again later, never a second order", async () => {
        const { b, charge } = await ordered("UPI");
        w.setNow(AFTER);
        await w.charges.debit(charge.id, AFTER);
        expect(await chargeOf(charge.id)).toMatchObject({ status: "ORDERED" });
        const again = (await chargeJobs(b.organizationId)).filter(
            (j) => j.step === "DEBIT",
        );
        expect(again.at(-1)?.runAt).toEqual(
            new Date(AFTER.getTime() + 60 * 60 * 1000),
        );
        expect(calls("prepareCharge")).toHaveLength(1);
    });

    it("with Razorpay's retries on, a failure before the renewal isn't final: LOOK at the renewal decides", async () => {
        TOKEN_RAZORPAY_RETRIES.CARD = true;
        try {
            const { b, bill, charge } = await ordered();
            const before = ist("2030-07-14", 12);
            w.setNow(before);
            await w.charges.debit(charge.id, before);
            const order = (await chargeOf(charge.id)).providerOrderId!;
            w.fake.tokens.merchant.answerCharge(order, "FAILED");
            expect(await w.charges.look(charge.id, before)).toBe("WAITING");
            expect(await billOf(bill.id)).toMatchObject({
                collectBy: "AUTOPAY",
            });
            const look = (await chargeJobs(b.organizationId)).filter(
                (j) => j.step === "LOOK",
            );
            expect(look.at(-1)?.runAt).toEqual(RENEWAL);
            expect(await w.charges.look(charge.id, AFTER)).toBe("FAILED");
            expect(await billOf(bill.id)).toMatchObject({
                payLinkReason: "FAILED",
            });
        } finally {
            TOKEN_RAZORPAY_RETRIES.CARD = false;
        }
    });
});

describe("LOOK (billing map U8)", () => {
    async function debiting(): Promise<{
        b: TokenBusiness;
        billId: string;
        chargeId: string;
        order: string;
    }> {
        const { b, bill, charge } = await ordered();
        w.setNow(AFTER);
        await w.charges.debit(charge.id, AFTER);
        const order = (await chargeOf(charge.id)).providerOrderId!;
        return { b, billId: bill.id, chargeId: charge.id, order };
    }

    it("a captured charge applies once; again, nothing", async () => {
        const { billId, chargeId, order } = await debiting();
        w.fake.tokens.merchant.answerCharge(order, "SUCCEEDED");
        expect(await w.charges.lookChargeOnce(chargeId, AFTER)).toBe(
            "CAPTURED",
        );
        expect(await w.charges.lookChargeOnce(chargeId, AFTER)).toBe("NONE");
        expect(await prisma.sarohInvoice.count({ where: { billId } })).toBe(1);
    });

    it("unresolved after its last look: saroh_charge_outcome_unknown, once across two runs", async () => {
        const { b, chargeId } = await debiting();
        await w.charges.look(chargeId, AFTER, 15);
        await w.charges.look(chargeId, AFTER, 15);
        expect(await chargeOf(chargeId)).toMatchObject({ status: "DEBITING" });
        expect(
            await prisma.billingAction.count({
                where: {
                    organizationId: b.organizationId,
                    code: "saroh_charge_outcome_unknown",
                },
            }),
        ).toBe(1);
    });
});
