/**
 * Set up autopay with nothing owed (billing map U16, R27, R18a, R18b, DEC-064)
 * against a real Postgres through the fake billing provider (no Razorpay
 * call is ever made): a ₹1 check sized on the next bill, its capture
 * claimed for refund once and never "autopay on", and every refusal.
 * Sample catalogue only; integration project, and under TEST_RLS=on too.
 */
import { prisma } from "@saroh/database";

import { sampleIndiaCatalog } from "../../../../test/fixtures/bill-catalog";
import type { TokenBusiness } from "../../../../test/fixtures/token-bills";
import {
    installCatalogue,
    payBillDirectly,
    sampleBill,
    storeBill,
    TEST_SELLER,
    tokenBusiness,
} from "../../../../test/fixtures/token-bills";
import type { OrganizationContext } from "../../../common/types/organization-context";
import { istStartOf } from "../bill-dates";
import { BillingWebhookService } from "../billing-webhook.service";
import { CheckoutConfirmService } from "../checkout-confirm.service";
import { BILLING_REFUND_TYPE, refundClaimKey } from "../double-charge";
import { PlansService } from "../plans.service";
import type { TokenSetupInput } from "../providers/billing-provider.port";
import { fakeReturnSignature } from "../providers/fake-tokens";
import {
    FakeBillingProvider,
    FakeBillingProviderFactory,
} from "../providers/fake.provider";
import { SarohInvoicesService } from "../saroh-invoices.service";
import { TokenCheckoutService } from "./token-checkout.service";
import { applyMandateCheckCaptureInTx } from "./token-confirm";

const NOW = new Date("2030-06-16T06:00:00Z");
const OFFER = { offerId: "sample-launch", endsOn: "2030-08-01" };
const PACK = "more-things";
const VERSION = 716;
const invoices = new SarohInvoicesService(TEST_SELLER);

let rows: Map<string, string>;
let fake: FakeBillingProvider;
let tokens: TokenCheckoutService;
let confirmer: CheckoutConfirmService;

beforeAll(async () => {
    rows = await installCatalogue(VERSION, sampleIndiaCatalog());
    await prisma.featureFlag.upsert({
        where: { key: "SAROH_BILLING_TOKENS" },
        create: { key: "SAROH_BILLING_TOKENS", enabledByDefault: false },
        update: {},
    });
});

beforeEach(() => {
    fake = new FakeBillingProvider("RAZORPAY", "whsec_fake");
    fake.publicKeyValue = "rzp_test_fake";
    fake.tokens.merchant.now = () => NOW;
    const factory = new FakeBillingProviderFactory(fake);
    tokens = new TokenCheckoutService(new PlansService(), factory, invoices);
    confirmer = new CheckoutConfirmService(
        factory,
        new BillingWebhookService(factory),
        invoices,
    );
});

const ctxOf = (b: TokenBusiness): OrganizationContext => ({
    organizationId: b.organizationId,
    userId: b.ownerUserId,
    role: "OWNER",
    edition: "INDIA",
});

/** A monthly business on tokens, June (1 Jun–1 Jul) paid, the flag on. */
async function paidJune(
    plan: "b" | "c" = "b",
    opts: { offer?: boolean; packs?: number; phone?: string } = {},
) {
    const row = rows.get(`${plan}:month`)!;
    const offer = opts.offer ?? true;
    const b = await tokenBusiness({
        planRowId: row,
        sub: {
            collection: "TOKENS",
            provider: "RAZORPAY",
            status: "ACTIVE",
            anchorDay: 1,
            currentPeriodEnd: istStartOf("2030-07-01"),
            ...(offer
                ? {
                      offerId: OFFER.offerId,
                      offerEndsAt: new Date(`${OFFER.endsOn}T00:00:00.000Z`),
                      offerStampedAt: new Date("2030-06-01T06:00:00Z"),
                  }
                : {}),
        },
    });
    await prisma.featureFlagOverride.create({
        data: {
            flagKey: "SAROH_BILLING_TOKENS",
            organizationId: b.organizationId,
            enabled: true,
        },
    });
    if (opts.phone) {
        await prisma.billingProfile.update({
            where: { id: b.billingProfileId },
            data: { phone: opts.phone },
        });
    }
    const addons = opts.packs ? [{ addonId: PACK, quantity: opts.packs }] : [];
    if (opts.packs) {
        await prisma.subscriptionAddon.create({
            data: {
                organizationId: b.organizationId,
                subscriptionId: b.subscriptionId,
                addonId: PACK,
                quantity: opts.packs,
            },
        });
    }
    const june = await storeBill(
        b,
        row,
        sampleBill({
            kind: "FIRST",
            planId: plan,
            offer: offer ? OFFER : null,
            addons,
            catalogueVersion: VERSION,
        }),
    );
    await payBillDirectly(june.id, new Date("2030-06-01T06:00:00Z"));
    return b;
}

