import { Logger } from "@nestjs/common";

import type { FeatureFlagService } from "../../feature-flags/feature-flags.service";
import { FlagKey } from "../../feature-flags/flags";
import { providerCallSignal } from "../../payments/providers/provider-call";
import type {
    MandateMethod,
    ProviderCredentials,
} from "../../payments/providers/provider.port";
import { MandateCallError } from "../../payments/providers/provider.port";
import { RazorpayMandates } from "../../payments/providers/razorpay-mandates";
import { verifyRazorpaySignature } from "../../payments/providers/razorpay-order-payments";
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
import { platformRazorpayCredentials } from "./platform-secrets";

/**
 * Saroh billing on Razorpay tokens (billing map U6): the merchant mandate
 * adapter's HTTP code ({@link RazorpayMandates}) on Saroh's own platform
 * keys, with Saroh's receipts and notes. Only a new set-up waits on
 * `SAROH_BILLING_TOKENS`, asked before the keys are read. Bill orders,
 * prepare and charge serve businesses already on tokens (debits are gated
 * by U8's `SAROH_BILLING_TOKEN_CHARGES`), so turning sign-ups off strands no
 * renewal. `RAZORPAY_AUTOPAY` is the merchants' flag and is never asked here.
 */

/**
 * Whether a renewal's order carries Razorpay's pre-debit notice, by
 * method. From the D11 spike; U15's test-mode spike settles it, and this is
 * read in one place (`prepareCharge`).
 */
export const TOKEN_NOTICE_MODE: Record<TokenMethod, "ORDER" | "NONE"> = {
    UPI: "ORDER",
    CARD: "NONE",
};

/** The token's life: its `expire_at` is `startAt` plus this. */
export const TOKEN_LIFETIME_YEARS = 10;

/** The ₹1 check's order receipt for a mandate. */
export function mandateCheckKey(mandateId: string): string {
    if (!mandateId) throw new Error("mandateCheckKey needs a mandate id");
    return `sm_${mandateId}`;
}

/** A token refusal; `aboveLimit` when the amount is over the token's maximum. */
export class BillingTokenError extends BillingProviderError {
    constructor(
        kind: "REFUSED" | "UNKNOWN",
        message: string,
        readonly aboveLimit = false,
    ) {
        super(kind, message);
        this.name = "BillingTokenError";
    }
}

const SAROH_BILLING_TOKENS = FlagKey.SAROH_BILLING_TOKENS;

const RAZORPAY_API = "https://api.razorpay.com/v1";

/** Razorpay's reason when a debit is over the token's `max_amount`. */
const ABOVE_MAX_REASON = "amount_exceeds_maximum_amount_allowed";

const SETUP_OPEN_MS = 24 * 60 * 60 * 1000;

// No token input carries a currency: every token call is in rupees, so a
// dollar bill can never reach one ("Autopay takes rupees only").
export const CARD_NEEDS_PHONE =
    "A phone number is needed for card autopay. Add one to your billing details.";

export class SarohRazorpayTokens implements BillingTokenCapability {
    private readonly logger = new Logger("SarohRazorpayTokens");

    constructor(
        private readonly flags: Pick<FeatureFlagService, "isEnabled">,
        private readonly rp: RazorpayMandates = new RazorpayMandates(),
        private readonly now: () => Date = () => new Date(),
        private readonly baseUrl: string = RAZORPAY_API,
    ) {}

    async paymentFacts(input: {
        organizationId: string;
        providerPaymentId: string;
    }): Promise<TokenPaymentFacts> {
        const credentials = keys();
        return mapped("payment facts", async () => {
            const p = await this.get(
                "payment facts",
                credentials,
                `/payments/${encodeURIComponent(input.providerPaymentId)}`,
            );
            const text = (v: unknown) =>
                typeof v === "string" && v ? v : null;
            const method = text(p.method)?.toLowerCase() ?? null;
            return {
                currency: text(p.currency),
                international:
                    typeof p.international === "boolean"
                        ? p.international
                        : null,
                baseAmount:
                    typeof p.base_amount === "number" &&
                    Number.isInteger(p.base_amount)
                        ? p.base_amount
                        : null,
                baseCurrency: text(p.base_currency),
                method: method && /^[a-z_]{1,30}$/.test(method) ? method : null,
                createdAt:
                    typeof p.created_at === "number" &&
                    Number.isFinite(p.created_at)
                        ? new Date(p.created_at * 1000)
                        : null,
            };
        });
    }

