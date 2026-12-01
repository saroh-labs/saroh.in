// Network-free: `fetch` is replaced per test (as razorpay-mandates.spec.ts
// does) and answers with hand-written shapes; amounts are sample figures.
import { createHmac } from "node:crypto";

import { FlagKey } from "../../feature-flags/flags";
import { BillingProviderError } from "./billing-provider.port";
import * as secrets from "./platform-secrets";
import {
    BillingTokenError,
    CARD_NEEDS_PHONE,
    mandateCheckKey,
    SarohRazorpayTokens,
    TOKEN_LIFETIME_YEARS,
    TOKEN_NOTICE_MODE,
} from "./razorpay-tokens";

const KEY_ID = "rzp_test_samplekey";
const KEY_SECRET = "sample_platform_secret";
const ORG = "cmorg0000000000000000001";
const BILL = "cmbill000000000000000001";
const CUST = "cust_Sample00000001";
const TOKEN = "token_Sample0000001";
const ORDER = "order_Sample0000001";
const START = new Date("2026-12-29T00:00:00Z");
const DEBIT_AT = new Date("2026-12-30T06:00:00Z");

const fetchMock = jest.fn();
let flags: { isEnabled: jest.Mock };
let tokens: SarohRazorpayTokens;
const savedEnv = { ...globalThis.process.env };

beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
    globalThis.process.env.SAROH_RAZORPAY_KEY_ID = KEY_ID;
    globalThis.process.env.SAROH_RAZORPAY_KEY_SECRET = KEY_SECRET;
    flags = { isEnabled: jest.fn().mockResolvedValue(true) };
    tokens = new SarohRazorpayTokens(
        flags,
        undefined,
        () => new Date("2026-11-29T00:00:00Z"),
    );
});

afterEach(() => {
    jest.restoreAllMocks();
    globalThis.process.env = { ...savedEnv };
});

function answer(status: number, body: unknown = {}) {
    return Promise.resolve(
        new Response(JSON.stringify(body), {
            status,
            headers: { "Content-Type": "application/json" },
        }),
    );
}

function refusal(status: number, reason: string) {
    return answer(status, {
        error: { code: "BAD_REQUEST_ERROR", description: "prose", reason },
    });
}

function call(n: number): { url: string; method: string; body: any } {
    const [url, init] = fetchMock.mock.calls[n] as [string, RequestInit];
    return {
        url,
        method: init.method ?? "GET",
        body: init.body ? JSON.parse(init.body as string) : undefined,
    };
}

function allCalls() {
    return fetchMock.mock.calls.map((_, n) => call(n));
}

async function failure(p: Promise<unknown>) {
    const err = await p.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BillingProviderError);
    return err as BillingTokenError;
}

const SETUP = {
    organizationId: ORG,
    purpose: { billId: BILL, attempt: 1 },
    method: "UPI" as const,
    providerCustomerId: CUST,
    customerPhone: null,
    firstAmountPaise: 9_824,
    maxAmountPaise: 20_000,
    startAt: START,
    description: "Saroh Sample plan",
};

const PREP = {
    organizationId: ORG,
    billId: BILL,
    attempt: 1,
    providerTokenId: TOKEN,
    providerCustomerId: CUST,
    method: "UPI" as const,
    amountPaise: 9_824,
    maxAmountPaise: 20_000,
    debitAt: DEBIT_AT,
};

const CHARGE = {
    organizationId: ORG,
    billId: BILL,
    attempt: 1,
    providerOrderId: ORDER,
    providerTokenId: TOKEN,
    providerCustomerId: CUST,
    amountPaise: 9_824,
    maxAmountPaise: 20_000,
};

const NOTE_KEYS = new Set(["saroh_bill", "saroh_mandate"]);
function notesClosed() {
    for (const { body } of allCalls()) {
        if (body?.notes) {
            for (const key of Object.keys(body.notes)) {
                expect(NOTE_KEYS.has(key)).toBe(true);
            }
            expect(Object.keys(body.notes)).toHaveLength(1);
        }
    }
}

