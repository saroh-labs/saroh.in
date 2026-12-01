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
import { chargesFlag } from "../../../../test/fixtures/token-renewals";
import type { OrganizationContext } from "../../../common/types/organization-context";
import { validationPipeOptions } from "../../../common/validation";
import { queueAddonChargesInTx } from "../addon-charges";
import { AddonsService } from "../addons.service";
import { istStartOf } from "../bill-dates";
import { BillingWebhookService } from "../billing-webhook.service";
import { stopRenewalsInTx } from "../business-closing";
import { CheckoutConfirmService } from "../checkout-confirm.service";
import { CheckoutService, COUPON_TRIES_PER_ORG } from "../checkout.service";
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
import { RenewalChargeHandler } from "./renewal-charge.job";
import { RenewalSweepHandler } from "./renewal.job";
import type { TokenChangeResult, TokenQuoteView } from "./token-checkout-rules";
import { chooseOneTimeCollection } from "./token-checkout-rules";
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
            // Not sold yearly.
            c.plans.push({
                id: "e",
                name: "Plan E",
                pricePaise: 44_400,
                yearlyOff: true,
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

    it("board 11: a change while the bank confirms autopay is paid once, said as being set up (never 'stays off'); with no setup, it is off", async () => {
        const b = await freeBusiness();
        await payAndConfirm(b, await change(b, "b"));
        const quote = (await checkout.routeQuote(
            ctxOf(b),
            { plan: "c", cycle: "month" },
            NOW,
        )) as TokenQuoteView;
        expect(quote.collect).toMatchObject({
            by: "ONE_TIME",
            reason: "AUTOPAY_OFF",
            settingUp: true,
        });
        expect(quote.message).toBe(
            "Paid once now. Your bank is confirming autopay. This can take up to a day.",
        );

        const { b: off } = await paidJune("b", { tokenMax: null });
        const plain = (await checkout.routeQuote(
            ctxOf(off),
            { plan: "c", cycle: "month" },
            NOW,
        )) as TokenQuoteView;
        expect(plain.collect).toMatchObject({
            reason: "AUTOPAY_OFF",
            settingUp: false,
        });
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

    it("a pack checkout reads as packs while it waits, and Cancel abandons it: nothing waits, the plan's own checkout is not touched", async () => {
        const { b } = await paidJune("b");
        const view = await addons.set(ctxOf(b), PACK, 1, NOW);
        const orderId = view.payment!.providerOrderId;
        const waiting = await checkout.routeCurrent(ctxOf(b), NOW);
        expect(waiting.open).toMatchObject({ addons: true });

        expect(await checkout.routeAbandon(ctxOf(b), NOW)).toBe(true);
        expect(
            await prisma.sarohCharge.findUniqueOrThrow({
                where: { providerOrderId: orderId },
                select: { status: true },
            }),
        ).toEqual({ status: "ABANDONED" });
        expect((await checkout.routeCurrent(ctxOf(b), NOW)).open).toBeNull();
        // Nothing open: nothing to do.
        expect(await checkout.routeAbandon(ctxOf(b), NOW)).toBe(false);
        // Asked again, a new checkout goes ahead.
        const again = await addons.set(ctxOf(b), PACK, 1, NOW);
        expect(again.payment!.providerOrderId).not.toBe(orderId);
    });

    it("a plan move's checkout is not read as packs", async () => {
        const { b } = await paidJune("b");
        await change(b, "c");
        const waiting = await checkout.routeCurrent(ctxOf(b), NOW);
        expect(waiting.open).toMatchObject({ addons: false });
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

    it("board 13: a downgrade asked while the renewal is being collected is quoted, and lands, a cycle later", async () => {
        const { b } = await paidJune("c", { tokenMax: 40_000 });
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
        await prisma.sarohCharge.create({
            data: {
                organizationId: b.organizationId,
                billId: renewal.bill.id,
                kind: "PAY_LINK",
                status: "DEBITING",
                key: `sb_${renewal.bill.id}_1`,
                attempt: 1,
                amountPaise: renewal.bill.totalPaise,
                currency: "INR",
            },
        });
        const quote = (await checkout.routeQuote(
            ctxOf(b),
            { plan: "b", cycle: "month" },
            NOW,
        )) as TokenQuoteView;
        expect(quote).toMatchObject({
            kind: "SCHEDULED",
            effectiveOn: "2030-08-01",
            notice: "Your 1 Jul 2030 bill is already being collected, so this applies from 1 Aug 2030.",
        });
        expect(quote.message).toMatch(/^From 1 Aug 2030 you're on /);
        await expect(change(b, "b")).resolves.toMatchObject({
            kind: "SCHEDULED",
            effectiveOn: "2030-08-01",
        });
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

    it("a move to Free called off by choosing the plan again: the plan stays, autopay stays off", async () => {
        const { b, token } = await paidJune("b");
        await change(b, "a");
        const result = await change(b, "b");
        expect(result).toMatchObject({ kind: "NONE", effectiveOn: null });
        expect(
            await prisma.subscription.findUniqueOrThrow({
                where: { id: b.subscriptionId },
            }),
        ).toMatchObject({
            planId: rows.get("b:month"),
            cancelAtPeriodEnd: false,
            pendingPlanId: null,
            pendingFrom: null,
            freeChosenAt: null,
        });
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token!.id },
            }),
        ).toMatchObject({ isCurrent: false, cancelReason: "CUSTOMER" });
        await expect(change(b, "b")).rejects.toMatchObject({ status: 409 });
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

    it("a GSTIN typed at checkout that already took the offer: the quote and the frozen bill agree on full price (review #6)", async () => {
        const first = await freeBusiness();
        await prisma.billingProfile.update({
            where: { id: first.billingProfileId },
            data: { gstin: "29AAAAA0000A1ZY" },
        });
        await payAndConfirm(first, await change(first, "b"));

        const other = await freeBusiness();
        const asked = (await checkout.routeQuote(
            ctxOf(other),
            { plan: "b", cycle: "month", gstin: "29AAAAA0000A1ZY" },
            NOW,
        )) as TokenQuoteView;
        expect(asked.offer).toMatchObject({ applied: false });
        expect(asked.offer.refusal).toMatch(/already been used/);

        const result = await change(other, "b", { gstin: "29AAAAA0000A1ZY" });
        const bill = await billOf(result.billId!);
        expect(bill.holdsOfferId).toBeNull();
        expect(result.quote.offer).toMatchObject({ applied: false });
        expect(result.quote.bill?.totals.totalPaise).toBe(bill.totalPaise);
        expect(result.handoff!.amountPaise).toBe(bill.totalPaise);
        expect(asked.bill?.totals.totalPaise).toBe(bill.totalPaise);
    });

    it("a GSTIN typed on the quote must check out and counts as a try, so it can't probe who took the offer (review 1 Dec)", async () => {
        const b = await freeBusiness();
        const ask = (gstin: string) =>
            checkout.routeQuote(
                ctxOf(b),
                { plan: "b", cycle: "month", gstin },
                NOW,
            );
        // Shaped like a GSTIN, but its check character is wrong.
        await expect(ask("29AAAAA0000A1ZZ")).rejects.toBeInstanceOf(
            BadRequestException,
        );
        for (let i = 0; i < COUPON_TRIES_PER_ORG; i++) {
            await ask("29AAAAA0000A1ZY");
        }
        await expect(ask("29AAAAA0000A1ZY")).rejects.toMatchObject({
            status: 429,
        });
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

// ── One-time kinds (billing map U16) ────────────────────────────────────

const YEAR_OFFER = { offerId: "sample-launch", endsOn: "2030-09-01" };
const at = (day: string) => new Date(`${day}T06:00:00Z`);

/** A yearly business on tokens, its year 1 Apr 2030–1 Apr 2031 paid (offer stamped to 1 Sep). */
async function paidYear(plan: "b" | "c" = "b", opts: { offer?: boolean } = {}) {
    const row = rows.get(`${plan}:year`)!;
    const offer = opts.offer ?? true;
    const b = await tokenBusiness({
        planRowId: row,
        sub: {
            collection: "TOKENS",
            provider: "RAZORPAY",
            status: "ACTIVE",
            billingCycle: "year",
            anchorDay: 1,
            currentPeriodEnd: istStartOf("2031-04-01"),
            ...(offer
                ? {
                      offerId: YEAR_OFFER.offerId,
                      offerEndsAt: new Date(
                          `${YEAR_OFFER.endsOn}T00:00:00.000Z`,
                      ),
                      offerStampedAt: at("2030-04-01"),
                  }
                : {}),
        },
    });
    await flagOn(b.organizationId);
    const year = await storeBill(
        b,
        row,
        sampleBill({
            kind: "FIRST",
            planId: plan,
            cycle: "year",
            cycleStart: "2030-04-01",
            offer: offer ? YEAR_OFFER : null,
            catalogueVersion: VERSION,
        }),
    );
    await payBillDirectly(year.id, at("2030-04-01"));
    return { b, yearId: year.id };
}

const changeAt = (
    b: TokenBusiness,
    now: Date,
    plan: string,
    over: Record<string, unknown> = {},
) =>
    checkout.routeChangePlan(
        ctxOf(b),
        { plan, cycle: "month", ...over },
        now,
    ) as Promise<TokenChangeResult>;

const quoteAt = (
    b: TokenBusiness,
    now: Date,
    plan: string,
    cycle: "month" | "year",
) =>
    checkout.routeQuote(
        ctxOf(b),
        { plan, cycle },
        now,
    ) as Promise<TokenQuoteView>;

/** Pays a handoff's order at `now` and confirms it as the page would. */
async function payAt(b: TokenBusiness, result: TokenChangeResult, now: Date) {
    const orderId = result.handoff!.orderId!;
    const paymentId = `pay${result.billId}`;
    fake.tokens.pay(
        orderId,
        paymentId,
        result.handoff!.amountPaise!,
        "SUCCEEDED",
        result.handoff!.currency,
    );
    return confirmer.confirm(ctxOf(b), now, {
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: fakeReturnSignature(orderId, paymentId),
    });
}

const subOf = (b: TokenBusiness) =>
    prisma.subscription.findUniqueOrThrow({
        where: { id: b.subscriptionId },
        include: { addons: true },
    });

describe("token checkout: one-time kinds (billing map U16)", () => {
    it("Y1: yearly b at its offer is one ONE_TIME order of 104,784, no mandate, autopay ignored; captured, a year with the offer stamped for 5 months", async () => {
        const b = await freeBusiness();
        const quote = await quoteAt(b, NOW, "b", "year");
        expect(quote).toMatchObject({
            kind: "YEARLY",
            cycle: "year",
            collect: { by: "ONE_TIME", reason: "YEARLY", stepPaise: null },
            offer: { applied: true },
            next: { renewalTotalPaise: null },
        });
        expect(quote.bill?.totals.totalPaise).toBe(104_784);
        expect(quote.message).toMatch(
            /^Paid once for the year, by UPI, card or netbanking\. No autopay\. Paid to .*2031\. Year 2 is ₹999 \+ GST\.$/,
        );

        const result = await changeAt(b, NOW, "b", {
            cycle: "year",
            autopay: "CARD",
        });
        expect(result.handoff).toMatchObject({
            amountPaise: 104_784,
            currency: "INR",
            recurring: false,
        });
        expect(providerCalls().map((c) => c.op)).toEqual(["createBillOrder"]);
        expect(
            await prisma.sarohMandate.count({
                where: { organizationId: b.organizationId },
            }),
        ).toBe(0);

        const done = await payAt(b, result, NOW);
        expect(done).toMatchObject({
            state: "completed",
            autopay: "OFF",
            nextBill: null,
        });
        const sub = await subOf(b);
        expect(sub).toMatchObject({
            planId: rows.get("b:year"),
            billingCycle: "year",
            anchorDay: 16,
            currentPeriodEnd: istStartOf("2031-06-16"),
            offerId: "sample-launch",
            offerEndsAt: new Date("2030-11-16T00:00:00.000Z"),
        });
        const invoice = await prisma.sarohInvoice.findFirstOrThrow({
            where: { billId: result.billId },
        });
        expect(invoice.totalPaise).toBe(104_784);
    });

    it("a yearlyOff plan is 404 'not sold yearly'; a hidden plan yearly is 404 too", async () => {
        const b = await freeBusiness();
        await expect(quoteAt(b, NOW, "e", "year")).rejects.toMatchObject({
            status: 404,
            response: { message: "This plan isn't sold yearly." },
        });
        await expect(
            changeAt(b, NOW, "e", { cycle: "year" }),
        ).rejects.toMatchObject({ status: 404 });
        await expect(quoteAt(b, NOW, "d", "year")).rejects.toMatchObject({
            status: 404,
            response: { message: "This plan isn't available." },
        });
    });

    it("Y2: yearly b → c with 182 of 365 days left is a prorated CHANGE paid once; the year's end doesn't move; the add-on token untouched", async () => {
        const { b, yearId } = await paidYear("b");
        const token = await currentToken(b, 20_000);
        const now = at("2030-10-01");
        const result = await changeAt(b, now, "c", { cycle: "year" });
        expect(result.kind).toBe("YEARLY");
        expect(result.quote.collect).toMatchObject({
            by: "ONE_TIME",
            reason: "YEARLY",
        });
        const bill = await billOf(result.billId!);
        expect(bill).toMatchObject({
            kind: "CHANGE",
            stream: "PLAN",
            cycle: "year",
            collectBy: "ONE_TIME",
            creditedBillId: yearId,
            cycleEnd: new Date("2031-04-01T00:00:00.000Z"),
        });
        const pb = bill.bill as {
            applied: { credit: { unusedDays: number; cycleDays: number } };
            lines: { ref: string; unitPaise: number }[];
        };
        expect(pb.applied.credit).toMatchObject({
            unusedDays: 182,
            cycleDays: 365,
        });
        // 22,200 × 9 for 182 of 365 days.
        expect(pb.lines.find((l) => l.ref === "plan")!.unitPaise).toBe(
            Math.floor((2 * 199_800 * 182 + 365) / (2 * 365)),
        );
        await payAt(b, result, now);
        const sub = await subOf(b);
        expect(sub).toMatchObject({
            planId: rows.get("c:year"),
            billingCycle: "year",
            currentPeriodEnd: istStartOf("2031-04-01"),
        });
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token.id },
            }),
        ).toMatchObject({ isCurrent: true, cancelRequestedAt: null });
    });

    it("a coupon typed on a change is refused unless it is the one stamped on the business", async () => {
        const { b } = await paidJune("b");
        const coupon = await prisma.pricingCoupon.create({
            data: {
                code: `KEEP${b.organizationId.slice(-6).toUpperCase()}`,
                edition: "INDIA",
                planIds: ["b", "c"],
                percentOff: 10,
                discountPaise: 0,
                months: 3,
                maxRedemptions: 100,
                active: true,
            },
        });
        await prisma.pricingCouponRedemption.create({
            data: {
                couponId: coupon.id,
                organizationId: b.organizationId,
                subscriptionId: b.subscriptionId,
                discountPaise: 0,
                endsAt: new Date("2030-09-01T00:00:00.000Z"),
            },
        });
        const other = await prisma.pricingCoupon.create({
            data: {
                code: `OTHER${b.organizationId.slice(-6).toUpperCase()}`,
                edition: "INDIA",
                planIds: ["b", "c"],
                percentOff: 10,
                discountPaise: 0,
                months: 3,
                maxRedemptions: 100,
                active: true,
            },
        });
        await expect(
            change(b, "c", { coupon: other.code }),
        ).rejects.toMatchObject({
            status: 400,
            response: { message: "Coupons apply to a first paid plan." },
        });
        const result = await change(b, "c", {
            coupon: coupon.code.toLowerCase(),
        });
        expect(result.kind).toBe("UPGRADE");
        expect(result.quote.coupon).toMatchObject({ why: null });
    });
});

describe("token checkout: a yearly plan's packs and monthly → yearly (billing map U16)", () => {
    const addonsAt = (
        b: TokenBusiness,
        now: Date,
        quantity: number,
        autopay?: "UPI" | "CARD" | "OFF",
    ) => addons.set(ctxOf(b), PACK, quantity, now, autopay);

    async function payPack(b: TokenBusiness, orderId: string, now: Date) {
        const charge = await prisma.sarohCharge.findUniqueOrThrow({
            where: { providerOrderId: orderId },
        });
        fake.tokens.pay(orderId, `pay_${charge.id}`, charge.amountPaise);
        return confirmer.confirm(ctxOf(b), now, { razorpay_order_id: orderId });
    }

    it("covers AE7: yearly b from 1 Apr, a first pack on 1 Oct is an ADDONS FIRST bill of 3,894 (past the offer), set up at the plan's 20,000 floor; the year's end doesn't move", async () => {
        const { b } = await paidYear("b");
        const now = at("2030-10-01");
        const view = await addonsAt(b, now, 1);
        const charge = await prisma.sarohCharge.findUniqueOrThrow({
            where: { providerOrderId: view.payment!.providerOrderId },
            include: { bill: true, mandate: true },
        });
        expect(charge.bill).toMatchObject({
            kind: "FIRST",
            stream: "ADDONS",
            collectBy: "SETUP",
            totalPaise: 3_894,
            cycleStart: new Date("2030-10-01T00:00:00.000Z"),
            cycleEnd: new Date("2030-11-01T00:00:00.000Z"),
            holdsOfferId: null,
        });
        expect(charge.mandate).toMatchObject({
            maxAmountPaise: 20_000,
            startAt: istStartOf("2030-11-01"),
        });
        const done = await payPack(b, view.payment!.providerOrderId, now);
        expect(done).toMatchObject({
            state: "completed",
            autopay: "SETTING_UP",
        });
        const sub = await subOf(b);
        expect(sub).toMatchObject({
            billingCycle: "year",
            currentPeriodEnd: istStartOf("2031-04-01"),
            addonPeriodEnd: istStartOf("2030-11-01"),
            addonAnchorDay: 1,
        });
        expect(sub.addons[0]).toMatchObject({ addonId: PACK, quantity: 1 });
        const invoice = await prisma.sarohInvoice.findFirstOrThrow({
            where: { billId: charge.billId },
        });
        expect(invoice).toMatchObject({
            totalPaise: 3_894,
            source: "ADDON_CYCLE",
        });
    });

    it("AE7 with autopay off: the first pack is paid once; no mandate", async () => {
        const { b } = await paidYear("b");
        const view = await addonsAt(b, at("2030-10-01"), 1, "OFF");
        expect(view.payment!.handoff).toMatchObject({
            amountPaise: 3_894,
            recurring: false,
        });
        expect(
            await prisma.sarohMandate.count({
                where: { organizationId: b.organizationId },
            }),
        ).toBe(0);
    });

    it("AE7 early: a pack on 1 Jun, inside the plan's offer months, is 2,921 (25% off), set up at 20,000", async () => {
        const { b } = await paidYear("b");
        const view = await addonsAt(b, at("2030-06-01"), 1);
        const quote = await quoteAt(b, at("2030-06-01"), "b", "year");
        expect(quote.kind).toBe("NONE");
        expect(view.payment!.handoff).toMatchObject({
            amountPaise: 2_921,
            recurring: true,
        });
    });

    it("A2 and A3: a second pack mid add-on cycle is a CHANGE on the add-on stream with credit (only the add-on cycle restarts); a removal waits for its end", async () => {
        const { b } = await paidYear("b");
        await currentToken(b, 20_000);
        const first = await addonsAt(b, at("2030-10-01"), 1, "OFF");
        await payPack(b, first.payment!.providerOrderId, at("2030-10-01"));

        const now = at("2030-10-16");
        const more = await addonsAt(b, now, 2);
        const charge = await prisma.sarohCharge.findUniqueOrThrow({
            where: { providerOrderId: more.payment!.providerOrderId },
            include: { bill: true },
        });
        expect(charge.bill).toMatchObject({
            kind: "CHANGE",
            stream: "ADDONS",
            collectBy: "ONE_TIME",
        });
        expect(charge.bill.creditPaise).toBeGreaterThan(0);
        expect(more.payment!.handoff.recurring).toBe(false);
        await payPack(b, more.payment!.providerOrderId, now);
        const sub = await subOf(b);
        expect(sub).toMatchObject({
            currentPeriodEnd: istStartOf("2031-04-01"),
            addonPeriodEnd: istStartOf("2030-11-16"),
            addonAnchorDay: 16,
        });
        expect(sub.addons[0]).toMatchObject({ quantity: 2 });

        const before = await prisma.sarohBill.count({
            where: { organizationId: b.organizationId },
        });
        const fewer = await addonsAt(b, at("2030-10-20"), 1);
        expect(fewer.payment).toBeNull();
        expect((await subOf(b)).addons[0]).toMatchObject({
            quantity: 2,
            pendingQuantity: 1,
        });
        expect(
            await prisma.sarohBill.count({
                where: { organizationId: b.organizationId },
            }),
        ).toBe(before);
    });

    it("Y3: monthly b with a pack → yearly is one CHANGE paid once (credit on the whole basis); after capture the token is PLAN_ENDED, the pack still held and offered next; then A1 from today", async () => {
        const row = rows.get("b:month")!;
        const b = await tokenBusiness({
            planRowId: row,
            sub: {
                collection: "TOKENS",
                provider: "RAZORPAY",
                status: "ACTIVE",
                anchorDay: 1,
                currentPeriodEnd: istStartOf("2030-07-01"),
                offerId: OFFER.offerId,
                offerEndsAt: new Date(`${OFFER.endsOn}T00:00:00.000Z`),
                offerStampedAt: at("2030-06-01"),
            },
        });
        await flagOn(b.organizationId);
        await prisma.subscriptionAddon.create({
            data: {
                organizationId: b.organizationId,
                subscriptionId: b.subscriptionId,
                addonId: PACK,
                quantity: 1,
            },
        });
        const june = await storeBill(
            b,
            row,
            sampleBill({
                kind: "FIRST",
                offer: OFFER,
                addons: [{ addonId: PACK, quantity: 1 }],
                catalogueVersion: VERSION,
            }),
        );
        await payBillDirectly(june.id, at("2030-06-01"));
        const token = await currentToken(b, 20_000);

        const quote = await quoteAt(b, NOW, "b", "year");
        expect(quote).toMatchObject({
            kind: "YEARLY",
            collect: { by: "ONE_TIME", reason: "YEARLY" },
        });
        expect(quote.then?.bill?.totals.totalPaise).toBe(2_921);
        expect(quote.then?.collect).toMatchObject({
            by: "SETUP",
            stepPaise: 20_000,
        });
        expect(quote.message).toMatch(
            /^You're credited for 15 unused days of this month\. Your year runs .* Autopay ends: yearly plans are paid once\. Your packs move to their own monthly bill, from today: ₹29\.21 now\.$/,
        );

        const result = await changeAt(b, NOW, "b", { cycle: "year" });
        const bill = await billOf(result.billId!);
        expect(bill).toMatchObject({
            kind: "CHANGE",
            cycle: "year",
            collectBy: "ONE_TIME",
            creditedBillId: june.id,
            creditPaise: 5_400,
            cycleEnd: new Date("2031-06-16T00:00:00.000Z"),
        });
        expect(
            (bill.bill as { lines: { ref: string }[] }).lines.map((l) => l.ref),
        ).toEqual(["plan", "credit"]);

        const done = await payAt(b, result, NOW);
        expect(done).toMatchObject({ state: "completed", autopay: "OFF" });
        expect((done as { next: unknown }).next).toMatchObject({
            kind: "ADDONS",
            quote: { bill: { totals: { totalPaise: 2_921 } } },
        });
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token.id },
            }),
        ).toMatchObject({ isCurrent: false, cancelReason: "PLAN_ENDED" });
        const sub = await subOf(b);
        expect(sub).toMatchObject({
            billingCycle: "year",
            anchorDay: 16,
            currentPeriodEnd: istStartOf("2031-06-16"),
            addonPeriodEnd: null,
        });
        expect(sub.addons[0]).toMatchObject({ quantity: 1 });

        // The second payment of the visit: A1 from today.
        const packs = await addonsAt(b, NOW, 1);
        const charge = await prisma.sarohCharge.findUniqueOrThrow({
            where: { providerOrderId: packs.payment!.providerOrderId },
            include: { bill: true },
        });
        expect(charge.bill).toMatchObject({
            kind: "FIRST",
            stream: "ADDONS",
            collectBy: "SETUP",
            totalPaise: 2_921,
            cycleEnd: new Date("2030-07-16T00:00:00.000Z"),
        });
    });

    it("Y3 with no packs: one bill; the token is still marked PLAN_ENDED and nothing comes next", async () => {
        const { b, token } = await paidJune("b");
        const result = await changeAt(b, NOW, "b", { cycle: "year" });
        expect(result.quote.then).toBeNull();
        const done = await payAt(b, result, NOW);
        expect((done as { next: unknown }).next).toBeNull();
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token!.id },
            }),
        ).toMatchObject({ cancelReason: "PLAN_ENDED" });
    });

    it("Y3 after a pack the same day as the plan: the yearly CHANGE credits the pack's CHANGE bill once (not the FIRST bill it credited); quote and bill agree", async () => {
        const b = await freeBusiness();
        await payAndConfirm(b, await change(b, "b"));
        const pack = await addonsAt(b, NOW, 1);
        await payPack(b, pack.payment!.providerOrderId, NOW);
        const packBill = (
            await prisma.sarohCharge.findUniqueOrThrow({
                where: { providerOrderId: pack.payment!.providerOrderId },
                include: { bill: true },
            })
        ).bill;
        expect(packBill).toMatchObject({ kind: "CHANGE", status: "PAID" });
        const basis = (packBill.bill as { creditBasis: { totalPaise: number } })
            .creditBasis.totalPaise;

        const quote = await quoteAt(b, NOW, "b", "year");
        const result = await changeAt(b, NOW, "b", { cycle: "year" });
        const bill = await billOf(result.billId!);
        // The pack's bill starts today too: every unused day is credited.
        expect(bill).toMatchObject({
            kind: "CHANGE",
            cycle: "year",
            creditedBillId: packBill.id,
            creditPaise: basis,
        });
        expect(quote.bill?.totals.creditPaise).toBe(basis);
        expect(
            (bill.bill as { lines: { ref: string }[] }).lines.filter(
                (l) => l.ref === "credit",
            ),
        ).toHaveLength(1);

        await payAt(b, result, NOW);
        expect(
            await prisma.sarohBill.count({
                where: { creditedBillId: packBill.id, status: "PAID" },
            }),
        ).toBe(1);
    });

    it("Y3 then no A1 by its expiry: the held quantities go to 0 (U8's expiry step, Rules for U8)", async () => {
        const { b } = await paidYear("b");
        await prisma.subscriptionAddon.create({
            data: {
                organizationId: b.organizationId,
                subscriptionId: b.subscriptionId,
                addonId: PACK,
                quantity: 1,
            },
        });
        const now = at("2030-10-01");
        const view = await addonsAt(b, now, 1);
        const charge = await prisma.sarohCharge.findUniqueOrThrow({
            where: { providerOrderId: view.payment!.providerOrderId },
            include: { bill: true },
        });
        expect(charge.bill).toMatchObject({
            kind: "FIRST",
            stream: "ADDONS",
            status: "OPEN",
        });
        const sweep = new RenewalSweepHandler(
            new FakeBillingProviderFactory(fake),
            invoices,
        );
        await sweep.expireCheckouts(now, {});
        expect((await subOf(b)).addons).toHaveLength(1);
        await sweep.expireCheckouts(
            new Date(charge.bill.expiresAt!.getTime() + 1),
            {},
        );
        expect(await billOf(charge.bill.id)).toMatchObject({
            status: "EXPIRED",
        });
        expect((await subOf(b)).addons).toEqual([]);
        expect(await subOf(b)).toMatchObject({
            billingCycle: "year",
            status: "ACTIVE",
        });
    });

    it("above the top step: a FIRST bill of c + 9 packs after the offer (61,242) is paid once, ABOVE_TOP_STEP, no mandate", async () => {
        const b = await freeBusiness();
        const frozen = await prisma.$transaction((tx) =>
            freezeBillInTx(
                tx,
                {
                    organizationId: b.organizationId,
                    kind: "FIRST",
                    stream: "PLAN",
                    target: {
                        planId: "c",
                        cycle: "month",
                        addons: [{ addonId: PACK, quantity: 9 }],
                    },
                    changeOn: "2031-02-01",
                    now: at("2031-02-01"),
                },
                (pb) => {
                    const c = chooseOneTimeCollection({
                        bill: pb,
                        kind: "FIRST",
                        autopay: "UPI",
                        current: null,
                        hasPhone: true,
                        steps: [20_000, 40_000, 60_000],
                    });
                    expect(c).toMatchObject({
                        collectBy: "ONE_TIME",
                        reason: "ABOVE_TOP_STEP",
                    });
                    return { collectBy: c.collectBy };
                },
            ),
        );
        expect(frozen.bill.totalPaise).toBe(61_242);
        expect(frozen.charge?.kind).toBe("ONE_TIME");
        expect(
            await prisma.sarohMandate.count({
                where: { organizationId: b.organizationId },
            }),
        ).toBe(0);
    });
});

