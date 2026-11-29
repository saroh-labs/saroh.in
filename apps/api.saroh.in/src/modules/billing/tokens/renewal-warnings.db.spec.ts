/**
 * `billing.renewal.warnings` (billing map U8): a card expiring before the
 * renewal, an offer price ending, and the payment-due reminder, each told
 * once, against a real Postgres through the fake billing provider.
 * Sample catalogue only; integration project, and under TEST_RLS=on.
 */
import { prisma } from "@saroh/database";

import { sampleIndiaCatalog } from "../../../../test/fixtures/bill-catalog";
import { installCatalogue } from "../../../../test/fixtures/token-bills";
import type { RenewalWorld } from "../../../../test/fixtures/token-renewals";
import {
    emailsOf,
    ist,
    liveToken,
    monthlyOnTokens,
    RENEWAL,
    renewalBills,
    renewalWorld,
} from "../../../../test/fixtures/token-renewals";
import { istStartOf } from "../bill-dates";
import { nextWarningsRun } from "./renewal-warnings.job";

const VERSION = 831;
let rows: Map<string, string>;
let w: RenewalWorld;

beforeAll(async () => {
    rows = await installCatalogue(VERSION, sampleIndiaCatalog());
});

beforeEach(() => {
    w = renewalWorld();
});

describe("renewal warnings (billing map U8)", () => {
    it("runs at 09:00 IST", () => {
        expect(nextWarningsRun(ist("2030-07-02", 8))).toEqual(
            ist("2030-07-02", 9),
        );
        expect(nextWarningsRun(ist("2030-07-02", 10))).toEqual(
            ist("2030-07-03", 9),
        );
    });

    it("a card token Razorpay says expires on 10 Jul, before the 16 Jul renewal: one CARD_EXPIRING on 2 Jul", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        // Stored as never expiring: the read is what counts.
        const token = await liveToken(w, b, 20_000, {
            method: "CARD",
            expiresAt: istStartOf("2030-07-10"),
        });
        await prisma.sarohMandate.update({
            where: { id: token.id },
            data: { expiresAt: null },
        });
        await w.warnings.cardsExpiring(ist("2030-07-01", 9));
        expect(await emailsOf(b.organizationId)).toEqual([]);
        await w.warnings.cardsExpiring(ist("2030-07-02", 9));
        await w.warnings.cardsExpiring(ist("2030-07-03", 9));
        expect(await emailsOf(b.organizationId)).toEqual(["CARD_EXPIRING"]);
        expect(
            await prisma.sarohMandate.findUniqueOrThrow({
                where: { id: token.id },
            }),
        ).toMatchObject({
            expiresAt: istStartOf("2030-07-10"),
        });
    });

    it("a card the network refreshed: the read says it runs past the renewal, no warning", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        const token = await liveToken(w, b, 20_000, {
            method: "CARD",
            expiresAt: istStartOf("2033-07-10"),
        });
        await prisma.sarohMandate.update({
            where: { id: token.id },
            data: { expiresAt: istStartOf("2030-07-10") },
        });
        await w.warnings.cardsExpiring(ist("2030-07-02", 9));
        expect(await emailsOf(b.organizationId)).toEqual([]);
    });

    it("offer ending: stamped end 1 Aug, cycles on the 16th: the first full-price cycle is 16 Aug, told on 9 Aug, once; the packs' cycle told on its own", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!, {
            billingCycle: "month",
            offerId: "sample-launch",
            offerEndsAt: new Date("2030-08-01T00:00:00.000Z"),
            offerStampedAt: new Date("2030-03-01T06:00:00Z"),
            currentPeriodEnd: istStartOf("2030-08-16"),
            addonAnchorDay: 20,
            addonPeriodEnd: istStartOf("2030-08-20"),
        });
        await w.warnings.offersEnding(ist("2030-08-08", 9));
        expect(await emailsOf(b.organizationId)).toEqual([]);
        await w.warnings.offersEnding(ist("2030-08-09", 9));
        await w.warnings.offersEnding(ist("2030-08-10", 9));
        const jobs = await prisma.job.findMany({
            where: { organizationId: b.organizationId, type: "billing.email" },
        });
        expect(
            jobs.map((j) => (j.payload as { stream: string }).stream),
        ).toEqual(["PLAN"]);
        await w.warnings.offersEnding(ist("2030-08-13", 9));
        const after = await prisma.job.findMany({
            where: { organizationId: b.organizationId, type: "billing.email" },
        });
        expect(
            after.map((j) => (j.payload as { stream: string }).stream),
        ).toEqual(["PLAN", "ADDONS"]);
    });

    it("the payment-due reminder at dueAt − 2 days, once", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        for (const now of [ist("2030-07-09", 1), ist("2030-07-16", 1)]) {
            w.setNow(now);
            await w.sweep.sweep(now);
        }
        const [bill] = await renewalBills(b.organizationId);
        expect(bill!.dueAt).toEqual(
            new Date(RENEWAL.getTime() + 7 * 24 * 60 * 60 * 1000),
        );
        await w.warnings.dueReminders(ist("2030-07-20", 9));
        expect(await emailsOf(b.organizationId)).not.toContain(
            "PAYMENT_DUE_REMINDER",
        );
        await w.warnings.dueReminders(ist("2030-07-21", 9));
        await w.warnings.dueReminders(ist("2030-07-22", 9));
        expect(
            (await emailsOf(b.organizationId)).filter(
                (k) => k === "PAYMENT_DUE_REMINDER",
            ),
        ).toHaveLength(1);
    });
});
