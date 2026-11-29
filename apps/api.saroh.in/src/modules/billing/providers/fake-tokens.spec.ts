import { BillingProviderError } from "./billing-provider.port";
import { FakeBillingTokens, fakeReturnSignature } from "./fake-tokens";
import { FakeBillingProvider } from "./fake.provider";
import { BillingTokenError } from "./razorpay-tokens";

const ORG = "cmorg01";
const BILL = "cmbill01";
const NOW = new Date("2026-11-29T00:00:00Z");
const HOUR = 60 * 60 * 1000;

function setupInput(method: "UPI" | "CARD" = "UPI") {
    return {
        organizationId: ORG,
        purpose: { billId: BILL, attempt: 1 },
        method,
        providerCustomerId: "cust_given",
        customerPhone: method === "CARD" ? "+919000000000" : null,
        firstAmountPaise: 9_824,
        maxAmountPaise: 20_000,
        startAt: new Date(NOW.getTime() + 30 * 24 * HOUR),
        description: "Saroh Sample plan",
    };
}

/** A token set up and approved, ready to charge. */
async function activeToken(fake: FakeBillingTokens, method: "UPI" | "CARD") {
    const setup = await fake.createSetup(setupInput(method));
    const approved = fake.merchant.authorise(setup.setupOrderId);
    return approved.providerMandateId!;
}

function prepInput(tokenId: string, method: "UPI" | "CARD") {
    return {
        organizationId: ORG,
        billId: BILL,
        attempt: 2,
        providerTokenId: tokenId,
        providerCustomerId: "cust_given",
        method,
        amountPaise: 9_824,
        maxAmountPaise: 20_000,
        debitAt: new Date(NOW.getTime() + 26 * HOUR),
    };
}

let fake: FakeBillingTokens;
beforeEach(() => {
    fake = new FakeBillingTokens();
    fake.merchant.now = () => NOW;
});

