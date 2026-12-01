/**
 * Saroh billing-provider port (S7-005).
 *
 * A narrow, swappable interface over Saroh's OWN (platform) billing provider:
 * create/cancel an Organization's subscription and verify + normalize the
 * provider's billing webhooks. The services depend only on this port, so the
 * real Razorpay/Cashfree adapters (live HTTP + real HMAC) can be replaced by the
 * {@link FakeBillingProvider} in tests — deterministic, no network.
 *
 * CREDENTIAL BOUNDARY: adapters read ONLY Saroh's platform `SAROH_*` keys from
 * `process.env` (see platform-secrets.ts). They NEVER read a per-org merchant
 * credential (`MerchantPaymentProvider`) — Saroh billing (charging orgs) is
 * completely separate from merchant payments (an org charging its customers).
 */

/** The closed set of billing providers Saroh's platform can bill through. */
export const SUPPORTED_BILLING_PROVIDERS = ["RAZORPAY", "CASHFREE"] as const;
export type SupportedBillingProvider =
    (typeof SUPPORTED_BILLING_PROVIDERS)[number];

/** Type guard for a runtime string against {@link SUPPORTED_BILLING_PROVIDERS}. */
export function isSupportedBillingProvider(
    value: string,
): value is SupportedBillingProvider {
    return (SUPPORTED_BILLING_PROVIDERS as readonly string[]).includes(value);
}

