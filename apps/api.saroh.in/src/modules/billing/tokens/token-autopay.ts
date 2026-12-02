/**
 * Set up autopay with nothing owed (billing map U16, R27, R18a, R18b): a
 * new token for the business's next bill, approved with DEC-064's ₹1 check,
 * which is refunded. Never a bill: the check has no `SarohCharge`, and the
 * bill to pay open now is frozen again for autopay only when the token is
 * confirmed (U9's `token.confirmed`), so the old token stays current until
 * then.
 *
 * Lock order: `billing-cycle` → Subscription → mandate; no provider call
 * inside a transaction.
 */
import { ConflictException, ServiceUnavailableException } from "@nestjs/common";
import type { SarohMandate } from "@saroh/database";
import { prisma } from "@saroh/database";
import { editionProfile } from "@saroh/edition";
import { autopayStepsOf } from "@saroh/pricing-catalog";

import type { OrganizationContext } from "../../../common/types/organization-context";
import { authorize } from "../../organizations/organization-policy";
import { RAZORPAY_AUTHORISATION_MINIMUM_CENTS } from "../../payments/providers/razorpay-mandates";
import { istDayOf } from "../bill-dates";
import { nonEmpty, readBillingParty } from "../billing-details";
import { billingCustomer, profileOfAnother } from "../checkout-party";
import { rupees } from "../double-charge";
import { catalogueOfVersion } from "../offers";
import { periodBill } from "../period-bill";
import type {
    BillingTokenCapability,
    CheckoutHandoff,
} from "../providers/billing-provider.port";
import { BillingProviderError } from "../providers/billing-provider.port";
import { assertSarohKeeps } from "../saroh-bills";
import { autopayState } from "./autopay-state";
import { billInputsInTx } from "./bill-inputs";
import { chargeInFlight } from "./bill-state";
import { RenewalInFlight } from "./bills";
import {
    CheckoutRefused,
    plainRefusal,
    priced,
    START_FAILED,
} from "./token-checkout-rules";
import { enqueueTokenSettleInTx } from "./token-job-queue";
import { lockSubInTx, openBillsInTx } from "./token-moves";
import {
    currentTokenInTx,
    failPendingSetupInTx,
    TOKEN_PROVIDER,
} from "./tokens";

const HOUR_MS = 60 * 60 * 1000;

/** `POST …/billing/autopay/set-up`'s answer. */
export interface AutopaySetUpView {
    mandateId: string;
    stepPaise: number;
    handoff: CheckoutHandoff;
    /** The renewal's charge is under 48 hours away: this bill comes by email. */
    startsNextCycle: boolean;
    /** The one line the page says (COPY). */
    message: string;
}

export interface AutopayDeps {
    tokens: () => BillingTokenCapability;
    customerId: (billingProfileId: string | null) => Promise<string | null>;
    keyId: string | null;
}

const conflict = (message: string, reason: string) =>
    new ConflictException({ message, details: { reason } });

const CHECK = (method: "UPI" | "CARD") =>
    RAZORPAY_AUTHORISATION_MINIMUM_CENTS[method] ?? 0;

/**
 * Set up (or replace) autopay for the next bill. The caller has asked
 * `tokensForNewCheckout` (the route's switch point).
 */