describe("FakeBillingTokens", () => {
    it("is FakeBillingProvider.tokens", () => {
        expect(new FakeBillingProvider().tokens).toBeInstanceOf(
            FakeBillingTokens,
        );
    });

    it("sets up on the given customer, by the bill's receipt, and records the call", async () => {
        const setup = await fake.createSetup(setupInput());
        expect(setup.providerCustomerId).toBe("cust_given");
        expect(setup.clientParams).toMatchObject({
            razorpayCustomerId: "cust_given",
            recurring: true,
            method: "upi",
        });
        expect(fake.calls[0].op).toBe("createSetup");
        expect(
            fake.merchant.mandateSetups.get(setup.setupOrderId),
        ).toMatchObject({ reference: `sb_${BILL}_1` });
        const token = await fake.getToken({
            organizationId: ORG,
            providerCustomerId: "cust_given",
            providerTokenId: null,
            setupOrderId: setup.setupOrderId,
        });
        expect(token.status).toBe("PENDING");
    });

    it("prepare by notice mode: UPI ORDER waits for its notice, CARD NONE is chargeable now", async () => {
        const upi = await activeToken(fake, "UPI");
        const prepared = await fake.prepareCharge(prepInput(upi, "UPI"));
        expect(prepared.notice).toBe("ORDER");
        expect(prepared.notificationStatus).toBe("PENDING");

        const fake2 = new FakeBillingTokens();
        fake2.merchant.now = () => NOW;
        const card = await activeToken(fake2, "CARD");
        const now = await fake2.prepareCharge(prepInput(card, "CARD"));
        expect(now.notice).toBe("NONE");
        expect(now.notificationStatus).toBe("NOT_NEEDED");
        await expect(
            fake2.charge({
                ...prepInput(card, "CARD"),
                providerOrderId: now.providerOrderId,
            }),
        ).resolves.toMatchObject({ status: "PENDING" });
    });

    it("flipping noticeMode flips the merchant fake's pre-debit methods", async () => {
        fake.noticeMode = { UPI: "NONE", CARD: "ORDER" };
        const upi = await activeToken(fake, "UPI");
        const prepared = await fake.prepareCharge(prepInput(upi, "UPI"));
        expect(prepared.notice).toBe("NONE");
        expect(prepared.notificationStatus).toBe("NOT_NEEDED");
        expect(fake.merchant.preDebitMethods.has("UPI")).toBe(false);
    });

    it("a charge before debitAfter is NOT_YET; after the notice and the time, it debits", async () => {
        const upi = await activeToken(fake, "UPI");
        const prepared = await fake.prepareCharge(prepInput(upi, "UPI"));
        const charge = {
            ...prepInput(upi, "UPI"),
            providerOrderId: prepared.providerOrderId,
        };
        await expect(fake.charge(charge)).resolves.toEqual({
            status: "NOT_YET",
            providerPaymentId: null,
        });
        fake.merchant.settlePreDebit(prepared.providerOrderId, "DELIVERED");
        fake.merchant.now = () => new Date(NOW.getTime() + 27 * HOUR);
        const debit = await fake.charge(charge);
        expect(debit.status).toBe("PENDING");
        fake.merchant.answerCharge(prepared.providerOrderId, "SUCCEEDED");
        await expect(
            fake.findCharge({
                organizationId: ORG,
                providerOrderId: prepared.providerOrderId,
            }),
        ).resolves.toMatchObject({ status: "SUCCEEDED", amountPaise: 9_824 });
    });

    it("failNext queues REFUSED, UNKNOWN, NOT_YET and ABOVE_LIMIT", async () => {
        fake.failNext("createBillOrder", "REFUSED");
        fake.failNext("createBillOrder", "UNKNOWN");
        fake.failNext("charge", "NOT_YET");
        fake.failNext("prepareCharge", "ABOVE_LIMIT");
        const order = {
            organizationId: ORG,
            billId: BILL,
            attempt: 1,
            amountPaise: 9_824,
            currency: "INR",
        };
        await expect(fake.createBillOrder(order)).rejects.toMatchObject({
            kind: "REFUSED",
        });
        await expect(fake.createBillOrder(order)).rejects.toMatchObject({
            kind: "UNKNOWN",
        });
        await expect(
            fake.charge({
                ...prepInput("t", "UPI"),
                providerOrderId: "o",
            }),
        ).resolves.toEqual({ status: "NOT_YET", providerPaymentId: null });
        const err = await fake
            .prepareCharge(prepInput("t", "UPI"))
            .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(BillingTokenError);
        expect((err as BillingTokenError).aboveLimit).toBe(true);
    });

    it("a bill order is idempotent by receipt", async () => {
        const order = {
            organizationId: ORG,
            billId: BILL,
            attempt: 1,
            amountPaise: 9_824,
            currency: "USD",
        };
        const a = await fake.createBillOrder(order);
        const b = await fake.createBillOrder(order);
        expect(a).toEqual(b);
        expect(fake.orders.size).toBe(1);
    });

    it("flag off refuses the gated calls only", async () => {
        fake.flagOn = false;
        await expect(fake.createSetup(setupInput())).rejects.toBeInstanceOf(
            BillingProviderError,
        );
        // Not the flag: the fake's "no such order".
        await expect(
            fake.findCharge({ organizationId: ORG, providerOrderId: "none" }),
        ).rejects.not.toMatchObject({
            message: "Saroh billing by token is off",
        });
    });

    it("verifyReturn checks the fixed HMAC", async () => {
        const signature = fakeReturnSignature("order_1", "pay_1");
        await expect(
            fake.verifyReturn({
                providerOrderId: "order_1",
                providerPaymentId: "pay_1",
                signature,
            }),
        ).resolves.toBe(true);
        await expect(
            fake.verifyReturn({
                providerOrderId: "order_1",
                providerPaymentId: "pay_2",
                signature,
            }),
        ).resolves.toBe(false);
        await expect(
            fake.verifyReturn({
                providerOrderId: "order_1",
                providerPaymentId: "pay_1",
                signature: "zz".repeat(32),
            }),
        ).resolves.toBe(false);
    });

    it("pay: findCharge on a setup or bill order says what the customer did; unpaid is NONE", async () => {
        const setup = await fake.createSetup(setupInput());
        const order = await fake.createBillOrder({
            organizationId: ORG,
            billId: BILL,
            attempt: 2,
            amountPaise: 7_832,
            currency: "INR",
        });
        const find = (providerOrderId: string) =>
            fake.findCharge({ organizationId: ORG, providerOrderId });
        await expect(find(setup.setupOrderId)).resolves.toMatchObject({
            status: "NONE",
        });
        await expect(find(order.providerOrderId)).resolves.toMatchObject({
            status: "NONE",
        });
        fake.pay(order.providerOrderId, "pay_1", 7_832);
        await expect(find(order.providerOrderId)).resolves.toEqual({
            status: "SUCCEEDED",
            providerPaymentId: "pay_1",
            amountPaise: 7_832,
            currency: "INR",
        });
    });
});
