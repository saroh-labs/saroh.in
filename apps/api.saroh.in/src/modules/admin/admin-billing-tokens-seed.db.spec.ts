/**
 * The browser spec's seed for Admin › Business › Billing on tokens
 * (billing map U10, `packages/database/src/seed/token-billing.ts`) works
 * with the real API code: the read shows a frozen bill to pay by link and a
 * live token, and each write the browser spec makes goes through. Run here
 * because no browser stack runs in a unit's own checks. Integration
 * project, and under TEST_RLS=on.
 */
import { prisma } from "@saroh/database";

// The seed lives in the database package; specs reach it by path.
// eslint-disable-next-line no-restricted-imports
import {
    seedTokenBillingBusinesses,
    TOKEN_BILLING_BUSINESSES,
} from "../../../../../packages/database/src/seed/token-billing";
import type { PlatformAdminInfo } from "../../common/decorators/platform-admin-context.decorator";
import { AdminAuditService } from "./admin-audit.service";
import { AdminBillingControlsService } from "./admin-billing-controls.service";
import { AdminPermission, AdminRole } from "./admin-permissions";
import { tokenBillingOf } from "./admin-token-billing";

const tag = `${process.pid}-${Date.now()}`;

it("seeds token businesses the admin Billing tab reads and acts on", async () => {
    const staff = await prisma.user.create({
        data: { email: `seed-staff-${tag}@example.com`, name: "Sam" },
    });
    const now = new Date();
    await seedTokenBillingBusinesses(prisma, staff.id, now);
    // A second run leaves the same picture.
    await seedTokenBillingBusinesses(prisma, staff.id, now);

    const admin: PlatformAdminInfo = {
        userId: staff.id,
        platformAdminId: null,
        roles: [AdminRole.Billing],
        permissions: [
            AdminPermission.SarohBillingRead,
            AdminPermission.SarohBillingAct,
        ],
        viaBootstrap: false,
        edition: null,
    };
    const desk = await prisma.organization.findFirstOrThrow({
        where: { name: TOKEN_BILLING_BUSINESSES.desk.name },
    });
    const read = await tokenBillingOf(admin, desk.id, now);
    expect(read.collection).toBe("TOKENS");
    expect(read.nextBill.plan).toMatchObject({
        frozen: true,
        collectBy: "PAY_LINK",
        payLinkReason: "KILL_SWITCH",
    });
    expect(read.autopay.current?.status).toBe("ACTIVE");
    expect(read.bills.map((b) => `${b.kind}:${b.status}`)).toEqual([
        "RENEWAL:OPEN",
    ]);
    expect(read.canAct).toEqual({
        sendPayLink: true,
        adjust: true,
        cancelAutopay: true,
        reasonIfNot: null,
    });

    const controls = new AdminBillingControlsService(
        undefined as never,
        new AdminAuditService(),
    );
    const added = await controls.addAdjustment(admin, desk.id, {
        direction: "CREDIT",
        amountPaise: 100,
        reason: "Seed check",
    });
    expect(added.refrozen).toBe(true);
    const after = await tokenBillingOf(admin, desk.id);
    expect(after.nextBill.plan?.lines.map((l) => l.description)).toContain(
        "Credit from Saroh",
    );
    expect(after.payLinkBillId).not.toBeNull();
    await controls.sendPayLink(admin, after.payLinkBillId!, "Seed check");
    await expect(
        controls.endAutopay(admin, after.subscriptionId!, "Seed check"),
    ).resolves.toMatchObject({ changed: true });

    const own = await prisma.organization.findFirstOrThrow({
        where: { name: TOKEN_BILLING_BUSINESSES.staff.name },
    });
    expect((await tokenBillingOf(admin, own.id)).canAct.reasonIfNot).toBe(
        "You belong to this business, so another admin must do this.",
    );
});