describe("createSetup", () => {
    it("makes the authorisation order on the given customer: no customer call", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: ORDER }));

        const result = await tokens.createSetup(SETUP);

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(allCalls().some((c) => c.url.endsWith("/customers"))).toBe(
            false,
        );
        const order = call(1);
        expect(order.url).toBe("https://api.razorpay.com/v1/orders");
        expect(order.body).toEqual({
            amount: 9_824,
            currency: "INR",
            customer_id: CUST,
            method: "upi",
            receipt: `sb_${BILL}_1`,
            payment_capture: true,
            notes: { saroh_bill: BILL },
            token: {
                max_amount: 20_000,
                start_time: START.getTime() / 1000,
                expire_at: new Date("2036-12-29T00:00:00Z").getTime() / 1000,
                frequency: "monthly",
            },
        });
        expect(TOKEN_LIFETIME_YEARS).toBe(10);
        expect(result).toEqual({
            setupOrderId: ORDER,
            providerCustomerId: CUST,
            clientParams: {
                razorpayOrderId: ORDER,
                razorpayCustomerId: CUST,
                recurring: true,
                method: "upi",
            },
        });
        // Platform keys, never a merchant's.
        const [, init] = fetchMock.mock.calls[1] as [string, RequestInit];
        expect((init.headers as Record<string, string>).Authorization).toBe(
            `Basic ${Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString("base64")}`,
        );
        notesClosed();
    });

    it("the ₹1 check: amount 100, receipt sm_…, notes { saroh_mandate }", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: ORDER }));
        await tokens.createSetup({
            ...SETUP,
            purpose: { mandateId: "cmmandate01" },
            firstAmountPaise: 100,
        });
        expect(call(1).body).toMatchObject({
            amount: 100,
            receipt: "sm_cmmandate01",
            notes: { saroh_mandate: "cmmandate01" },
        });
        expect(call(1).body.notes).toEqual({ saroh_mandate: "cmmandate01" });
        expect(mandateCheckKey("cmmandate01")).toBe("sm_cmmandate01");
    });

    it("a card setup sends no start_time (Razorpay refuses it on cards)", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: ORDER }));
        await tokens.createSetup({
            ...SETUP,
            method: "CARD",
            customerPhone: "9000000000",
        });
        expect(call(1).body.method).toBe("card");
        expect(call(1).body.token).toEqual({
            max_amount: 20_000,
            expire_at: new Date("2036-12-29T00:00:00Z").getTime() / 1000,
            frequency: "monthly",
        });
    });

    it("card with no phone is refused before any call", async () => {
        const err = await failure(
            tokens.createSetup({ ...SETUP, method: "CARD" }),
        );
        expect(err.kind).toBe("REFUSED");
        expect(err.message).toBe(CARD_NEEDS_PHONE);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("an amount that isn't a positive whole number is refused before any call", async () => {
        await failure(tokens.createSetup({ ...SETUP, maxAmountPaise: 0 }));
        await failure(tokens.createSetup({ ...SETUP, firstAmountPaise: 1.5 }));
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("retried after UNKNOWN, finds the first order by its receipt", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockRejectedValueOnce(new Error("socket hang up"));
        expect((await failure(tokens.createSetup(SETUP))).kind).toBe("UNKNOWN");

        fetchMock.mockReset();
        fetchMock.mockReturnValueOnce(
            answer(200, { items: [{ id: ORDER, receipt: `sb_${BILL}_1` }] }),
        );
        const again = await tokens.createSetup(SETUP);
        expect(again.setupOrderId).toBe(ORDER);
        expect(again.providerCustomerId).toBe(CUST);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(call(0).url).toBe(
            `https://api.razorpay.com/v1/orders?receipt=sb_${BILL}_1&count=1`,
        );
    });
});

describe("the flag comes first", () => {
    it("off: a new setup is refused before the keys are read", async () => {
        flags.isEnabled.mockResolvedValue(false);
        const read = jest.spyOn(secrets, "platformRazorpayCredentials");
        const err = await failure(tokens.createSetup(SETUP));
        expect(err.kind).toBe("REFUSED");
        expect(err.message).toBe("Saroh billing by token is off");
        expect(read).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("off: a bill order for a business already on tokens is still made, without asking", async () => {
        flags.isEnabled.mockResolvedValue(false);
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: ORDER }));
        await expect(
            tokens.createBillOrder({
                organizationId: ORG,
                billId: BILL,
                attempt: 1,
                amountPaise: 9_824,
                currency: "INR",
            }),
        ).resolves.toEqual({ providerOrderId: ORDER });
        expect(flags.isEnabled).not.toHaveBeenCalled();
    });

    it("off: get, find and cancel still work, and never ask", async () => {
        flags.isEnabled.mockResolvedValue(false);
        fetchMock
            .mockReturnValueOnce(answer(200, tokenBody("confirmed")))
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, tokenBody("cancelled")));
        await expect(
            tokens.getToken({
                organizationId: ORG,
                providerCustomerId: CUST,
                providerTokenId: TOKEN,
                setupOrderId: null,
            }),
        ).resolves.toMatchObject({ status: "ACTIVE" });
        await expect(
            tokens.findCharge({ organizationId: ORG, providerOrderId: ORDER }),
        ).resolves.toEqual({ status: "NONE", providerPaymentId: null });
        await tokens.cancelToken({
            organizationId: ORG,
            providerCustomerId: CUST,
            providerTokenId: TOKEN,
        });
        expect(flags.isEnabled).not.toHaveBeenCalled();
    });

    it("asks SAROH_BILLING_TOKENS for the business, never RAZORPAY_AUTOPAY", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: ORDER }));
        await tokens.createSetup(SETUP);
        expect(flags.isEnabled).toHaveBeenCalledTimes(1);
        expect(flags.isEnabled).toHaveBeenCalledWith(
            "SAROH_BILLING_TOKENS",
            ORG,
        );
        expect(flags.isEnabled).not.toHaveBeenCalledWith(
            FlagKey.RAZORPAY_AUTOPAY,
            expect.anything(),
        );
    });
});

