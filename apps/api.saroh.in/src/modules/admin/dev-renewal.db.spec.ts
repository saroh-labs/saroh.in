/**
 * Admin's dev renewal tool (billing map U13) against a real Postgres through
 * the fake billing provider (no Razorpay call): it runs U8's own sweep for
 * one business at `asOf`. Sample catalogue only; renewal 16 Jul 2030.
 * Integration project, and under TEST_RLS=on.
 */
// The method is called directly; `@AdminRoutes()` would load Better Auth (ESM).
jest.mock("../../common/guards/better-auth.guard", () => ({
    BetterAuthGuard: class BetterAuthGuard {},
}));
jest.mock("../../common/guards/platform-admin.guard", () => ({
    PlatformAdminGuard: class PlatformAdminGuard {},
}));

import { prisma } from "@saroh/database";

import { sampleIndiaCatalog } from "../../../test/fixtures/bill-catalog";
import { installCatalogue } from "../../../test/fixtures/token-bills";
import type { RenewalWorld } from "../../../test/fixtures/token-renewals";
import {
    liveToken,
    monthlyOnTokens,
    RENEWAL,
    renewalBills,
    renewalWorld,
} from "../../../test/fixtures/token-renewals";
import type { PlatformAdminInfo } from "../../common/decorators/platform-admin-context.decorator";
import { RAZORPAY_KEY_ID } from "../billing/providers/platform-secrets";
import type { AdminAuditService } from "./admin-audit.service";
import { AdminPermission } from "./admin-permissions";
import { DevRenewalController } from "./dev-renewal.controller";

const VERSION = 813;
const DAY = 24 * 60 * 60 * 1000;
const staff = {
    userId: "staff_sample",
    platformAdminId: "pa_sample",
    roles: ["BILLING"],
    permissions: [AdminPermission.SarohBillingAct],
} as PlatformAdminInfo;

let rows: Map<string, string>;
let w: RenewalWorld;
let tool: DevRenewalController;
let audit: jest.Mock;
const keyBefore = globalThis.process.env[RAZORPAY_KEY_ID];

beforeAll(async () => {
    rows = await installCatalogue(VERSION, sampleIndiaCatalog());
    globalThis.process.env[RAZORPAY_KEY_ID] = "rzp_test_fake";
});

afterAll(() => {
    if (keyBefore === undefined) delete globalThis.process.env[RAZORPAY_KEY_ID];
    else globalThis.process.env[RAZORPAY_KEY_ID] = keyBefore;
});

beforeEach(() => {
    w = renewalWorld();
    audit = jest.fn().mockResolvedValue(undefined);
    tool = new DevRenewalController(w.sweep, w.charges, {
        write: audit,
    } as unknown as AdminAuditService);
});

/** The tool at `asOf`, with the clock (fake's and the 400-day bound) there too. */
function runAt(organizationId: string, step: "SWEEP" | "LAPSE", asOf: Date) {
    w.setNow(asOf);
    return tool.run(
        staff,
        organizationId,
        { step, asOf: asOf.toISOString(), reason: "walk the renewal" },
        asOf,
    );
}

describe("dev renewal tool", () => {
    it("freezes one bill at renewal - 7 days, the same bill again, and lapses to Free at dueAt + 1 minute", async () => {
        const b = await monthlyOnTokens(rows.get("b:month")!);
        // Autopay off, so the renewal is a bill to pay that can lapse.
        const token = await liveToken(w, b, 20_000);
        await prisma.sarohMandate.update({
            where: { id: token.id },
            data: { status: "PAUSED" },
        });
        w.fake.tokens.merchant.setMandateStatus(
            token.providerTokenId!,
            "PAUSED",
        );

        const freezeAt = new Date(RENEWAL.getTime() - 7 * DAY);
        const first = await runAt(b.organizationId, "SWEEP", freezeAt);
        expect(first.message).toBe("Bill frozen for 2030-07-16.");
        expect(await renewalBills(b.organizationId)).toHaveLength(1);

        const again = await runAt(b.organizationId, "SWEEP", freezeAt);
        expect(again.message).toBe("Bill already frozen for 2030-07-16.");
        expect(again.bill?.id).toBe(first.bill?.id);
        expect(await renewalBills(b.organizationId)).toHaveLength(1);
        expect(audit).toHaveBeenCalledTimes(2);

        const dueAt = new Date(first.bill!.dueAt!);
        const lapsed = await runAt(
            b.organizationId,
            "LAPSE",
            new Date(dueAt.getTime() + 60_000),
        );
        expect(lapsed).toMatchObject({
            message: "Moved to Free.",
            bill: { id: first.bill?.id, status: "LAPSED" },
        });
        expect(
            await prisma.subscription.findUniqueOrThrow({
                where: { id: b.subscriptionId },
            }),
        ).toMatchObject({ status: "CANCELLED" });
    });
});
