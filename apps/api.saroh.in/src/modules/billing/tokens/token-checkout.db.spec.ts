/**
 * Checkout on Saroh's own bills against a real Postgres (billing map U7),
 * through the fake billing provider and its tokens (no Razorpay call is
 * ever made): a new plan set up on autopay, packs within the step, an
 * upgrade that raises it, above the top step, autopay off, card without a
 * phone, the same request twice, an abandoned setup, provider refusals,
 * downgrades, removals, a move to Free, a profile switch, Ask AI's grant,
 * a business closing, and the confirm's checks. Sample catalogue only;
 * integration project (TEST_DATABASE_URL), and under TEST_RLS=on too.
 */
import { BadRequestException, ValidationPipe } from "@nestjs/common";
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
import { validationPipeOptions } from "../../../common/validation";
import { queueAddonChargesInTx } from "../addon-charges";
import { AddonsService } from "../addons.service";
import { istStartOf } from "../bill-dates";
import { BillingWebhookService } from "../billing-webhook.service";
import { stopRenewalsInTx } from "../business-closing";
import { CheckoutConfirmService } from "../checkout-confirm.service";
import { CheckoutService } from "../checkout.service";
import { ChangePlanDto, SetAddonDto } from "../dto";
import { PlansService } from "../plans.service";
import { profileMoveInTx } from "../profile-switch";
import { fakeReturnSignature } from "../providers/fake-tokens";
import {
    FakeBillingProvider,
    FakeBillingProviderFactory,
} from "../providers/fake.provider";
import { SarohInvoicesService } from "../saroh-invoices.service";
import { freezeBillInTx } from "./bills";
import { ConfirmCheckoutDto } from "./dto";
import type { TokenChangeResult, TokenQuoteView } from "./token-checkout-rules";
import { TokenCheckoutService } from "./token-checkout.service";
import { afterBillCaptured } from "./token-confirm";
import { refreezeBillsOfProfile } from "./token-moves";

const NOW = new Date("2030-06-16T06:00:00Z");
const OFFER = { offerId: "sample-launch", endsOn: "2030-08-01" };
const PACK = "more-things";
const VERSION = 701;
const invoices = new SarohInvoicesService(TEST_SELLER);

let rows: Map<string, string>;
let fake: FakeBillingProvider;
let checkout: CheckoutService;
let tokens: TokenCheckoutService;
let addons: AddonsService;
let confirmer: CheckoutConfirmService;

