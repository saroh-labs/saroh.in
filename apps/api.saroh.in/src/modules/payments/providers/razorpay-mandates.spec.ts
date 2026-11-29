// Network-free: `fetch` is replaced per test and answers with the shapes
// the D11 spike recorded in Razorpay test mode, so every call's request
// and how each answer is read are asserted without a live call (D19).
import {
    authCustomer,
    authLink,
    authOrder,
    authPayment,
    cardToken,
    chargeOrder,
    emandateToken,
    RZP,
    token,
} from "../../../../test/fixtures/razorpay-recurring";
import { FlagKey } from "../../feature-flags/flags";
import type { MandateMethod } from "./provider.port";
import { MandateCallError, supportsMandates } from "./provider.port";
import { RazorpayMandates } from "./razorpay-mandates";
import { RazorpayProvider } from "./razorpay.provider";

const CREDS = { keyId: "rzp_test_key", keySecret: "rzp_test_secret_value" };
const mandates = new RazorpayProvider().mandates;

const fetchMock = jest.fn();
beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
});

/**
 * A fetch that never answers on its own, as a provider that hangs does: it
 * gives up only when the call's own signal aborts, as the real fetch does.
 * `AbortSignal.timeout` is shortened so the test needn't wait 15 seconds,
 * and asked what it was given.
 */
function hangUntilAborted() {
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeout = jest
        .spyOn(AbortSignal, "timeout")
        .mockImplementation(() => realTimeout(20));
    fetchMock.mockImplementation(
        (_url: string, init?: RequestInit) =>
            new Promise((_resolve, reject) => {
                init?.signal?.addEventListener("abort", () =>
                    reject(init.signal?.reason),
                );
            }),
    );
    return timeout;
}

afterEach(() => {
    jest.restoreAllMocks();
});

function answer(status: number, body: unknown = {}) {
    return Promise.resolve(
        new Response(JSON.stringify(body), {
            status,
            headers: { "Content-Type": "application/json" },
        }),
    );
}

function refusal(status: number, reason: string, description = "") {
    return answer(status, {
        error: {
            code: "BAD_REQUEST_ERROR",
            description,
            source: "business",
            step: "payment_initiation",
            reason,
        },
    });
}

function call(n: number): { url: string; method: string; body: unknown } {
    const [url, init] = fetchMock.mock.calls[n] as [string, RequestInit];
    return {
        url,
        method: init.method ?? "GET",
        body: init.body ? JSON.parse(init.body as string) : undefined,
    };
}

async function outcome(p: Promise<unknown>) {
    const err = await p.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MandateCallError);
    return err as MandateCallError;
}

const SETUP = {
    reference: "cmmandate000000000000001",
    method: "UPI" as MandateMethod,
    customer: {
        name: "Asha Rao",
        email: "asha@example.in",
        phone: "+919000090000",
    },
    firstAmountCents: 100,
    maxAmountCents: 180_000,
    currency: "INR",
    frequency: "AS_PRESENTED" as const,
    expiresAt: new Date("2036-09-29T00:00:00Z"),
    setupExpiresAt: new Date("2026-09-30T00:00:00Z"),
    description: "Autopay for Monthly",
    credentials: CREDS,
};