/** The subscription lifecycle states, canonical across the module. */
export const SUBSCRIPTION_STATUSES = [
    "TRIALING",
    "ACTIVE",
    "PAST_DUE",
    "CANCELLED",
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** Case-insensitive header bag as delivered on the HTTP request. */
export type WebhookHeaders = Record<string, string | string[] | undefined>;

/**
 * What the provider needs to create a subscription. `planKey` is the catalog
 * key; the price/currency/interval are the resolved Plan terms; the org id lets
 * the provider tag its customer. NO merchant credentials are ever passed.
 */
export interface CreateSubscriptionInput {
    planKey: string;
    planId: string;
    priceCents: number;
    currency: string;
    interval: string;
    organizationId: string;
    /**
     * The provider's own plan the subscription bills on (pricing catalogue
     * U15: `PricingProviderPlan.providerPlanId`). Its amount is the plan's
     * price with GST, set when the plan was synced; nothing here sends an
     * amount for the recurring charge.
     */
    providerPlanId?: string;
    /** When the recurring charges start; absent or null: at authorisation. */
    startAt?: Date | null;
    /**
     * How many charges the subscription makes: what one autopay approval
     * covers (DEC-161, the catalogue's `autopay.charges`, 12 today), then
     * the business approves the next. Absent: the adapter's own open-ended
     * count.
     */
    totalCount?: number;
    /**
     * A one-off charge taken at authorisation (an upgrade's difference for
     * the rest of the period), GST included, in paise. Worked out by Saroh.
     */
    upfront?: { name: string; amountPaise: number } | null;
    /**
     * A coupon (U16): `amountPaise` (GST included, worked out by Saroh) off
     * each of the subscription's first `charges` charges. A provider that
     * can't take one off refuses (`BillingProviderError` REFUSED) rather
     * than charge the full amount.
     *
     * `razorpayOfferId` is the coupon's Razorpay Offer, made in the Razorpay
     * Dashboard: Razorpay takes a discount off only through one, applying
     * the Offer's own terms, which must match the coupon's
     * (`PRICING_ROLLOUT.md`). Razorpay refuses a coupon without one.
     */
    discount?: {
        code: string;
        amountPaise: number;
        charges: number;
        razorpayOfferId?: string | null;
    } | null;
    /** Saroh's reference for this attempt (the checkout id), for the notes. */
    reference?: string;
    /** Who is billed, kept in the subscription's notes. */
    customer?: BillingCustomer | null;
    /**
     * The business's billing profile's provider customer (DEC-167), linked
     * to the subscription from the start so the provider's dashboard shows
     * who it bills before it is paid, and after it is cancelled.
     */
    providerCustomerId?: string | null;
    /**
     * Until when it may be authorised (the checkout's `expiresAt`). Past it
     * the provider lets it lapse, so a checkout Saroh gave up on can't be
     * approved late and charge for a plan the business isn't on.
     */
    expireBy?: Date | null;
}

/**
 * Who Saroh bills for a plan: the business's billing name, the owner's email,
 * its phone, GSTIN and registered address. Sent to the provider so its
 * dashboard, receipts and the customer it keeps carry them.
 */
export interface BillingCustomer {
    /** The name on the bill: the legal name, else the business's name. */
    name: string;
    businessName: string | null;
    email: string | null;
    contact: string | null;
    gstin: string | null;
    address: {
        line1: string | null;
        line2: string | null;
        city: string | null;
        state: string | null;
        postalCode: string | null;
    } | null;
    organizationId: string;
    /** The business's Saroh address (slug), for the customer's notes. */
    businessSlug?: string | null;
    /**
     * The billing profile billed (DEC-167), named in a subscription's or
     * order's notes beside the business.
     */
    billingProfileId?: string | null;
}

/**
 * A billing profile as the provider's customer (DEC-167): who it bills, and
 * the notes that never change — the profile, its owner and the first
 * business on it (notes are create-only at Razorpay).
 */
export interface ProfileCustomer extends Omit<
    BillingCustomer,
    "organizationId"
> {
    billingProfileId: string;
    /** The profile owner's user id. */
    ownerUserId: string;
}

/**
 * What the provider answered a new customer with: its id, or that it has
 * one already for the same email and phone (Razorpay with
 * `fail_existing: "1"`).
 */
export type CustomerCreated = { providerCustomerId: string } | "exists";

/** A customer the provider holds, and whose its notes say it is. */
export interface ProviderCustomer {
    providerCustomerId: string;
    /** Saroh's `billing_profile_id` note (DEC-167); null: none. */
    billingProfileId: string | null;
    /**
     * Saroh's `organizationId` note, on a customer made for one business
     * before profiles (DEC-165); null: none (or made by the provider).
     */
    organizationId: string | null;
}

/**
 * The provider's own customer record for a billing profile: made once and
 * kept current (`billing-customer.ts`). Never handed to a profile by email
 * or phone alone: one the provider already holds for the same details is
 * adopted only when its notes name the same profile (or, made before
 * profiles, one of its businesses).
 */
export interface ProviderCustomerCapability {
    /** Whether the provider's keys are set here; false: nothing is asked. */
    configured(): boolean;
    createCustomer(
        input: ProfileCustomer,
        options: { withContact: boolean },
    ): Promise<CustomerCreated>;
    /**
     * The customer the provider already holds for these details (the one
     * `createCustomer` answered `exists` for), with its notes.
     */
    existingCustomer(
        input: ProfileCustomer,
        options: { withContact: boolean },
    ): Promise<ProviderCustomer>;
    /** A customer by its id; null when the provider has none by it. */
    findCustomer(providerCustomerId: string): Promise<ProviderCustomer | null>;
    /**
     * Its details as they are now; `exists`: the email and phone are
     * another customer's, and nothing was changed.
     */
    updateCustomer(
        providerCustomerId: string,
        input: ProfileCustomer,
        options: { withContact: boolean },
    ): Promise<"updated" | "exists">;
}

/** The provider's accepted-subscription receipt. */
export interface CreateSubscriptionResult {
    /** The provider's subscription id — stored on `Subscription`. */
    providerSubscriptionId: string;
    /** The provider's customer id, when the provider issues one. */
    providerCustomerId?: string;
    /** The subscription status the provider starts it in. */
    status: SubscriptionStatus;
    /** The end of the first paid period, when the provider reports it. */
    currentPeriodEnd?: Date | null;
    /**
     * Where the business authorises it (the provider's hosted page), when the
     * provider makes one. Answered once to the caller; Saroh never stores it.
     */
    authorisationUrl?: string;
}

/** How a cancel ends the provider subscription. */
export interface CancelSubscriptionOptions {
    /**
     * True (the default): it runs to the end of the period already paid and
     * charges no more. False: it ends now.
     */
    atCycleEnd?: boolean;
}

/**
 * What a provider event says happened to the subscription, beyond the target
 * status (U15). The checkout and the renewal path read this; `status` alone
 * can't tell an authorisation from a renewal charge.
 */
export const BILLING_EVENT_PHASES = [
    "authenticated",
    "activated",
    "charged",
    "pending",
    "halted",
    "cancelled",
    "completed",
    "other",
] as const;
export type BillingEventPhase = (typeof BILLING_EVENT_PHASES)[number];

/** A provider plan to make: one catalogue plan row × cycle (U15). */
export interface CreateProviderPlanInput {
    /** Saroh's reference (the `PricingProviderPlan` id), kept in its notes. */
    reference: string;
    name: string;
    /** The amount per period, GST included, in paise (KTD-18). */
    amountPaise: number;
    currency: string;
    period: "month" | "year";
}

/**
 * Making the provider's plan objects (U15). Optional on the port: a provider
 * without it can't sell catalogue plans, and its rows fail to sync.
 */
export interface ProviderPlanCapability {
    /**
     * The provider plan made earlier for this reference, or null. Asked first,
     * so a retry after an unanswered create never makes a second plan.
     */
    findPlan(reference: string): Promise<string | null>;
    createPlan(input: CreateProviderPlanInput): Promise<{
        providerPlanId: string;
    }>;
}

/** A one-off item for a provider subscription's next charge (U16 add-ons). */
export interface NextChargeItem {
    providerSubscriptionId: string;
    /** Saroh's reference (the `SubscriptionAddonCharge` id), in its notes. */
    reference: string;
    name: string;
    /** GST included, in paise (KTD-18). */
    amountPaise: number;
    currency: string;
}

/**
 * Putting one-off items on a provider subscription's next charge (U16): how
 * add-ons are billed, after the period they cover. Optional on the port: a
 * provider without it can't bill add-ons, and their charges wait.
 */
export interface ProviderChargeCapability {
    addToNextCharge(
        item: NextChargeItem,
    ): Promise<{ providerChargeId: string }>;
}

/** A one-time payment to make (DEC-093: a yearly plan, paid once). */
export interface CreateOrderInput {
    /** GST included, in paise, worked out by Saroh (KTD-18). */
    amountPaise: number;
    currency: string;
    /** Saroh's reference (the checkout id), kept in the order's notes. */
    reference: string;
    organizationId: string;
    planKey: string;
    /** Who is billed, kept in the order's notes. */
    customer?: BillingCustomer | null;
}

/**
 * One-time payments (DEC-093). Optional on the port: a provider without it
 * can't sell a yearly plan.
 */
export interface ProviderOrderCapability {
    createOrder(input: CreateOrderInput): Promise<{ providerOrderId: string }>;
}

/**
 * What the provider says a checkout's subscription or order is, asked
 * directly when the business comes back from paying (DEC-093), so the plan
 * moves without waiting for the webhook. Read as the event the webhook
 * would have sent, and reconciled by the same rule.
 */
export interface CheckoutStatus {
    /** What it amounts to; `other` when it's still waiting for the business. */
    phase: BillingEventPhase;
    status: SubscriptionStatus | "IGNORED";
    /** The end of the period now paid, when the provider says. */
    currentPeriodEnd?: Date | null;
    /** The payment that paid it, when one did. */
    providerPaymentId?: string | null;
    /** The provider's customer the subscription bills, when it says. */
    providerCustomerId?: string | null;
}

/**
 * Saroh's ids on the provider's payment (17 Oct 2026), so its dashboard
 * leads back to Saroh's invoice and business. Never in the way of an
 * invoice: called from a job, its failure logged.
 */
export interface ProviderPaymentNotesCapability {
    setPaymentNotes(input: {
        providerPaymentId: string;
        notes: Record<string, string>;
    }): Promise<void>;
}

/**
 * Where a provider subscription stands, asked when a cancel is refused
 * (`provider-cancel.job.ts`):
 *
 * - `ended` — cancelled, completed or expired: it charges nothing more.
 * - `created` — never authorised; it lapses at its `expire_by`.
 * - `authorised` — authorised, its first charge still ahead (no cycle
 *   running, so only a cancel now is accepted).
 * - `running` — charging, with charges left.
 * - `last-cycle` — charging its last cycle; it completes by itself.
 * - `failing` — a charge failed (pending, being retried) or halted.
 * - `unknown` — anything else.
 */
export type SubscriptionStanding =
    | "ended"
    | "created"
    | "authorised"
    | "running"
    | "last-cycle"
    | "failing"
    | "unknown";

export interface ProviderStatusCapability {
    /** `ref` is the checkout's provider subscription id, or its order's. */
    checkoutStatus(ref: string, oneTime: boolean): Promise<CheckoutStatus>;
    /** Where a provider subscription stands; absent: never asked. */
    subscriptionStanding?(ref: string): Promise<SubscriptionStanding>;
}

/**
 * Giving a double charge back in full (DEC-164, owner 17 Oct 2026: "for
 * double charge we can make the payment automatic refund"). Asked again
 * for a payment already refunded in full, the adapter answers with that
 * refund rather than refunding twice. A refusal (`REFUSED`) carries the
 * provider's own words in its message, for the owner's note.
 */
export interface ProviderRefundCapability {
    refundPayment(input: {
        providerPaymentId: string;
        /** Saroh's reference, kept in the refund's notes. */
        reference: string;
        /** Whose and why, in the refund's notes too (absent: not said). */
        organizationId?: string | null;
        providerSubscriptionId?: string | null;
        reason?: string | null;
    }): Promise<{ providerRefundId: string; amountPaise: number | null }>;
}

/**
 * What the browser needs to open the provider's own checkout window over
 * Saroh (DEC-093): its public key, the subscription or order to pay, and
 * the business's details pre-filled. Never a secret.
 */
export interface CheckoutHandoff {
    provider: string;
    /** The provider's public key (Razorpay's key id). */
    keyId: string;
    subscriptionId: string | null;
    orderId: string | null;
    /** An order's amount, GST included, in paise; null for a subscription. */
    amountPaise: number | null;
    currency: string;
    /**
     * Cards only (stage 9, KTD4): Razorpay takes a currency other than
     * rupees only by card, so the window shows nothing else. Absent: false.
     */
    cardOnly?: boolean;
    prefill: {
        name: string | null;
        email: string | null;
        contact: string | null;
    };
    /** The provider's customer, where its window takes one (an order). */
    customerId?: string | null;
    /** Who is billed, shown on the provider's payment record. */
    notes?: Record<string, string>;
    /**
     * The order sets up autopay (billing map U7): the window is opened
     * with `recurring: "1"` and the customer. Absent: false.
     */
    recurring?: boolean;
}

/**
 * A provider call that failed, classified: `REFUSED` is an answer it would
 * give again (a 4xx), `UNKNOWN` may have worked (network, timeout, 5xx, 429).
 * Never carries the request, a credential or the provider's body.
 */
export class BillingProviderError extends Error {
    constructor(
        readonly kind: "REFUSED" | "UNKNOWN",
        message: string,
        /**
         * The provider's own words for a refusal (Razorpay's
         * `error.description`), where an operator needs them. Never a
         * request, a credential or a card detail.
         */
        readonly said?: string,
    ) {
        super(message);
        this.name = "BillingProviderError";
    }
}

/**
 * A provider-agnostic view of one VERIFIED billing webhook. The subscription
 * state machine is driven off this shape, never off raw provider JSON. `status`
 * is the target subscription status, or `"IGNORED"` for an event that carries
 * no state change.
 */
export interface ParsedBillingEvent {
    /** The raw provider event/type string, for audit (e.g. "subscription.charged"). */
    type: string;
    /** Stable per-event idempotency id — the inbox `(provider, providerEventId)`. */
    providerEventId: string;
    /** The provider's subscription id this event concerns (matches `Subscription`). */
    providerSubscriptionId?: string;
    /** The normalized target status, or `"IGNORED"` for a non-state event. */
    status: SubscriptionStatus | "IGNORED";
    /** What happened (U15); absent reads as "other". */
    phase?: BillingEventPhase;
    /** When the provider says it happened; orders late deliveries (U15). */
    eventAt?: Date | null;
    /** The end of the period the subscription is now paid to, when sent. */
    currentPeriodEnd?: Date | null;
    /**
     * The provider's id for the payment this event reports, when it carries
     * one (a `charged` event). Kept on Saroh's invoice for the charge (U17).
     */
    providerPaymentId?: string | null;
    /** That payment's amount in paise, when the event carries it. */
    paymentAmountPaise?: number | null;
    /**
     * That payment's currency, whether its card was issued outside India,
     * and, for a payment not in rupees, its value in rupees as the provider
     * settles it (stage 9, KTD5; Razorpay's `currency`, `international`,
     * `base_amount`, `base_currency`). Absent when the event doesn't say.
     */
    paymentCurrency?: string | null;
    paymentInternational?: boolean | null;
    paymentBaseAmount?: number | null;
    paymentBaseCurrency?: string | null;
    /** When the payer made that payment, by the provider's clock (Razorpay's `created_at`). */
    paymentCreatedAt?: Date | null;
    /** The provider's customer it bills, when the event names one. */
    providerCustomerId?: string | null;
    /** A `refund.*` event's refund (DEC-166). */
    refund?: ProviderRefundEvent;
    /** A `payment.dispute.*` event's dispute (DEC-166). */
    dispute?: ProviderDisputeEvent;
    // Saroh's own bills on tokens (billing map U9): what routes the event
    // to a charge or a token. Notes are a cross-check, never the key.
    /** The order a payment, order or notice event is about. */
    providerOrderId?: string;
    /** The token a setup payment made (token events name no order). */
    paymentTokenId?: string;
    /** The payment's method, lower case (upi, card, ...). */
    paymentMethod?: string;
    /** A failed payment's reason, as a short code only. */
    paymentFailureReason?: string;
    /** Saroh's ids from the payment's notes, only when cuid-shaped. */
    sarohRef?: { billId?: string; mandateId?: string };
    /** A `token.*` event's token: a masked hint or last four only. */
    token?: TokenChange;
    /** An `order.notification.*` event: the pre-debit notice's fate. */
    notification?: { providerOrderId: string; status: "DELIVERED" | "FAILED" };
}

/** A token's state from an event or a read (billing map U9). */
export type TokenChange = Pick<
    ProviderToken,
    | "status"
    | "providerTokenId"
    | "method"
    | "maxAmountPaise"
    | "expiresAt"
    | "displayHint"
    | "failureReason"
>;

/**
 * A refund on a payment, as the provider's `refund.*` webhook reports it
 * (DEC-166): kept as a `BillingRefund`, its status as the provider last
 * said.
 */
export interface ProviderRefundEvent {
    providerRefundId: string;
    providerPaymentId: string;
    amountPaise: number | null;
    status: "PENDING" | "PROCESSED" | "FAILED";
}

/** A dispute (a chargeback) on a payment, from `payment.dispute.*` (DEC-166). */
export interface ProviderDisputeEvent {
    providerDisputeId: string;
    providerPaymentId: string;
    amountPaise: number | null;
    /** OPEN | UNDER_REVIEW | ACTION_REQUIRED | WON | LOST | CLOSED */
    status: string;
    /** The provider's reason code, when it gives one. */
    reason: string | null;
}

/** One payment the provider took on a subscription or order (DEC-166). */
export interface ProviderPaidCharge {
    providerPaymentId: string;
    /** What it took, in paise, GST included; null when it didn't say. */
    amountPaise: number | null;
    paidAt: Date | null;
}

/**
 * What the provider took on a subscription or a one-time order, read by the
 * daily reconcile (`billing-reconcile.job.ts`) to find a payment Saroh never
 * heard of and an invoice whose total isn't what was paid. Optional on the
 * port: a provider without it is never reconciled.
 */
export interface ProviderReconcileCapability {
    /** `ref` is the subscription id, or the order's when `oneTime`. */
    paidCharges(ref: string, oneTime: boolean): Promise<ProviderPaidCharge[]>;
}

/**
 * Saroh billing on Razorpay tokens (billing map U6): autopay set up with
 * its first payment, renewal debits, token read and cancel, and one-time
 * bill orders, all on Saroh's platform keys. Every method takes the
 * business and resolves the keys itself. Errors are
 * {@link BillingProviderError} `REFUSED` or `UNKNOWN` only (a debit asked
 * too soon is the `NOT_YET` status, never a throw).
 */
export type TokenMethod = "UPI" | "CARD";

export interface TokenSetupInput {
    organizationId: string;
    /** A bill's first payment, or the ₹1 check of a mandate. */
    purpose: { billId: string; attempt: number } | { mandateId: string };
    method: TokenMethod;
    /** The billing profile's Razorpay customer (DEC-167). */
    providerCustomerId: string;
    /** Required for CARD; only checked, never sent. */
    customerPhone: string | null;
    firstAmountPaise: number;
    maxAmountPaise: number;
    /** The first renewal instant. */
    startAt: Date;
    description: string;
}

export interface TokenSetupResult {
    setupOrderId: string;
    providerCustomerId: string;
    clientParams: {
        razorpayOrderId: string;
        razorpayCustomerId: string;
        recurring: true;
        method: string;
    };
}

export interface BillOrderInput {
    organizationId: string;
    billId: string;
    attempt: number;
    amountPaise: number;
    /** INR or USD. */
    currency: string;
}

export interface GetTokenInput {
    organizationId: string;
    providerCustomerId: string;
    providerTokenId: string | null;
    setupOrderId: string | null;
}

export interface ProviderToken {
    status: "PENDING" | "ACTIVE" | "PAUSED" | "CANCELLED" | "FAILED";
    providerTokenId: string | null;
    method: TokenMethod | null;
    maxAmountPaise: number | null;
    expiresAt: Date | null;
    displayHint: string | null;
    failureReason: string | null;
    setupPayment: { providerPaymentId: string; captured: boolean } | null;
}

export interface PrepareTokenChargeInput {
    organizationId: string;
    billId: string;
    attempt: number;
    providerTokenId: string;
    providerCustomerId: string;
    method: TokenMethod;
    amountPaise: number;
    maxAmountPaise: number;
    debitAt: Date;
}

export interface PreparedTokenCharge {
    providerOrderId: string;
    notice: "ORDER" | "NONE";
    notificationStatus: "PENDING" | "DELIVERED" | "FAILED" | "NOT_NEEDED";
    debitAfter: Date;
}

export interface TokenChargeInput {
    organizationId: string;
    billId: string;
    attempt: number;
    providerOrderId: string;
    providerTokenId: string;
    providerCustomerId: string;
    amountPaise: number;
    /** The token's limit, checked before any call. */
    maxAmountPaise: number;
}

export interface TokenChargeResult {
    status: "PENDING" | "SUCCEEDED" | "FAILED" | "NOT_YET";
    providerPaymentId: string | null;
}

/** A prepared order's debit, as Razorpay has it now (the merchant `FoundMandateCharge`). */
export interface FoundTokenCharge {
    status: "NONE" | "PENDING" | "SUCCEEDED" | "FAILED";
    providerPaymentId: string | null;
    amountPaise?: number | null;
    currency?: string | null;
}

/**
 * A captured payment's money facts, read from Razorpay for the confirm and
 * reconcile paths, so they decide an invoice as the webhook's facts do
 * (review 30 Nov; stage 9, KTD5). Null where Razorpay doesn't say.
 */
export interface TokenPaymentFacts {
    currency: string | null;
    international: boolean | null;
    baseAmount: number | null;
    baseCurrency: string | null;
    /** Lower case (upi, card, ...), only when code-shaped. */
    method: string | null;
    /** When the payer made it, by Razorpay's clock (`created_at`); null when it didn't say. */
    createdAt: Date | null;
}

export interface BillingTokenCapability {
    /** One payment's facts (`GET /payments/:id`); read-only. */
    paymentFacts(input: {
        organizationId: string;
        providerPaymentId: string;
    }): Promise<TokenPaymentFacts>;
    createSetup(input: TokenSetupInput): Promise<TokenSetupResult>;
    createBillOrder(
        input: BillOrderInput,
    ): Promise<{ providerOrderId: string }>;
    getToken(input: GetTokenInput): Promise<ProviderToken>;
    prepareCharge(input: PrepareTokenChargeInput): Promise<PreparedTokenCharge>;
    charge(input: TokenChargeInput): Promise<TokenChargeResult>;
    findCharge(input: {
        organizationId: string;
        providerOrderId: string;
    }): Promise<FoundTokenCharge>;
    cancelToken(input: {
        organizationId: string;
        providerCustomerId: string;
        providerTokenId: string;
    }): Promise<void>;
    /** Checkout's handler signature over `order_id|payment_id`; no call, no flag. */
    verifyReturn(input: {
        providerOrderId: string;
        providerPaymentId: string;
        signature: string;
    }): Promise<boolean>;
}

export interface BillingProvider {
    readonly name: string;
    /** Create the org's subscription with the provider (real adapters: HTTP). */
    createSubscription(
        input: CreateSubscriptionInput,
    ): Promise<CreateSubscriptionResult>;
    /** Cancel the provider subscription (real adapters: HTTP). */
    cancelSubscription(
        providerSubscriptionId: string,
        options?: CancelSubscriptionOptions,
    ): Promise<void>;
    /** Provider plan objects for the catalogue (U15); absent: can't sell them. */
    readonly plans?: ProviderPlanCapability;
    /** Items on the next charge (U16 add-ons); absent: can't bill them. */
    readonly charges?: ProviderChargeCapability;
    /** One-time payments (DEC-093 yearly); absent: can't sell yearly. */
    readonly orders?: ProviderOrderCapability;
    /** Asking how a checkout stands (DEC-093); absent: the webhook alone. */
    readonly statuses?: ProviderStatusCapability;
    /** Saroh's ids on a payment; absent: the provider keeps none. */
    readonly paymentNotes?: ProviderPaymentNotesCapability;
    /** The provider's own customer record; absent: the window's prefill alone. */
    readonly customers?: ProviderCustomerCapability;
    /** Refunds (a double charge); absent: the owner refunds by hand. */
    readonly refunds?: ProviderRefundCapability;
    /** What it took, for the daily reconcile (DEC-166); absent: never asked. */
    readonly reconcile?: ProviderReconcileCapability;
    /** Saroh billing on tokens (billing map U6); absent: no token path. */
    readonly tokens?: BillingTokenCapability;
    /**
     * The public key the browser opens the provider's checkout with, or
     * null when there's no such window (the page link is used instead).
     */
    publicKey?(): string | null;
    /**
     * Constant-time HMAC verify over the RAW bytes using Saroh's PLATFORM
     * webhook secret (from `process.env`). Never throws on mismatch — returns
     * `false` so the caller rejects with 401 BEFORE parsing or any DB write.
     */
    verifyWebhook(rawBody: Buffer, headers: WebhookHeaders): boolean;
    /** True when the webhook secret is unset, so every webhook fails (U9). */
    webhookSecretMissing?(): boolean;
    /**
     * Normalize an ALREADY-VERIFIED payload into a {@link ParsedBillingEvent}.
     * `providerEventId` must be unique per DELIVERY, not per event type: the
     * inbox drops a repeat as a duplicate (PAY-04).
     */
    parseWebhook(
        payload: unknown,
        headers?: WebhookHeaders,
    ): ParsedBillingEvent;
}

/** Factory over the concrete providers — injectable so tests swap in a fake. */
export interface BillingProviderFactory {
    get(name: string): BillingProvider;
}

/** DI token for the {@link BillingProviderFactory}. */
export const BILLING_PROVIDER_FACTORY = Symbol("BILLING_PROVIDER_FACTORY");

/** Read a single header value case-insensitively (first value if repeated). */
export function headerValue(
    headers: WebhookHeaders,
    name: string,
): string | undefined {
    const target = name.toLowerCase();
    for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === target) {
            const value = headers[key];
            return Array.isArray(value) ? value[0] : value;
        }
    }
    return undefined;
}
