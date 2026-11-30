/**
 * Admin › Business › Billing on Saroh's own bills (billing map U10) against
 * a real Postgres, through the service the routes call: add and withdraw
 * a credit or charge, send a pay link, cancel autopay, a custom price
 * that waits for its cycle, and the token billing read. The fake billing
 * provider stands in for Razorpay (no call is made). Sample catalogue
 * only; renewal 16 Jul 2030 (instant 15 Jul 18:30 UTC); example.com
 * emails. Integration project, and under TEST_RLS=on.
 */
import type { Prisma } from "@saroh/database";
import { prisma } from "@saroh/database";

import { sampleIndiaCatalog } from "../../../test/fixtures/bill-catalog";
import type { TokenBusiness } from "../../../test/fixtures/token-bills";
import { installCatalogue } from "../../../test/fixtures/token-bills";
import type { RenewalWorld } from "../../../test/fixtures/token-renewals";
import {
    ist,
    liveToken,
    monthlyOnTokens,
    RENEWAL,
    renewalWorld,
} from "../../../test/fixtures/token-renewals";
import type { PlatformAdminInfo } from "../../common/decorators/platform-admin-context.decorator";
import { BillingEmailHandler } from "../billing/billing-email.job";
import { CatalogueAccessService } from "../billing/catalogue-access.service";
import { periodBillSchema } from "../billing/period-bill";
import { openBillToPayInTx } from "../billing/tokens/bill-to-pay";
import type { CollectionChoice } from "../billing/tokens/bills";
import { freezeBillInTx } from "../billing/tokens/bills";
import { AdminAuditService } from "./admin-audit.service";
import { AdminBillingControlsService } from "./admin-billing-controls.service";
import { AdminOverridesService } from "./admin-overrides.service";
import { AdminPermission, AdminRole } from "./admin-permissions";
import { tokenBillingOf } from "./admin-token-billing";

const VERSION = 1001;
const tag = `${process.pid}-${Date.now()}`;
const T_MINUS_7 = ist("2030-07-09", 6);

let rows: Map<string, string>;
let w: RenewalWorld;
let controls: AdminBillingControlsService;
let n = 0;

async function staffUser(): Promise<PlatformAdminInfo> {
    n += 1;
    const user = await prisma.user.create({
        data: { email: `staff-${n}-${tag}@example.com`, name: `Staff ${n}` },
    });
    return {
        userId: user.id,
        platformAdminId: null,
        roles: [AdminRole.Billing],
        permissions: [
            AdminPermission.SarohBillingRead,
            AdminPermission.SarohBillingAct,
        ],
        viaBootstrap: false,
        edition: null,
    };
}

const plan = () => rows.get("b:month")!;

/** The open PLAN renewal bill for 16 Jul, frozen as the sweep would at T-7. */
function freezeRenewal(
    b: TokenBusiness,
    choice: CollectionChoice,
    now: Date = T_MINUS_7,
) {
    return prisma.$transaction((tx) =>
        freezeBillInTx(
            tx,
            {
                organizationId: b.organizationId,
                kind: "RENEWAL",
                stream: "PLAN",
                now,
            },
            () => choice,
        ),
    );
}

const autopay = (mandateId: string | null, deferCharge = false) =>
    ({
        collectBy: "AUTOPAY",
        mandateId,
        deferCharge,
    }) satisfies CollectionChoice;

const byLink: CollectionChoice = {
    collectBy: "PAY_LINK",
    payLinkReason: "AUTOPAY_OFF",
    payBy: RENEWAL,
    dueAt: new Date(RENEWAL.getTime() + 7 * 24 * 60 * 60 * 1000),
};

const bills = (
    organizationId: string,
    where: Prisma.SarohBillWhereInput = {},
) =>
    prisma.sarohBill.findMany({
        where: { organizationId, kind: "RENEWAL", ...where },
        include: { charges: true },
        orderBy: { createdAt: "asc" },
    });

const lineWords = (bill: { bill: unknown }) =>
    periodBillSchema.parse(bill.bill).lines.map((l) => l.description);

beforeAll(async () => {
    rows = await installCatalogue(VERSION, sampleIndiaCatalog());
    controls = new AdminBillingControlsService(
        undefined as never,
        new AdminAuditService(),
    );
});