    /** One authenticated GET on Saroh's keys; never its body or a key in an error. */
    private async get(
        what: string,
        credentials: ProviderCredentials,
        path: string,
    ): Promise<Record<string, unknown>> {
        let res: Response;
        try {
            res = await fetch(`${this.baseUrl}${path}`, {
                method: "GET",
                headers: {
                    Authorization: `Basic ${Buffer.from(`${credentials.keyId}:${credentials.keySecret}`).toString("base64")}`,
                },
                signal: providerCallSignal(),
            });
        } catch {
            throw new MandateCallError(
                `Razorpay ${what} failed: network error`,
                "UNKNOWN",
            );
        }
        let json: Record<string, unknown> | null = null;
        try {
            const parsed: unknown = await res.json();
            if (parsed && typeof parsed === "object") {
                json = parsed as Record<string, unknown>;
            }
        } catch {
            json = null;
        }
        if (res.ok && json) return json;
        if (res.ok) {
            throw new MandateCallError(
                `Razorpay ${what} failed: unreadable response`,
                "UNKNOWN",
            );
        }
        this.logger.warn(`Razorpay ${what} failed with HTTP ${res.status}`);
        throw new MandateCallError(
            `Razorpay ${what} failed (HTTP ${res.status})`,
            res.status === 429 || res.status >= 500 ? "UNKNOWN" : "REFUSED",
        );
    }

    async createSetup(input: TokenSetupInput): Promise<TokenSetupResult> {
        await this.flagOn(input.organizationId);
        checkSetup(input);
        const credentials = keys();
        const { purpose } = input;
        const [receipt, notes]: [string, Record<string, string>] =
            "billId" in purpose
                ? [
                      billChargeKey(purpose.billId, purpose.attempt),
                      { saroh_bill: purpose.billId },
                  ]
                : [
                      mandateCheckKey(purpose.mandateId),
                      { saroh_mandate: purpose.mandateId },
                  ];
        const method = input.method.toLowerCase();
        const setup = (setupOrderId: string): TokenSetupResult => ({
            setupOrderId,
            providerCustomerId: input.providerCustomerId,
            clientParams: {
                razorpayOrderId: setupOrderId,
                razorpayCustomerId: input.providerCustomerId,
                recurring: true,
                method,
            },
        });
        return mapped("setup", async () => {
            // The merchant set-up has no receipt lookup: a retry after an
            // unsure answer finds the order it made instead of a second.
            const earlier = await this.rp.findOrderByReceipt(
                receipt,
                credentials,
            );
            if (earlier) return setup(earlier);
            const made = await this.rp.createSetup({
                reference: receipt,
                receipt,
                notes,
                method: input.method,
                // Unused: the customer exists, so no customer call is made.
                customer: { name: input.description, email: null, phone: null },
                providerCustomerId: input.providerCustomerId,
                firstAmountCents: input.firstAmountPaise,
                maxAmountCents: input.maxAmountPaise,
                currency: "INR",
                frequency: "MONTHLY",
                // Razorpay refuses start_time on a card setup order (U15 S1,
                // test mode 29 Nov 2026); a card token's cycle runs from set-up.
                startAt: input.method === "UPI" ? input.startAt : undefined,
                expiresAt: addYears(input.startAt, TOKEN_LIFETIME_YEARS),
                setupExpiresAt: new Date(this.now().getTime() + SETUP_OPEN_MS),
                description: input.description,
                handoff: "CHECKOUT",
                credentials,
            });
            this.logger.log(
                `billing_tokens_setup organization=${input.organizationId} receipt=${receipt} order=${made.setupReference}`,
            );
            return setup(made.setupReference);
        });
    }

    async createBillOrder(
        input: BillOrderInput,
    ): Promise<{ providerOrderId: string }> {
        if (input.currency !== "INR" && input.currency !== "USD") {
            throw new BillingTokenError(
                "REFUSED",
                "A bill is paid in rupees or dollars.",
            );
        }
        positive("amountPaise", input.amountPaise);
        const credentials = keys();
        return mapped("bill_order", async () => {
            const made = await this.rp.createOrder({
                amountCents: input.amountPaise,
                currency: input.currency,
                receipt: billChargeKey(input.billId, input.attempt),
                notes: { saroh_bill: input.billId },
                credentials,
            });
            this.logger.log(
                `billing_tokens_bill_order organization=${input.organizationId} bill=${input.billId} order=${made.providerOrderId}`,
            );
            return made;
        });
    }

