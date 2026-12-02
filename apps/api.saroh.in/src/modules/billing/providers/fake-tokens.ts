import { createHmac, timingSafeEqual } from "node:crypto";

import { FakeMerchantProvider } from "../../payments/providers/fake.provider";
import { MandateCallError } from "../../payments/providers/provider.port";
import { billChargeKey } from "../tokens/values";
import type {
    BillingTokenCapability,
    BillOrderInput,
    FoundTokenCharge,
    GetTokenInput,
    PreparedTokenCharge,
    PrepareTokenChargeInput,
    ProviderToken,
    TokenChargeInput,
    TokenChargeResult,
    TokenMethod,
    TokenPaymentFacts,
    TokenSetupInput,
    TokenSetupResult,
} from "./billing-provider.port";
import { BillingProviderError } from "./billing-provider.port";
import {
    BillingTokenError,
    checkSetup,
    mandateCheckKey,
    mapped,
    positive,
    TOKEN_LIFETIME_YEARS,
    TOKEN_NOTICE_MODE,
    withinLimit,
} from "./razorpay-tokens";

export type FakeTokenOp =
    | "createSetup"
    | "createBillOrder"
    | "getToken"
    | "prepareCharge"
    | "charge"
    | "findCharge"
    | "paymentFacts"
    | "cancelToken"
    | "verifyReturn";

export type FakeTokenFailure =
    "REFUSED" | "UNKNOWN" | "NOT_YET" | "ABOVE_LIMIT";

/** The fake's checkout secret: a return is signed with this (verifyReturn). */
export const FAKE_TOKEN_SECRET = "fake_saroh_token_secret";

const CREDENTIALS = { keyId: "fake_key", keySecret: FAKE_TOKEN_SECRET };
const GATED = new Set<FakeTokenOp>([
    "createSetup",
    "createBillOrder",
    "prepareCharge",
    "charge",
]);

/**
 * Network-free {@link BillingTokenCapability} (billing map U6) over a
 * {@link FakeMerchantProvider}'s mandates, so merchant and Saroh tests share
 * one model of Razorpay (its `preDebitMethods`, `now`, `mandateCalls`,
 * `authorise`, `answerCharge`, failure queues). A test drives the
 * customer's side through `merchant`.
 */
export class FakeBillingTokens implements BillingTokenCapability {
    /** `SAROH_BILLING_TOKENS` as this fake sees it. */
    flagOn = true;
    readonly calls: { op: FakeTokenOp; input: unknown }[] = [];
    /** Bill orders made, by receipt. */
    readonly orders = new Map<string, string>();
    /** Sets the merchant fake's `preDebitMethods` on each prepare. */
    noticeMode: Record<TokenMethod, "ORDER" | "NONE"> = {
        ...TOKEN_NOTICE_MODE,
    };
    private readonly failures = new Map<FakeTokenOp, FakeTokenFailure[]>();
    /** What the customer did in the window on a setup or bill order (`pay`). */
    private readonly paid = new Map<string, FoundTokenCharge>();
    /** Each setup or bill order's first payment, for {@link paysOnReturn}. */
    private readonly amounts = new Map<string, number>();

    /**
     * The browser-test stack's mode (`SAROH_TOKENS_FAKE`, U13 follow-up):
     * no one can call `pay` there, so a correctly signed window return on
     * an order this fake made is the customer paying it, for its amount,
     * and on a setup also approving the token. Off for unit tests.
     */
    paysOnReturn = false;

    constructor(readonly merchant = new FakeMerchantProvider()) {}

    /**
     * The customer pays (or is declined on) a setup or bill order in the
     * window: `findCharge` on it then says so, as Razorpay's order does.
     */
    pay(
        providerOrderId: string,
        providerPaymentId: string,
        amountPaise: number,
        status: "SUCCEEDED" | "FAILED" | "PENDING" = "SUCCEEDED",
        currency = "INR",
    ): void {
        this.paid.set(providerOrderId, {
            status,
            providerPaymentId,
            ...(status === "SUCCEEDED" ? { amountPaise, currency } : {}),
        });
    }

    /** What Razorpay says of a payment beyond its order (`paymentFacts`), by payment id. */
    private readonly facts = new Map<string, Partial<TokenPaymentFacts>>();

    /** The payment's facts as Razorpay will read them (an Indian card abroad: `international: false`). */
    setPaymentFacts(
        providerPaymentId: string,
        facts: Partial<TokenPaymentFacts>,
    ): void {
        this.facts.set(providerPaymentId, facts);
    }