beforeAll(async () => {
    rows = await installCatalogue(
        VERSION,
        sampleIndiaCatalog((c) => {
            c.plans.push({
                id: "d",
                name: "Plan D",
                pricePaise: 33_300,
                hidden: true,
            });
        }),
    );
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
    checkout = new CheckoutService(
        new PlansService(),
        factory,
        undefined,
        tokens,
    );
    addons = new AddonsService(undefined, checkout, tokens);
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

async function flagOn(organizationId: string) {
    await prisma.featureFlagOverride.create({
        data: {
            flagKey: "SAROH_BILLING_TOKENS",
            organizationId,
            enabled: true,
        },
    });
}

/** A business on Free, the flag on for it. */
async function freeBusiness(phone: string | null = null) {
    const b = await tokenBusiness({ planRowId: rows.get("a:month")! });
    await flagOn(b.organizationId);
    if (phone) {
        await prisma.billingProfile.update({
            where: { id: b.billingProfileId },
            data: { phone },
        });
    }
    return b;
}

/** A current token for the business, at `maxAmountPaise`. */
const currentToken = (b: TokenBusiness, maxAmountPaise: number) =>
    prisma.sarohMandate.create({
        data: {
            organizationId: b.organizationId,
            billingProfileId: b.billingProfileId,
            provider: "RAZORPAY",
            providerCustomerId: "cust_old",
            providerTokenId: `token_${b.organizationId}`,
            method: "UPI",
            maxAmountPaise,
            currency: "INR",
            frequency: "MONTHLY",
            startAt: istStartOf("2030-07-01"),
            status: "ACTIVE",
            isCurrent: true,
            activatedAt: new Date("2030-06-01T06:00:00Z"),
            setupExpiresAt: new Date("2030-06-02T06:00:00Z"),
        },
    });

/** A monthly business on tokens, June (1 Jun–1 Jul) paid, its token current. */
async function paidJune(
    plan: "b" | "c",
    opts: { offer?: boolean; tokenMax?: number | null; status?: string } = {},
) {
    const row = rows.get(`${plan}:month`)!;
    const offer = opts.offer ?? true;
    const b = await tokenBusiness({
        planRowId: row,
        sub: {
            collection: "TOKENS",
            provider: "RAZORPAY",
            status: opts.status ?? "ACTIVE",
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
    await flagOn(b.organizationId);
    const june = await storeBill(
        b,
        row,
        sampleBill({
            kind: "FIRST",
            planId: plan,
            offer: offer ? OFFER : null,
            catalogueVersion: VERSION,
        }),
    );
    await payBillDirectly(june.id, new Date("2030-06-01T06:00:00Z"));
    const token =
        opts.tokenMax === null
            ? null
            : await currentToken(b, opts.tokenMax ?? 20_000);
    return { b, juneId: june.id, token };
}

const change = (
    b: TokenBusiness,
    plan: string,
    over: Record<string, unknown> = {},
) =>
    checkout.routeChangePlan(
        ctxOf(b),
        { plan, cycle: "month", ...over },
        NOW,
    ) as Promise<TokenChangeResult>;

const billOf = (id: string) =>
    prisma.sarohBill.findUniqueOrThrow({
        where: { id },
        include: { charges: true },
    });

/** The customer pays the handoff's order; the page confirms with Razorpay's return. */
async function payAndConfirm(
    b: TokenBusiness,
    result: TokenChangeResult,
    paymentId = `pay${result.billId}`,
) {
    const orderId = result.handoff!.orderId!;
    fake.tokens.pay(orderId, paymentId, result.handoff!.amountPaise!);
    return confirmer.confirm(ctxOf(b), NOW, {
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: fakeReturnSignature(orderId, paymentId),
    });
}

const providerCalls = () =>
    fake.tokens.calls.filter(
        (c) => c.op === "createSetup" || c.op === "createBillOrder",
    );

describe("token checkout: start (billing map U7)", () => {
    it("Free → b on UPI (AE1 shape): a 20,000 setup, 9,824 now, the renewal at the cycle end; confirmed, the plan is on tokens", async () => {
        const b = await freeBusiness();
        const quote = (await checkout.routeQuote(
            ctxOf(b),
            { plan: "b", cycle: "month" },
            NOW,
        )) as TokenQuoteView;
        expect(quote).toMatchObject({
            collection: "TOKENS",
            kind: "NEW",
            collect: { by: "SETUP", stepPaise: 20_000, reason: null },
            offer: { applied: true, refusal: null },
        });
        expect(quote.bill?.totals.totalPaise).toBe(9_824);
        expect(quote.message).toBe(
            "You approve up to ₹200 a month. We only ever charge your bill.",
        );

        const result = await change(b, "b");
        expect(result.handoff).toMatchObject({
            provider: "RAZORPAY",
            keyId: "rzp_test_fake",
            subscriptionId: null,
            amountPaise: 9_824,
            currency: "INR",
            recurring: true,
            notes: { saroh_bill: result.billId },
        });
        const mandate = await prisma.sarohMandate.findFirstOrThrow({
            where: { organizationId: b.organizationId },
        });
        expect(mandate).toMatchObject({
            status: "PENDING",
            isCurrent: false,
            maxAmountPaise: 20_000,
            method: "UPI",
            setupBillId: result.billId,
            setupOrderId: result.handoff!.orderId,
            startAt: istStartOf("2030-07-16"),
        });
        const bill = await billOf(result.billId!);
        expect(bill).toMatchObject({ kind: "FIRST", collectBy: "SETUP" });
        expect(bill.charges[0]).toMatchObject({
            kind: "SETUP",
            status: "ORDERED",
            mandateId: mandate.id,
        });

        const view = await payAndConfirm(b, result);
        expect(view).toMatchObject({
            state: "completed",
            plan: { id: "b" },
            autopay: "SETTING_UP",
            nextBill: { on: "2030-07-16" },
        });
        const sub = await prisma.subscription.findUniqueOrThrow({
            where: { id: b.subscriptionId },
        });
        expect(sub).toMatchObject({
            collection: "TOKENS",
            providerSubscriptionId: null,
            planId: rows.get("b:month"),
            anchorDay: 16,
            offerId: "sample-launch",
        });
        const invoice = await prisma.sarohInvoice.findFirstOrThrow({
            where: { billId: result.billId },
        });
        expect(invoice.totalPaise).toBe(9_824);
        expect(
            (
                await prisma.sarohMandate.findUniqueOrThrow({
                    where: { id: mandate.id },
                })
            ).status,
        ).toBe("PENDING");
    });

    it("covers AE2: a pack mid-cycle within the 20,000 token is paid once (7,832, its credit line); no setup; the token untouched", async () => {
        const { b, token } = await paidJune("b");
        const view = await addons.set(ctxOf(b), PACK, 1, NOW);
        const orderId = view.payment!.providerOrderId;
        expect(view.payment!.handoff).toMatchObject({
            amountPaise: 7_832,
            recurring: false,
        });
        const charge = await prisma.sarohCharge.findUniqueOrThrow({
            where: { providerOrderId: orderId },
            include: { bill: true },
        });
        expect(charge).toMatchObject({ kind: "ONE_TIME", mandateId: null });
        expect(charge.bill.creditPaise).toBe(4_163);
        expect(
            await prisma.sarohMandate.count({
                where: { organizationId: b.organizationId },
            }),
        ).toBe(1);

        fake.tokens.pay(orderId, "pay_ae2", 7_832);
        const done = await confirmer.confirm(ctxOf(b), NOW, {
            razorpay_order_id: orderId,
        });
        expect(done).toMatchObject({
            state: "completed",
            autopay: "UNCHANGED",
        });
        const sub = await prisma.subscription.findUniqueOrThrow({
            where: { id: b.subscriptionId },
            include: { addons: true },
        });
        expect(sub.anchorDay).toBe(16);
        expect(sub.currentPeriodEnd).toEqual(istStartOf("2030-07-16"));
        expect(sub.addons[0]).toMatchObject({ addonId: PACK, quantity: 1 });
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token!.id },
            }),
        ).toMatchObject({ isCurrent: true, cancelRequestedAt: null });
    });

    it("AE5 shape: b + 2 packs needs the 40,000 step: a new setup; the old token stays current", async () => {
        const { b, token } = await paidJune("b");
        await addons.set(ctxOf(b), PACK, 2, NOW);
        const setup = await prisma.sarohMandate.findFirstOrThrow({
            where: { organizationId: b.organizationId, status: "PENDING" },
        });
        expect(setup.maxAmountPaise).toBe(40_000);
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token!.id },
            }),
        ).toMatchObject({ isCurrent: true });
    });

    it("covers AE4: an upgrade to c (14,735) sets up 40,000; after capture the old token is still current (U9 flips it)", async () => {
        const { b, token } = await paidJune("b");
        const result = await change(b, "c");
        expect(result.kind).toBe("UPGRADE");
        expect(result.handoff).toMatchObject({
            amountPaise: 14_735,
            recurring: true,
        });
        expect(result.quote.message).toBe(
            "This raises your autopay limit to ₹400. You'll approve it with this payment.",
        );
        await payAndConfirm(b, result);
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token!.id },
            }),
        ).toMatchObject({ isCurrent: true, cancelRequestedAt: null });
    });

    it("above the top step (c + 9 packs after the offer, 61,242): paid once, said before paying; after capture the token is marked ABOVE_TOP_STEP", async () => {
        const { b, token } = await paidJune("c", {
            offer: false,
            tokenMax: 40_000,
        });
        const view = await addons.set(ctxOf(b), PACK, 9, NOW);
        const orderId = view.payment!.providerOrderId;
        const charge = await prisma.sarohCharge.findUniqueOrThrow({
            where: { providerOrderId: orderId },
            include: { bill: true },
        });
        expect(charge.kind).toBe("ONE_TIME");
        expect(
            (charge.bill.bill as { next: { renewalTotalPaise: number } }).next
                .renewalTotalPaise,
        ).toBe(61_242);
        fake.tokens.pay(orderId, "pay_top", charge.amountPaise);
        const done = await confirmer.confirm(ctxOf(b), NOW, {});
        expect(done).toMatchObject({ state: "completed", autopay: "OFF" });
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token!.id },
            }),
        ).toMatchObject({ isCurrent: false, cancelReason: "ABOVE_TOP_STEP" });
    });

    it("autopay off on tokens (no current token) + a pack: paid once; autopay stays off", async () => {
        const { b } = await paidJune("b", { tokenMax: null });
        const view = await addons.set(ctxOf(b), PACK, 1, NOW);
        expect(view.payment!.handoff).toMatchObject({ recurring: false });
        expect(
            await prisma.sarohMandate.count({
                where: { organizationId: b.organizationId },
            }),
        ).toBe(0);
    });

    it("a first plan with autopay OFF (rule k): paid once; no token row", async () => {
        const b = await freeBusiness();
        const result = await change(b, "b", { autopay: "OFF" });
        expect(result.quote.collect).toMatchObject({
            by: "ONE_TIME",
            reason: "CHOSEN_OFF",
        });
        expect(result.handoff).toMatchObject({ recurring: false });
        expect(
            await prisma.sarohMandate.count({
                where: { organizationId: b.organizationId },
            }),
        ).toBe(0);
    });

    it("card autopay with no phone on the profile: 409 before any provider call", async () => {
        const b = await freeBusiness();
        await expect(change(b, "b", { autopay: "CARD" })).rejects.toMatchObject(
            {
                status: 409,
            },
        );
        expect(providerCalls()).toEqual([]);
        expect(
            await prisma.sarohBill.count({
                where: { organizationId: b.organizationId },
            }),
        ).toBe(0);
    });

    it("the same request twice: one bill, one order, the same handoff", async () => {
        const b = await freeBusiness();
        const first = await change(b, "b");
        const second = await change(b, "b");
        expect(second.billId).toBe(first.billId);
        expect(second.handoff).toEqual(first.handoff);
        expect(providerCalls()).toHaveLength(1);
    });

    it("an abandoned setup: never paid, it is abandoned and its token failed, and the new checkout goes ahead", async () => {
        const b = await freeBusiness("+919000000000");
        const first = await change(b, "b");
        const second = await change(b, "b", { autopay: "CARD" });
        expect(second.billId).not.toBe(first.billId);
        expect((await billOf(first.billId!)).status).toBe("VOID");
        expect((await billOf(first.billId!)).charges[0]?.status).toBe(
            "ABANDONED",
        );
        expect(
            await prisma.sarohMandate.findFirstOrThrow({
                where: { setupBillId: first.billId },
            }),
        ).toMatchObject({ status: "FAILED", failureReason: "setup_replaced" });
    });

    it("an abandoned setup that was paid after all: applied, and the new request answers 409", async () => {
        const b = await freeBusiness();
        const first = await change(b, "b");
        fake.tokens.pay(first.handoff!.orderId!, "pay_late", 9_824);
        await expect(change(b, "b", { autopay: "OFF" })).rejects.toMatchObject({
            status: 409,
            response: { message: "That payment already went through." },
        });
        expect((await billOf(first.billId!)).status).toBe("PAID");
    });

    it("Razorpay refuses: the charge and the setup FAILED, the bill still OPEN; unknown then a retry: one order", async () => {
        const b = await freeBusiness();
        fake.tokens.failNext("createSetup", "REFUSED");
        await expect(change(b, "b")).rejects.toMatchObject({ status: 409 });
        const refused = await prisma.sarohBill.findFirstOrThrow({
            where: { organizationId: b.organizationId },
            include: { charges: true },
        });
        expect(refused.status).toBe("OPEN");
        expect(refused.charges[0].status).toBe("FAILED");
        expect(
            await prisma.sarohMandate.findFirstOrThrow({
                where: { setupBillId: refused.id },
            }),
        ).toMatchObject({ status: "FAILED", failureReason: "setup_refused" });

        const c = await freeBusiness();
        fake.tokens.failNext("createBillOrder", "UNKNOWN");
        await expect(change(c, "b", { autopay: "OFF" })).rejects.toMatchObject({
            status: 503,
        });
        const retried = await change(c, "b", { autopay: "OFF" });
        expect(retried.handoff?.orderId).toBeTruthy();
        expect(
            await prisma.sarohBill.count({
                where: { organizationId: c.organizationId },
            }),
        ).toBe(1);
        expect(fake.tokens.orders.size).toBe(1);
    });

    it("a second business of the same owner gets no offer, with R36's line", async () => {
        const first = await freeBusiness();
        await payAndConfirm(first, await change(first, "b"));
        const second = await tokenBusiness({
            planRowId: rows.get("a:month")!,
            ownerUserId: first.ownerUserId,
        });
        await flagOn(second.organizationId);
        const quote = (await checkout.routeQuote(
            ctxOf(second),
            { plan: "b", cycle: "month" },
            NOW,
        )) as TokenQuoteView;
        expect(quote.offer).toMatchObject({ applied: false });
        expect(quote.offer.refusal).toMatch(/already been used/);
        expect(quote.bill?.totals.totalPaise).toBe(13_098);
    });

    it("a bill of 0 (the credit and an admin credit): applied with no order; its invoice is 0", async () => {
        const { b } = await paidJune("b");
        await prisma.sarohBillAdjustment.create({
            data: {
                organizationId: b.organizationId,
                direction: "CREDIT",
                amountPaise: 6_637,
                currency: "INR",
                reason: "test",
                createdByUserId: "staff",
                auditEventId: "audit_test",
            },
        });
        const view = await addons.set(ctxOf(b), PACK, 1, NOW);
        expect(view.payment).toBeNull();
        expect(providerCalls()).toEqual([]);
        const bill = await prisma.sarohBill.findFirstOrThrow({
            where: { organizationId: b.organizationId, kind: "CHANGE" },
        });
        expect(bill).toMatchObject({ status: "PAID", totalPaise: 0 });
        expect(
            (
                await prisma.sarohInvoice.findFirstOrThrow({
                    where: { billId: bill.id },
                })
            ).totalPaise,
        ).toBe(0);
    });

    it("an open renewal bill with no charge is voided CHANGE_OPENED by a change", async () => {
        const { b } = await paidJune("b");
        const renewal = await prisma.$transaction((tx) =>
            freezeBillInTx(
                tx,
                {
                    organizationId: b.organizationId,
                    kind: "RENEWAL",
                    stream: "PLAN",
                    now: NOW,
                },
                () => ({
                    collectBy: "PAY_LINK",
                    payLinkReason: "AUTOPAY_OFF",
                    dueAt: istStartOf("2030-07-08"),
                }),
            ),
        );
        await change(b, "c");
        expect(await billOf(renewal.bill.id)).toMatchObject({
            status: "VOID",
            voidReason: "CHANGE_OPENED",
        });
    });

    it("a business on a live provider subscription stays on the old path with the flag on", async () => {
        const b = await tokenBusiness({
            planRowId: rows.get("b:month")!,
            sub: {
                collection: "SUBSCRIPTIONS",
                provider: "RAZORPAY",
                providerSubscriptionId: `sub_live_${Date.now()}`,
            },
        });
        await flagOn(b.organizationId);
        const quote = await checkout.routeQuote(
            ctxOf(b),
            { plan: "c", cycle: "month" },
            NOW,
        );
        expect("collection" in quote).toBe(false);
    });

    it("a hidden plan for a business not on it: 404", async () => {
        const b = await freeBusiness();
        await expect(
            checkout.routeQuote(ctxOf(b), { plan: "d", cycle: "month" }, NOW),
        ).rejects.toMatchObject({
            status: 404,
            response: { message: "This plan isn't available." },
        });
    });

    it("the flag off: today's quote, unchanged", async () => {
        const b = await tokenBusiness({ planRowId: rows.get("a:month")! });
        const quote = await checkout.routeQuote(
            ctxOf(b),
            { plan: "b", cycle: "month" },
            NOW,
        );
        expect("collection" in quote).toBe(false);
    });
});