beforeEach(() => {
    w = renewalWorld();
});

describe("Add credit or charge (R11)", () => {
    it("writes the adjustment and its ledger row together, and re-freezes the open bill with 'Credit from Saroh'", async () => {
        const b = await monthlyOnTokens(plan());
        const token = await liveToken(w, b, 20_000);
        const first = await freezeRenewal(b, autopay(token.id, true));
        const admin = await staffUser();

        const answer = await controls.addAdjustment(
            admin,
            b.organizationId,
            {
                direction: "CREDIT",
                amountPaise: 2_000,
                reason: "Two booking pages down on 3 Jul",
            },
            ist("2030-07-10"),
        );
        expect(answer).toMatchObject({
            ok: true,
            refrozen: true,
            waitsForNextBill: false,
            appliesTo: { cycleStart: "2030-07-16" },
        });

        const row = await prisma.sarohBillAdjustment.findUniqueOrThrow({
            where: { id: answer.adjustmentId },
        });
        const audit = await prisma.adminAuditEvent.findUniqueOrThrow({
            where: { id: row.auditEventId },
        });
        expect(audit).toMatchObject({
            action: "billing.adjustment.added",
            targetId: row.id,
            organizationId: b.organizationId,
            reason: "Two booking pages down on 3 Jul",
            permission: "saroh-billing:act",
        });
        expect(audit.metadata).toEqual({
            before: null,
            after: {
                direction: "CREDIT",
                amountPaise: 2_000,
                notBeforeCycleStart: null,
            },
        });

        const all = await bills(b.organizationId);
        expect(all.find((x) => x.id === first.bill.id)).toMatchObject({
            status: "VOID",
            voidReason: "REFROZEN",
        });
        const open = all.find((x) => x.status === "OPEN")!;
        expect(row.billId).toBe(open.id);
        expect(answer.appliesTo.billId).toBe(open.id);
        expect(lineWords(open)).toContain("Credit from Saroh");
        expect(open.collectBy).toBe("AUTOPAY");
    });

    it("refuses a credit above the next bill's total before credits (400), writing nothing", async () => {
        const b = await monthlyOnTokens(plan());
        const admin = await staffUser();
        // Sample plan b is 11,100 paise a month before GST; a credit already waits.
        await controls.addAdjustment(
            admin,
            b.organizationId,
            { direction: "CREDIT", amountPaise: 6_000, reason: "Goodwill one" },
            ist("2030-07-01"),
        );
        await expect(
            controls.addAdjustment(
                admin,
                b.organizationId,
                {
                    direction: "CREDIT",
                    amountPaise: 6_000,
                    reason: "Goodwill two",
                },
                ist("2030-07-01"),
            ),
        ).rejects.toMatchObject({
            status: 400,
            message: "A credit can't be more than the next bill (₹111).",
        });
        expect(
            await prisma.sarohBillAdjustment.count({
                where: { organizationId: b.organizationId },
            }),
        ).toBe(1);
        expect(
            await prisma.adminAuditEvent.count({
                where: {
                    organizationId: b.organizationId,
                    action: "billing.adjustment.added",
                },
            }),
        ).toBe(1);
    });

    it("puts a charge 3 days before renewal that would pass the token on the cycle after, leaving the bill alone", async () => {
        const b = await monthlyOnTokens(plan());
        const token = await liveToken(w, b, 20_000);
        const first = await freezeRenewal(b, autopay(token.id, true));
        const admin = await staffUser();

        const answer = await controls.addAdjustment(
            admin,
            b.organizationId,
            {
                direction: "CHARGE",
                amountPaise: 10_000,
                reason: "Setup call agreed",
            },
            ist("2030-07-13"),
        );
        expect(answer).toMatchObject({
            refrozen: false,
            waitsForNextBill: true,
            appliesTo: { billId: null, cycleStart: "2030-08-16" },
        });
        const row = await prisma.sarohBillAdjustment.findUniqueOrThrow({
            where: { id: answer.adjustmentId },
        });
        expect(row.notBeforeCycleStart?.toISOString().slice(0, 10)).toBe(
            "2030-08-16",
        );
        expect(row.billId).toBeNull();
        const open = await bills(b.organizationId, { status: "OPEN" });
        expect(open.map((x) => x.id)).toEqual([first.bill.id]);
    });

    it("saves a credit while a renewal is being collected, and leaves that bill untouched", async () => {
        const b = await monthlyOnTokens(plan());
        const token = await liveToken(w, b, 20_000);
        const first = await freezeRenewal(b, autopay(token.id));
        expect(first.charge?.kind).toBe("RENEWAL_DEBIT");
        const admin = await staffUser();

        const answer = await controls.addAdjustment(
            admin,
            b.organizationId,
            { direction: "CREDIT", amountPaise: 1_000, reason: "Goodwill" },
            ist("2030-07-14"),
        );
        expect(answer).toMatchObject({
            refrozen: false,
            waitsForNextBill: true,
            appliesTo: { billId: null },
        });
        const open = await bills(b.organizationId, { status: "OPEN" });
        expect(open.map((x) => x.id)).toEqual([first.bill.id]);
        expect(lineWords(open[0]!)).not.toContain("Credit from Saroh");
    });

    it("409 for a business not billed on tokens", async () => {
        const b = await monthlyOnTokens(plan(), { collection: null });
        const admin = await staffUser();
        await expect(
            controls.addAdjustment(admin, b.organizationId, {
                direction: "CREDIT",
                amountPaise: 100,
                reason: "Goodwill",
            }),
        ).rejects.toMatchObject({ status: 409 });
    });
});

