/**
 * Admin › Billing › Needs action: Issue the invoice (owner, 1 Dec 2026),
 * against a real Postgres through the fake billing provider. A Global
 * business pays for a plan, then an upgrade, while the export invoice
 * settings are unset: no invoice, a `saroh_export_invoice_unset` row each.
 * The settings are set; staff issue each from its row: the export invoice
 * written in its own series with the LUT note, from Razorpay's own word on
 * the payment, its email queued, the row resolved, the ledger written; a
 * second click answers with the same invoice. Refused without
 * `saroh-billing:act`, in the actor's own business, on a code it isn't
 * for, and while the settings are still unset. Every value is made up.
 */
import { createHmac } from "node:crypto";

import { prisma, writeCatalogueVersion } from "@saroh/database";
import type { Catalog } from "@saroh/pricing-catalog";
import { planRows } from "@saroh/pricing-catalog";

import { fakeCatalog } from "../../../test/fixtures/pricing-catalog";
import type { PlatformAdminInfo } from "../../common/decorators/platform-admin-context.decorator";
import type { OrganizationContext } from "../../common/types/organization-context";
import { BillingWebhookService } from "../billing/billing-webhook.service";
import { CheckoutService } from "../billing/checkout.service";
import {
    ALREADY_RESOLVED,
    NOT_ISSUABLE,
    PART_REFUNDED,
    STILL_REFUSED,
} from "../billing/issue-invoice";
import { PlansService } from "../billing/plans.service";
import {
    FakeBillingProvider,
    FakeBillingProviderFactory,
} from "../billing/providers/fake.provider";
import { SarohInvoicesService } from "../billing/saroh-invoices.service";
import type { SarohSeller } from "../billing/saroh-seller";
import { AdminAuditService } from "./admin-audit.service";
import { AdminBillingActionsService } from "./admin-billing-actions.service";
import { AdminPermission } from "./admin-permissions";
import { OWN_BUSINESS } from "./own-business";

const SECRET = "whsec_fake_platform_secret";
const DAY = 24 * 60 * 60 * 1000;
const tag = `${process.pid}-${Date.now()}`;

/** Made up; the export series and LUT note start unset. */
const SELLER: SarohSeller = {
    name: "Saroh",
    legalName: "Example Labs Pvt Ltd",
    gstin: "29AAAAA0000A1ZY",
    state: "29",
    address: "1 Test Road, Testville",
    email: "billing@example.test",
    sac: "999999",
    prefix: "TST",
    exportPrefix: null,
    exportNote: null,
};
const SET = { exportPrefix: "TX", exportNote: "Made-up LUT note for a test" };

let fake: FakeBillingProvider;
let seller: SarohSeller;
let checkout: CheckoutService;
let webhooks: BillingWebhookService;
let actions: AdminBillingActionsService;
let staff: PlatformAdminInfo;

const usd = (): Catalog =>
    fakeCatalog((c) => {
        c.currency = "USD";
        c.tax = "none";
        c.yearly.on = false;
        for (const p of c.plans) delete p.trial;
    });

async function wipe() {
    await prisma.job.deleteMany({});
    await prisma.billingWebhookEvent.deleteMany({});
    await prisma.billingAction.deleteMany({});
    await prisma.sarohInvoice.deleteMany({});
    await prisma.billingCheckout.deleteMany({});
    await prisma.subscription.deleteMany({});
    await prisma.pricingProviderPlan.deleteMany({});
    await prisma.pricingCatalogVersion.deleteMany({});
    await prisma.plan.deleteMany({});
    await prisma.featureFlag.deleteMany({
        where: { key: "SAROH_BILLING_GLOBAL" },
    });
}

let seq = 0;