describe("token checkout: confirm (billing map U7)", () => {
    it("a bad signature: 400, nothing written", async () => {
        const b = await freeBusiness();
        const result = await change(b, "b");
        const orderId = result.handoff!.orderId!;
        fake.tokens.pay(orderId, "pay_ok", 9_824);
        await expect(
            confirmer.confirm(ctxOf(b), NOW, {
                razorpay_order_id: orderId,
                razorpay_payment_id: "pay_ok",
                razorpay_signature: "0".repeat(64),
            }),
        ).rejects.toMatchObject({ status: 400 });
        expect((await billOf(result.billId!)).status).toBe("OPEN");
    });

    it("another business's order id finds nothing; another payment's id is refused", async () => {
        const mine = await freeBusiness();
        const theirs = await freeBusiness();
        const theirOrder = (await change(theirs, "b")).handoff!.orderId!;
        await change(mine, "b");
        await expect(
            confirmer.confirm(ctxOf(mine), NOW, {
                razorpay_order_id: theirOrder,
            }),
        ).resolves.toMatchObject({ state: "none" });

        const result = await change(mine, "b");
        const orderId = result.handoff!.orderId!;
        fake.tokens.pay(orderId, "pay_real", 9_824);
        await expect(
            confirmer.confirm(ctxOf(mine), NOW, {
                razorpay_order_id: orderId,
                razorpay_payment_id: "pay_other",
                razorpay_signature: fakeReturnSignature(orderId, "pay_other"),
            }),
        ).rejects.toMatchObject({ status: 409 });
    });

    it("nothing paid yet is waiting; declined is failed, nothing written", async () => {
        const b = await freeBusiness();
        const result = await change(b, "b");
        await expect(confirmer.confirm(ctxOf(b), NOW)).resolves.toMatchObject({
            state: "waiting",
        });
        fake.tokens.pay(result.handoff!.orderId!, "pay_no", 9_824, "FAILED");
        await expect(confirmer.confirm(ctxOf(b), NOW)).resolves.toMatchObject({
            state: "failed",
        });
        expect((await billOf(result.billId!)).status).toBe("OPEN");
    });

    it("afterBillCaptured twice marks once", async () => {
        const { b, token } = await paidJune("c", {
            offer: false,
            tokenMax: 40_000,
        });
        const view = await addons.set(ctxOf(b), PACK, 9, NOW);
        const orderId = view.payment!.providerOrderId;
        fake.tokens.pay(
            orderId,
            "pay_twice",
            (
                await prisma.sarohCharge.findUniqueOrThrow({
                    where: { providerOrderId: orderId },
                })
            ).amountPaise,
        );
        await confirmer.confirm(ctxOf(b), NOW);
        const billId = (
            await prisma.sarohCharge.findUniqueOrThrow({
                where: { providerOrderId: orderId },
            })
        ).billId;
        await afterBillCaptured(billId, NOW);
        const m = await prisma.sarohMandate.findUniqueOrThrow({
            where: { id: token!.id },
        });
        expect(m.cancelReason).toBe("ABOVE_TOP_STEP");
        expect(m.cancelRequestedAt).toEqual(NOW);
    });
});