    async getToken(input: GetTokenInput): Promise<ProviderToken> {
        const credentials = keys();
        return mapped("read", async () => {
            const m = await this.rp.get({
                providerMandateId: input.providerTokenId,
                providerCustomerId: input.providerCustomerId,
                setupReference: input.setupOrderId,
                credentials,
            });
            return {
                status: m.status,
                providerTokenId: m.providerMandateId,
                method: tokenMethod(m.method),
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

    async prepareCharge(
        input: PrepareTokenChargeInput,
    ): Promise<PreparedTokenCharge> {
        withinLimit(input.amountPaise, input.maxAmountPaise);
        const credentials = keys();
        const notice = TOKEN_NOTICE_MODE[input.method];
        return mapped("prepare", async () => {
            const prepared = await this.rp.prepareCharge({
                reference: billChargeKey(input.billId, input.attempt),
                providerMandateId: input.providerTokenId,
                providerCustomerId: input.providerCustomerId,
                method: input.method,
                amountCents: input.amountPaise,
                currency: "INR",
                debitAt: input.debitAt,
                notice,
                notes: { saroh_bill: input.billId },
                credentials,
            });
            this.logger.log(
                `billing_tokens_prepare organization=${input.organizationId} bill=${input.billId} order=${prepared.providerIntentId}`,
            );
            return {
                providerOrderId: prepared.providerIntentId,
                notice,
                notificationStatus: prepared.preDebitStatus,
                debitAfter: prepared.debitAfter,
            };
        });
    }

    async charge(input: TokenChargeInput): Promise<TokenChargeResult> {
        withinLimit(input.amountPaise, input.maxAmountPaise);
        const credentials = keys();
        return mapped("charge", async () => {
            try {
                const result = await this.rp.charge({
                    reference: billChargeKey(input.billId, input.attempt),
                    providerIntentId: input.providerOrderId,
                    providerMandateId: input.providerTokenId,
                    providerCustomerId: input.providerCustomerId,
                    amountCents: input.amountPaise,
                    currency: "INR",
                    notes: { saroh_bill: input.billId },
                    credentials,
                });
                this.logger.log(
                    `billing_tokens_charge organization=${input.organizationId} bill=${input.billId} order=${input.providerOrderId} status=${result.status}`,
                );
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

    async findCharge(input: {
        organizationId: string;
        providerOrderId: string;
    }): Promise<FoundTokenCharge> {
        const credentials = keys();
        return mapped("look_up", async () => {
            const found = await this.rp.findCharge({
                providerIntentId: input.providerOrderId,
                credentials,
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

    async cancelToken(input: {
        organizationId: string;
        providerCustomerId: string;
        providerTokenId: string;
    }): Promise<void> {
        const credentials = keys();
        await mapped("cancel", async () => {
            // Read first: a token Razorpay already cancelled is a success.
            const token = await this.rp.get({
                providerMandateId: input.providerTokenId,
                providerCustomerId: input.providerCustomerId,
                setupReference: null,
                credentials,
            });
            if (token.status === "CANCELLED") return;
            await this.rp.cancel({
                providerMandateId: input.providerTokenId,
                providerCustomerId: input.providerCustomerId,
                credentials,
            });
            this.logger.log(
                `billing_tokens_cancel organization=${input.organizationId}`,
            );
        });
    }

    verifyReturn(input: {
        providerOrderId: string;
        providerPaymentId: string;
        signature: string;
    }): Promise<boolean> {
        return Promise.resolve(
            verifyRazorpaySignature({
                providerIntentId: input.providerOrderId,
                providerPaymentRef: input.providerPaymentId,
                signature: input.signature,
                credentials: keys(),
            }),
        );
    }

    private async flagOn(organizationId: string): Promise<void> {
        if (
            !(await this.flags.isEnabled(SAROH_BILLING_TOKENS, organizationId))
        ) {
            throw new BillingProviderError(
                "REFUSED",
                "Saroh billing by token is off",
            );
        }
    }
}

/** Saroh's keys, or a refusal naming only the missing variable. */
function keys(): ProviderCredentials {
    try {
        return platformRazorpayCredentials();
    } catch (err) {
        throw new BillingProviderError(
            "REFUSED",
            err instanceof Error ? err.message : "Saroh's keys are not set",
        );
    }
}

/** Razorpay's answer in billing's two kinds; never its body or a key. */
export async function mapped<T>(op: string, run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (err) {
        if (err instanceof BillingProviderError) throw err;
        if (err instanceof MandateCallError) {
            if (err.reason === ABOVE_MAX_REASON) {
                throw new BillingTokenError(
                    "REFUSED",
                    `Razorpay ${op}: amount above the token's maximum`,
                    true,
                );
            }
            throw new BillingProviderError(
                err.outcome === "REFUSED" ? "REFUSED" : "UNKNOWN",
                err.message,
            );
        }
        throw new BillingProviderError("UNKNOWN", `Razorpay ${op} failed`);
    }
}

/** A setup's local refusals, before any call. */
export function checkSetup(input: TokenSetupInput): void {
    if (input.method === "CARD" && !input.customerPhone?.trim()) {
        throw new BillingTokenError("REFUSED", CARD_NEEDS_PHONE);
    }
    positive("firstAmountPaise", input.firstAmountPaise);
    positive("maxAmountPaise", input.maxAmountPaise);
}

export function positive(name: string, value: number): void {
    if (!Number.isInteger(value) || value <= 0) {
        throw new BillingTokenError(
            "REFUSED",
            `${name} must be a positive whole number of paise`,
        );
    }
}

/** The ABOVE_LIMIT guard of the merchant charge, before any call. */
export function withinLimit(amountPaise: number, maxAmountPaise: number): void {
    positive("amountPaise", amountPaise);
    positive("maxAmountPaise", maxAmountPaise);
    if (amountPaise > maxAmountPaise) {
        throw new BillingTokenError(
            "REFUSED",
            "The amount is above the token's maximum",
            true,
        );
    }
}

function tokenMethod(method: MandateMethod | null): TokenMethod | null {
    return method === "UPI" || method === "CARD" ? method : null;
}

function addYears(date: Date, years: number): Date {
    const next = new Date(date.getTime());
    next.setUTCFullYear(next.getUTCFullYear() + years);
    return next;
}