    paymentFacts(input: {
        organizationId: string;
        providerPaymentId: string;
    }): Promise<TokenPaymentFacts> {
        return this.run("paymentFacts", input, () => {
            const paid = [...this.paid.values()].find(
                (p) => p.providerPaymentId === input.providerPaymentId,
            );
            return Promise.resolve({
                currency: paid?.currency ?? null,
                international: null,
                baseAmount: null,
                baseCurrency: null,
                method: null,
                createdAt: null,
                ...this.facts.get(input.providerPaymentId),
            });
        });
    }

    /** The next `op` call fails this way. */
    failNext(op: FakeTokenOp, kind: FakeTokenFailure): void {
        this.failures.set(op, [...(this.failures.get(op) ?? []), kind]);
    }

    createSetup(input: TokenSetupInput): Promise<TokenSetupResult> {
        return this.run("createSetup", input, async () => {
            checkSetup(input);
            const { purpose } = input;
            const receipt =
                "billId" in purpose
                    ? billChargeKey(purpose.billId, purpose.attempt)
                    : mandateCheckKey(purpose.mandateId);
            const expiresAt = new Date(input.startAt.getTime());
            expiresAt.setUTCFullYear(
                expiresAt.getUTCFullYear() + TOKEN_LIFETIME_YEARS,
            );
            const made = await this.merchant.mandates.createSetup({
                reference: receipt,
                receipt,
                method: input.method,
                customer: { name: input.description, email: null, phone: null },
                providerCustomerId: input.providerCustomerId,
                firstAmountCents: input.firstAmountPaise,
                maxAmountCents: input.maxAmountPaise,
                currency: "INR",
                frequency: "MONTHLY",
                startAt: input.startAt,
                expiresAt,
                setupExpiresAt: expiresAt,
                description: input.description,
                handoff: "CHECKOUT",
                credentials: CREDENTIALS,
            });
            this.amounts.set(made.setupReference, input.firstAmountPaise);
            return {
                setupOrderId: made.setupReference,
                providerCustomerId: input.providerCustomerId,
                clientParams: {
                    razorpayOrderId: made.setupReference,
                    razorpayCustomerId: input.providerCustomerId,
                    recurring: true,
                    method: input.method.toLowerCase(),
                },
            };
        });
    }

    createBillOrder(
        input: BillOrderInput,
    ): Promise<{ providerOrderId: string }> {
        return this.run("createBillOrder", input, () => {
            if (input.currency !== "INR" && input.currency !== "USD") {
                throw new BillingTokenError("REFUSED", "rupees or dollars");
            }
            positive("amountPaise", input.amountPaise);
            const receipt = billChargeKey(input.billId, input.attempt);
            const providerOrderId =
                this.orders.get(receipt) ?? `fake_bill_order_${receipt}`;
            this.orders.set(receipt, providerOrderId);
            this.amounts.set(providerOrderId, input.amountPaise);
            return Promise.resolve({ providerOrderId });
        });
    }

    getToken(input: GetTokenInput): Promise<ProviderToken> {
        return this.run("getToken", input, async () => {
            const m = await this.merchant.mandates.get({
                providerMandateId: input.providerTokenId,
                providerCustomerId: input.providerCustomerId,
                setupReference: input.setupOrderId,
                credentials: CREDENTIALS,
            });
            return {
                status: m.status,
                providerTokenId: m.providerMandateId,
                method:
                    m.method === "UPI" || m.method === "CARD" ? m.method : null,
                maxAmountPaise: m.maxAmountCents,
                expiresAt: m.expiresAt,
                displayHint: m.displayHint,
                failureReason: m.failureReason,
                setupPayment: m.setupPayment
                    ? {
                          providerPaymentId: m.setupPayment.providerPaymentRef,
                          captured: m.setupPayment.captured,
                      }
                    : null,
            };
        });
    }

    prepareCharge(
        input: PrepareTokenChargeInput,
    ): Promise<PreparedTokenCharge> {
        return this.run("prepareCharge", input, async () => {
            withinLimit(input.amountPaise, input.maxAmountPaise);
            const notice = this.noticeMode[input.method];
            const methods = this.merchant.preDebitMethods;
            if (notice === "ORDER") methods.add(input.method);
            else methods.delete(input.method);
            const prepared = await this.merchant.mandates.prepareCharge({
                reference: billChargeKey(input.billId, input.attempt),
                providerMandateId: input.providerTokenId,
                providerCustomerId: input.providerCustomerId,
                method: input.method,
                amountCents: input.amountPaise,
                currency: "INR",
                debitAt: input.debitAt,
                notice,
                notes: { saroh_bill: input.billId },
                credentials: CREDENTIALS,
            });
            return {
                providerOrderId: prepared.providerIntentId,
                notice,
                notificationStatus: prepared.preDebitStatus,
                debitAfter: prepared.debitAfter,
            };
        });
    }

