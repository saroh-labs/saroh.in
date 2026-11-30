import type { ExecutionContext } from "@nestjs/common";
import { createParamDecorator, NotFoundException } from "@nestjs/common";
import { outsideOrgContext, prisma } from "@saroh/database";
import type { Edition } from "@saroh/edition";

import type { PlatformAdminInfo } from "../../common/decorators/platform-admin-context.decorator";

/**
 * Each console shows one edition's businesses (DEC-204 item 6). The edition is
 * the address the console's request came through, checked against the staff
 * member's grant in `PlatformAdminGuard`. Null is an address of no edition
 * (local development): no filter.
 *
 * The filters are passed in by the route, never read inside a shared helper:
 * sweeps and retention use those helpers and must keep crossing editions.
 */
export const ServedEdition = createParamDecorator(
    (_data: unknown, ctx: ExecutionContext): Edition | null =>
        ctx.switchToHttp().getRequest<{ platformAdmin: PlatformAdminInfo }>()
            .platformAdmin.edition,
);

/** For a query on `Organization`, or on a row with its own `edition`. */
export function editionWhere(edition: Edition | null) {
    return edition ? { edition } : {};
}

/** For a row with a required `organization` relation. */
export function viaBusiness(edition: Edition | null) {
    return edition ? { organization: { edition } } : {};
}

/**
 * Which businesses a list or a count covers (DEC-284): real ones unless
 * asked. A demo is a showcase business (`isShowcase`, seeded with logins
 * for the team) or a public demo (`isDemo`, DEC-188).
 */
export type BusinessKind = "real" | "demo" | "all";

/** For a query on `Organization`: the businesses of that kind. */
export function kindWhere(kind: BusinessKind = "real") {
    if (kind === "all") return {};
    return kind === "demo"
        ? { OR: [{ isDemo: true }, { isShowcase: true }] }
        : { isDemo: false, isShowcase: false };
}

/** {@link viaBusiness}, real businesses only: the dashboards' numbers. */
export function viaRealBusiness(edition: Edition | null) {
    return { organization: { ...editionWhere(edition), ...kindWhere() } };
}

/**
 * People who belong to a real business, or to none yet (a sign-up): not
 * someone whose every business is a demo, as the showcase's logins are.
 */
export const REAL_PEOPLE = {
    NOT: {
        AND: [
            { memberships: { some: {} } },
            { memberships: { every: { organization: kindWhere("demo") } } },
        ],
    },
};

/**
 * For a row whose `organization` relation is optional: a row of no business
 * (a system job, an unmatched webhook) is the machinery's, shown on both.
 */
export function viaBusinessOrNone(edition: Edition | null) {
    return edition
        ? { OR: [{ organizationId: null }, { organization: { edition } }] }
        : {};
}

/**
 * For `BusinessReport`: the edition of the business it's about (DEC-204 item
 * 4), else, with no business, the edition of the site it was sent through.
 */
export function reportInEdition(edition: Edition | null) {
    return edition
        ? {
              OR: [
                  { organizationId: null, edition },
                  { organization: { edition } },
              ],
          }
        : {};
}

/**
 * For a row with a bare `organizationId` and no relation (`BillingAction`,
 * `BillingWebhookEvent`, `BillingRefund`, `CommissionLine`, kept so they
 * outlive the business). A row of no business shows on both.
 *
 * shortcut: reads the edition's ids on each call, fine at today's business
 * count; add the relation or a join if a list of these gets slow.
 */
export async function byBusinessIds(edition: Edition | null) {
    if (!edition) return {};
    const rows = await outsideOrgContext(() =>
        prisma.organization.findMany({
            where: { edition },
            select: { id: true },
        }),
    );
    return {
        OR: [
            { organizationId: null },
            { organizationId: { in: rows.map((row) => row.id) } },
        ],
    };
}

/**
 * For `User`: people with a business on this edition, and people with no
 * business yet, who could still set one up on either.
 */
export function peopleWhere(edition: Edition | null) {
    return edition
        ? {
              OR: [
                  { memberships: { some: { organization: { edition } } } },
                  { memberships: { none: {} } },
              ],
          }
        : {};
}

/**
 * A query naming one business (not a path, which `AdminEditionGuard` checks):
 * another edition's is a 404, as any cross-tenant read is. One that doesn't
 * exist passes, and the route answers as it would.
 */
export async function assertBusinessInEdition(
    organizationId: string | undefined,
    edition: Edition | null,
): Promise<void> {
    if (!edition || !organizationId) return;
    const row = await outsideOrgContext(() =>
        prisma.organization.findUnique({
            where: { id: organizationId },
            select: { edition: true },
        }),
    );
    if (row && row.edition !== edition)
        throw new NotFoundException("Not found");
}