function tokenBody(status: string) {
    return {
        id: TOKEN,
        method: "upi",
        max_amount: 20_000,
        expired_at: 2113948800,
        vpa: { username: "sample", handle: "okbank" },
        recurring_details: { status, failure_reason: null },
    };
}

describe("prepareCharge", () => {
    function answers() {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockImplementationOnce((_url: string, init: RequestInit) => {
                const body = JSON.parse(init.body as string);
                return answer(200, {
                    id: ORDER,
                    receipt: body.receipt,
                    ...(body.notification
                        ? {
                              notification: {
                                  id: "notification_S1",
                                  status: "created",
                                  payment_after:
                                      body.notification.payment_after,
                              },
                          }
                        : {}),
                });
            });
    }

    const modes = TOKEN_NOTICE_MODE as Record<"UPI" | "CARD", "ORDER" | "NONE">;
    const saved = { ...TOKEN_NOTICE_MODE };
    afterEach(() => Object.assign(modes, saved));

    it.each([
        ["UPI", "ORDER"],
        ["UPI", "NONE"],
        ["CARD", "ORDER"],
        ["CARD", "NONE"],
    ] as const)("%s with notice %s", async (method, mode) => {
        modes[method] = mode;
        answers();
        const prepared = await tokens.prepareCharge({ ...PREP, method });
        const body = call(1).body;
        expect(body.receipt).toBe(`sb_${BILL}_1`);
        expect(body.notes).toEqual({ saroh_bill: BILL });
        if (mode === "ORDER") {
            expect(body.notification).toEqual({
                token_id: TOKEN,
                payment_after: DEBIT_AT.getTime() / 1000,
            });
            expect(prepared).toEqual({
                providerOrderId: ORDER,
                notice: "ORDER",
                notificationStatus: "PENDING",
                debitAfter: DEBIT_AT,
            });
        } else {
            expect(body).not.toHaveProperty("notification");
            expect(prepared.notice).toBe("NONE");
            expect(prepared.notificationStatus).toBe("NOT_NEEDED");
        }
        notesClosed();
    });

    it("starts as UPI ORDER, CARD NONE (the D11 spike)", () => {
        expect(saved).toEqual({ UPI: "ORDER", CARD: "NONE" });
    });

    it("above the token's maximum: refused locally, aboveLimit", async () => {
        const err = await failure(
            tokens.prepareCharge({ ...PREP, amountPaise: 20_001 }),
        );
        expect(err).toBeInstanceOf(BillingTokenError);
        expect(err.aboveLimit).toBe(true);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe("charge", () => {
    it("debits with notes { saroh_bill } only", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: CUST }))
            .mockReturnValueOnce(
                answer(200, { razorpay_payment_id: "pay_S1" }),
            );
        await expect(tokens.charge(CHARGE)).resolves.toEqual({
            status: "PENDING",
            providerPaymentId: "pay_S1",
        });
        expect(call(2).body).toMatchObject({
            amount: 9_824,
            currency: "INR",
            order_id: ORDER,
            token: TOKEN,
            notes: { saroh_bill: BILL },
        });
        notesClosed();
    });

    it("above the max: refused locally, aboveLimit", async () => {
        const err = await failure(
            tokens.charge({ ...CHARGE, amountPaise: 20_001 }),
        );
        expect(err.aboveLimit).toBe(true);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("Razorpay's 'amount exceeds maximum': BillingTokenError with aboveLimit", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: CUST }))
            .mockReturnValueOnce(
                refusal(400, "amount_exceeds_maximum_amount_allowed"),
            );
        const err = await failure(tokens.charge(CHARGE));
        expect(err).toBeInstanceOf(BillingTokenError);
        expect(err.kind).toBe("REFUSED");
        expect(err.aboveLimit).toBe(true);
        expect(err.message).not.toContain("prose");
    });

    it("NOT_YET from Razorpay is a status, not a throw", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: CUST }))
            .mockReturnValueOnce(
                refusal(400, "pre_debit_notification_not_sent"),
            );
        await expect(tokens.charge(CHARGE)).resolves.toEqual({
            status: "NOT_YET",
            providerPaymentId: null,
        });
    });

    it.each([429, 503])(
        "a %s is UNKNOWN; findCharge then resolves it",
        async (status) => {
            fetchMock
                .mockReturnValueOnce(answer(200, { items: [] }))
                .mockReturnValueOnce(answer(200, { id: CUST }))
                .mockReturnValueOnce(answer(status, {}));
            const err = await failure(tokens.charge(CHARGE));
            expect(err.kind).toBe("UNKNOWN");
            expect(err.message).not.toContain(KEY_SECRET);

            fetchMock.mockReturnValueOnce(
                answer(200, {
                    items: [
                        {
                            id: "pay_S1",
                            status: "captured",
                            amount: 9_824,
                            currency: "INR",
                        },
                    ],
                }),
            );
            await expect(
                tokens.findCharge({
                    organizationId: ORG,
                    providerOrderId: ORDER,
                }),
            ).resolves.toEqual({
                status: "SUCCEEDED",
                providerPaymentId: "pay_S1",
                amountPaise: 9_824,
                currency: "INR",
            });
        },
    );

    it("a timeout is UNKNOWN", async () => {
        const realTimeout = AbortSignal.timeout.bind(AbortSignal);
        jest.spyOn(AbortSignal, "timeout").mockImplementation(() =>
            realTimeout(20),
        );
        fetchMock.mockImplementation(
            (_url: string, init?: RequestInit) =>
                new Promise((_resolve, reject) => {
                    init?.signal?.addEventListener("abort", () =>
                        reject(init.signal?.reason),
                    );
                }),
        );
        expect((await failure(tokens.charge(CHARGE))).kind).toBe("UNKNOWN");
    });
});