describe("token checkout: changes that charge nothing (billing map U7)", () => {
    it("a downgrade mid-cycle: nothing charged, the pending plan set, the token kept; effective at the cycle start", async () => {
        const { b, token } = await paidJune("c", { tokenMax: 40_000 });
        const result = await change(b, "b");
        expect(result).toMatchObject({
            kind: "SCHEDULED",
            billId: null,
            handoff: null,
            effectiveOn: "2030-07-01",
        });
        const sub = await prisma.subscription.findUniqueOrThrow({
            where: { id: b.subscriptionId },
        });
        expect(sub.pendingPlanId).toBe(rows.get("b:month"));
        expect(providerCalls()).toEqual([]);
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token!.id },
            }),
        ).toMatchObject({ isCurrent: true });
    });

    it("a removal: pending, and the open renewal bill re-frozen with the lower holdings", async () => {
        const { b } = await paidJune("b");
        await prisma.subscriptionAddon.create({
            data: {
                organizationId: b.organizationId,
                subscriptionId: b.subscriptionId,
                addonId: PACK,
                quantity: 2,
            },
        });
        const renewal = await prisma.$transaction((tx) =>
            freezeBillInTx(
                tx,
                {
                    organizationId: b.organizationId,
                    kind: "RENEWAL",
                    stream: "PLAN",
                    now: NOW,
                },
                () => ({
                    collectBy: "PAY_LINK",
                    payLinkReason: "AUTOPAY_OFF",
                    dueAt: istStartOf("2030-07-08"),
                }),
            ),
        );
        await addons.set(ctxOf(b), PACK, 1, NOW);
        const held = await prisma.subscriptionAddon.findFirstOrThrow({
            where: { subscriptionId: b.subscriptionId },
        });
        expect(held).toMatchObject({ quantity: 2, pendingQuantity: 1 });
        expect((await billOf(renewal.bill.id)).status).toBe("VOID");
        const fresh = await prisma.sarohBill.findFirstOrThrow({
            where: {
                organizationId: b.organizationId,
                kind: "RENEWAL",
                status: "OPEN",
            },
        });
        expect(fresh.subtotalPaise).toBeLessThan(renewal.bill.subtotalPaise);
    });

    it("cancel: the token marked CUSTOMER at once, the plan to its cycle end, the open renewal bill voided", async () => {
        const { b, token } = await paidJune("b");
        const renewal = await prisma.$transaction((tx) =>
            freezeBillInTx(
                tx,
                {
                    organizationId: b.organizationId,
                    kind: "RENEWAL",
                    stream: "PLAN",
                    now: NOW,
                },
                () => ({
                    collectBy: "PAY_LINK",
                    payLinkReason: "AUTOPAY_OFF",
                    dueAt: istStartOf("2030-07-08"),
                }),
            ),
        );
        const result = await change(b, "a");
        expect(result).toMatchObject({
            kind: "TO_FREE",
            effectiveOn: "2030-07-01",
        });
        expect(await billOf(renewal.bill.id)).toMatchObject({
            status: "VOID",
            voidReason: "PLAN_ENDED",
        });
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token!.id },
            }),
        ).toMatchObject({ isCurrent: false, cancelReason: "CUSTOMER" });
        expect(
            await prisma.subscription.findUniqueOrThrow({
                where: { id: b.subscriptionId },
            }),
        ).toMatchObject({
            cancelAtPeriodEnd: true,
            pendingPlanId: rows.get("a:month"),
            planId: rows.get("b:month"),
        });
    });

    it("cancel in payment due: Free now", async () => {
        const { b } = await paidJune("b", { status: "PAST_DUE" });
        const result = await change(b, "a");
        expect(result.effectiveOn).toBe("2030-06-16");
        expect(
            await prisma.subscription.findUniqueOrThrow({
                where: { id: b.subscriptionId },
            }),
        ).toMatchObject({ planId: rows.get("a:month"), status: "ACTIVE" });
    });

    it("PAST_DUE: a paid change is refused (OpenBillFirst)", async () => {
        const { b } = await paidJune("b", { status: "PAST_DUE" });
        await expect(change(b, "c")).rejects.toMatchObject({ status: 409 });
    });

    it("Ask AI's grant on a monthly plan: held now, no bill", async () => {
        const { b } = await paidJune("b");
        await addons.addBySaroh(b.organizationId, "products", 2, "staff", NOW);
        expect(
            await prisma.subscriptionAddon.findFirstOrThrow({
                where: { subscriptionId: b.subscriptionId },
            }),
        ).toMatchObject({ addonId: PACK, quantity: 2 });
        expect(
            await prisma.sarohBill.count({
                where: { organizationId: b.organizationId, status: "OPEN" },
            }),
        ).toBe(0);
        await addons.removeBySaroh(b.organizationId, PACK, 1, "staff", NOW);
        expect(
            await prisma.subscriptionAddon.findFirstOrThrow({
                where: { subscriptionId: b.subscriptionId },
            }),
        ).toMatchObject({ quantity: 2, pendingQuantity: 1 });
    });

    it("a profile switch: the token marked PROFILE_SWITCHED; the open renewal bill takes the new profile's supply; an edit re-freezes", async () => {
        const { b, token } = await paidJune("b");
        await prisma.$transaction((tx) =>
            freezeBillInTx(
                tx,
                {
                    organizationId: b.organizationId,
                    kind: "RENEWAL",
                    stream: "PLAN",
                    now: NOW,
                },
                () => ({
                    collectBy: "PAY_LINK",
                    payLinkReason: "AUTOPAY_OFF",
                    dueAt: istStartOf("2030-07-08"),
                }),
            ),
        );
        const other = await prisma.billingProfile.create({
            data: {
                ownerUserId: b.ownerUserId,
                legalName: "Other Shop",
                billingEmail: `other-${b.organizationId}@example.com`,
                gstState: "27",
                // Made up.
                gstin: "27AAAAA0000A1ZY",
                addressLine1: "2 Test Road",
                city: "Testville",
                postalCode: "400001",
                country: "IN",
                provider: "RAZORPAY",
            },
        });
        const move = await prisma.$transaction((tx) =>
            profileMoveInTx(tx, b.organizationId, other.id, NOW),
        );
        expect(move).toMatchObject({ kind: "applied" });
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token!.id },
            }),
        ).toMatchObject({ isCurrent: false, cancelReason: "PROFILE_SWITCHED" });
        const open = await prisma.sarohBill.findFirstOrThrow({
            where: {
                organizationId: b.organizationId,
                kind: "RENEWAL",
                status: "OPEN",
            },
        });
        expect(open).toMatchObject({
            billToState: "27",
            billingProfileId: other.id,
        });

        await prisma.billingProfile.update({
            where: { id: other.id },
            data: { gstState: "29", gstin: "29AAAAA0000A1ZY" },
        });
        await refreezeBillsOfProfile(other.id, NOW);
        const again = await prisma.sarohBill.findFirstOrThrow({
            where: {
                organizationId: b.organizationId,
                kind: "RENEWAL",
                status: "OPEN",
            },
        });
        expect(again.id).not.toBe(open.id);
        expect(again.billToState).toBe("29");
    });

    it("closing: autopay ends BUSINESS_CLOSED and the plan is set to end", async () => {
        const { b, token } = await paidJune("b");
        await prisma.$transaction((tx) =>
            stopRenewalsInTx(tx, b.organizationId, NOW),
        );
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token!.id },
            }),
        ).toMatchObject({ cancelReason: "BUSINESS_CLOSED" });
        expect(
            (
                await prisma.subscription.findUniqueOrThrow({
                    where: { id: b.subscriptionId },
                })
            ).cancelAtPeriodEnd,
        ).toBe(true);
    });

    it("a TOKENS business reaching queueAddonChargesInTx throws", async () => {
        const { b } = await paidJune("b");
        await expect(
            prisma.$transaction((tx) =>
                queueAddonChargesInTx(tx, {
                    organizationId: b.organizationId,
                    subscriptionId: b.subscriptionId,
                    provider: "RAZORPAY",
                    providerSubscriptionId: "sub_x",
                    chargeAt: NOW,
                    lines: [
                        {
                            addonId: PACK,
                            description: "x",
                            quantity: 1,
                            unitPaise: 3_300,
                            periodStart: NOW,
                            periodEnd: NOW,
                        },
                    ],
                }),
            ),
        ).rejects.toThrow("TOKENS business in queueAddonChargesInTx");
    });
});