describe("Withdraw an adjustment", () => {
    it("before use: the bill is frozen again without it; after use: 409", async () => {
        const b = await monthlyOnTokens(plan());
        const token = await liveToken(w, b, 20_000);
        await freezeRenewal(b, autopay(token.id, true));
        const admin = await staffUser();
        const added = await controls.addAdjustment(
            admin,
            b.organizationId,
            { direction: "CREDIT", amountPaise: 1_500, reason: "Goodwill" },
            ist("2030-07-10"),
        );

        const out = await controls.cancelAdjustment(
            admin,
            added.adjustmentId,
            "Added by mistake",
            ist("2030-07-11"),
        );
        expect(out).toEqual({ ok: true, changed: true });
        const open = (await bills(b.organizationId, { status: "OPEN" }))[0]!;
        expect(lineWords(open)).not.toContain("Credit from Saroh");
        const row = await prisma.sarohBillAdjustment.findUniqueOrThrow({
            where: { id: added.adjustmentId },
        });
        expect(row).toMatchObject({
            billId: null,
            cancelledByUserId: admin.userId,
        });
        expect(row.cancelledAt).not.toBeNull();
        expect(
            await prisma.adminAuditEvent.count({
                where: {
                    action: "billing.adjustment.cancelled",
                    targetId: row.id,
                },
            }),
        ).toBe(1);
        // Again: nothing more.
        expect(
            await controls.cancelAdjustment(
                admin,
                added.adjustmentId,
                "Added by mistake",
                ist("2030-07-11"),
            ),
        ).toEqual({ ok: true, changed: false });

        // A second one, used by a paid bill, can't be withdrawn.
        const used = await controls.addAdjustment(
            admin,
            b.organizationId,
            { direction: "CREDIT", amountPaise: 500, reason: "Goodwill" },
            ist("2030-07-11"),
        );
        await prisma.sarohBillAdjustment.update({
            where: { id: used.adjustmentId },
            data: { consumedAt: ist("2030-07-16") },
        });
        await expect(
            controls.cancelAdjustment(admin, used.adjustmentId, "Too late"),
        ).rejects.toMatchObject({ status: 409 });
    });
});

describe("The admin's own business", () => {
    it("403 on every money write for staff who are members; nothing written", async () => {
        const b = await monthlyOnTokens(plan());
        const admin = await staffUser();
        await prisma.membership.create({
            data: {
                organizationId: b.organizationId,
                userId: admin.userId,
                role: "MEMBER",
            },
        });
        await expect(
            controls.addAdjustment(admin, b.organizationId, {
                direction: "CREDIT",
                amountPaise: 100,
                reason: "Goodwill",
            }),
        ).rejects.toMatchObject({
            status: 403,
            message:
                "You belong to this business, so another admin must do this.",
        });
        expect(
            await prisma.sarohBillAdjustment.count({
                where: { organizationId: b.organizationId },
            }),
        ).toBe(0);
    });
});

