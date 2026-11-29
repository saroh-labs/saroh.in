// `@AdminRoutes()` loads the guards, and Better Auth (ESM) through them.
jest.mock("../../common/guards/better-auth.guard", () => ({
    BetterAuthGuard: class BetterAuthGuard {},
}));
jest.mock("../../common/guards/platform-admin.guard", () => ({
    PlatformAdminGuard: class PlatformAdminGuard {},
}));
jest.mock("@saroh/database", () => ({
    prisma: {
        subscription: { findUnique: jest.fn() },
        sarohBill: { findFirst: jest.fn() },
        sarohCharge: { findFirst: jest.fn() },
    },
}));

import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
} from "@nestjs/common";
import { prisma } from "@saroh/database";

import type { PlatformAdminInfo } from "../../common/decorators/platform-admin-context.decorator";
import { REQUIRE_ADMIN_PERMISSIONS } from "../../common/decorators/require-admin-permission.decorator";
import { RAZORPAY_KEY_ID } from "../billing/providers/platform-secrets";
import type { RenewalChargeHandler } from "../billing/tokens/renewal-charge.job";
import type { RenewalSweepHandler } from "../billing/tokens/renewal.job";
import type { AdminAuditService } from "./admin-audit.service";
import { AdminPermission } from "./admin-permissions";
import { DevRenewalController } from "./dev-renewal.controller";

const subFind = prisma.subscription.findUnique as jest.Mock;
const billFind = prisma.sarohBill.findFirst as jest.Mock;
const chargeFind = prisma.sarohCharge.findFirst as jest.Mock;

const NOW = new Date("2026-12-01T06:00:00.000Z");
const ORG = "org_sample";
const billing: PlatformAdminInfo = {
    userId: "staff_1",
    platformAdminId: "pa_1",
    roles: ["BILLING"],
    permissions: [AdminPermission.SarohBillingAct],
} as PlatformAdminInfo;

function world() {
    const sweepOne = jest.fn().mockResolvedValue({});
    const prepare = jest.fn().mockResolvedValue(undefined);
    const debit = jest.fn().mockResolvedValue(undefined);
    const lookChargeOnce = jest.fn().mockResolvedValue("CAPTURED");
    const write = jest.fn().mockResolvedValue(undefined);
    const controller = new DevRenewalController(
        { sweepOne } as unknown as RenewalSweepHandler,
        { prepare, debit, lookChargeOnce } as unknown as RenewalChargeHandler,
        { write } as unknown as AdminAuditService,
    );
    return { controller, sweepOne, prepare, debit, lookChargeOnce, write };
}

const bill = (id: string, status = "OPEN") => ({
    id,
    status,
    collectBy: "AUTOPAY",
    totalPaise: 9_824,
    payBy: null,
    dueAt: null,
    cycleStart: new Date("2026-12-05T00:00:00.000Z"),
});