describe("createBillOrder", () => {
    const INPUT = {
        organizationId: ORG,
        billId: BILL,
        attempt: 2,
        amountPaise: 9_824,
        currency: "USD",
    };

    it("takes dollars, with notes { saroh_bill } only", async () => {
        fetchMock
            .mockReturnValueOnce(answer(200, { items: [] }))
            .mockReturnValueOnce(answer(200, { id: ORDER }));
        await expect(tokens.createBillOrder(INPUT)).resolves.toEqual({
            providerOrderId: ORDER,
        });
        expect(call(1).body).toEqual({
            amount: 9_824,
            currency: "USD",
            receipt: `sb_${BILL}_2`,
            payment_capture: true,
            notes: { saroh_bill: BILL },
        });
        notesClosed();
    });

    it("a currency other than rupees or dollars is refused before any call", async () => {
        await failure(tokens.createBillOrder({ ...INPUT, currency: "EUR" }));
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe("getToken", () => {
    it("before the token is named, reads it from the setup order's payment", async () => {
        fetchMock
            .mockReturnValueOnce(
                answer(200, {
                    items: [
                        {
                            id: "pay_Setup1",
                            status: "captured",
                            token_id: TOKEN,
                            customer_id: CUST,
                        },
                    ],
                }),
            )
            .mockReturnValueOnce(answer(200, tokenBody("confirmed")));
        const token = await tokens.getToken({
            organizationId: ORG,
            providerCustomerId: CUST,
            providerTokenId: null,
            setupOrderId: ORDER,
        });
        expect(call(0).url).toMatch(new RegExp(`/orders/${ORDER}/payments$`));
        expect(token).toEqual({
            status: "ACTIVE",
            providerTokenId: TOKEN,
            method: "UPI",
            maxAmountPaise: 20_000,
            expiresAt: new Date(2113948800 * 1000),
            displayHint: expect.not.stringContaining("sample@"),
            failureReason: null,
            setupPayment: { providerPaymentId: "pay_Setup1", captured: true },
        });
    });
});

describe("cancelToken", () => {
    it("twice: one PUT …/cancel, the second is a read that says cancelled", async () => {
        const input = {
            organizationId: ORG,
            providerCustomerId: CUST,
            providerTokenId: TOKEN,
        };
        fetchMock
            .mockReturnValueOnce(answer(200, tokenBody("confirmed")))
            .mockReturnValueOnce(answer(200, {}))
            .mockReturnValueOnce(answer(200, tokenBody("cancelled")));
        await tokens.cancelToken(input);
        await tokens.cancelToken(input);
        const puts = allCalls().filter((c) => c.method === "PUT");
        expect(puts).toHaveLength(1);
        expect(puts[0].url).toBe(
            `https://api.razorpay.com/v1/customers/${CUST}/tokens/${TOKEN}/cancel`,
        );
        expect(call(2).method).toBe("GET");
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });
});

describe("verifyReturn", () => {
    const sign = (orderId: string, paymentId: string) =>
        createHmac("sha256", KEY_SECRET)
            .update(`${orderId}|${paymentId}`)
            .digest("hex");

    it("true for the right HMAC with the platform secret; false otherwise; no call", async () => {
        const signature = sign(ORDER, "pay_S1");
        const verify = (o: string, p: string, s: string) =>
            tokens.verifyReturn({
                providerOrderId: o,
                providerPaymentId: p,
                signature: s,
            });
        await expect(verify(ORDER, "pay_S1", signature)).resolves.toBe(true);
        await expect(verify(ORDER, "pay_S1", "0".repeat(64))).resolves.toBe(
            false,
        );
        await expect(verify(ORDER, "pay_S2", signature)).resolves.toBe(false);
        await expect(verify("order_Other", "pay_S1", signature)).resolves.toBe(
            false,
        );
        // Not hex at all, at the right length or not: false, never a throw.
        await expect(verify(ORDER, "pay_S1", "zz".repeat(32))).resolves.toBe(
            false,
        );
        await expect(verify(ORDER, "pay_S1", "abc")).resolves.toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(flags.isEnabled).not.toHaveBeenCalled();
    });
});

describe("paymentFacts (review 30 Nov)", () => {
    const PAY = "pay_Sample0000001";

    it("reads one payment on Saroh's keys: currency, international, base amount and method", async () => {
        fetchMock.mockReturnValueOnce(
            answer(200, {
                id: PAY,
                currency: "USD",
                international: false,
                base_amount: 83_000,
                base_currency: "INR",
                method: "CARD",
                card: { last4: "1111" },
                created_at: 1_938_738_480,
            }),
        );
        await expect(
            tokens.paymentFacts({
                organizationId: ORG,
                providerPaymentId: PAY,
            }),
        ).resolves.toEqual({
            currency: "USD",
            international: false,
            baseAmount: 83_000,
            baseCurrency: "INR",
            method: "card",
            createdAt: new Date(1_938_738_480 * 1000),
        });
        expect(call(0)).toMatchObject({
            url: `https://api.razorpay.com/v1/payments/${PAY}`,
            method: "GET",
        });
        const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect((init.headers as Record<string, string>).Authorization).toBe(
            `Basic ${Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString("base64")}`,
        );
        // Read-only, and never behind the sign-up flag.
        expect(flags.isEnabled).not.toHaveBeenCalled();
    });

    it("unsaid fields are null", async () => {
        fetchMock.mockReturnValueOnce(answer(200, { id: PAY }));
        await expect(
            tokens.paymentFacts({
                organizationId: ORG,
                providerPaymentId: PAY,
            }),
        ).resolves.toEqual({
            currency: null,
            international: null,
            baseAmount: null,
            baseCurrency: null,
            method: null,
            createdAt: null,
        });
    });

    it("a 4xx is REFUSED, a 5xx or no answer UNKNOWN; the error never carries the body", async () => {
        fetchMock.mockReturnValueOnce(refusal(400, "secret_detail"));
        const refused = await tokens
            .paymentFacts({ organizationId: ORG, providerPaymentId: PAY })
            .catch((e: unknown) => e);
        expect(refused).toBeInstanceOf(BillingProviderError);
        expect(refused).toMatchObject({ kind: "REFUSED" });
        expect(String((refused as Error).message)).not.toContain("prose");
        expect(String((refused as Error).message)).not.toContain(KEY_SECRET);

        fetchMock.mockReturnValueOnce(answer(503));
        await expect(
            tokens.paymentFacts({
                organizationId: ORG,
                providerPaymentId: PAY,
            }),
        ).rejects.toMatchObject({ kind: "UNKNOWN" });

        fetchMock.mockRejectedValueOnce(new Error("socket hang up"));
        await expect(
            tokens.paymentFacts({
                organizationId: ORG,
                providerPaymentId: PAY,
            }),
        ).rejects.toMatchObject({ kind: "UNKNOWN" });
    });
});