describe("Razorpay takes autopay, behind its rollout flag", () => {
    it("has the capability, gated on RAZORPAY_AUTOPAY", () => {
        const provider = new RazorpayProvider();
        expect(supportsMandates(provider)).toBe(true);
        expect(provider.mandates.rolloutFlag).toBe(FlagKey.RAZORPAY_AUTOPAY);
    });

    it("offers the three methods the account took (no NACH), with no call", async () => {
        await expect(
            mandates.mandateMethods({ credentials: CREDS }),
        ).resolves.toEqual(["UPI", "CARD", "EMANDATE"]);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("says UPI and card authorise for at least ₹1, eMandate for 0 (the D12B check)", () => {
        expect(mandates.authorisationMinimumCents).toEqual({
            UPI: 100,
            CARD: 100,
        });
        expect(mandates.authorisationMinimumCents?.EMANDATE).toBeUndefined();
    });
});

describe("createSetup: in the site's window (CHECKOUT, the default)", () => {
    function answers(order: Record<string, unknown> = {}) {
        fetchMock
            .mockReturnValueOnce(answer(200, authCustomer()))
            .mockReturnValueOnce(answer(200, authOrder(order)));
    }

    it("makes the customer, then the authorisation order the invoice is paid on", async () => {
        answers();

        const result = await mandates.createSetup({
            ...SETUP,
            firstAmountCents: 250_000,
            returnUrl: "https://pulse.saroh.app/autopay?pay=t",
        });

        const customer = call(0);
        expect(customer.url).toBe("https://api.razorpay.com/v1/customers");
        expect(customer.method).toBe("POST");
        expect(customer.body).toEqual({
            name: "Asha Rao",
            email: "asha@example.in",
            contact: "+919000090000",
            fail_existing: "0",
        });
        const order = call(1);
        expect(order.url).toBe("https://api.razorpay.com/v1/orders");
        expect(order.method).toBe("POST");
        expect(order.body).toEqual({
            amount: 250_000,
            currency: "INR",
            customer_id: RZP.customerId,
            method: "upi",
            receipt: SETUP.reference,
            payment_capture: true,
            notes: { saroh_mandate_id: SETUP.reference },
            token: {
                max_amount: 180_000,
                expire_at: 2106259200,
                frequency: "as_presented",
            },
        });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(result).toEqual({
            providerCustomerId: RZP.customerId,
            setupReference: RZP.authOrderId,
            authorisationUrl: null,
            clientParams: {
                razorpayOrderId: RZP.authOrderId,
                razorpayCustomerId: RZP.customerId,
                recurring: true,
                method: "upi",
                callbackUrl: "https://pulse.saroh.app/autopay?pay=t",
            },
        });
    });

    it("card takes the frequency; eMandate is for 0 and its token takes none", async () => {
        answers();
        await mandates.createSetup({ ...SETUP, method: "CARD" });
        expect(call(1).body).toMatchObject({
            method: "card",
            amount: 100,
            token: { frequency: "as_presented" },
        });

        answers({ method: "emandate", amount: 0 });
        await mandates.createSetup({
            ...SETUP,
            method: "EMANDATE",
            firstAmountCents: 0,
        });
        const body = call(3).body as { amount: number; token: object };
        expect(body).toMatchObject({ method: "emandate", amount: 0 });
        expect(body.token).not.toHaveProperty("frequency");
    });

    it("no return page: no callbackUrl", async () => {
        answers();
        const result = await mandates.createSetup(SETUP);
        expect(result.clientParams).not.toHaveProperty("callbackUrl");
    });

    it("a ₹0 UPI authorisation Razorpay refuses is REFUSED (the caller says so)", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, authCustomer()))
            .mockReturnValueOnce(
                refusal(400, "input_validation_failed", "amount too low"),
            );
        const err = await outcome(
            mandates.createSetup({ ...SETUP, firstAmountCents: 0 }),
        );
        expect(err.outcome).toBe("REFUSED");
        expect(err.message).not.toContain("amount too low");
    });

    it("a yes that names no customer, or no order, is UNKNOWN", async () => {
        fetchMock.mockReturnValueOnce(answer(200, {}));
        expect((await outcome(mandates.createSetup(SETUP))).outcome).toBe(
            "UNKNOWN",
        );
        fetchMock
            .mockReturnValueOnce(answer(200, authCustomer()))
            .mockReturnValueOnce(answer(200, { status: "created" }));
        expect((await outcome(mandates.createSetup(SETUP))).outcome).toBe(
            "UNKNOWN",
        );
    });
});