describe("token checkout: a yearly plan's moves at the year's end (billing map U16 Y4, Y5)", () => {
    const NEAR_END = at("2031-03-20");

    /** Yearly b to 1 Apr 2031 with one pack on its add-on cycle 15 Mar–15 Apr 2031, paid; the add-on token current. */
    async function yearWithPack() {
        const { b } = await paidYear("b");
        const yearRow = rows.get("b:year")!;
        const addonBill = await storeBill(
            b,
            yearRow,
            sampleBill({
                kind: "FIRST",
                stream: "ADDONS",
                cycle: "year",
                cycleStart: "2031-03-15",
                addons: [{ addonId: PACK, quantity: 1 }],
                offer: YEAR_OFFER,
                catalogueVersion: VERSION,
            }),
        );
        await payBillDirectly(addonBill.id, at("2031-03-15"));
        await prisma.subscription.update({
            where: { id: b.subscriptionId },
            data: {
                addonAnchorDay: 15,
                addonPeriodEnd: istStartOf("2031-04-15"),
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
        const token = await currentToken(b, 20_000);
        return { b, addonBillId: addonBill.id, token };
    }

    /** The yearly renewal bill to pay, frozen at T-30 with no charge. */
    const yearlyBillToPay = (b: TokenBusiness) =>
        storeBill(
            b,
            rows.get("b:year")!,
            sampleBill({
                kind: "RENEWAL",
                cycle: "year",
                cycleStart: "2031-04-01",
                catalogueVersion: VERSION,
            }),
            {
                collectBy: "PAY_LINK",
                payLinkReason: "YEARLY",
                payBy: istStartOf("2031-04-01"),
                dueAt: istStartOf("2031-04-08"),
                expiresAt: null,
            },
        );

    it("Y4: yearly → monthly is a pending move to the monthly row at the year's end; nothing charged", async () => {
        const { b } = await paidYear("b");
        const result = await changeAt(b, NEAR_END, "b");
        expect(result).toMatchObject({
            kind: "SCHEDULED",
            billId: null,
            handoff: null,
            effectiveOn: "2031-04-01",
        });
        expect(result.quote.message).toMatch(
            /^From .* you're on Plan B monthly\. Nothing is charged now\.$/,
        );
        expect(await subOf(b)).toMatchObject({
            pendingPlanId: rows.get("b:month"),
            pendingFrom: istStartOf("2031-04-01"),
            billingCycle: "year",
        });
        expect(providerCalls()).toEqual([]);
    });

    it("Y4 with a pack held: accepted; the quote is the merged bill from the year's end (11,100 + 3,300 − 1,490 before tax); the add-on token kept", async () => {
        const { b, token } = await yearWithPack();
        const quote = await quoteAt(b, NEAR_END, "b", "month");
        expect(quote).toMatchObject({
            kind: "SCHEDULED",
            effectiveOn: "2031-04-01",
            bill: { cycleStart: "2031-04-01", cycleLast: "2031-04-30" },
        });
        expect(quote.message).toMatch(
            /Your packs join that bill, with credit for their unused days\. Nothing is charged now\.$/,
        );
        expect(quote.bill!.lines.map((l) => l.kind)).toEqual([
            "CHARGE",
            "CHARGE",
            "CREDIT",
        ]);
        expect(quote.bill!.totals).toMatchObject({
            subtotalPaise: 14_400,
            creditPaise: 1_490,
            taxablePaise: 12_910,
        });

        await changeAt(b, NEAR_END, "b");
        const sub = await subOf(b);
        expect(sub.pendingPlanId).toBe(rows.get("b:month"));
        expect(sub.addons[0]).toMatchObject({
            quantity: 1,
            pendingQuantity: null,
        });
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token.id },
            }),
        ).toMatchObject({ isCurrent: true, cancelRequestedAt: null });
    });

    it("Y4 after the yearly bill to pay was frozen: it is VOID REFROZEN and the merged bill is OPEN for the same cycle start", async () => {
        const { b, addonBillId } = await yearWithPack();
        const yearly = await yearlyBillToPay(b);
        await changeAt(b, NEAR_END, "b");
        expect(await billOf(yearly.id)).toMatchObject({
            status: "VOID",
            voidReason: "REFROZEN",
        });
        const merged = await prisma.sarohBill.findFirstOrThrow({
            where: {
                organizationId: b.organizationId,
                status: "OPEN",
                kind: "RENEWAL",
            },
        });
        expect(merged).toMatchObject({
            stream: "PLAN",
            cycle: "month",
            cycleStart: new Date("2031-04-01T00:00:00.000Z"),
            creditedBillId: addonBillId,
            creditPaise: 1_490,
        });
    });

    it("Y4 called off by choosing yearly again: the move is cleared and the merged bill frozen back to the yearly bill; with its charge in flight, 409", async () => {
        const { b } = await yearWithPack();
        await yearlyBillToPay(b);
        await changeAt(b, NEAR_END, "b");
        const back = await changeAt(b, NEAR_END, "b", { cycle: "year" });
        expect(back).toMatchObject({ kind: "NONE", billId: null });
        expect((await subOf(b)).pendingPlanId).toBeNull();
        const open = await prisma.sarohBill.findFirstOrThrow({
            where: {
                organizationId: b.organizationId,
                status: "OPEN",
                kind: "RENEWAL",
            },
        });
        expect(open).toMatchObject({ cycle: "year", creditedBillId: null });

        await changeAt(b, NEAR_END, "b");
        const merged = await prisma.sarohBill.findFirstOrThrow({
            where: {
                organizationId: b.organizationId,
                status: "OPEN",
                kind: "RENEWAL",
            },
        });
        await prisma.sarohCharge.create({
            data: {
                organizationId: b.organizationId,
                billId: merged.id,
                kind: "PAY_LINK",
                status: "DEBITING",
                key: `sb_${merged.id}_1`,
                attempt: 1,
                amountPaise: merged.totalPaise,
                currency: "INR",
            },
        });
        await expect(
            changeAt(b, NEAR_END, "b", { cycle: "year" }),
        ).rejects.toMatchObject({
            status: 409,
            response: { details: { reason: "renewal-in-flight" } },
        });
        expect((await subOf(b)).pendingPlanId).toBe(rows.get("b:month"));
    });

    it("Y5: yearly c → a cheaper yearly plan waits for the year's end; nothing charged", async () => {
        const { b } = await paidYear("c");
        const result = await changeAt(b, NEAR_END, "b", { cycle: "year" });
        expect(result).toMatchObject({
            kind: "SCHEDULED",
            effectiveOn: "2031-04-01",
            handoff: null,
        });
        expect((await subOf(b)).pendingPlanId).toBe(rows.get("b:year"));
    });

    it("year-end merge end to end: the merged bill paid by the add-on token; at the year's end monthly, the ADDONS fields null, the credit line against the add-on invoice (U8)", async () => {
        const { b, addonBillId, token } = await yearWithPack();
        // The add-on token as Razorpay knows it.
        const made = await fake.tokens.createSetup({
            organizationId: b.organizationId,
            purpose: { mandateId: token.id },
            method: "UPI",
            providerCustomerId: "cust_old",
            customerPhone: null,
            firstAmountPaise: 100,
            maxAmountPaise: 20_000,
            startAt: istStartOf("2031-04-01"),
            description: "test",
        });
        const setup = fake.tokens.merchant.authorise(made.setupOrderId);
        await prisma.sarohMandate.update({
            where: { id: token.id },
            data: { providerTokenId: setup.providerMandateId },
        });
        await chargesFlag(b.organizationId, true);
        await changeAt(b, NEAR_END, "b");

        const factory = new FakeBillingProviderFactory(fake);
        const sweep = new RenewalSweepHandler(factory, invoices);
        const charges = new RenewalChargeHandler(factory, invoices);
        const ist = (day: string, hours = 0) =>
            new Date(istStartOf(day).getTime() + hours * 60 * 60 * 1000);
        let clock = ist("2031-03-25", 1);
        fake.tokens.merchant.now = () => clock;
        await sweep.sweep(clock);
        const merged = await prisma.sarohBill.findFirstOrThrow({
            where: {
                organizationId: b.organizationId,
                kind: "RENEWAL",
                stream: "PLAN",
                status: "OPEN",
            },
        });
        expect(merged).toMatchObject({
            cycle: "month",
            collectBy: "AUTOPAY",
            creditedBillId: addonBillId,
            creditPaise: 1_490,
        });
        expect(
            await prisma.sarohBill.count({
                where: {
                    organizationId: b.organizationId,
                    payLinkReason: "YEARLY",
                },
            }),
        ).toBe(0);

        clock = ist("2031-03-30");
        await sweep.sweep(clock);
        const charge = await prisma.sarohCharge.findFirstOrThrow({
            where: { billId: merged.id },
        });
        await charges.prepare(charge.id, clock);
        const ordered = await prisma.sarohCharge.findUniqueOrThrow({
            where: { id: charge.id },
        });
        fake.tokens.merchant.settlePreDebit(
            ordered.providerOrderId!,
            "DELIVERED",
        );
        clock = new Date(istStartOf("2031-04-01").getTime() + 60_000);
        await charges.debit(charge.id, clock);
        fake.tokens.merchant.answerCharge(
            ordered.providerOrderId!,
            "SUCCEEDED",
        );
        expect(await charges.look(charge.id, clock)).toBe("CAPTURED");

        clock = ist("2031-04-01", 1);
        await sweep.sweep(clock);
        const sub = await subOf(b);
        expect(sub).toMatchObject({
            billingCycle: "month",
            planId: rows.get("b:month"),
            pendingPlanId: null,
            addonAnchorDay: null,
            addonPeriodEnd: null,
            addonPaymentDueUntil: null,
            currentPeriodEnd: istStartOf("2031-05-01"),
        });
        expect(sub.addons[0]).toMatchObject({ quantity: 1 });
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token.id },
            }),
        ).toMatchObject({
            isCurrent: true,
        });
        const addonInvoice = await prisma.sarohInvoice.findFirstOrThrow({
            where: { billId: addonBillId },
        });
        const invoice = await prisma.sarohInvoice.findFirstOrThrow({
            where: { billId: merged.id },
            include: { lines: true },
        });
        expect(invoice.lines.find((l) => l.kind === "CREDIT")).toMatchObject({
            creditedInvoiceId: addonInvoice.id,
        });
    });
});
