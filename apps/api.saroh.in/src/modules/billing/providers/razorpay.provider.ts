import { createHmac, timingSafeEqual } from "node:crypto";

import { Logger } from "@nestjs/common";

import type { FeatureFlagService } from "../../feature-flags/feature-flags.service";
import type {
    BillingCustomer,
    BillingEventPhase,
    BillingProvider,
    BillingTokenCapability,
    CancelSubscriptionOptions,
    CheckoutStatus,
    CreateOrderInput,
    CreateProviderPlanInput,
    CreateSubscriptionInput,
    CreateSubscriptionResult,
    CustomerCreated,
    NextChargeItem,
    ParsedBillingEvent,
    ProfileCustomer,
    ProviderChargeCapability,
    ProviderCustomer,
    ProviderCustomerCapability,
    ProviderOrderCapability,
    ProviderPaymentNotesCapability,
    ProviderPlanCapability,
    ProviderReconcileCapability,
    ProviderRefundCapability,
    ProviderStatusCapability,
    SubscriptionStanding,
    SubscriptionStatus,
    WebhookHeaders,
} from "./billing-provider.port";
import { BillingProviderError, headerValue } from "./billing-provider.port";
import {
    RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET,
    RAZORPAY_WEBHOOK_SECRET,
    readPlatformSecret,
    requirePlatformSecret,
} from "./platform-secrets";
import {
    razorpayPaidCharges,
    razorpayRefundOrDispute,
} from "./razorpay-reconcile";
import { razorpayEntityId, razorpaySarohFields } from "./razorpay-token-events";
import { SarohRazorpayTokens } from "./razorpay-tokens";

/** How long one call to Razorpay may take (Node's fetch has no deadline). */
const CALL_TIMEOUT_MS = 15_000;

/**
 * How many charges a subscription is made for when the caller names none.
 * Razorpay asks for a count (`total_count`). The checkout names what one
 * autopay approval covers (DEC-161: the catalogue's `autopay.charges`, 12
 * today, at most 1,200); this open-ended fallback is what U15 made before
 * there was a count. Confirmed accepted in test mode (OQ-6).
 */
const TOTAL_COUNT: Record<string, number> = { month: 120, year: 10 };

/** Razorpay's order ids; an order is a one-time payment, never cancelled. */
const ORDER_PREFIX = "order_";

/** How many pages of plans `findPlan` reads before giving up. */
const FIND_PLAN_PAGES = 5;
const FIND_PLAN_PAGE_SIZE = 100;

/** The note Saroh's reference travels in on a Razorpay object. */
const REFERENCE_NOTE = "saroh_ref";

/** The 4xx answers that are a refusal (it would answer the same again); 429 is a retry. */
const REFUSAL_STATUSES = Array.from({ length: 100 }, (_, i) => 400 + i).filter(
    (status) => status !== 429,
);
/** A rate-limited call is asked again this many times before it fails. */
const RATE_LIMIT_RETRIES = 2;
/** The longest pause a `Retry-After` is honoured for; longer, the caller retries. */
const RATE_LIMIT_WAIT_MAX_MS = 10_000;
/** The pause when a 429 names none. */
const RATE_LIMIT_WAIT_DEFAULT_MS = 2_000;

/** A `Retry-After` (seconds, or an HTTP date) as a pause, within bounds. */
export function retryAfterMs(
    header: string | null,
    now: number = Date.now(),
): number {
    const v = header?.trim();
    let ms = RATE_LIMIT_WAIT_DEFAULT_MS;
    if (v && /^\d+(\.\d+)?$/.test(v)) ms = Number(v) * 1000;
    else if (v && Number.isFinite(Date.parse(v))) ms = Date.parse(v) - now;
    return Math.min(Math.max(ms, 0), RATE_LIMIT_WAIT_MAX_MS);
}

/** Razorpay keeps at most 15 notes on anything. */
const PAYMENT_NOTES_MAX = 15;

/** Razorpay keeps at most 15 notes, each at most 256 characters. */
const NOTE_MAX = 250;

function note(value: string | null | undefined): string | null {
    const v = value?.replace(/\s+/g, " ").trim();
    return v ? v.slice(0, NOTE_MAX) : null;
}

/** The address on one line, as Razorpay's notes hold it. */
function addressLine(c: BillingCustomer): string | null {
    const a = c.address;
    if (!a) return null;
    return note(
        [a.line1, a.line2, a.city, a.state, a.postalCode]
            .filter((p) => p?.trim())
            .join(", "),
    );
}

/**
 * Who is billed, as notes on a subscription, an order or the checkout
 * window: Razorpay's dashboard and its payment records show them. They
 * name the billing profile and the business (its Saroh address), so a
 * payment on a profile's customer is matched to its business (R12).
 */
export function billingNotes(
    c: BillingCustomer | null | undefined,
): Record<string, string> {
    if (!c) return {};
    const out: Record<string, string> = {};
    const put = (k: string, v: string | null | undefined) => {
        const n = note(v);
        if (n) out[k] = n;
    };
    put("billing_name", c.name);
    put("business_name", c.businessName);
    put("email", c.email);
    put("phone", c.contact);
    put("gstin", c.gstin);
    put("billing_address", addressLine(c));
    put("billing_profile_id", c.billingProfileId);
    put("saroh_business", c.businessSlug);
    return out;
}

/**
 * A name Razorpay's customer API takes: 3 to 50 characters of letters,
 * numbers, spaces and . ' / @ ( ) — "&" and the like become spaces.
 */