describe("createSetup: a hosted link (HOSTED_LINK)", () => {
    const LINK = { ...SETUP, handoff: "HOSTED_LINK" as const };

    it("makes a registration link for the picked method and hands back its page", async () => {
        fetchMock.mockReturnValue(answer(200, authLink()));

        const result = await mandates.createSetup(LINK);

        const sent = call(0);
        expect(sent.url).toBe(
            "https://api.razorpay.com/v1/subscription_registration/auth_links",
        );
        expect(sent.method).toBe("POST");
        expect(sent.body).toEqual({
            customer: {
                name: "Asha Rao",
                email: "asha@example.in",
                contact: "+919000090000",
            },
            type: "link",
            amount: 100,
            currency: "INR",
            description: "Autopay for Monthly",
            receipt: SETUP.reference,
            expire_by: 1790726400,
            sms_notify: false,
            email_notify: false,
            subscription_registration: {
                method: "upi",
                max_amount: 180_000,
                expire_at: 2106259200,
                frequency: "as_presented",
            },
            notes: { saroh_mandate_id: SETUP.reference },
        });
        expect(result).toEqual({
            providerCustomerId: RZP.customerId,
            setupReference: RZP.linkId,
            // Its payment is made on the link's order (D12B's check).
            paymentReference: RZP.authOrderId,
            authorisationUrl: "https://rzp.io/i/d11spike",
            clientParams: {
                razorpayOrderId: RZP.authOrderId,
                razorpayCustomerId: RZP.customerId,
                recurring: true,
                method: "upi",
            },
        });
    });

    it("hands the return page to a window on the link's order, never to the link", async () => {
        fetchMock.mockReturnValue(answer(200, authLink()));
        const result = await mandates.createSetup({
            ...LINK,
            returnUrl: "https://pulse.saroh.app/autopay?pay=t",
        });
        expect(call(0).body).not.toHaveProperty("callback_url");
        expect(result.clientParams.callbackUrl).toBe(
            "https://pulse.saroh.app/autopay?pay=t",
        );
    });

    it.each([
        ["CARD", "card"],
        ["EMANDATE", "emandate"],
    ] as const)("sends %s as Razorpay's %s", async (method, sentAs) => {
        fetchMock.mockReturnValue(answer(200, authLink()));
        await mandates.createSetup({
            ...LINK,
            method,
            firstAmountCents: method === "EMANDATE" ? 0 : 100,
        });
        const body = call(0).body as {
            amount: number;
            subscription_registration: { method: string };
        };
        expect(body.subscription_registration.method).toBe(sentAs);
    });

    it("leaves out a customer's missing email and phone", async () => {
        fetchMock.mockReturnValue(answer(200, authLink()));
        await mandates.createSetup({
            ...LINK,
            customer: { name: "Asha", email: null, phone: null },
        });
        expect((call(0).body as { customer: unknown }).customer).toEqual({
            name: "Asha",
        });
    });

    it("a 400 is REFUSED, and the error carries no body prose or credential", async () => {
        fetchMock.mockReturnValue(
            refusal(400, "input_validation_failed", "asha@example.in is bad"),
        );
        const err = await outcome(mandates.createSetup(LINK));
        expect(err.outcome).toBe("REFUSED");
        expect(err.message).toBe(
            "Razorpay set-up failed (HTTP 400, input_validation_failed)",
        );
        expect(err.message).not.toContain("asha");
        expect(err.message).not.toContain(CREDS.keySecret);
    });

    it("a network error, 5xx or 429 is UNKNOWN", async () => {
        fetchMock.mockRejectedValueOnce(new Error("socket hang up"));
        expect((await outcome(mandates.createSetup(LINK))).outcome).toBe(
            "UNKNOWN",
        );
        fetchMock.mockReturnValueOnce(answer(502));
        expect((await outcome(mandates.createSetup(LINK))).outcome).toBe(
            "UNKNOWN",
        );
        fetchMock.mockReturnValueOnce(answer(429));
        expect((await outcome(mandates.createSetup(LINK))).outcome).toBe(
            "UNKNOWN",
        );
    });

    it("a yes that names no link is UNKNOWN (it may exist)", async () => {
        fetchMock.mockReturnValue(answer(200, { status: "issued" }));
        expect((await outcome(mandates.createSetup(LINK))).outcome).toBe(
            "UNKNOWN",
        );
    });
});