describe("Cancel autopay on tokens (switch point 8, admin half)", () => {
    it("marks the token for cancel (STAFF), queues its cancel, keeps the plan, and makes the open bill a bill to pay", async () => {
        const b = await monthlyOnTokens(plan());
        const token = await liveToken(w, b, 20_000);
        await freezeRenewal(b, autopay(token.id, true));
        const admin = await staffUser();

        const out = await controls.endAutopay(
            admin,
            b.subscriptionId,
            "Owner asked by phone",
            ist("2030-07-10"),
        );
        expect(out).toEqual({ ok: true, changed: true, effectiveAt: null });

        const mandate = await prisma.sarohMandate.findUniqueOrThrow({
            where: { id: token.id },
        });
        expect(mandate).toMatchObject({
            isCurrent: false,
            cancelReason: "STAFF",
        });
        expect(mandate.cancelRequestedAt).not.toBeNull();
        expect(
            await prisma.job.count({
                where: {
                    type: "billing.token.cancel",
                    payload: { path: ["mandateId"], equals: token.id },
                },
            }),
        ).toBe(1);

        const sub = await prisma.subscription.findUniqueOrThrow({
            where: { id: b.subscriptionId },
        });
        expect(sub).toMatchObject({
            planId: plan(),
            pendingPlanId: null,
            freeChosenAt: null,
            cancelAtPeriodEnd: false,
        });
        const open = await bills(b.organizationId, { status: "OPEN" });
        expect(open).toHaveLength(1);
        expect(open[0]).toMatchObject({
            collectBy: "PAY_LINK",
            payLinkReason: "AUTOPAY_OFF",
        });

        const emails = (
            await prisma.job.findMany({
                where: {
                    organizationId: b.organizationId,
                    type: "billing.email",
                },
            })
        ).map((j) => j.payload as Record<string, unknown>);
        expect(emails).toContainEqual(
            expect.objectContaining({
                kind: "AUTOPAY_ENDED",
                collection: "TOKENS",
            }),
        );
        const ledger = await prisma.adminAuditEvent.findMany({
            where: {
                action: "billing.autopay.ended",
                targetId: b.subscriptionId,
            },
        });
        expect(ledger).toHaveLength(1);
        expect(ledger[0]!.metadata).toMatchObject({
            mandateId: token.id,
            collection: "TOKENS",
        });

        // Again: nothing left to end.
        expect(
            await controls.endAutopay(
                admin,
                b.subscriptionId,
                "Owner asked by phone",
                ist("2030-07-10"),
            ),
        ).toEqual({ ok: true, changed: false, effectiveAt: null });
    });

    it("409 while a renewal is being collected, changing nothing", async () => {
        const b = await monthlyOnTokens(plan());
        const token = await liveToken(w, b, 20_000);
        await freezeRenewal(b, autopay(token.id));
        const admin = await staffUser();
        await expect(
            controls.endAutopay(admin, b.subscriptionId, "Owner asked"),
        ).rejects.toMatchObject({ status: 409 });
        expect(
            (
                await prisma.sarohMandate.findUniqueOrThrow({
                    where: { id: token.id },
                })
            ).isCurrent,
        ).toBe(true);
    });
});