const token = (
    b: TokenBusiness,
    maxAmountPaise: number,
    over: { method?: string; expiresAt?: Date } = {},
) =>
    prisma.sarohMandate.create({
        data: {
            organizationId: b.organizationId,
            billingProfileId: b.billingProfileId,
            provider: "RAZORPAY",
            providerCustomerId: "cust_old",
            providerTokenId: `token_${b.organizationId}`,
            method: over.method ?? "UPI",
            maxAmountPaise,
            currency: "INR",
            frequency: "MONTHLY",
            startAt: istStartOf("2030-07-01"),
            status: "ACTIVE",
            isCurrent: true,
            expiresAt: over.expiresAt ?? null,
            setupExpiresAt: new Date("2030-06-02T06:00:00Z"),
        },
    });

const setUp = (b: TokenBusiness, method: "UPI" | "CARD" = "UPI", now = NOW) =>
    tokens.setUpAutopay(ctxOf(b), { method }, now);

const setups = () =>
    fake.tokens.calls
        .filter((c) => c.op === "createSetup")
        .map((c) => c.input as TokenSetupInput);

describe("Set up autopay (billing map U16)", () => {
    it("with nothing owed, monthly b: a PENDING token for the ₹1 check, no charge, sized on the next bill, from the renewal", async () => {
        const b = await paidJune("b");
        const view = await setUp(b);
        const mandate = await prisma.sarohMandate.findUniqueOrThrow({
            where: { id: view.mandateId },
            include: { charges: true },
        });
        expect(mandate).toMatchObject({
            status: "PENDING",
            isCurrent: false,
            setupBillId: null,
            maxAmountPaise: 20_000,
            method: "UPI",
            startAt: istStartOf("2030-07-01"),
            setupOrderId: view.handoff.orderId,
        });
        expect(mandate.charges).toEqual([]);
        expect(setups()).toEqual([
            expect.objectContaining({
                purpose: { mandateId: mandate.id },
                firstAmountPaise: 100,
                maxAmountPaise: 20_000,
                startAt: istStartOf("2030-07-01"),
                description: "Saroh autopay",
            }),
        ]);
        expect(fake.tokens.merchant.mandateSetups.size).toBe(1);
        expect(view).toMatchObject({
            stepPaise: 20_000,
            startsNextCycle: false,
            message:
                "You approve up to ₹200 a month. We only ever charge your bill. We'll take ₹1 to check it and refund it straight away.",
            handoff: {
                amountPaise: 100,
                currency: "INR",
                recurring: true,
                notes: { saroh_mandate: mandate.id },
            },
        });
        expect(
            [...fake.tokens.merchant.mandateSetups.values()].some((s) =>
                JSON.stringify(s).includes(`sm_${mandate.id}`),
            ),
        ).toBe(true);
    });

    it("the ₹1 check captured (confirm, then again as the webhook will): one refund claim, AUTOPAY_CHECK, never autopay on", async () => {
        const b = await paidJune("b");
        const view = await setUp(b);
        const orderId = view.handoff.orderId!;
        fake.tokens.pay(orderId, "pay_check1", 100);
        const done = await confirmer.confirm(ctxOf(b), NOW, {
            razorpay_order_id: orderId,
            razorpay_payment_id: "pay_check1",
            razorpay_signature: fakeReturnSignature(orderId, "pay_check1"),
        });
        expect(done).toMatchObject({
            state: "completed",
            autopay: "SETTING_UP",
            refunding: true,
            message:
                "Autopay is being set up. It's on once your bank or UPI app confirms it.",
        });
        await prisma.$transaction((tx) =>
            applyMandateCheckCaptureInTx(tx, {
                providerOrderId: orderId,
                providerPaymentId: "pay_check1",
                amountPaise: 100,
                currency: "INR",
            }),
        );
        const jobs = await prisma.job.findMany({
            where: {
                type: BILLING_REFUND_TYPE,
                organizationId: b.organizationId,
            },
        });
        expect(jobs).toHaveLength(1);
        expect(jobs[0]!.payload).toMatchObject({
            providerPaymentId: "pay_check1",
            amountPaise: 100,
            customerReason: "AUTOPAY_CHECK",
        });
        expect(
            await prisma.adminAuditEvent.count({
                where: {
                    idempotencyKey: refundClaimKey("RAZORPAY", "pay_check1"),
                },
            }),
        ).toBe(1);
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: view.mandateId },
            }),
        ).toMatchObject({
            status: "PENDING",
            isCurrent: false,
            setupCheckPaymentId: "pay_check1",
        });
        // A second payment id later changes nothing on the row.
        await prisma.$transaction((tx) =>
            applyMandateCheckCaptureInTx(tx, {
                providerOrderId: orderId,
                providerPaymentId: "pay_check2",
                amountPaise: 100,
                currency: "INR",
            }),
        );
        expect(
            (
                await prisma.sarohMandate.findUniqueOrThrow({
                    where: { id: view.mandateId },
                })
            ).setupCheckPaymentId,
        ).toBe("pay_check1");
    });

    it("a wrong check amount is still refunded, and raises saroh_bill_amount_mismatch", async () => {
        const b = await paidJune("b");
        const view = await setUp(b);
        fake.tokens.pay(view.handoff.orderId!, "pay_wrong", 200);
        await confirmer.confirm(ctxOf(b), NOW, {
            razorpay_order_id: view.handoff.orderId!,
        });
        expect(
            await prisma.job.count({
                where: {
                    type: BILLING_REFUND_TYPE,
                    organizationId: b.organizationId,
                },
            }),
        ).toBe(1);
        expect(
            await prisma.billingAction.findFirst({
                where: {
                    organizationId: b.organizationId,
                    code: "saroh_bill_amount_mismatch",
                },
            }),
        ).not.toBeNull();
    });

    it("R18a: the next bill above the current token's max: a setup at the higher step; the old token stays current", async () => {
        const b = await paidJune("b", { offer: false, packs: 2 });
        const old = await token(b, 20_000);
        const view = await setUp(b);
        expect(view.stepPaise).toBe(40_000);
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: old.id },
            }),
        ).toMatchObject({ isCurrent: true, cancelRequestedAt: null });
    });

    it("R18b: a current card token expiring before the renewal: a setup is allowed", async () => {
        const b = await paidJune("b", { phone: "+919800000000" });
        await token(b, 20_000, {
            method: "CARD",
            expiresAt: new Date("2030-06-30T00:00:00Z"),
        });
        const view = await setUp(b, "CARD");
        expect(view.stepPaise).toBe(20_000);
    });

    it("autopay already on for the next bill: 409", async () => {
        const b = await paidJune("b");
        await token(b, 20_000);
        await expect(setUp(b)).rejects.toMatchObject({
            status: 409,
            response: { message: "Autopay is already on for your next bill." },
        });
    });

    it("a renewal charge in flight: 409", async () => {
        const b = await paidJune("b");
        const renewal = await storeBill(
            b,
            rows.get("b:month")!,
            sampleBill({
                cycleStart: "2030-07-01",
                offer: OFFER,
                catalogueVersion: VERSION,
            }),
            {
                collectBy: "PAY_LINK",
                payLinkReason: "AUTOPAY_OFF",
                dueAt: istStartOf("2030-07-08"),
                expiresAt: null,
            },
        );
        await prisma.sarohCharge.create({
            data: {
                organizationId: b.organizationId,
                billId: renewal.id,
                kind: "PAY_LINK",
                status: "DEBITING",
                key: `sb_${renewal.id}_1`,
                attempt: 1,
                amountPaise: renewal.totalPaise,
                currency: "INR",
            },
        });
        await expect(setUp(b)).rejects.toMatchObject({
            status: 409,
            response: { details: { reason: "renewal-in-flight" } },
        });
    });

    it("asked twice: the second continues the first's setup (one at a time)", async () => {
        const b = await paidJune("b");
        const first = await setUp(b);
        const again = await setUp(b, "CARD");
        expect(again.mandateId).toBe(first.mandateId);
        expect(again.handoff.orderId).toBe(first.handoff.orderId);
        expect(setups()).toHaveLength(1);
    });

    it("a checkout's own setup still open: 409 'Finish the payment you started first.'", async () => {
        const b = await paidJune("b");
        const change = await storeBill(
            b,
            rows.get("c:month")!,
            sampleBill({
                kind: "FIRST",
                planId: "c",
                cycleStart: "2030-06-16",
                catalogueVersion: VERSION,
            }),
            { collectBy: "SETUP" },
        );
        await prisma.sarohMandate.create({
            data: {
                organizationId: b.organizationId,
                billingProfileId: b.billingProfileId,
                provider: "RAZORPAY",
                providerCustomerId: "cust_x",
                method: "UPI",
                maxAmountPaise: 40_000,
                currency: "INR",
                frequency: "MONTHLY",
                startAt: istStartOf("2030-07-16"),
                setupBillId: change.id,
                setupExpiresAt: new Date(NOW.getTime() + 60 * 60 * 1000),
            },
        });
        await expect(setUp(b)).rejects.toMatchObject({
            status: 409,
            response: { message: "Finish the payment you started first." },
        });
    });

    it("card without the profile's phone: 409 before any provider call", async () => {
        const b = await paidJune("b");
        await expect(setUp(b, "CARD")).rejects.toMatchObject({
            status: 409,
            response: {
                message:
                    "A phone number is needed for card autopay. Add one to your billing details.",
            },
        });
        expect(setups()).toEqual([]);
    });

    it("the next bill above the top step (c + 9 packs after the offer): 409", async () => {
        const b = await paidJune("c", { offer: false, packs: 9 });
        await expect(setUp(b)).rejects.toMatchObject({
            status: 409,
            response: { details: { reason: "above-top-step" } },
        });
        expect(setups()).toEqual([]);
    });

    it("the renewal within 48 hours: the setup goes ahead; this bill comes by email", async () => {
        const b = await paidJune("b");
        const view = await setUp(b, "UPI", new Date("2030-06-30T06:00:00Z"));
        expect(view).toMatchObject({
            startsNextCycle: true,
            message:
                "This bill comes by email; autopay starts with the next one.",
        });
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: view.mandateId },
            }),
        ).toMatchObject({ startAt: istStartOf("2030-07-01") });
    });

    it("a yearly plan: sized on its add-on bill from the add-on cycle's end; without an add-on cycle, 409", async () => {
        const row = rows.get("b:year")!;
        const b = await tokenBusiness({
            planRowId: row,
            sub: {
                collection: "TOKENS",
                provider: "RAZORPAY",
                status: "ACTIVE",
                billingCycle: "year",
                anchorDay: 1,
                currentPeriodEnd: istStartOf("2031-04-01"),
            },
        });
        await prisma.featureFlagOverride.create({
            data: {
                flagKey: "SAROH_BILLING_TOKENS",
                organizationId: b.organizationId,
                enabled: true,
            },
        });
        await expect(setUp(b)).rejects.toMatchObject({
            status: 409,
            response: {
                message:
                    "Yearly plans are paid once a year, so there's nothing for autopay to pay.",
            },
        });

        await prisma.subscriptionAddon.create({
            data: {
                organizationId: b.organizationId,
                subscriptionId: b.subscriptionId,
                addonId: PACK,
                quantity: 1,
            },
        });
        await prisma.subscription.update({
            where: { id: b.subscriptionId },
            data: {
                addonAnchorDay: 1,
                addonPeriodEnd: istStartOf("2030-07-01"),
            },
        });
        const view = await setUp(b);
        expect(view.stepPaise).toBe(20_000);
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: view.mandateId },
            }),
        ).toMatchObject({ startAt: istStartOf("2030-07-01") });
    });
});