describe("get", () => {
    const BY_TOKEN = {
        providerMandateId: RZP.tokenId,
        providerCustomerId: RZP.customerId,
        setupReference: RZP.linkId,
        credentials: CREDS,
    };

    it("reads the token: ACTIVE, UPI, a masked handle and never the full VPA", async () => {
        fetchMock.mockReturnValue(answer(200, token("confirmed")));

        const mandate = await mandates.get(BY_TOKEN);

        expect(call(0).url).toBe(
            `https://api.razorpay.com/v1/customers/${RZP.customerId}/tokens/${RZP.tokenId}`,
        );
        expect(mandate).toEqual({
            status: "ACTIVE",
            providerMandateId: RZP.tokenId,
            providerCustomerId: RZP.customerId,
            method: "UPI",
            displayHint: "te•••@razorpay",
            maxAmountCents: 50000,
            expiresAt: new Date(2105000000 * 1000),
            failureReason: null,
        });
        expect(JSON.stringify(mandate)).not.toContain("test.user");
    });

    it("before a token is known, follows the paid link → payment → token", async () => {
        fetchMock
            .mockReturnValueOnce(
                answer(
                    200,
                    authLink({ status: "paid", payment_id: RZP.authPaymentId }),
                ),
            )
            .mockReturnValueOnce(answer(200, authPayment()))
            .mockReturnValueOnce(answer(200, token("confirmed")));

        const mandate = await mandates.get({
            ...BY_TOKEN,
            providerMandateId: null,
            providerCustomerId: null,
        });

        expect(call(0).url).toMatch(/\/invoices\/inv_ThhazWCLFlAZZ6$/);
        expect(call(1).url).toMatch(/\/payments\/pay_ThhcIcfvnSEKcM$/);
        expect(call(2).url).toMatch(
            /\/customers\/cust_ThhaxvYyvDmc6j\/tokens\/token_ThhcIlf7TwGA9c$/,
        );
        expect(mandate.status).toBe("ACTIVE");
        expect(mandate.providerMandateId).toBe(RZP.tokenId);
    });

    it("an in-page set-up: the order's payment that made a token → the token", async () => {
        fetchMock
            .mockReturnValueOnce(
                answer(200, {
                    entity: "collection",
                    count: 2,
                    items: [
                        authPayment({ id: "pay_failed1", status: "failed" }),
                        authPayment({ invoice_id: null }),
                    ],
                }),
            )
            .mockReturnValueOnce(answer(200, token("confirmed")));

        const mandate = await mandates.get({
            providerMandateId: null,
            providerCustomerId: null,
            setupReference: RZP.authOrderId,
            credentials: CREDS,
        });

        expect(call(0).url).toMatch(
            /\/orders\/order_ThhazXS1mGWn0o\/payments$/,
        );
        expect(call(1).url).toMatch(
            /\/customers\/cust_ThhaxvYyvDmc6j\/tokens\/token_ThhcIlf7TwGA9c$/,
        );
        expect(mandate).toMatchObject({
            status: "ACTIVE",
            providerMandateId: RZP.tokenId,
            providerCustomerId: RZP.customerId,
            // The authorisation's own payment: a lost ₹1 check capture is
            // recovered from it (D12B).
            setupPayment: {
                providerPaymentRef: RZP.authPaymentId,
                captured: true,
            },
        });
    });

    it("a captured check whose token isn't made yet: PENDING, with the payment", async () => {
        fetchMock.mockReturnValueOnce(
            answer(200, {
                count: 1,
                items: [authPayment({ invoice_id: null, token_id: null })],
            }),
        );
        const mandate = await mandates.get({
            providerMandateId: null,
            providerCustomerId: RZP.customerId,
            setupReference: RZP.authOrderId,
            credentials: CREDS,
        });
        expect(mandate).toMatchObject({
            status: "PENDING",
            setupPayment: {
                providerPaymentRef: RZP.authPaymentId,
                captured: true,
            },
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("an in-page set-up nobody has paid yet is PENDING", async () => {
        fetchMock.mockReturnValueOnce(answer(200, { count: 0, items: [] }));
        const mandate = await mandates.get({
            providerMandateId: null,
            providerCustomerId: RZP.customerId,
            setupReference: RZP.authOrderId,
            credentials: CREDS,
        });
        expect(mandate).toMatchObject({
            status: "PENDING",
            providerMandateId: null,
            providerCustomerId: RZP.customerId,
            setupPayment: null,
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("an unpaid link is PENDING; an expired one FAILED", async () => {
        fetchMock.mockReturnValueOnce(answer(200, authLink()));
        const unset = { ...BY_TOKEN, providerMandateId: null };
        expect((await mandates.get(unset)).status).toBe("PENDING");

        fetchMock.mockReturnValueOnce(
            answer(200, authLink({ status: "expired" })),
        );
        const lapsed = await mandates.get(unset);
        expect(lapsed.status).toBe("FAILED");
        expect(lapsed.failureReason).toBe("setup_expired");
    });

    it.each([
        ["initiated", "PENDING"],
        ["confirmed", "ACTIVE"],
        ["paused", "PAUSED"],
        ["cancelled", "CANCELLED"],
        ["rejected", "FAILED"],
    ] as const)("token %s → %s", async (status, expected) => {
        fetchMock.mockReturnValue(answer(200, token(status)));
        const mandate = await mandates.get(BY_TOKEN);
        expect(mandate.status).toBe(expected);
        if (status === "rejected") {
            expect(mandate.failureReason).toBe("mandate_rejected");
        }
    });

    it("a card shows its last four; an eMandate shows nothing of the account", async () => {
        fetchMock.mockReturnValueOnce(answer(200, cardToken()));
        const card = await mandates.get(BY_TOKEN);
        expect(card.method).toBe("CARD");
        expect(card.displayHint).toBe("•••• 1111");

        fetchMock.mockReturnValueOnce(answer(200, emandateToken()));
        const bank = await mandates.get(BY_TOKEN);
        expect(bank.method).toBe("EMANDATE");
        expect(bank.displayHint).toBeNull();
        expect(JSON.stringify(bank)).not.toContain("1121");
    });
});

describe("prepareCharge", () => {
    const PREP = {
        reference: "inv_cminvoice000000000001_1",
        providerMandateId: RZP.tokenId,
        providerCustomerId: RZP.customerId,
        method: "UPI" as MandateMethod,
        amountCents: 120000,
        currency: "INR",
        debitAt: new Date(1790093600 * 1000),
        credentials: CREDS,
    };

    it("UPI: looks for its order first, then makes one with the pre-debit notice", async () => {
        fetchMock
            .mockReturnValueOnce(
                answer(200, { entity: "collection", count: 0, items: [] }),
            )
            .mockReturnValueOnce(answer(200, chargeOrder("created")));

        const prepared = await mandates.prepareCharge(PREP);

        expect(call(0).url).toBe(
            "https://api.razorpay.com/v1/orders?receipt=inv_cminvoice000000000001_1&count=1",
        );
        expect(call(1)).toEqual({
            url: "https://api.razorpay.com/v1/orders",
            method: "POST",
            body: {
                amount: 120000,
                currency: "INR",
                receipt: PREP.reference,
                payment_capture: true,
                notes: { saroh_charge: PREP.reference },
                notification: {
                    token_id: RZP.tokenId,
                    payment_after: 1790093600,
                },
            },
        });
        expect(prepared).toEqual({
            providerIntentId: RZP.chargeOrderId,
            debitAfter: new Date(1790093600 * 1000),
            preDebitStatus: "PENDING",
            preDebitRef: RZP.notificationId,
        });
    });

    it("asked again, answers with the order it already made", async () => {
        fetchMock.mockReturnValueOnce(
            answer(200, {
                count: 1,
                items: [chargeOrder("delivered", { receipt: PREP.reference })],
            }),
        );
        const prepared = await mandates.prepareCharge(PREP);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(prepared.preDebitStatus).toBe("DELIVERED");
    });

    it("card and eMandate: no notice, chargeable now", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, chargeOrder(null)));
        const prepared = await mandates.prepareCharge({
            ...PREP,
            method: "CARD",
        });
        expect(call(1).body).not.toHaveProperty("notification");
        expect(prepared.preDebitStatus).toBe("NOT_NEEDED");
        expect(prepared.preDebitRef).toBeNull();
    });

    it("a debit sooner than 25 hours is REFUSED", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(
                refusal(
                    400,
                    "input_validation_failed",
                    "Debit can be attempted 25 hours after sending the pre-debit notification",
                ),
            );
        expect((await outcome(mandates.prepareCharge(PREP))).outcome).toBe(
            "REFUSED",
        );
    });
});

describe("getPreDebit", () => {
    it.each([
        ["created", "PENDING"],
        ["delivered", "DELIVERED"],
        ["failed", "FAILED"],
        [null, "NOT_NEEDED"],
    ] as const)("notice %s → %s", async (status, expected) => {
        fetchMock.mockReturnValue(answer(200, chargeOrder(status)));
        await expect(
            mandates.getPreDebit({
                providerIntentId: RZP.chargeOrderId,
                credentials: CREDS,
            }),
        ).resolves.toBe(expected);
        expect(call(0).url).toMatch(/\/orders\/order_ThhetE2QaddRHm$/);
    });
});

describe("charge", () => {
    const CHARGE = {
        reference: "inv_cminvoice000000000001_1",
        providerIntentId: RZP.chargeOrderId,
        providerMandateId: RZP.tokenId,
        providerCustomerId: RZP.customerId,
        amountCents: 120000,
        currency: "INR",
        credentials: CREDS,
    };

    it("asks for the debit on the order, with Razorpay's own customer details", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(
                answer(200, {
                    id: RZP.customerId,
                    email: "asha@example.in",
                    contact: "+919000090000",
                }),
            )
            .mockReturnValueOnce(
                answer(200, {
                    razorpay_payment_id: RZP.chargePaymentId,
                    razorpay_order_id: RZP.chargeOrderId,
                    razorpay_signature: "sig",
                }),
            );

        const result = await mandates.charge(CHARGE);

        expect(call(0).url).toMatch(
            /\/orders\/order_ThhetE2QaddRHm\/payments$/,
        );
        expect(call(1).url).toMatch(/\/customers\/cust_ThhaxvYyvDmc6j$/);
        expect(call(2)).toEqual({
            url: "https://api.razorpay.com/v1/payments/create/recurring",
            method: "POST",
            body: {
                email: "asha@example.in",
                contact: "+919000090000",
                amount: 120000,
                currency: "INR",
                order_id: RZP.chargeOrderId,
                customer_id: RZP.customerId,
                token: RZP.tokenId,
                recurring: true,
                notes: { saroh_charge: CHARGE.reference },
            },
        });
        expect(result).toEqual({
            providerPaymentRef: RZP.chargePaymentId,
            status: "PENDING",
        });
    });

    it("asked again for the same order, answers with the debit it made", async () => {
        fetchMock.mockReturnValueOnce(
            answer(200, {
                items: [
                    { id: "pay_old", status: "failed" },
                    { id: RZP.chargePaymentId, status: "captured" },
                ],
            }),
        );
        await expect(mandates.charge(CHARGE)).resolves.toEqual({
            providerPaymentRef: RZP.chargePaymentId,
            status: "SUCCEEDED",
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("before the notice is out: NOT_YET, nothing charged", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: RZP.customerId }))
            .mockReturnValueOnce(
                refusal(400, "pre_debit_notification_not_sent"),
            );
        expect((await outcome(mandates.charge(CHARGE))).outcome).toBe(
            "NOT_YET",
        );
    });

    it("above the mandate's limit: REFUSED", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: RZP.customerId }))
            .mockReturnValueOnce(
                refusal(400, "amount_exceeds_maximum_amount_allowed"),
            );
        expect((await outcome(mandates.charge(CHARGE))).outcome).toBe(
            "REFUSED",
        );
    });

    it("no answer to the debit: UNKNOWN (the retry asks the order first)", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: RZP.customerId }))
            .mockRejectedValueOnce(new Error("timeout"));
        expect((await outcome(mandates.charge(CHARGE))).outcome).toBe(
            "UNKNOWN",
        );
    });
});