describe("Send pay link", () => {
    const sent: string[] = [];
    const mailer = new BillingEmailHandler((email) => {
        sent.push(email.subject);
        return Promise.resolve("sent");
    });

    /** Run the business's queued billing emails, as the worker would. */
    async function runEmails(organizationId: string) {
        const jobs = await prisma.job.findMany({
            where: {
                organizationId,
                type: "billing.email",
                status: "PENDING",
            },
        });
        for (const job of jobs) {
            await mailer.handle(job);
            await prisma.job.update({
                where: { id: job.id },
                data: { status: "DONE" },
            });
        }
    }

    it("emails a fresh link (the old one stops), keeps the dates, and only once an hour", async () => {
        const b = await monthlyOnTokens(plan());
        const frozen = await freezeRenewal(b, byLink);
        // The sweep's own bill-to-pay email, with the first link.
        await prisma.$transaction((tx) =>
            openBillToPayInTx(tx, frozen.bill.id, T_MINUS_7),
        );
        await runEmails(b.organizationId);
        const before = await prisma.sarohBill.findUniqueOrThrow({
            where: { id: frozen.bill.id },
        });
        expect(before.payLinkHash).not.toBeNull();
        const admin = await staffUser();

        const out = await controls.sendPayLink(
            admin,
            frozen.bill.id,
            "Owner lost the email",
            ist("2030-07-10"),
        );
        expect(out).toEqual({
            ok: true,
            sentAt: ist("2030-07-10").toISOString(),
        });
        const count = sent.length;
        await runEmails(b.organizationId);
        expect(sent.length).toBe(count + 1);
        const after = await prisma.sarohBill.findUniqueOrThrow({
            where: { id: frozen.bill.id },
        });
        expect(after.payLinkHash).not.toBeNull();
        expect(after.payLinkHash).not.toBe(before.payLinkHash);
        expect(after.dueAt).toEqual(before.dueAt);
        expect(after.payBy).toEqual(before.payBy);
        expect(
            await prisma.adminAuditEvent.findMany({
                where: {
                    action: "billing.paylink.sent",
                    targetId: frozen.bill.id,
                },
            }),
        ).toEqual([
            expect.objectContaining({
                metadata: {
                    billId: frozen.bill.id,
                    dueAt: before.dueAt!.toISOString(),
                },
            }),
        ]);

        // A second within the hour (the ledger row's own time is now).
        await expect(
            controls.sendPayLink(admin, frozen.bill.id, "Again", new Date()),
        ).rejects.toMatchObject({
            status: 429,
            message: "A link for this bill was sent less than an hour ago.",
        });
    });

    it("409 for a bill collected by autopay, and while a charge is in flight", async () => {
        const b = await monthlyOnTokens(plan());
        const token = await liveToken(w, b, 20_000);
        const frozen = await freezeRenewal(b, autopay(token.id));
        const admin = await staffUser();
        await expect(
            controls.sendPayLink(admin, frozen.bill.id, "Owner asked"),
        ).rejects.toMatchObject({
            status: 409,
            message: "There's no bill to pay for this business.",
        });

        const c = await monthlyOnTokens(plan());
        const open = await freezeRenewal(c, byLink);
        await prisma.sarohCharge.create({
            data: {
                organizationId: c.organizationId,
                billId: open.bill.id,
                kind: "PAY_LINK",
                status: "DEBITING",
                key: `sb_${open.bill.id}_2`,
                attempt: 2,
                amountPaise: open.bill.totalPaise,
                currency: "INR",
            },
        });
        await expect(
            controls.sendPayLink(admin, open.bill.id, "Owner asked"),
        ).rejects.toMatchObject({
            status: 409,
            message:
                "A renewal is being collected by autopay; there's nothing to send.",
        });
    });
});