export async function setUpAutopay(
    ctx: OrganizationContext,
    input: { method: "UPI" | "CARD" },
    now: Date,
    deps: AutopayDeps,
): Promise<AutopaySetUpView> {
    // 1.
    authorize(ctx, "billing:manage");
    await assertSarohKeeps(ctx, now);
    if (editionProfile(ctx.edition).sarohPlanMoney.currency !== "INR") {
        throw conflict(
            "Autopay is for rupee plans. Your bills come by email.",
            "not-inr",
        );
    }
    const { organizationId } = ctx;
    const party = await readBillingParty(prisma, organizationId);
    const profileId = party.profile?.id ?? null;
    const customerId = await deps.customerId(profileId);

    // 2–5. One transaction: read under the locks, then the token row.
    const planned = await prisma.$transaction(async (tx) => {
        const sub = await lockSubInTx(tx, organizationId);
        const plan = await tx.plan.findUniqueOrThrow({
            where: { id: sub.planId },
            select: { priceCents: true, currency: true, version: true },
        });
        if (
            sub.collection !== "TOKENS" ||
            sub.status === "CANCELLED" ||
            plan.priceCents === 0 ||
            plan.currency !== "INR"
        ) {
            throw conflict(
                "Autopay is for a paid plan on rupee bills.",
                "no-paid-plan",
            );
        }
        const addons = sub.billingCycle === "year";
        const renewal = addons ? sub.addonPeriodEnd : sub.currentPeriodEnd;
        if (!renewal || renewal.getTime() <= now.getTime()) {
            throw conflict(
                "Yearly plans are paid once a year, so there's nothing for autopay to pay.",
                "yearly",
            );
        }
        const open = await openBillsInTx(tx, organizationId);
        const { current, pending } = await currentTokenInTx(tx, organizationId);
        if (pending?.setupBillId) {
            const bill = open.find((b) => b.id === pending.setupBillId);
            if (bill) {
                throw conflict(
                    "Finish the payment you started first.",
                    "checkout-open",
                );
            }
        }
        const collecting = open.find(
            (b) =>
                b.kind !== "FIRST" &&
                b.kind !== "CHANGE" &&
                b.charges.some(chargeInFlight),
        );
        if (collecting) {
            throw new RenewalInFlight(istDayOf(collecting.cycleStart));
        }
        // One setup at a time: a check still open is continued.
        if (
            pending &&
            !pending.setupBillId &&
            pending.setupExpiresAt.getTime() > now.getTime()
        ) {
            return { mandate: pending, renewal };
        }
        const { input: billInput } = await billInputsInTx(tx, {
            organizationId,
            kind: "RENEWAL",
            stream: addons ? "ADDONS" : "PLAN",
            now,
        });
        const next = priced(() => periodBill(billInput));
        const step = next.autopay.limitStepPaise;
        if (step === null) {
            const catalog = await catalogueOfVersion(tx, plan.version);
            const steps = catalog ? autopayStepsOf(catalog) : [];
            const top = steps[steps.length - 1] ?? 0;
            throw conflict(
                `Your monthly bill is above ${rupees(top)}, the most autopay can take, so we'll email you a bill to pay each month.`,
                "above-top-step",
            );
        }
        const state = autopayState({
            current,
            setup: null,
            nextBillTotalPaise: next.totals.totalPaise,
            renewalAt: renewal,
        });
        if (state.state === "ON" && current && current.maxAmountPaise >= step) {
            throw conflict(
                "Autopay is already on for your next bill.",
                "already-on",
            );
        }
        // 4.
        if (input.method === "CARD" && !nonEmpty(party.profile?.phone)) {
            throw new CheckoutRefused("CARD_NEEDS_PHONE");
        }
        if (!customerId) throw new ServiceUnavailableException(START_FAILED);
        // 5.
        if (pending) {
            await failPendingSetupInTx(tx, pending.id, "setup_replaced", now);
        }
        const mandate = await tx.sarohMandate.create({
            data: {
                organizationId,
                billingProfileId: profileId,
                provider: TOKEN_PROVIDER,
                providerCustomerId: customerId,
                method: input.method,
                maxAmountPaise: step,
                currency: "INR",
                frequency: "MONTHLY",
                startAt: renewal,
                setupExpiresAt: new Date(now.getTime() + 24 * HOUR_MS),
            },
        });
        await enqueueTokenSettleInTx(tx, mandate.id, mandate.setupExpiresAt);
        return { mandate, renewal };
    });

    const { mandate, renewal } = planned;
    // 6. The setup order (asked again by its receipt when a try went unanswered).
    const orderId =
        mandate.setupOrderId ??
        (await setupOrder(mandate, ctx, party.profile?.phone, deps));

    const startsNextCycle = renewal.getTime() - now.getTime() < 48 * HOUR_MS;
    const check = rupees(CHECK(mandate.method as "UPI" | "CARD"));
    return {
        mandateId: mandate.id,
        stepPaise: mandate.maxAmountPaise,
        handoff: await handoffFor(ctx, mandate, orderId, deps),
        startsNextCycle,
        message: startsNextCycle
            ? "This bill comes by email; autopay starts with the next one."
            : `You approve up to ${rupees(mandate.maxAmountPaise)} a month. We only ever charge your bill. We'll take ${check} to check it and refund it straight away.`,
    };
}

/** Steps 6–7: the ₹1 check's setup order, then its id on the token row. */
async function setupOrder(
    mandate: SarohMandate,
    ctx: OrganizationContext,
    phone: string | null | undefined,
    deps: AutopayDeps,
): Promise<string> {
    const method = mandate.method as "UPI" | "CARD";
    let orderId: string;
    try {
        orderId = (
            await deps.tokens().createSetup({
                organizationId: ctx.organizationId,
                purpose: { mandateId: mandate.id },
                method,
                providerCustomerId: mandate.providerCustomerId ?? "",
                customerPhone: nonEmpty(phone),
                firstAmountPaise: CHECK(method),
                maxAmountPaise: mandate.maxAmountPaise,
                startAt: mandate.startAt,
                description: "Saroh autopay",
            })
        ).setupOrderId;
    } catch (error) {
        if (!(error instanceof BillingProviderError)) throw error;
        // UNKNOWN: the row stays PENDING; the next try asks by the same receipt.
        if (error.kind === "UNKNOWN") {
            throw new ServiceUnavailableException(START_FAILED);
        }
        await prisma.$transaction((tx) =>
            failPendingSetupInTx(tx, mandate.id, "setup_refused", new Date()),
        );
        throw conflict(
            plainRefusal(error.message) ?? START_FAILED,
            "provider-refused",
        );
    }
    await prisma.$transaction((tx) =>
        tx.sarohMandate.updateMany({
            where: { id: mandate.id, setupOrderId: null },
            data: { setupOrderId: orderId },
        }),
    );
    return orderId;
}

async function handoffFor(
    ctx: OrganizationContext,
    mandate: SarohMandate,
    orderId: string,
    deps: AutopayDeps,
): Promise<CheckoutHandoff> {
    if (!deps.keyId) throw new ServiceUnavailableException(START_FAILED);
    const customer = await billingCustomer(ctx, {
        billingProfileId: mandate.billingProfileId,
        billToGstin: null,
    });
    const theirs = await profileOfAnother(
        ctx,
        customer.billingProfileId ?? null,
    );
    return {
        provider: TOKEN_PROVIDER,
        keyId: deps.keyId,
        subscriptionId: null,
        orderId,
        amountPaise: CHECK(mandate.method as "UPI" | "CARD"),
        currency: "INR",
        prefill: {
            name: customer.name,
            email: theirs ? null : customer.email,
            contact: theirs ? null : customer.contact,
        },
        customerId: mandate.providerCustomerId,
        recurring: true,
        notes: { saroh_mandate: mandate.id },
    };
}