beforeEach(async () => {
    fake = new FakeBillingProvider("RAZORPAY", SECRET);
    fake.publicKeyValue = "rzp_test_fake";
    const factory = new FakeBillingProviderFactory(fake);
    seller = { ...SELLER };
    const invoices = new SarohInvoicesService(seller);
    checkout = new CheckoutService(new PlansService(), factory);
    webhooks = new BillingWebhookService(factory, undefined, invoices);
    actions = new AdminBillingActionsService(
        new AdminAuditService(),
        factory,
        invoices,
    );
    await wipe();

    seq += 1;
    const user = await prisma.user.create({
        data: { email: `issue-staff-${seq}-${tag}@example.com`, name: "Bea" },
    });
    staff = {
        userId: user.id,
        platformAdminId: null,
        roles: [],
        permissions: [
            AdminPermission.SarohBillingRead,
            AdminPermission.SarohBillingAct,
        ],
        viaBootstrap: false,
        edition: null,
    };

    const catalog = usd();
    const rows = planRows(catalog, 1);
    const { planIds } = await writeCatalogueVersion(prisma, {
        version: 1,
        edition: "GLOBAL",
        catalog,
        goLiveAt: new Date(Date.now() - DAY),
        policy: "keep",
        planRows: rows,
    });
    await prisma.pricingProviderPlan.createMany({
        data: planIds
            .filter((_, i) => rows[i]!.priceCents > 0)
            .map((planId) => ({
                planId,
                provider: "RAZORPAY",
                status: "SYNCED",
                providerPlanId: `plan_${planId}`,
            })),
    });
    await prisma.featureFlag.create({
        data: { key: "SAROH_BILLING_GLOBAL", enabledByDefault: true },
    });
});

/** A Global business on Free, billed to a UK profile. */
async function globalBusiness(): Promise<OrganizationContext> {
    seq += 1;
    const owner = await prisma.user.create({
        data: { email: `issue-${seq}-${tag}@example.com`, name: "Owner" },
    });
    const profile = await prisma.billingProfile.create({
        data: {
            ownerUserId: owner.id,
            legalName: "Rye Bakes Ltd",
            billingEmail: `billing-${seq}-${tag}@example.com`,
            country: "GB",
            addressLine1: "10 Downing Street",
            city: "London",
            postalCode: "SW1A 1AA",
            phone: "+442071234567",
            provider: "RAZORPAY",
        },
    });
    const org = await prisma.organization.create({
        data: {
            name: `Issue ${seq}`,
            slug: `issue-${seq}-${tag}`,
            edition: "GLOBAL",
            currency: "GBP",
            billingProfileId: profile.id,
        },
    });
    const free = await prisma.plan.findFirstOrThrow({
        where: { key: "catalog.free", currency: "USD", interval: "month" },
    });
    await prisma.subscription.create({
        data: {
            organizationId: org.id,
            planId: free.id,
            status: "ACTIVE",
            billingCycle: "month",
        },
    });
    return {
        organizationId: org.id,
        userId: owner.id,
        role: "OWNER",
        edition: "GLOBAL",
    } as OrganizationContext;
}

let evt = 0;
/**
 * The business checks out on `plan` and pays its USD order: the webhook,
 * and Razorpay's own word on the order and payment for later reads.
 */
async function buys(ctx: OrganizationContext, plan: string) {
    const r = await checkout.changePlan(ctx, { plan, cycle: "month" });
    if (r.kind === "TO_FREE") throw new Error("expected a checkout");
    const order = r.handoff!.orderId!;
    const amount = r.handoff!.amountPaise!;
    evt += 1;
    const payment = `pay_${evt}_${tag}`.replace(/-/g, "");
    fake.tokens.pay(order, payment, amount, "SUCCEEDED", "USD");
    fake.tokens.setPaymentFacts(payment, {
        currency: "USD",
        international: true,
        baseAmount: amount * 84,
        baseCurrency: "INR",
    });
    const raw = Buffer.from(
        JSON.stringify({
            providerEventId: `evt_${evt}_${tag}`,
            type: "order.paid",
            providerSubscriptionId: order,
            status: "ACTIVE",
            phase: "charged",
            eventAt: new Date().toISOString(),
            providerPaymentId: payment,
            paymentAmountPaise: amount,
            paymentCurrency: "USD",
            paymentInternational: true,
            paymentBaseAmount: amount * 84,
            paymentBaseCurrency: "INR",
        }),
    );
    const signature = createHmac("sha256", SECRET).update(raw).digest("hex");
    await webhooks.handle("razorpay", raw, { "x-fake-signature": signature });
    return { order, payment, amount };
}

const rowsOf = (organizationId: string) =>
    prisma.billingAction.findMany({
        where: { organizationId, code: "saroh_export_invoice_unset" },
        orderBy: { createdAt: "asc" },
    });

const ledger = (targetId: string) =>
    prisma.adminAuditEvent.findMany({
        where: { action: "billing.invoice.issued", targetId },
    });