describe("Custom price for a business on tokens (R11, R28)", () => {
    const overrides = new AdminOverridesService(
        new AdminAuditService(),
        new CatalogueAccessService(),
    );
    async function pricer() {
        const s = await staffUser();
        return {
            ...s,
            permissions: [
                ...s.permissions,
                AdminPermission.PricingOverride,
                AdminPermission.PricingPublish,
            ],
        };
    }
    const priceEmails = async (organizationId: string) =>
        (
            await prisma.job.findMany({
                where: { organizationId, type: "billing.email" },
            })
        )
            .map((j) => j.payload as Record<string, unknown>)
            .filter((p) => p.kind === "PRICE_CHANGE");

    it("lower: starts at the next cycle, no email; the renewal freeze then prices it", async () => {
        const b = await monthlyOnTokens(plan());
        const admin = await pricer();
        const written = await overrides.setPrice({
            staff: admin,
            organizationId: b.organizationId,
            reason: "Small studio, agreed discount",
            pricePaise: 9_000,
            now: ist("2030-07-01"),
        });
        expect(written.startsAt).toEqual(RENEWAL);
        expect(await priceEmails(b.organizationId)).toEqual([]);
        const frozen = await freezeRenewal(b, byLink);
        expect(frozen.periodBill.totals.subtotalPaise).toBe(9_000);
        expect(
            await prisma.adminAuditEvent.findFirst({
                where: {
                    action: "organization.override.price-set",
                    targetId: written.id,
                },
            }),
        ).toMatchObject({
            metadata: expect.objectContaining({
                startsAt: RENEWAL.toISOString(),
            }),
        });
    });

    it("higher: the first cycle start at least 30 days away, emailed today; a freeze before it keeps the old price", async () => {
        const b = await monthlyOnTokens(plan());
        const token = await liveToken(w, b, 20_000);
        await freezeRenewal(b, autopay(token.id, true));
        const admin = await pricer();
        const written = await overrides.setPrice({
            staff: admin,
            organizationId: b.organizationId,
            reason: "Agreed with the owner on a call",
            pricePaise: 15_000,
            now: ist("2030-07-01"),
        });
        // 1 Jul + 30 days is 31 Jul, so not 16 Jul: 16 Aug.
        expect(written.startsAt).toEqual(ist("2030-08-16"));
        expect(written.warning).toBeNull();
        expect(await priceEmails(b.organizationId)).toEqual([
            expect.objectContaining({
                variant: "custom",
                overrideId: written.id,
                startsAt: ist("2030-08-16").toISOString(),
                aboveToken: false,
            }),
        ]);
        // The open 16 Jul bill is before the start: not frozen again, old price.
        const open = await bills(b.organizationId, { status: "OPEN" });
        expect(open).toHaveLength(1);
        expect(open[0]!.subtotalPaise).toBe(11_100);

        // The 16 Aug renewal prices the custom amount.
        await prisma.sarohBill.update({
            where: { id: open[0]!.id },
            data: {
                status: "VOID",
                voidReason: "PLAN_ENDED",
                voidedAt: ist("2030-07-20"),
            },
        });
        await prisma.subscription.update({
            where: { id: b.subscriptionId },
            data: { currentPeriodEnd: ist("2030-08-16") },
        });
        const aug = await freezeRenewal(b, byLink, ist("2030-08-09"));
        expect(aug.periodBill.totals.subtotalPaise).toBe(15_000);
    });

    it("says when the new bill is above the autopay limit, and refuses an end before the start", async () => {
        const b = await monthlyOnTokens(plan());
        await liveToken(w, b, 20_000);
        const admin = await pricer();
        await expect(
            overrides.setPrice({
                staff: admin,
                organizationId: b.organizationId,
                reason: "Agreed with the owner",
                pricePaise: 30_000,
                expiresAt: "2030-08-01",
                now: ist("2030-07-01"),
            }),
        ).rejects.toMatchObject({
            status: 400,
            message: "It would end before it starts.",
        });
        const written = await overrides.setPrice({
            staff: admin,
            organizationId: b.organizationId,
            reason: "Three studios billed as one",
            pricePaise: 30_000,
            now: ist("2030-07-01"),
        });
        expect(written.warning).toBe(
            "Above their autopay limit: they'll be asked to approve a higher limit, or pay by link.",
        );
        expect(await priceEmails(b.organizationId)).toEqual([
            expect.objectContaining({ aboveToken: true }),
        ]);
    });

    it("keeps a custom price that applies now until the new one starts", async () => {
        const b = await monthlyOnTokens(plan());
        const admin = await pricer();
        const old = await prisma.entitlementOverride.create({
            data: {
                organizationId: b.organizationId,
                kind: "price",
                key: "price",
                value: 9_000,
                reason: "Earlier deal",
                grantedByUserId: admin.userId,
            },
        });
        const written = await overrides.setPrice({
            staff: admin,
            organizationId: b.organizationId,
            reason: "New deal",
            pricePaise: 10_000,
            now: ist("2030-07-01"),
        });
        const before = await prisma.entitlementOverride.findUniqueOrThrow({
            where: { id: old.id },
        });
        expect(before.revokedAt).toBeNull();
        expect(before.expiresAt).toEqual(written.startsAt);
    });

    it("the old path is still refused while a provider manages it", async () => {
        const b = await monthlyOnTokens(plan(), {
            collection: "SUBSCRIPTIONS",
            providerSubscriptionId: `sub_old${n}`,
        });
        const admin = await pricer();
        await expect(
            overrides.setPrice({
                staff: admin,
                organizationId: b.organizationId,
                reason: "Agreed",
                pricePaise: 9_000,
            }),
        ).rejects.toMatchObject({ status: 409 });
    });
});