describe("a mandate call Razorpay never answers (release review)", () => {
    it("gives up after 15 seconds and says UNKNOWN", async () => {
        const timeout = hangUntilAborted();
        const err = await outcome(
            mandates.getPreDebit({
                providerIntentId: "order_hangs",
                credentials: CREDS,
            }),
        );
        expect(err.outcome).toBe("UNKNOWN");
        expect(err.message).toBe("Razorpay notice failed: network error");
        expect(timeout).toHaveBeenCalledWith(15_000);
    }, 2_000);

    it("a debit that never answers is UNKNOWN, asked once and never re-sent (code review)", async () => {
        const timeout = hangUntilAborted();
        // The order has no debit yet and the customer is found; then the
        // debit itself hangs.
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: RZP.customerId }));
        const CHARGE = {
            reference: "inv_cminvoice000000000001_1",
            providerIntentId: RZP.chargeOrderId,
            providerMandateId: RZP.tokenId,
            providerCustomerId: RZP.customerId,
            amountCents: 120000,
            currency: "INR",
            credentials: CREDS,
        };
        const err = await outcome(mandates.charge(CHARGE));
        // Unsure, so looked up later: never REFUSED, which would fail it.
        expect(err.outcome).toBe("UNKNOWN");
        const debits = fetchMock.mock.calls.filter(([url]) =>
            String(url).endsWith("/payments/create/recurring"),
        );
        expect(debits).toHaveLength(1);
        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(timeout).toHaveBeenCalledWith(15_000);
    }, 2_000);
});

