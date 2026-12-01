import { ForbiddenException } from "@nestjs/common";
import type { Prisma } from "@saroh/database";
import { outsideOrgContext, prisma } from "@saroh/database";
import type { PlatformAdminInfo } from "../../common/decorators/platform-admin-context.decorator";

export const OWN_BUSINESS =
    "You belong to this business, so another admin must do this.";

/**
 * Saroh's money is never moved by someone inside the business it is about
 * (billing map U10): a staff user with a membership in the organization is
 * refused every money action there, and another admin does it. Reads are
 * not refused. Read outside the business's row-level security.
 */
export async function assertNotOwnBusiness(
    staff: Pick<PlatformAdminInfo, "userId">,
    organizationId: string,
    db?: Pick<Prisma.TransactionClient, "membership">,
): Promise<void> {
    if (await isOwnBusiness(staff.userId, organizationId, db)) {
        throw new ForbiddenException(OWN_BUSINESS);
    }
}

/** Whether `userId` is a member of the organization (the read behind the refusal). */
export async function isOwnBusiness(
    userId: string,
    organizationId: string,
    db?: Pick<Prisma.TransactionClient, "membership">,
): Promise<boolean> {
    const find = (d: Pick<Prisma.TransactionClient, "membership">) =>
        d.membership.findFirst({
            where: { organizationId, userId },
            select: { id: true },
        });
    const row = db
        ? await find(db)
        : await outsideOrgContext(() => find(prisma));
    return row !== null;
}
