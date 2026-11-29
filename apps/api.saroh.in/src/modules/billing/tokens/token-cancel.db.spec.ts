/**
 * The two token chains (billing map U9) against a real Postgres through
 * the fake billing provider: a marked token cancelled at Razorpay once,
 * its refusals told at try 8 and given up at 14, the boot catch-up, and a
 * setup settled by its read or failed a day on. Sample values only;
 * integration project, and under TEST_RLS=on.
 */
import { Logger } from "@nestjs/common";
import { prisma } from "@saroh/database";

import { sampleIndiaCatalog } from "../../../../test/fixtures/bill-catalog";
import { installCatalogue } from "../../../../test/fixtures/token-bills";
import {
    ist,
    liveToken,
    monthlyOnTokens,
    RENEWAL,
} from "../../../../test/fixtures/token-renewals";
import type { WebhookWorld } from "../../../../test/fixtures/token-webhooks";
import {
    actionsOf,
    tokenJobs,
    webhookWorld,
} from "../../../../test/fixtures/token-webhooks";
import { catchUpTokenJobs } from "./token-cancel.job";
import { markTokenForCancelInTx } from "./tokens";

const VERSION = 932;
const NOW = ist("2030-07-05");
let rows: Map<string, string>;
let w: WebhookWorld;

beforeAll(async () => {
    rows = await installCatalogue(VERSION, sampleIndiaCatalog());
});

beforeEach(() => {
    w = webhookWorld();
});

const mandateOf = (id: string) =>
    prisma.sarohMandate.findUniqueOrThrow({ where: { id } });
const calls = (op: string) => w.fake.tokens.calls.filter((c) => c.op === op);

async function marked() {
    const b = await monthlyOnTokens(rows.get("b:month")!);
    const token = await liveToken(w, b, 20_000);
    await prisma.$transaction((tx) =>
        markTokenForCancelInTx(tx, token.id, "CUSTOMER", NOW),
    );
    return { b, token };
}

/** A PENDING setup the fake knows, with the old token current beside it. */
async function settingUp(authorised: boolean) {
    const b = await monthlyOnTokens(rows.get("b:month")!);
    const old = await liveToken(w, b, 20_000);
    const made = await w.fake.tokens.createSetup({
        organizationId: b.organizationId,
        purpose: { mandateId: `seed_settle_${old.id}` },
        method: "UPI",
        providerCustomerId: "cust_fake",
        customerPhone: null,
        firstAmountPaise: 100,
        maxAmountPaise: 40_000,
        startAt: RENEWAL,
        description: "test",
    });
    if (authorised) w.fake.tokens.merchant.authorise(made.setupOrderId);
    const m = await prisma.sarohMandate.create({
        data: {
            organizationId: b.organizationId,
            billingProfileId: b.billingProfileId,
            provider: "RAZORPAY",
            providerCustomerId: "cust_fake",
            setupOrderId: made.setupOrderId,
            method: "UPI",
            maxAmountPaise: 40_000,
            currency: "INR",
            frequency: "MONTHLY",
            startAt: RENEWAL,
            setupExpiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
        },
    });
    return { b, old, m };
}

describe("billing.token.cancel (billing map U9)", () => {
    it("marking queues the job; it cancels at Razorpay once, a second run exits", async () => {
        const { token } = await marked();
        expect((await tokenJobs(token.id)).map((j) => j.type)).toEqual([
            "billing.token.cancel",
        ]);
        await w.cancel.cancel(token.id, NOW);
        expect(await mandateOf(token.id)).toMatchObject({
            status: "CANCELLED",
            isCurrent: false,
            cancelledAt: NOW,
            cancelConfirmedAt: NOW,
            cancelReason: "CUSTOMER",
        });
        await w.cancel.cancel(token.id, NOW);
        expect(calls("cancelToken")).toHaveLength(1);
    });

    it("already cancelled at Razorpay is success", async () => {
        const { token } = await marked();
        await w.fake.tokens.cancelToken({
            organizationId: token.organizationId,
            providerCustomerId: "cust_fake",
            providerTokenId: token.providerTokenId!,
        });
        await w.cancel.cancel(token.id, NOW);
        expect((await mandateOf(token.id)).status).toBe("CANCELLED");
    });

    it("refused 8 times: told once; 14: given up, and it stops", async () => {
        const { b, token } = await marked();
        for (let tries = 0; tries < 14; tries++) {
            w.fake.tokens.failNext("cancelToken", "REFUSED");
            await w.cancel.cancel(token.id, NOW, tries);
        }
        expect(await actionsOf(b.organizationId)).toEqual([
            "saroh_token_cancel_stuck",
            "saroh_token_cancel_given_up",
        ]);
        const queued = await prisma.job.findMany({
            where: {
                type: "billing.token.cancel",
                payload: { path: ["mandateId"], equals: token.id },
            },
        });
        // The mark's own, then tries 1–13 asked again; none after 14.
        expect(queued).toHaveLength(14);
        expect((await mandateOf(token.id)).cancelledAt).toBeNull();
    });

    it("the boot catch-up queues a job for a token marked with none queued", async () => {
        const { token } = await marked();
        await prisma.job.updateMany({
            where: {
                type: "billing.token.cancel",
                payload: { path: ["mandateId"], equals: token.id },
            },
            data: { status: "DONE" },
        });
        expect(await tokenJobs(token.id)).toEqual([]);
        const done = await catchUpTokenJobs(NOW);
        expect(done.cancels).toBeGreaterThanOrEqual(1);
        expect((await tokenJobs(token.id)).map((j) => j.type)).toEqual([
            "billing.token.cancel",
        ]);
        await catchUpTokenJobs(NOW);
        expect(await tokenJobs(token.id)).toHaveLength(1);
    });
});

describe("billing.token.expire (billing map U9)", () => {
    it("unconfirmed a day on: FAILED, the line, the old token current", async () => {
        const { old, m } = await settingUp(false);
        const warn = jest.spyOn(Logger.prototype, "warn");
        await w.settle.settle(m.id, m.setupExpiresAt);
        expect(await mandateOf(m.id)).toMatchObject({
            status: "FAILED",
            failureReason: "setup_expired",
        });
        expect(await mandateOf(old.id)).toMatchObject({
            isCurrent: true,
            cancelRequestedAt: null,
        });
        expect(
            warn.mock.calls.some((c) =>
                String(c[0]).startsWith(
                    `saroh_token_unconfirmed_off mandate=${m.id}`,
                ),
            ),
        ).toBe(true);
        warn.mockRestore();
    });

    it("still pending before its expiry: asked again at the expiry", async () => {
        const { m } = await settingUp(false);
        await w.settle.settle(m.id, NOW);
        expect((await mandateOf(m.id)).status).toBe("PENDING");
        expect(await tokenJobs(m.id)).toContainEqual({
            type: "billing.token.expire",
            runAt: m.setupExpiresAt,
        });
    });

    it("a read showing ACTIVE confirms it and swaps the current token", async () => {
        const { old, m } = await settingUp(true);
        await w.settle.settle(m.id, NOW);
        expect(await mandateOf(m.id)).toMatchObject({
            status: "ACTIVE",
            isCurrent: true,
        });
        expect((await mandateOf(m.id)).providerTokenId).not.toBeNull();
        expect(await mandateOf(old.id)).toMatchObject({
            isCurrent: false,
            cancelReason: "REPLACED",
        });
    });
});