describe("cancel", () => {
    const CANCEL = {
        providerMandateId: RZP.tokenId,
        providerCustomerId: RZP.customerId,
        credentials: CREDS,
    };

    it("PUTs the token's cancel, never DELETE", async () => {
        fetchMock.mockReturnValue(answer(200, token("cancelled")));
        await mandates.cancel(CANCEL);
        expect(call(0)).toEqual({
            url: `https://api.razorpay.com/v1/customers/${RZP.customerId}/tokens/${RZP.tokenId}/cancel`,
            method: "PUT",
            body: undefined,
        });
    });

    it("a refused cancel of a token already cancelled is a success", async () => {
        fetchMock
            .mockReturnValueOnce(refusal(400, "token_already_cancelled"))
            .mockReturnValueOnce(answer(200, token("cancelled")));
        await expect(mandates.cancel(CANCEL)).resolves.toBeUndefined();
        expect(call(1).method).toBe("GET");
    });

    it("a refused cancel of a live token stays REFUSED", async () => {
        fetchMock
            .mockReturnValueOnce(refusal(400, "invalid_state"))
            .mockReturnValueOnce(answer(200, token("confirmed")));
        expect((await outcome(mandates.cancel(CANCEL))).outcome).toBe(
            "REFUSED",
        );
    });

    it("no answer is UNKNOWN; no customer id is REFUSED without a call", async () => {
        fetchMock.mockReturnValueOnce(answer(503));
        expect((await outcome(mandates.cancel(CANCEL))).outcome).toBe(
            "UNKNOWN",
        );
        fetchMock.mockReset();
        expect(
            (
                await outcome(
                    mandates.cancel({ ...CANCEL, providerCustomerId: null }),
                )
            ).outcome,
        ).toBe("REFUSED");
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

// Saroh billing's token adapter (billing map U6) passes these optional
// fields; absent, every body is byte for byte what a merchant sent before.
describe("optional fields Saroh billing passes (merchant default unchanged)", () => {
    function rawBody(n: number): string {
        const [, init] = fetchMock.mock.calls[n] as [string, RequestInit];
        return init.body as string;
    }
    const DEFAULT_SETUP_ORDER = {
        amount: 100,
        currency: "INR",
        customer_id: RZP.customerId,
        method: "upi",
        receipt: SETUP.reference,
        payment_capture: true,
        notes: { saroh_mandate_id: SETUP.reference },
        token: {
            max_amount: 180_000,
            expire_at: 2106259200,
            frequency: "as_presented",
        },
    };
    function setupAnswers() {
        fetchMock
            .mockReturnValueOnce(answer(200, authCustomer()))
            .mockReturnValueOnce(answer(200, authOrder()));
    }

    it("startAt: the token's start_time; absent, none", async () => {
        setupAnswers();
        await mandates.createSetup(SETUP);
        expect(rawBody(1)).toBe(JSON.stringify(DEFAULT_SETUP_ORDER));

        fetchMock.mockReset();
        setupAnswers();
        await mandates.createSetup({
            ...SETUP,
            startAt: new Date(1790093600 * 1000),
        });
        expect(call(1).body).toMatchObject({
            token: { start_time: 1790093600 },
        });
    });

    it("providerCustomerId: no customer call, the order is on that customer", async () => {
        fetchMock.mockReturnValueOnce(answer(200, authOrder()));
        const result = await mandates.createSetup({
            ...SETUP,
            providerCustomerId: "cust_GivenAlready01",
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(call(0).url).toBe("https://api.razorpay.com/v1/orders");
        expect(call(0).body).toMatchObject({
            customer_id: "cust_GivenAlready01",
        });
        expect(result.providerCustomerId).toBe("cust_GivenAlready01");
    });

    it("receipt and notes replace the order's defaults", async () => {
        fetchMock.mockReturnValueOnce(answer(200, authOrder()));
        await mandates.createSetup({
            ...SETUP,
            providerCustomerId: RZP.customerId,
            receipt: "sb_cmbill_1",
            notes: { saroh_bill: "cmbill" },
        });
        expect(call(0).body).toMatchObject({
            receipt: "sb_cmbill_1",
            notes: { saroh_bill: "cmbill" },
        });
    });

    const PREP = {
        reference: "inv_cminvoice000000000001_1",
        providerMandateId: RZP.tokenId,
        providerCustomerId: RZP.customerId,
        method: "UPI" as MandateMethod,
        amountCents: 120000,
        currency: "INR",
        debitAt: new Date(1790093600 * 1000),
        credentials: CREDS,
    };
    function prepAnswers() {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, chargeOrder("created")));
    }

    it("prepare's default body is unchanged; notice NONE drops the notice on UPI, ORDER adds it on card", async () => {
        prepAnswers();
        await mandates.prepareCharge(PREP);
        expect(rawBody(1)).toBe(
            JSON.stringify({
                amount: 120000,
                currency: "INR",
                receipt: PREP.reference,
                payment_capture: true,
                notes: { saroh_charge: PREP.reference },
                notification: {
                    token_id: RZP.tokenId,
                    payment_after: 1790093600,
                },
            }),
        );

        fetchMock.mockReset();
        prepAnswers();
        await mandates.prepareCharge({ ...PREP, notice: "NONE" });
        expect(call(1).body).not.toHaveProperty("notification");

        fetchMock.mockReset();
        prepAnswers();
        await mandates.prepareCharge({
            ...PREP,
            method: "CARD",
            notice: "ORDER",
        });
        expect(call(1).body).toHaveProperty("notification");
    });

    it("prepare and charge take replacement notes", async () => {
        prepAnswers();
        await mandates.prepareCharge({ ...PREP, notes: { saroh_bill: "b" } });
        expect((call(1).body as { notes: unknown }).notes).toEqual({
            saroh_bill: "b",
        });

        fetchMock.mockReset();
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: RZP.customerId }))
            .mockReturnValueOnce(answer(200, { razorpay_payment_id: "pay_1" }));
        const charge = {
            reference: PREP.reference,
            providerIntentId: RZP.chargeOrderId,
            providerMandateId: RZP.tokenId,
            providerCustomerId: RZP.customerId,
            amountCents: 120000,
            currency: "INR",
            credentials: CREDS,
        };
        await mandates.charge(charge);
        expect((call(2).body as { notes: unknown }).notes).toEqual({
            saroh_charge: PREP.reference,
        });

        fetchMock.mockReset();
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: RZP.customerId }))
            .mockReturnValueOnce(answer(200, { razorpay_payment_id: "pay_1" }));
        await mandates.charge({ ...charge, notes: { saroh_bill: "b" } });
        expect((call(2).body as { notes: unknown }).notes).toEqual({
            saroh_bill: "b",
        });
    });

    it("a refusal carries Razorpay's reason code", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: RZP.customerId }))
            .mockReturnValueOnce(
                refusal(400, "amount_exceeds_maximum_amount_allowed"),
            );
        const err = await outcome(
            mandates.charge({
                reference: PREP.reference,
                providerIntentId: RZP.chargeOrderId,
                providerMandateId: RZP.tokenId,
                providerCustomerId: RZP.customerId,
                amountCents: 120000,
                currency: "INR",
                credentials: CREDS,
            }),
        );
        expect(err.reason).toBe("amount_exceeds_maximum_amount_allowed");
    });
});