/**
 * The billing-safety and DEC-227 cases ported to the token path (U7 step
 * 9): kept here, beside their fixtures, rather than in the old path's
 * spec files.
 */
describe("token checkout: safety and once per payer (billing map U7)", () => {
    it("no body takes an amount: the validation pipe refuses one", async () => {
        const pipe = new ValidationPipe(validationPipeOptions);
        const asBody = (metatype: unknown, value: object) =>
            pipe.transform(value, {
                type: "body",
                metatype: metatype as never,
            });
        for (const [dto, body] of [
            [ChangePlanDto, { plan: "b", cycle: "month", amountPaise: 1 }],
            [SetAddonDto, { quantity: 1, totalPaise: 1 }],
            [ConfirmCheckoutDto, { razorpay_order_id: "order_A1", amount: 1 }],
        ] as const) {
            await expect(asBody(dto, body)).rejects.toBeInstanceOf(
                BadRequestException,
            );
        }
    });

    it("a stale handoff can't pay the newer bill: its payment is refunded, the newer bill stays open", async () => {
        const b = await freeBusiness();
        const stale = await change(b, "b");
        const fresh = await change(b, "b", { autopay: "OFF" });
        expect(fresh.handoff!.orderId).not.toBe(stale.handoff!.orderId);
        const view = await payAndConfirm(b, stale);
        expect(view).toMatchObject({ state: "failed", refunding: true });
        expect((await billOf(fresh.billId!)).status).toBe("OPEN");
    });

    it("the same billing person, and the same GSTIN with another owner: no offer, R36's line", async () => {
        const first = await freeBusiness();
        await prisma.billingProfile.update({
            where: { id: first.billingProfileId },
            data: { gstin: "29AAAAA0000A1ZY" },
        });
        await payAndConfirm(first, await change(first, "b"));

        const billedSame = await freeBusiness();
        await prisma.organization.update({
            where: { id: billedSame.organizationId },
            data: { billingProfileId: first.billingProfileId },
        });
        const sameGstin = await freeBusiness();
        await prisma.billingProfile.update({
            where: { id: sameGstin.billingProfileId },
            data: { gstin: "29AAAAA0000A1ZY" },
        });
        for (const b of [billedSame, sameGstin]) {
            const quote = (await checkout.routeQuote(
                ctxOf(b),
                { plan: "b", cycle: "month" },
                NOW,
            )) as TokenQuoteView;
            expect(quote.offer.refusal).toMatch(/already been used/);
        }
    });

    it("two checkouts of one owner side by side: one holds the offer", async () => {
        const one = await freeBusiness();
        const two = await tokenBusiness({
            planRowId: rows.get("a:month")!,
            ownerUserId: one.ownerUserId,
        });
        await flagOn(two.organizationId);
        const results = await Promise.allSettled([
            change(one, "b"),
            change(two, "b"),
        ]);
        expect(results.every((r) => r.status === "fulfilled")).toBe(true);
        const held = await prisma.sarohBill.count({
            where: {
                organizationId: {
                    in: [one.organizationId, two.organizationId],
                },
                holdsOfferId: { not: null },
            },
        });
        expect(held).toBe(1);
    });
});