export function razorpayCustomerName(
    c: Pick<BillingCustomer, "name" | "businessName" | "email">,
): string | null {
    const clean = (v: string | null | undefined) =>
        (v ?? "")
            .replace(/&/g, " and ")
            .replace(/[^\p{L}\p{N} .'/@()-]/gu, " ")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 50)
            .trim();
    for (const v of [c.name, c.businessName, c.email]) {
        const n = clean(v);
        if (n.length >= 3) return n;
    }
    return null;
}

/**
 * The customer's own fields Razorpay takes: a name it accepts, an email of
 * at most 64 characters, a phone (unless withheld) and a well-formed
 * GSTIN; anything it would refuse is left out rather than sent.
 */
function customerFields(
    input: ProfileCustomer,
    withContact: boolean,
): Record<string, string> {
    const name = razorpayCustomerName(input);
    if (!name) {
        throw new BillingProviderError(
            "REFUSED",
            "Razorpay customer skipped: no usable name",
        );
    }
    const email = input.email && input.email.length <= 64 ? input.email : null;
    const contact = withContact ? razorpayContact(input.contact) : null;
    const gstin =
        input.gstin && /^[0-9A-Z]{15}$/.test(input.gstin) ? input.gstin : null;
    return {
        name,
        ...(email ? { email } : {}),
        ...(contact ? { contact } : {}),
        ...(gstin ? { gstin } : {}),
    };
}

/** A refund's notes: Saroh's reference, the business, its subscription, why. */
export function refundNotes(input: {
    reference: string;
    organizationId?: string | null;
    providerSubscriptionId?: string | null;
    reason?: string | null;
}): Record<string, string> {
    const out: Record<string, string> = { [REFERENCE_NOTE]: input.reference };
    const put = (k: string, v: string | null | undefined) => {
        const n = note(v);
        if (n) out[k] = n;
    };
    put("organizationId", input.organizationId);
    put("saroh_subscription", input.providerSubscriptionId);
    put("saroh_reason", input.reason);
    return out;
}

/** Razorpay's 400 saying a customer with these details already exists. */
async function alreadyExists(res: Response): Promise<boolean> {
    const err = (await res.json().catch(() => ({}))) as {
        error?: { description?: unknown };
    };
    const said = err.error?.description;
    return typeof said === "string" && /already exists/i.test(said);
}

/**
 * A Razorpay customer entity as Saroh reads it: its id, and the profile (or,
 * made before profiles, the business) its notes name.
 */
function customerOf(json: unknown, what: string): ProviderCustomer {
    const c = json as { id?: unknown; notes?: unknown };
    if (typeof c.id !== "string" || !c.id) {
        throw new BillingProviderError(
            "UNKNOWN",
            `Razorpay ${what} failed: missing customer id`,
        );
    }
    // An empty notes object comes back as an empty array.
    const notes =
        c.notes && typeof c.notes === "object" && !Array.isArray(c.notes)
            ? (c.notes as Record<string, unknown>)
            : {};
    const text = (v: unknown) => (typeof v === "string" && v ? v : null);
    return {
        providerCustomerId: c.id,
        billingProfileId: text(notes.billing_profile_id),
        organizationId: text(notes.organizationId),
    };
}

/** A phone Razorpay takes: digits with an optional leading +, 8 to 15. */
function razorpayContact(raw: string | null): string | null {
    const v = raw?.replace(/[\s()-]/g, "") ?? "";
    return /^\+?\d{8,14}$/.test(v) ? v : null;
}

/**
 * Razorpay PLATFORM billing adapter (S7-005, U15).
 *
 * Charges an Organization for its Saroh subscription via the Razorpay
 * Subscriptions API, authenticated with Saroh's OWN platform key
 * (`SAROH_RAZORPAY_KEY_ID` / `SAROH_RAZORPAY_KEY_SECRET`). Webhooks are verified
 * with `SAROH_RAZORPAY_WEBHOOK_SECRET`.
 *
 * U15 adds the provider plans the catalogue's paid rows bill on
 * (`POST /plans`), a subscription on one of them with a start date and an
 * upfront charge, and cancel now or at the cycle's end. Written to Razorpay's
 * published API and **not yet run against test mode**: the spike's answers
 * are recorded as unverified in `docs/architecture/PRICING_ROLLOUT.md`.
 *
 * CREDENTIAL BOUNDARY: this adapter reads ONLY those `SAROH_*` platform vars —
 * never a per-org merchant credential. Errors are SANITIZED to the HTTP status
 * only; the auth header, key secret, and raw body are never logged or surfaced.
 */
export class RazorpayBillingProvider implements BillingProvider {
    readonly name = "RAZORPAY";
    private readonly logger = new Logger(RazorpayBillingProvider.name);
    private readonly baseUrl = "https://api.razorpay.com/v1";
    private readonly signatureHeaderName = "x-razorpay-signature";

    /** The HTTP call; a spec swaps it for a fake. */
    fetchFn: typeof fetch = (input, init) => fetch(input, init);
    /** The pause before a rate-limited call is asked again; a spec swaps it. */
    sleepFn: (ms: number) => Promise<void> = (ms) =>
        new Promise((resolve) => setTimeout(resolve, ms));

    readonly plans: ProviderPlanCapability = {
        findPlan: (reference) => this.findPlan(reference),
        createPlan: (input) => this.createPlan(input),
    };

    readonly charges: ProviderChargeCapability = {
        addToNextCharge: (item) => this.addToNextCharge(item),
    };

    readonly orders: ProviderOrderCapability = {
        createOrder: (input) => this.createOrder(input),
    };

    /**
     * Saroh billing on tokens (billing map U6): set when the factory hands
     * over the flags service, which the adapter asks before each set-up and
     * charge. No caller yet (U7).
     */
    readonly tokens?: BillingTokenCapability;

    constructor(flags?: Pick<FeatureFlagService, "isEnabled">) {
        if (flags) this.tokens = new SarohRazorpayTokens(flags);
    }

    readonly customers: ProviderCustomerCapability = {
        configured: () =>
            Boolean(
                readPlatformSecret(RAZORPAY_KEY_ID) &&
                readPlatformSecret(RAZORPAY_KEY_SECRET),
            ),
        createCustomer: (input, options) => this.createCustomer(input, options),
        existingCustomer: (input, options) =>
            this.existingCustomer(input, options),
        findCustomer: (id) => this.findCustomer(id),
        updateCustomer: (id, input, options) =>
            this.updateCustomer(id, input, options),
    };

    readonly statuses: ProviderStatusCapability = {
        checkoutStatus: (ref, oneTime) =>
            oneTime ? this.orderStatus(ref) : this.subscriptionStatus(ref),
        subscriptionStanding: (ref) => this.subscriptionStanding(ref),
    };

    readonly paymentNotes: ProviderPaymentNotesCapability = {
        setPaymentNotes: (input) => this.setPaymentNotes(input),
    };

    readonly refunds: ProviderRefundCapability = {
        refundPayment: (input) => this.refundPayment(input),
    };

    /** What it took, for the daily reconcile (DEC-166, `razorpay-reconcile.ts`). */
    readonly reconcile: ProviderReconcileCapability = {
        paidCharges: (ref, oneTime) =>
            razorpayPaidCharges(
                (what, path) => this.call(what, "GET", path),
                ref,
                oneTime,
            ),
    };

    /** The key id Checkout opens with: public by design, never the secret. */
    publicKey(): string | null {
        return readPlatformSecret(RAZORPAY_KEY_ID) ?? null;
    }

    async createSubscription(
        input: CreateSubscriptionInput,
    ): Promise<CreateSubscriptionResult> {
        // A coupon (U16). Razorpay takes money off a subscription only
        // through an Offer made in its Dashboard and passed as `offer_id`
        // (confirmed in test mode; Offers can't be made through the API).
        // A coupon without one is refused, asking nothing: never charge the
        // full amount for a discounted plan. Razorpay applies the Offer's
        // own discount, so it must match the coupon's; there is no
        // documented way to read an Offer's terms back to check
        // (`PRICING_ROLLOUT.md`).
        const offerId =
            input.discount && input.discount.amountPaise > 0
                ? (input.discount.razorpayOfferId ?? null)
                : undefined;
        if (offerId === null) {
            throw new BillingProviderError(
                "REFUSED",
                "Razorpay subscription creation refused: the coupon has no Razorpay offer",
            );
        }
        const openEnded = TOTAL_COUNT[input.interval] ?? TOTAL_COUNT.month;
        const body: Record<string, unknown> = {
            total_count: input.totalCount ?? openEnded,
            quantity: 1,
            customer_notify: 1,
            notes: {
                sarohPlanKey: input.planKey,
                organizationId: input.organizationId,
                ...(input.reference
                    ? { [REFERENCE_NOTE]: input.reference }
                    : {}),
                ...billingNotes(input.customer),
            },
        };
        if (input.providerPlanId) body.plan_id = input.providerPlanId;
        // Taken on create (checked in test mode, 17 Oct 2026): without it
        // the subscription has no customer until someone pays.
        if (input.providerCustomerId) {
            body.customer_id = input.providerCustomerId;
        }
        if (offerId) body.offer_id = offerId;
        if (input.startAt) {
            body.start_at = Math.floor(input.startAt.getTime() / 1000);
        }
        // Until when it may be authorised: "Unix timestamp that indicates
        // till when the customer can make the authorisation payment"
        // (https://razorpay.com/docs/api/payments/subscriptions/create-subscription/,
        // default 30 years). Unverified in test mode: that an expired one
        // can't be approved late and sends `subscription.expired`.
        if (input.expireBy) {
            body.expire_by = Math.floor(input.expireBy.getTime() / 1000);
        }
        if (input.upfront && input.upfront.amountPaise > 0) {
            body.addons = [
                {
                    item: {
                        name: input.upfront.name,
                        amount: input.upfront.amountPaise,
                        currency: input.currency,
                    },
                },
            ];
        }
        // With an Offer, a refusal keeps Razorpay's words: the checkout
        // logs them when it falls back from an automatic coupon (F1).
        const res = await this.call(
            "subscription creation",
            "POST",
            "/subscriptions",
            body,
            offerId ? { accept: REFUSAL_STATUSES } : {},
        );
        if (!res.ok) {
            const err = (await res.json().catch(() => ({}))) as {
                error?: { description?: unknown; field?: unknown };
            };
            const words = [err.error?.field, err.error?.description]
                .filter((w): w is string => typeof w === "string" && !!w)
                .join(": ")
                .slice(0, 200);
            this.logger.warn(
                `Razorpay subscription creation failed with HTTP ${res.status}`,
            );
            throw new BillingProviderError(
                "REFUSED",
                `Razorpay subscription creation failed (HTTP ${res.status})`,
                words || undefined,
            );
        }
        const json = (await res.json()) as {
            id?: string;
            customer_id?: string;
            status?: string;
            short_url?: string;
            current_end?: number | null;
        };
        if (!json.id) {
            throw new BillingProviderError(
                "UNKNOWN",
                "Razorpay subscription creation failed: missing subscription id",
            );
        }
        return {
            providerSubscriptionId: json.id,
            providerCustomerId: json.customer_id,
            status: statusFor(json.status) ?? "ACTIVE",
            currentPeriodEnd: unixDate(json.current_end),
            ...(json.short_url ? { authorisationUrl: json.short_url } : {}),
        };
    }

    async cancelSubscription(
        providerSubscriptionId: string,
        options: CancelSubscriptionOptions = {},
    ): Promise<void> {
        // A one-time payment has nothing to cancel: paid, it's done; unpaid,
        // Razorpay lets the order lapse on its own (DEC-093).
        if (providerSubscriptionId.startsWith(ORDER_PREFIX)) return;
        await this.call(
            "subscription cancel",
            "POST",
            `/subscriptions/${encodeURIComponent(providerSubscriptionId)}/cancel`,
            { cancel_at_cycle_end: options.atCycleEnd === false ? 0 : 1 },
        );
    }

    verifyWebhook(rawBody: Buffer, headers: WebhookHeaders): boolean {
        const provided = headerValue(headers, this.signatureHeaderName);
        if (!provided) return false;

        // Platform webhook secret, resolved at use time. A secret-free throw if
        // it is unset would surface as a 500; a missing secret means we cannot
        // verify, so treat it as a verification failure instead.
        const secret = this.webhookSecretOrNull();
        if (!secret) return false;

        const expected = createHmac("sha256", secret)
            .update(rawBody)
            .digest("hex");

        return safeEqualHex(provided, expected);
    }

    parseWebhook(
        payload: unknown,
        headers: WebhookHeaders = {},
    ): ParsedBillingEvent {
        const body = (payload ?? {}) as {
            event?: string;
            created_at?: number;
            payload?: {
                subscription?: {
                    entity?: {
                        id?: string;
                        status?: string;
                        current_end?: number | null;
                        customer_id?: string | null;
                    };
                };
                payment?: {
                    entity?: {
                        id?: string;
                        amount?: number;
                        currency?: string;
                        international?: boolean;
                        base_amount?: number;
                        base_currency?: string;
                        customer_id?: string | null;
                        created_at?: number;
                    };
                };
                order?: { entity?: { id?: string } };
            };
        };

        const type = body.event ?? "unknown";
        const entity = body.payload?.subscription?.entity;
        // A yearly plan's one payment (DEC-093): the order stands where a
        // subscription would, and its `order.paid` is the charge.
        const order =
            type === "order.paid" ? body.payload?.order?.entity : undefined;
        const providerSubscriptionId = entity?.id ?? order?.id;
        const customerId =
            entity?.customer_id ?? body.payload?.payment?.entity?.customer_id;

        return {
            type,
            // Razorpay's own id for this delivery; without it, the event's
            // time. `type:subscription` alone was the same for every month's
            // `subscription.charged`, so the second was dropped (PAY-04).
            providerEventId:
                headerValue(headers, "x-razorpay-event-id") ??
                `${type}:${providerSubscriptionId ?? razorpayEntityId(payload) ?? "unknown"}:${body.created_at ?? "unknown"}`,
            providerSubscriptionId,
            status: outcomeFor(type),
            phase: phaseFor(type),
            eventAt: unixDate(body.created_at),
            ...(entity && "current_end" in entity
                ? { currentPeriodEnd: unixDate(entity.current_end) }
                : {}),
            ...(body.payload?.payment?.entity?.id
                ? { providerPaymentId: body.payload.payment.entity.id }
                : {}),
            ...(typeof body.payload?.payment?.entity?.amount === "number"
                ? { paymentAmountPaise: body.payload.payment.entity.amount }
                : {}),
            ...paymentFacts(body.payload?.payment?.entity),
            ...(typeof body.payload?.payment?.entity?.created_at === "number"
                ? {
                      paymentCreatedAt: unixDate(
                          body.payload.payment.entity.created_at,
                      ),
                  }
                : {}),
            ...(customerId ? { providerCustomerId: customerId } : {}),
            // A refund or a dispute on a payment (DEC-166).
            ...razorpayRefundOrDispute(type, payload),
            // Saroh's own bills on tokens (billing map U9).
            ...razorpaySarohFields(type, payload),
        };
    }

    webhookSecretMissing(): boolean {
        return !this.webhookSecretOrNull();
    }

    // ── One-time payments and asking how a checkout stands (DEC-093) ────

    /**
     * A billing profile as a new Razorpay customer (DEC-167): its legal
     * name, billing email, phone and GSTIN. Its notes hold only what never
     * changes: the profile's id, its owner and the first business on it
     * (its address, slug): notes are create-only (a `PUT` leaves them
     * unchanged, checked in test mode), so a billing name, GSTIN or address
     * there would go stale; the details as billed stay on each
     * subscription's or order's notes.
     * `fail_existing: "1"`: Razorpay refuses a second customer with the same
     * email and phone with a 400 "Customer already exists for the merchant"
     * (checked in test mode), answered as `exists`; the same email without
     * a phone makes a new one. Which customer that is, {@link existingCustomer}.
     */
    private async createCustomer(
        input: ProfileCustomer,
        options: { withContact: boolean },
    ): Promise<CustomerCreated> {
        const res = await this.call(
            "customer creation",
            "POST",
            "/customers",
            this.customerBody(input, options.withContact, "1"),
            { accept: [400] },
        );
        if (res.status === 400) {
            if (await alreadyExists(res)) return "exists";
            throw new BillingProviderError(
                "REFUSED",
                "Razorpay customer creation failed (HTTP 400)",
            );
        }
        const json = (await res.json()) as { id?: string };
        if (!json.id) {
            throw new BillingProviderError(
                "UNKNOWN",
                "Razorpay customer creation failed: missing customer id",
            );
        }
        return { providerCustomerId: json.id };
    }

    /**
     * The customer Razorpay holds for the same email and phone: the same
     * create with `fail_existing: "0"`, which "fetches details of the
     * existing customer" (Razorpay's create-customer docs) — its id and its
     * notes, so Saroh's `billing_profile_id` says whether it is this
     * profile's own (an earlier try whose answer was lost) or another's
     * (`organizationId` on one made per business before profiles). Not yet run
     * in test mode: that the answer carries the notes is from the docs'
     * customer entity.
     */
    private async existingCustomer(
        input: ProfileCustomer,
        options: { withContact: boolean },
    ): Promise<ProviderCustomer> {
        const res = await this.call(
            "customer lookup",
            "POST",
            "/customers",
            this.customerBody(input, options.withContact, "0"),
        );
        return customerOf(await res.json(), "customer lookup");
    }

    /**
     * A customer by id (`GET /customers/:id`); null when Razorpay has none
     * by it (it answers an unknown id with a 400 "does not exist", or 404).
     */
    private async findCustomer(
        providerCustomerId: string,
    ): Promise<ProviderCustomer | null> {
        const res = await this.call(
            "customer fetch",
            "GET",
            `/customers/${encodeURIComponent(providerCustomerId)}`,
            undefined,
            { accept: [400, 404] },
        );
        if (!res.ok) return null;
        return customerOf(await res.json(), "customer fetch");
    }

    private customerBody(
        input: ProfileCustomer,
        withContact: boolean,
        failExisting: "0" | "1",
    ) {
        const notes: Record<string, string> = {
            billing_profile_id: input.billingProfileId,
            saroh_owner: input.ownerUserId,
        };
        const slug = note(input.businessSlug);
        if (slug) notes.saroh_business = slug;
        return {
            ...customerFields(input, withContact),
            fail_existing: failExisting,
            notes,
        };
    }

    /**
     * The profile's details as they are now, on its customer: `PUT
     * /customers/:id` takes the name, email, phone and GSTIN (checked in
     * test mode, 17 Oct 2026). A phone withheld at creation stays withheld.
     * An email and phone another customer has is answered `exists` when
     * Razorpay's 400 says "already exists" (the create's words; the
     * update's are not yet seen in test mode), any other 400 is REFUSED.
     */
    private async updateCustomer(
        providerCustomerId: string,
        input: ProfileCustomer,
        options: { withContact: boolean },
    ): Promise<"updated" | "exists"> {
        const res = await this.call(
            "customer update",
            "PUT",
            `/customers/${encodeURIComponent(providerCustomerId)}`,
            customerFields(input, options.withContact),
            { accept: [400] },
        );
        if (res.status === 400) {
            if (await alreadyExists(res)) return "exists";
            throw new BillingProviderError(
                "REFUSED",
                "Razorpay customer update failed (HTTP 400)",
            );
        }
        return "updated";
    }

    /** A yearly plan's one payment: an order Checkout pays. */
    private async createOrder(
        input: CreateOrderInput,
    ): Promise<{ providerOrderId: string }> {
        const res = await this.call("order creation", "POST", "/orders", {
            amount: input.amountPaise,
            currency: input.currency,
            receipt: input.reference.slice(0, 40),
            notes: {
                sarohPlanKey: input.planKey,
                organizationId: input.organizationId,
                [REFERENCE_NOTE]: input.reference,
                ...billingNotes(input.customer),
            },
        });
        const json = (await res.json()) as { id?: string };
        if (!json.id) {
            throw new BillingProviderError(
                "UNKNOWN",
                "Razorpay order creation failed: missing order id",
            );
        }
        return { providerOrderId: json.id };
    }

    /**
     * A subscription as Razorpay holds it now, read as the event its
     * webhook would send: authorised but not yet charged (a start date
     * ahead), charged, or ended. `created` is still waiting.
     */
    private async subscriptionStatus(id: string): Promise<CheckoutStatus> {
        const res = await this.call(
            "subscription lookup",
            "GET",
            `/subscriptions/${encodeURIComponent(id)}`,
        );
        const json = (await res.json()) as {
            status?: string;
            current_end?: number | null;
            paid_count?: number;
            customer_id?: string | null;
        };
        const end = unixDate(json.current_end);
        const customer = json.customer_id
            ? { providerCustomerId: json.customer_id }
            : {};
        switch (json.status) {
            case "authenticated":
                return {
                    phase: "authenticated",
                    status: "IGNORED",
                    ...customer,
                    // An upfront charge is taken with the authorisation.
                    providerPaymentId: await this.paidInvoicePayment(id),
                };
            case "active":
                return {
                    phase: (json.paid_count ?? 0) > 0 ? "charged" : "activated",
                    status: "ACTIVE",
                    currentPeriodEnd: end,
                    ...customer,
                    providerPaymentId: await this.paidInvoicePayment(id),
                };
            case "pending":
                return { phase: "pending", status: "PAST_DUE" };
            case "halted":
                return { phase: "halted", status: "PAST_DUE" };
            case "cancelled":
            case "expired":
                return { phase: "cancelled", status: "CANCELLED" };
            case "completed":
                return {
                    phase: "completed",
                    status: "CANCELLED",
                    currentPeriodEnd: end,
                };
            default:
                return { phase: "other", status: "IGNORED" };
        }
    }

    /**
     * Where a subscription stands, asked when a cancel is refused. Razorpay
     * cancels only an `active` or `authenticated` one ("Ensure that the
     * Subscription is in the active or authenticated state to cancel",
     * https://razorpay.com/docs/api/payments/subscriptions/cancel-subscription/),
     * refuses a cancel at cycle end with no cycle running or in the last
     * cycle, and one while another operation is in progress. Unverified in
     * test mode: that `pending` and `halted` are refused.
     */
    private async subscriptionStanding(
        id: string,
    ): Promise<SubscriptionStanding> {
        const res = await this.call(
            "subscription lookup",
            "GET",
            `/subscriptions/${encodeURIComponent(id)}`,
        );
        const json = (await res.json()) as {
            status?: string;
            remaining_count?: number | string | null;
        };
        switch (json.status) {
            case "cancelled":
            case "completed":
            case "expired":
                return "ended";
            case "created":
                return "created";
            case "authenticated":
                return "authorised";
            case "active":
                return Number(json.remaining_count ?? 1) > 0
                    ? "running"
                    : "last-cycle";
            case "pending":
            case "halted":
                return "failing";
            default:
                return "unknown";
        }
    }

    /**
     * The payment behind a subscription's latest paid invoice. A
     * subscription carries no payment id (`GET /subscriptions/:id`), so the
     * confirm path, which never sees `subscription.charged`, would write
     * Saroh's invoice without one; `GET /invoices?subscription_id=` lists
     * its invoices, newest first, each paid one with its `payment_id`
     * (checked in test mode, 17 Oct 2026). Null when none is paid yet or
     * the lookup fails: a later `subscription.charged` fills it in.
     */
    private async paidInvoicePayment(
        subscriptionId: string,
    ): Promise<string | null> {
        try {
            const res = await this.call(
                "subscription invoices lookup",
                "GET",
                `/invoices?subscription_id=${encodeURIComponent(subscriptionId)}`,
            );
            const json = (await res.json()) as {
                items?: { status?: string; payment_id?: string | null }[];
            };
            const paid = (json.items ?? []).find(
                (i) => i.status === "paid" && i.payment_id,
            );
            return paid?.payment_id ?? null;
        } catch {
            return null;
        }
    }

    /**
     * Saroh's ids on a payment, so the Razorpay dashboard leads back to
     * Saroh: `PATCH /payments/:id` takes `notes` only, at most 15 pairs
     * (https://razorpay.com/docs/api/payments/update/). The payment's notes
     * are read first and kept, Saroh's added over them, so a note the
     * subscription or order put there isn't lost.
     */
    private async setPaymentNotes(input: {
        providerPaymentId: string;
        notes: Record<string, string>;
    }): Promise<void> {
        const id = encodeURIComponent(input.providerPaymentId);
        const payment = (await (
            await this.call("payment lookup", "GET", `/payments/${id}`)
        ).json()) as { notes?: Record<string, unknown> | unknown[] };
        const had =
            payment.notes && !Array.isArray(payment.notes)
                ? Object.fromEntries(
                      Object.entries(payment.notes).filter(
                          ([k]) => !(k in input.notes),
                      ),
                  )
                : {};
        const room = Math.max(
            0,
            PAYMENT_NOTES_MAX - Object.keys(input.notes).length,
        );
        const notes = {
            ...Object.fromEntries(Object.entries(had).slice(0, room)),
            ...input.notes,
        };
        await this.call("payment notes", "PATCH", `/payments/${id}`, {
            notes,
        });
    }

    /**
     * A double charge given back in full (DEC-164). Razorpay's create
     * refund, `POST /payments/:id/refund`, refunds the whole payment when
     * no amount is sent (https://razorpay.com/docs/api/refunds/create-normal/)
     * and takes `speed`, `notes` and `receipt`; it has no idempotency key,
     * so the payment is read first and one already refunded in full answers
     * with its refund (`GET /payments/:id/refunds`) instead of a second.
     * A 4xx is REFUSED with Razorpay's own `error.description` in the
     * message (the owner's note quotes it); never retried. In test mode on
     * 17 Oct 2026 a full refund, with or without the amount, was refused
     * ("invalid request sent") on a UPI payment where smaller partial
     * refunds went through: verify on production's first real case.
     */
    private async refundPayment(input: {
        providerPaymentId: string;
        reference: string;
        organizationId?: string | null;
        providerSubscriptionId?: string | null;
        reason?: string | null;
    }): Promise<{ providerRefundId: string; amountPaise: number | null }> {
        const id = encodeURIComponent(input.providerPaymentId);
        const payment = (await (
            await this.call("payment lookup", "GET", `/payments/${id}`)
        ).json()) as { amount?: number; amount_refunded?: number };
        const amount = typeof payment.amount === "number" ? payment.amount : 0;
        if (amount > 0 && (payment.amount_refunded ?? 0) >= amount) {
            const list = (await (
                await this.call(
                    "payment refunds lookup",
                    "GET",
                    `/payments/${id}/refunds`,
                )
            ).json()) as { items?: { id?: string }[] };
            const done = (list.items ?? []).find((r) => r.id);
            if (done?.id) {
                return { providerRefundId: done.id, amountPaise: amount };
            }
        }
        const res = await this.call(
            "payment refund",
            "POST",
            `/payments/${id}/refund`,
            {
                speed: "normal",
                receipt: input.reference.slice(0, 40),
                // Whose refund and why, read from Razorpay's refunds list.
                notes: refundNotes(input),
            },
            { accept: REFUSAL_STATUSES },
        );
        if (!res.ok) {
            const err = (await res.json().catch(() => ({}))) as {
                error?: { description?: unknown };
            };
            const said =
                typeof err.error?.description === "string"
                    ? err.error.description.slice(0, 200)
                    : undefined;
            this.logger.warn(
                `Razorpay payment refund failed with HTTP ${res.status}`,
            );
            throw new BillingProviderError(
                "REFUSED",
                `Razorpay payment refund failed (HTTP ${res.status})${said ? `: ${said}` : ""}`,
                said,
            );
        }
        const json = (await res.json()) as { id?: string; amount?: number };
        if (!json.id) {
            throw new BillingProviderError(
                "UNKNOWN",
                "Razorpay payment refund failed: missing refund id",
            );
        }
        return {
            providerRefundId: json.id,
            amountPaise:
                typeof json.amount === "number"
                    ? json.amount
                    : amount > 0
                      ? amount
                      : null,
        };
    }

    /** An order: paid, or still waiting (`created`, `attempted`). */
    private async orderStatus(id: string): Promise<CheckoutStatus> {
        const res = await this.call(
            "order lookup",
            "GET",
            `/orders/${encodeURIComponent(id)}`,
        );
        const json = (await res.json()) as { status?: string };
        if (json.status !== "paid")
            return { phase: "other", status: "IGNORED" };
        const paid = await this.call(
            "order payments lookup",
            "GET",
            `/orders/${encodeURIComponent(id)}/payments`,
        );
        const list = (await paid.json()) as {
            items?: { id?: string; status?: string }[];
        };
        const payment = (list.items ?? []).find(
            (p) => p.status === "captured" && p.id,
        );
        return {
            phase: "charged",
            status: "ACTIVE",
            providerPaymentId: payment?.id ?? null,
        };
    }

    // ── Provider plans (U15) ────────────────────────────────────────────

    private async createPlan(
        input: CreateProviderPlanInput,
    ): Promise<{ providerPlanId: string }> {
        const res = await this.call("plan creation", "POST", "/plans", {
            period: input.period === "year" ? "yearly" : "monthly",
            interval: 1,
            item: {
                name: input.name,
                amount: input.amountPaise,
                currency: input.currency,
            },
            notes: { [REFERENCE_NOTE]: input.reference },
        });
        const json = (await res.json()) as { id?: string };
        if (!json.id) {
            throw new BillingProviderError(
                "UNKNOWN",
                "Razorpay plan creation failed: missing plan id",
            );
        }
        return { providerPlanId: json.id };
    }

    /**
     * Razorpay can't look a plan up by its notes, so this reads the newest
     * pages of plans and matches Saroh's reference. A plan made by a create
     * whose answer was lost is among the newest. Unverified (U15).
     */
    private async findPlan(reference: string): Promise<string | null> {
        for (let page = 0; page < FIND_PLAN_PAGES; page += 1) {
            const res = await this.call(
                "plan lookup",
                "GET",
                `/plans?count=${FIND_PLAN_PAGE_SIZE}&skip=${page * FIND_PLAN_PAGE_SIZE}`,
            );
            const json = (await res.json()) as {
                items?: { id?: string; notes?: Record<string, unknown> }[];
            };
            const items = json.items ?? [];
            const hit = items.find(
                (p) => p.notes?.[REFERENCE_NOTE] === reference && p.id,
            );
            if (hit?.id) return hit.id;
            if (items.length < FIND_PLAN_PAGE_SIZE) return null;
        }
        return null;
    }

    // ── Items on the next charge (U16) ──────────────────────────────────

    /**
     * An add-on owed for a period, as a one-off add-on on the subscription
     * (`POST /subscriptions/:id/addons`), which Razorpay charges with the
     * subscription's next invoice. Unverified (U16): that it is taken with
     * the next charge and not later, that a subscription that is only
     * authenticated (a trial) accepts one. Razorpay keeps no reference, so
     * Saroh's rides in the item's description, and a repeat (a lost answer,
     * or a SENT mark that failed) first looks for the add-on already made.
     */
    private async addToNextCharge(
        item: NextChargeItem,
    ): Promise<{ providerChargeId: string }> {
        const made = await this.findAddon(item);
        if (made) return { providerChargeId: made };
        const res = await this.call(
            "add-on item",
            "POST",
            `/subscriptions/${encodeURIComponent(item.providerSubscriptionId)}/addons`,
            {
                item: {
                    name: item.name,
                    amount: item.amountPaise,
                    currency: item.currency,
                    description: `${REFERENCE_NOTE}:${item.reference}`,
                },
                quantity: 1,
            },
        );
        const json = (await res.json()) as { id?: string };
        if (!json.id) {
            throw new BillingProviderError(
                "UNKNOWN",
                "Razorpay add-on item failed: missing id",
            );
        }
        return { providerChargeId: json.id };
    }

    /**
     * The add-on Saroh already put on the subscription under this reference,
     * read from the newest pages of add-ons (`GET /addons`) as
     * {@link findPlan} reads plans. Unverified (U16): the list's shape.
     */
    private async findAddon(item: NextChargeItem): Promise<string | null> {
        const description = `${REFERENCE_NOTE}:${item.reference}`;
        for (let page = 0; page < FIND_PLAN_PAGES; page += 1) {
            const res = await this.call(
                "add-on lookup",
                "GET",
                `/addons?count=${FIND_PLAN_PAGE_SIZE}&skip=${page * FIND_PLAN_PAGE_SIZE}`,
            );
            const json = (await res.json()) as {
                items?: {
                    id?: string;
                    subscription_id?: string;
                    item?: { description?: string | null };
                }[];
            };
            const items = json.items ?? [];
            const hit = items.find(
                (a) =>
                    a.id &&
                    a.subscription_id === item.providerSubscriptionId &&
                    a.item?.description === description,
            );
            if (hit?.id) return hit.id;
            if (items.length < FIND_PLAN_PAGE_SIZE) return null;
        }
        return null;
    }

    // ── HTTP ────────────────────────────────────────────────────────────

    /**
     * One authenticated call. A 4xx is REFUSED (it would answer the same
     * again); anything else that isn't a success is UNKNOWN. A 429 (rate
     * limited) is asked again after the pause its `Retry-After` names (at
     * most {@link RATE_LIMIT_WAIT_MAX_MS}), up to {@link RATE_LIMIT_RETRIES}
     * times, before it is UNKNOWN for the caller's retries. Only the status
     * is kept: never the request, the auth header or Razorpay's body.
     */
    private async call(
        what: string,
        method: "GET" | "POST" | "PUT" | "PATCH",
        path: string,
        body?: unknown,
        /** Statuses handed back to the caller instead of thrown. */
        options: { accept?: number[] } = {},
    ): Promise<Response> {
        const basic = this.basicAuth();
        let res: Response;
        for (let retry = 0; ; retry += 1) {
            try {
                res = await this.fetchFn(`${this.baseUrl}${path}`, {
                    method,
                    headers: {
                        Authorization: `Basic ${basic}`,
                        ...(body === undefined
                            ? {}
                            : { "Content-Type": "application/json" }),
                    },
                    ...(body === undefined
                        ? {}
                        : { body: JSON.stringify(body) }),
                    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
                });
            } catch {
                // Never echo the request — it carries the platform secret.
                throw new BillingProviderError(
                    "UNKNOWN",
                    `Razorpay ${what} failed: network error`,
                );
            }
            if (res.status !== 429 || retry >= RATE_LIMIT_RETRIES) break;
            const wait = retryAfterMs(res.headers.get("retry-after"));
            this.logger.warn(
                `Razorpay ${what} rate limited; asking again in ${wait} ms`,
            );
            await this.sleepFn(wait);
        }
        if (!res.ok && options.accept?.includes(res.status)) return res;
        if (!res.ok) {
            this.logger.warn(`Razorpay ${what} failed with HTTP ${res.status}`);
            const refused =
                res.status >= 400 && res.status < 500 && res.status !== 429;
            throw new BillingProviderError(
                refused ? "REFUSED" : "UNKNOWN",
                `Razorpay ${what} failed (HTTP ${res.status})`,
            );
        }
        return res;
    }

    private basicAuth(): string {
        const keyId = requirePlatformSecret(RAZORPAY_KEY_ID);
        const keySecret = requirePlatformSecret(RAZORPAY_KEY_SECRET);
        return Buffer.from(`${keyId}:${keySecret}`).toString("base64");
    }

    protected webhookSecretOrNull(): string | null {
        const secret = globalThis.process.env[RAZORPAY_WEBHOOK_SECRET];
        return secret ?? null;
    }
}

/** A Razorpay unix timestamp (seconds) as a date, or null. */
function unixDate(seconds: number | null | undefined): Date | null {
    return typeof seconds === "number" && Number.isFinite(seconds)
        ? new Date(seconds * 1000)
        : null;
}

/** Map a Razorpay subscription event type → the target subscription status. */
function outcomeFor(type: string): SubscriptionStatus | "IGNORED" {
    switch (type) {
        case "order.paid":
        case "subscription.activated":
        case "subscription.charged":
        case "subscription.resumed":
            return "ACTIVE";
        case "subscription.pending":
        case "subscription.halted":
            return "PAST_DUE";
        case "subscription.cancelled":
        case "subscription.completed":
        case "subscription.expired":
            return "CANCELLED";
        default:
            return "IGNORED";
    }
}

/** What a Razorpay subscription event says happened (U15). */
function phaseFor(type: string): BillingEventPhase {
    switch (type) {
        case "subscription.authenticated":
            return "authenticated";
        case "subscription.activated":
        case "subscription.resumed":
            return "activated";
        case "subscription.charged":
        case "order.paid":
            return "charged";
        case "subscription.pending":
            return "pending";
        case "subscription.halted":
            return "halted";
        case "subscription.cancelled":
        case "subscription.expired":
            return "cancelled";
        case "subscription.completed":
            return "completed";
        default:
            return "other";
    }
}

/** Map a Razorpay subscription entity status → the canonical status. */
function statusFor(status: string | undefined): SubscriptionStatus | null {
    switch (status) {
        case "active":
        case "authenticated":
            return "ACTIVE";
        case "created":
            return "TRIALING";
        case "halted":
        case "pending":
            return "PAST_DUE";
        case "cancelled":
        case "completed":
        case "expired":
            return "CANCELLED";
        default:
            return null;
    }
}

/** Constant-time compare of two hex strings of equal length. */
function safeEqualHex(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    try {
        return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
    } catch {
        return false;
    }
}

/**
 * A payment's currency, card origin and rupee value (stage 9, KTD5), as
 * Razorpay's payment entity carries them; only what it sent.
 */
export function paymentFacts(
    payment:
        | {
              currency?: string;
              international?: boolean;
              base_amount?: number;
              base_currency?: string;
          }
        | undefined,
): Pick<
    ParsedBillingEvent,
    | "paymentCurrency"
    | "paymentInternational"
    | "paymentBaseAmount"
    | "paymentBaseCurrency"
> {
    if (!payment) return {};
    return {
        ...(typeof payment.currency === "string"
            ? { paymentCurrency: payment.currency.toUpperCase() }
            : {}),
        ...(typeof payment.international === "boolean"
            ? { paymentInternational: payment.international }
            : {}),
        ...(typeof payment.base_amount === "number"
            ? { paymentBaseAmount: payment.base_amount }
            : {}),
        ...(typeof payment.base_currency === "string"
            ? { paymentBaseCurrency: payment.base_currency.toUpperCase() }
            : {}),
    };
}