describe("createOrder / findOrderByReceipt (a plain one-time order)", () => {
    const rp = new RazorpayMandates();
    const ORDER = {
        amountCents: 9824,
        currency: "INR",
        receipt: "sb_cmbill_1",
        notes: { saroh_bill: "cmbill" },
        credentials: CREDS,
    };

    it("looks for the receipt first, then makes the order captured on payment", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: "order_New0001" }));
        await expect(rp.createOrder(ORDER)).resolves.toEqual({
            providerOrderId: "order_New0001",
        });
        expect(call(0).url).toBe(
            "https://api.razorpay.com/v1/orders?receipt=sb_cmbill_1&count=1",
        );
        expect(call(1)).toEqual({
            url: "https://api.razorpay.com/v1/orders",
            method: "POST",
            body: {
                amount: 9824,
                currency: "INR",
                receipt: "sb_cmbill_1",
                payment_capture: true,
                notes: { saroh_bill: "cmbill" },
            },
        });
    });

    it("an order already made with the receipt is returned, none made", async () => {
        fetchMock.mockReturnValueOnce(
            answer(200, {
                items: [{ id: "order_Old0001", receipt: "sb_cmbill_1" }],
            }),
        );
        await expect(rp.createOrder(ORDER)).resolves.toEqual({
            providerOrderId: "order_Old0001",
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("findOrderByReceipt: null when none matches", async () => {
        fetchMock.mockReturnValueOnce(
            answer(200, { items: [{ id: "order_X", receipt: "other" }] }),
        );
        await expect(
            rp.findOrderByReceipt("sb_cmbill_1", CREDS),
        ).resolves.toBeNull();
    });
});