describe("DevRenewalController", () => {
    const keyBefore = globalThis.process.env[RAZORPAY_KEY_ID];
    beforeEach(() => {
        jest.resetAllMocks();
        globalThis.process.env[RAZORPAY_KEY_ID] = "rzp_test_sample";
        subFind.mockResolvedValue({
            collection: "TOKENS",
            providerSubscriptionId: null,
        });
        billFind.mockResolvedValue(null);
        chargeFind.mockResolvedValue(null);
    });
    afterAll(() => {
        if (keyBefore === undefined)
            delete globalThis.process.env[RAZORPAY_KEY_ID];
        else globalThis.process.env[RAZORPAY_KEY_ID] = keyBefore;
    });

    it("needs saroh-billing:act on the route", () => {
        expect(
            Reflect.getMetadata(
                REQUIRE_ADMIN_PERMISSIONS,
                DevRenewalController.prototype.runRenewal,
            ),
        ).toEqual([AdminPermission.SarohBillingAct]);
    });

    it("tells admin to show the dialog only with a test key", () => {
        expect(world().controller.devTools()).toEqual({ devTools: true });
        globalThis.process.env[RAZORPAY_KEY_ID] = "rzp_live_sample";
        expect(world().controller.devTools()).toEqual({ devTools: false });
        expect(
            Reflect.getMetadata(
                REQUIRE_ADMIN_PERMISSIONS,
                DevRenewalController.prototype.devTools,
            ),
        ).toEqual([AdminPermission.SarohBillingAct]);
    });

    it("refuses staff without the permission (403)", async () => {
        const w = world();
        await expect(
            w.controller.run(
                { ...billing, permissions: [] },
                ORG,
                { reason: "walk the renewal" },
                NOW,
            ),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(w.write).not.toHaveBeenCalled();
    });

    it("refuses a live key (403), before any read or write", async () => {
        globalThis.process.env[RAZORPAY_KEY_ID] = "rzp_live_sample";
        const w = world();
        await expect(
            w.controller.run(billing, ORG, { reason: "walk the renewal" }, NOW),
        ).rejects.toThrow("Dev tools need a Razorpay test key");
        delete globalThis.process.env[RAZORPAY_KEY_ID];
        await expect(
            w.controller.run(billing, ORG, { reason: "walk the renewal" }, NOW),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(subFind).not.toHaveBeenCalled();
        expect(w.sweepOne).not.toHaveBeenCalled();
    });

    it("refuses asOf beyond 400 days either way (400)", async () => {
        const w = world();
        for (const asOf of [
            "2028-01-10T00:00:00.000Z",
            "2025-10-01T00:00:00.000Z",
        ]) {
            await expect(
                w.controller.run(
                    billing,
                    ORG,
                    { reason: "walk the renewal", asOf },
                    NOW,
                ),
            ).rejects.toThrow(
                new BadRequestException("Pick a time within the next year."),
            );
        }
        expect(w.write).not.toHaveBeenCalled();
    });

    it("refuses a business on provider subscriptions (409)", async () => {
        subFind.mockResolvedValue({
            collection: "SUBSCRIPTIONS",
            providerSubscriptionId: "sub_sample",
        });
        const w = world();
        await expect(
            w.controller.run(billing, ORG, { reason: "walk the renewal" }, NOW),
        ).rejects.toThrow(
            new ConflictException(
                "This business isn't billed by Saroh's autopay.",
            ),
        );
        expect(w.sweepOne).not.toHaveBeenCalled();
    });

    it("audits, then runs the three steps with now = asOf", async () => {
        const asOf = "2026-12-03T06:00:00.000Z";
        const at = new Date(asOf);
        // Before the sweep: no bill; after: one frozen, with a charge.
        billFind.mockResolvedValueOnce(null).mockResolvedValue(bill("bill_1"));
        chargeFind
            .mockResolvedValueOnce({ id: "ch_1", status: "CREATED" })
            .mockResolvedValueOnce({
                id: "ch_1",
                status: "ORDERED",
                debitAfter: new Date("2026-12-03T00:00:00.000Z"),
            })
            .mockResolvedValueOnce({ id: "ch_1", status: "DEBITING" })
            .mockResolvedValueOnce({ status: "CAPTURED" })
            .mockResolvedValue({
                status: "CAPTURED",
                debitAfter: new Date("2026-12-03T00:00:00.000Z"),
                providerOrderId: "order_sample",
            });
        const w = world();
        const answer = await w.controller.run(
            billing,
            ORG,
            { reason: "walk the renewal", asOf },
            NOW,
        );

        expect(w.write).toHaveBeenCalledWith(
            prisma,
            expect.objectContaining({
                action: "billing.dev.renewal.run",
                organizationId: ORG,
                reason: "walk the renewal",
                metadata: { step: "ALL", stream: "PLAN", asOf },
            }),
        );
        const audited = w.write.mock.invocationCallOrder[0];
        expect(audited).toBeLessThan(w.sweepOne.mock.invocationCallOrder[0]);
        expect(w.sweepOne).toHaveBeenNthCalledWith(1, ORG, at);
        expect(w.prepare).toHaveBeenCalledWith("ch_1", at);
        expect(w.debit).toHaveBeenCalledWith("ch_1", at);
        expect(w.lookChargeOnce).toHaveBeenCalledWith("ch_1", at);
        expect(w.sweepOne).toHaveBeenNthCalledWith(2, ORG, at);
        expect(answer).toMatchObject({
            ok: true,
            bill: { id: "bill_1", status: "OPEN", totalPaise: 9_824 },
            charge: { status: "CAPTURED", providerOrderId: "order_sample" },
        });
        expect(answer.message).toContain("Bill frozen for 2026-12-05.");
        expect(answer.message).toContain(
            "Charged; the invoice follows when Razorpay confirms.",
        );
    });

    it("says when Razorpay won't debit yet, and doesn't ask", async () => {
        billFind.mockResolvedValue(bill("bill_1"));
        chargeFind.mockResolvedValueOnce({
            id: "ch_1",
            status: "ORDERED",
            debitAfter: new Date("2026-12-04T00:00:00.000Z"),
        });
        const w = world();
        const answer = await w.controller.run(
            billing,
            ORG,
            { reason: "walk the renewal", step: "CHARGE" },
            NOW,
        );
        expect(w.debit).not.toHaveBeenCalled();
        expect(w.sweepOne).not.toHaveBeenCalled();
        expect(answer.message).toBe(
            "Razorpay won't debit before 2026-12-04T00:00:00.000Z.",
        );
    });

    it("answers a second freeze as already frozen, and a lapse as Free", async () => {
        billFind.mockResolvedValue(bill("bill_1"));
        const w = world();
        const again = await w.controller.run(
            billing,
            ORG,
            { reason: "walk the renewal", step: "SWEEP" },
            NOW,
        );
        expect(again.message).toBe("Bill already frozen for 2026-12-05.");

        billFind
            .mockResolvedValueOnce(bill("bill_1"))
            .mockResolvedValue(bill("bill_1", "LAPSED"));
        const lapsed = await w.controller.run(
            billing,
            ORG,
            { reason: "walk the renewal", step: "LAPSE" },
            NOW,
        );
        expect(lapsed.message).toBe("Moved to Free.");
    });
});