describe("GET …/tokens: the token billing read", () => {
    it("shows this business only, names the offer refusal rule, and shortens the token id", async () => {
        const first = await monthlyOnTokens(plan());
        const second = await monthlyOnTokens(
            plan(),
            {},
            {
                ownerUserId: first.ownerUserId,
            },
        );
        const token = await liveToken(w, second, 20_000);
        await freezeRenewal(second, autopay(token.id, true));
        const admin = await staffUser();
        // The first business has a waiting credit; it must not show on the second.
        await controls.addAdjustment(
            admin,
            first.organizationId,
            { direction: "CREDIT", amountPaise: 700, reason: "Goodwill" },
            ist("2030-07-01"),
        );

        const read = await tokenBillingOf(
            admin,
            second.organizationId,
            ist("2030-07-10"),
        );
        expect(read.collection).toBe("TOKENS");
        expect(read.subscriptionId).toBe(second.subscriptionId);
        expect(read.offer).toBeNull();
        expect(read.refusedBy).toBe("SAME_OWNER");
        expect(read.adjustments).toEqual([]);
        const ownBills = await prisma.sarohBill.findMany({
            where: { organizationId: second.organizationId },
            select: { id: true },
        });
        expect(read.bills.map((b) => b.id).sort()).toEqual(
            ownBills.map((b) => b.id).sort(),
        );
        expect(read.nextBill.plan?.frozen).toBe(true);
        expect(read.nextBill.plan?.frozenAt).not.toBeNull();
        const full = token.providerTokenId!;
        expect(read.autopay.current?.providerTokenId).toBe(
            `${full.slice(0, 6)}…${full.slice(-4)}`,
        );
        expect(read.canAct).toEqual({
            sendPayLink: false,
            adjust: true,
            cancelAutopay: true,
            reasonIfNot: null,
        });

        const theirs = await tokenBillingOf(
            admin,
            first.organizationId,
            ist("2030-07-10"),
        );
        expect(theirs.adjustments.map((a) => a.amountPaise)).toEqual([700]);
    });

    it("names SAME_GSTIN when only a GSTIN ties another person's paid business to this one", async () => {
        // A sample GSTIN of this run's own; two owners and two billing profiles.
        const gstin = `29AAAAA${String(Date.now()).slice(-4)}A1ZY`;
        const first = await monthlyOnTokens(plan(), {}, { gstin });
        const second = await monthlyOnTokens(plan(), {}, { gstin });
        expect(second.ownerUserId).not.toBe(first.ownerUserId);
        expect(second.billingProfileId).not.toBe(first.billingProfileId);

        const read = await tokenBillingOf(
            await staffUser(),
            second.organizationId,
            ist("2030-07-10"),
        );
        expect(read.offer).toBeNull();
        expect(read.refusedBy).toBe("SAME_GSTIN");
    });

    it("answers the old path's collection with nulls; an insider's actions are off with the reason", async () => {
        const old = await monthlyOnTokens(plan(), {
            collection: "SUBSCRIPTIONS",
            providerSubscriptionId: `sub_old_read${n}`,
        });
        const admin = await staffUser();
        const read = await tokenBillingOf(admin, old.organizationId);
        expect(read).toMatchObject({
            collection: "SUBSCRIPTIONS",
            plan: null,
            nextBill: { plan: null, addons: null },
        });

        const b = await monthlyOnTokens(plan());
        await prisma.membership.create({
            data: {
                organizationId: b.organizationId,
                userId: admin.userId,
                role: "MEMBER",
            },
        });
        const mine = await tokenBillingOf(admin, b.organizationId);
        expect(mine.canAct).toEqual({
            sendPayLink: false,
            adjust: false,
            cancelAutopay: false,
            reasonIfNot:
                "You belong to this business, so another admin must do this.",
        });
    });
});