describe("Issue the invoice (Needs action, 1 Dec 2026)", () => {
    it("issues a plan's and an upgrade's export invoices once the settings are set, once each", async () => {
        const ctx = await globalBusiness();
        const pro = await buys(ctx, "b");
        const max = await buys(ctx, "c");

        // As on dev: paid twice, nothing invoiced, a row each.
        expect(
            await prisma.sarohInvoice.count({
                where: { organizationId: ctx.organizationId },
            }),
        ).toBe(0);
        const raised = await rowsOf(ctx.organizationId);
        expect(raised).toHaveLength(2);
        expect(raised.map((r) => r.refs)).toEqual([
            expect.objectContaining({ providerPaymentId: pro.payment }),
            expect.objectContaining({ providerPaymentId: max.payment }),
        ]);

        Object.assign(seller, SET);
        const first = await actions.issueInvoice(
            staff,
            raised[0]!.id,
            "Export settings set on the API",
        );
        const second = await actions.issueInvoice(
            staff,
            raised[1]!.id,
            "Export settings set on the API",
        );
        expect(first).toMatchObject({ ok: true, changed: true });
        expect(second).toMatchObject({ ok: true, changed: true });

        const invoices = await prisma.sarohInvoice.findMany({
            where: { organizationId: ctx.organizationId },
            include: { lines: true },
            orderBy: { number: "asc" },
        });
        expect(invoices.map((i) => i.id)).toEqual([
            first.invoiceId,
            second.invoiceId,
        ]);
        expect(invoices[0]).toMatchObject({
            number: expect.stringMatching(/^TX\/\d{2}-\d{2}\/0001$/),
            source: "NEW",
            currency: "USD",
            taxType: "EXPORT",
            taxPaise: 0,
            totalPaise: pro.amount,
            exportNote: SET.exportNote,
            billToCountry: "GB",
            providerPaymentId: pro.payment,
            providerAmountPaise: pro.amount,
            providerBaseAmount: pro.amount * 84,
            providerBaseCurrency: "INR",
        });
        expect(invoices[1]).toMatchObject({
            number: expect.stringMatching(/^TX\/\d{2}-\d{2}\/0002$/),
            source: "UPGRADE",
            totalPaise: max.amount,
            providerPaymentId: max.payment,
            exportNote: SET.exportNote,
        });
        // Its line says what it moved up from.
        expect(invoices[1]!.lines[0]!.description).toMatch(/Upgrade from /);

        // Emailed as usual: one invoice email each.
        const emails = await prisma.job.findMany({
            where: { type: "billing.email" },
        });
        for (const id of [first.invoiceId, second.invoiceId]) {
            expect(
                emails.filter(
                    (j) =>
                        (j.payload as { invoiceId?: string }).invoiceId === id,
                ),
            ).toHaveLength(1);
        }

        // Each row resolved with the reason, and on the ledger.
        for (const row of raised) {
            expect(
                await prisma.billingAction.findUniqueOrThrow({
                    where: { id: row.id },
                }),
            ).toMatchObject({
                resolvedBy: staff.userId,
                resolution: "Export settings set on the API",
            });
        }
        expect(await ledger(raised[0]!.id)).toEqual([
            expect.objectContaining({
                actorUserId: staff.userId,
                permission: "saroh-billing:act",
                organizationId: ctx.organizationId,
                reason: "Export settings set on the API",
                metadata: expect.objectContaining({
                    invoiceId: first.invoiceId,
                    written: true,
                }),
            }),
        ]);

        // A second click: the same invoice, nothing new.
        const again = await actions.issueInvoice(
            staff,
            raised[0]!.id,
            "Clicked again",
        );
        expect(again).toEqual({
            ok: true,
            changed: false,
            invoiceId: first.invoiceId,
            number: invoices[0]!.number,
        });
        expect(
            await prisma.sarohInvoice.count({
                where: { organizationId: ctx.organizationId },
            }),
        ).toBe(2);
        expect(await ledger(raised[0]!.id)).toHaveLength(1);
    });

    it("is refused while the settings are still unset: no invoice, the row stays open", async () => {
        const ctx = await globalBusiness();
        await buys(ctx, "b");
        const [row] = await rowsOf(ctx.organizationId);
        Object.assign(seller, { exportPrefix: "TX" });

        await expect(
            actions.issueInvoice(staff, row!.id, "Tried before the LUT"),
        ).rejects.toMatchObject({
            status: 409,
            message: STILL_REFUSED.saroh_export_invoice_unset,
        });
        expect(
            await prisma.sarohInvoice.count({
                where: { organizationId: ctx.organizationId },
            }),
        ).toBe(0);
        expect(
            await prisma.billingAction.findUniqueOrThrow({
                where: { id: row!.id },
            }),
        ).toMatchObject({ resolvedAt: null });
        expect(await ledger(row!.id)).toHaveLength(0);
    });

    it("is refused without saroh-billing:act, and in the actor's own business", async () => {
        const ctx = await globalBusiness();
        await buys(ctx, "b");
        const [row] = await rowsOf(ctx.organizationId);
        Object.assign(seller, SET);

        await expect(
            actions.issueInvoice(
                {
                    ...staff,
                    permissions: [AdminPermission.SarohBillingRead],
                },
                row!.id,
                "Reads only",
            ),
        ).rejects.toMatchObject({ status: 403 });

        await prisma.membership.create({
            data: {
                organizationId: ctx.organizationId,
                userId: staff.userId,
                role: "ADMIN",
            },
        });
        await expect(
            actions.issueInvoice(staff, row!.id, "My own business"),
        ).rejects.toMatchObject({ status: 403, message: OWN_BUSINESS });

        expect(
            await prisma.sarohInvoice.count({
                where: { organizationId: ctx.organizationId },
            }),
        ).toBe(0);
        expect(await ledger(row!.id)).toHaveLength(0);
    });

    it("writes nothing when the row is resolved by hand while Razorpay is being asked", async () => {
        const ctx = await globalBusiness();
        await buys(ctx, "b");
        const [row] = await rowsOf(ctx.organizationId);
        Object.assign(seller, SET);

        // Another operator's Resolve lands after the row was read, before the invoice's transaction.
        const facts = fake.tokens.paymentFacts.bind(fake.tokens);
        jest.spyOn(fake.tokens, "paymentFacts").mockImplementation(
            async (input) => {
                await actions.resolve(staff, row!.id, "Refunded by hand");
                return facts(input);
            },
        );
        await expect(
            actions.issueInvoice(staff, row!.id, "Settings set"),
        ).rejects.toMatchObject({ status: 409, message: ALREADY_RESOLVED });

        expect(
            await prisma.sarohInvoice.count({
                where: { organizationId: ctx.organizationId },
            }),
        ).toBe(0);
        expect(await ledger(row!.id)).toHaveLength(0);
    });

    it("is refused on a row resolved by hand, on a refunded payment, and from another edition's console", async () => {
        const ctx = await globalBusiness();
        const paid = await buys(ctx, "b");
        const [row] = await rowsOf(ctx.organizationId);
        Object.assign(seller, SET);

        // The India console can't see a Global business's row.
        await expect(
            actions.issueInvoice(
                { ...staff, edition: "INDIA" },
                row!.id,
                "Wrong console",
            ),
        ).rejects.toMatchObject({ status: 404 });
        await expect(
            actions.resolve(
                { ...staff, edition: "INDIA" },
                row!.id,
                "Wrong console",
            ),
        ).rejects.toMatchObject({ status: 404 });

        // Part of the payment refunded: not invoiced in full.
        const refund = await prisma.billingRefund.create({
            data: {
                organizationId: ctx.organizationId,
                provider: "RAZORPAY",
                providerRefundId: `rfnd_${tag}`.replace(/-/g, ""),
                providerPaymentId: paid.payment,
                amountPaise: 100,
                status: "PROCESSED",
                source: "PROVIDER",
            },
        });
        await expect(
            actions.issueInvoice(staff, row!.id, "Refunded in part"),
        ).rejects.toMatchObject({ status: 409, message: PART_REFUNDED });
        await prisma.billingRefund.delete({ where: { id: refund.id } });

        // Marked resolved by hand: nothing to issue from it.
        await actions.resolve(staff, row!.id, "Refunded by hand");
        await expect(
            actions.issueInvoice(staff, row!.id, "After resolving"),
        ).rejects.toMatchObject({ status: 409, message: ALREADY_RESOLVED });

        expect(
            await prisma.sarohInvoice.count({
                where: { organizationId: ctx.organizationId },
            }),
        ).toBe(0);
        expect(await ledger(row!.id)).toHaveLength(0);
    });

    it("isn't offered for an Indian card on a Global plan: that needs the CA", async () => {
        const ctx = await globalBusiness();
        const row = await prisma.billingAction.create({
            data: {
                organizationId: ctx.organizationId,
                code: "billing_export_domestic_card",
                refs: { chargeKey: "period:x", providerPaymentId: "pay_x" },
                note: "Made up.",
            },
        });
        await expect(
            actions.issueInvoice(staff, row.id, "Should not work"),
        ).rejects.toMatchObject({ status: 409, message: NOT_ISSUABLE });
    });
});