    charge(input: TokenChargeInput): Promise<TokenChargeResult> {
        return this.run("charge", input, async () => {
            withinLimit(input.amountPaise, input.maxAmountPaise);
            try {
                const result = await this.merchant.mandates.charge({
                    reference: billChargeKey(input.billId, input.attempt),
                    providerIntentId: input.providerOrderId,
                    providerMandateId: input.providerTokenId,
                    providerCustomerId: input.providerCustomerId,
                    amountCents: input.amountPaise,
                    currency: "INR",
                    notes: { saroh_bill: input.billId },
                    credentials: CREDENTIALS,
                });
                return {
                    status: result.status,
                    providerPaymentId: result.providerPaymentRef,
                };
            } catch (err) {
                if (
                    err instanceof MandateCallError &&
                    err.outcome === "NOT_YET"
                ) {
                    return { status: "NOT_YET", providerPaymentId: null };
                }
                throw err;
            }
        });
    }

    findCharge(input: {
        organizationId: string;
        providerOrderId: string;
    }): Promise<FoundTokenCharge> {
        return this.run("findCharge", input, async () => {
            const paid = this.paid.get(input.providerOrderId);
            if (paid) return paid;
            // A setup or bill order no one has paid yet.
            if (
                this.merchant.mandateSetups.has(input.providerOrderId) ||
                [...this.orders.values()].includes(input.providerOrderId)
            ) {
                return { status: "NONE", providerPaymentId: null };
            }
            const found = await this.merchant.mandates.findCharge({
                providerIntentId: input.providerOrderId,
                credentials: CREDENTIALS,
            });
            return {
                status: found.status,
                providerPaymentId: found.providerPaymentRef,
                ...(found.amountCents !== undefined
                    ? { amountPaise: found.amountCents }
                    : {}),
                ...(found.currency !== undefined
                    ? { currency: found.currency }
                    : {}),
            };
        });
    }

    cancelToken(input: {
        organizationId: string;
        providerCustomerId: string;
        providerTokenId: string;
    }): Promise<void> {
        return this.run("cancelToken", input, () =>
            this.merchant.mandates.cancel({
                providerMandateId: input.providerTokenId,
                providerCustomerId: input.providerCustomerId,
                credentials: CREDENTIALS,
            }),
        );
    }

    verifyReturn(input: {
        providerOrderId: string;
        providerPaymentId: string;
        signature: string;
    }): Promise<boolean> {
        this.calls.push({ op: "verifyReturn", input });
        const expected = fakeReturnSignature(
            input.providerOrderId,
            input.providerPaymentId,
        );
        const given = Buffer.from(input.signature);
        const want = Buffer.from(expected);
        const ok = given.length === want.length && timingSafeEqual(given, want);
        if (ok && this.paysOnReturn) this.paidInWindow(input);
        return Promise.resolve(ok);
    }

    /** The stack's window paid this order (see {@link paysOnReturn}). */
    private paidInWindow(input: {
        providerOrderId: string;
        providerPaymentId: string;
    }): void {
        const amount = this.amounts.get(input.providerOrderId);
        if (amount === undefined || this.paid.has(input.providerOrderId)) {
            return;
        }
        this.pay(input.providerOrderId, input.providerPaymentId, amount);
        if (this.merchant.mandateSetups.has(input.providerOrderId)) {
            this.merchant.authorise(input.providerOrderId);
            this.merchant.payAuthorisation(
                input.providerOrderId,
                input.providerPaymentId,
            );
        }
    }

    private async run<T>(
        op: FakeTokenOp,
        input: unknown,
        body: () => Promise<T>,
    ): Promise<T> {
        this.calls.push({ op, input });
        if (GATED.has(op) && !this.flagOn) {
            throw new BillingProviderError(
                "REFUSED",
                "Saroh billing by token is off",
            );
        }
        const failure = this.failures.get(op)?.shift();
        if (failure === "ABOVE_LIMIT") {
            throw new BillingTokenError(
                "REFUSED",
                `fake ${op}: above max`,
                true,
            );
        }
        if (failure === "NOT_YET" && op === "charge") {
            return { status: "NOT_YET", providerPaymentId: null } as T;
        }
        if (failure) {
            throw new BillingProviderError(
                failure === "REFUSED" ? "REFUSED" : "UNKNOWN",
                `fake ${op} failed`,
            );
        }
        return mapped(op, body);
    }
}

/** What Checkout's handler would sign a fake return with. */
export function fakeReturnSignature(
    orderId: string,
    paymentId: string,
): string {
    return createHmac("sha256", FAKE_TOKEN_SECRET)
        .update(`${orderId}|${paymentId}`)
        .digest("hex");
}
