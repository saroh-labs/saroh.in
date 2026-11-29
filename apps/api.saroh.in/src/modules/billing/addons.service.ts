import { randomUUID } from "node:crypto";

import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
    Optional,
} from "@nestjs/common";
import type { Prisma } from "@saroh/database";
import { prisma } from "@saroh/database";
import type { Catalog } from "@saroh/pricing-catalog";
import {
    addonMaxQuantity,
    addonOfferedOn,
    CATALOG_PLAN_KEY_PREFIX,
    catalogMoney,
    catalogPlanIdForKey,
    taxPaise,
    withTaxPaise,
} from "@saroh/pricing-catalog";

import type { OrganizationContext } from "../../common/types/organization-context";
import {
    AuditAction,
    AuditOutcome,
    AuditService,
} from "../audit/audit.service";
import { assertWorkspaceWrite } from "../organizations/organization-lifecycle.gate";
import { authorize } from "../organizations/organization-policy";
import {
    holdMonthAddonChargesInTx,
    queueAddonChargesInTx,
} from "./addon-charges";
import { autopayTakes, planTaxOf } from "./autopay-currency";
import { assertBillingMayStart, renewsAtProvider } from "./business-closing";
import { billedByProvider, periodEnd, periodStart } from "./checkout-quote";
import { CheckoutService } from "./checkout.service";
import { withLaunchOff, yearlyExtrasLaunch } from "./extras-launch";
import type { AddonChargeLine } from "./offers";
import {
    addonInvoiceName,
    addonPeriodLine,
    addonProblem,
    addonProratedLine,
    catalogueOfVersion,
    MAX_ADDON_QUANTITY,
} from "./offers";
import type { CheckoutHandoff } from "./providers/billing-provider.port";
import { assertSarohKeeps, assertSarohSells } from "./saroh-bills";
import { collectionOf } from "./tokens/collection";
import type {
    AutopayChoice,
    TokenQuoteView,
} from "./tokens/token-checkout-rules";
import { TokenCheckoutService } from "./tokens/token-checkout.service";
import { grantAddonInTx, takeBackAddonInTx } from "./tokens/token-moves";

/** One add-on as Settings › Plan shows it. */
export interface AddonView {
    id: string;
    kind: string;
    /** The module a module add-on switches on; null otherwise. */
    module: string | null;
    name: string;
    mode: string;
    /** How much one pack adds (one for a unit). */
    qty: number;
    /** A month of one pack or unit: before GST, its GST and the total. */
    pricePaise: number;
    gstPaise: number;
    totalPaise: number;
    /** How many the business holds. */
    quantity: number;
    /** What those cost a month before GST: `quantity` × `pricePaise` (U14). */
    heldPaise: number;
    /**
     * The most the business may hold (DEC-157). It may already hold more,
     * from before the maximum came down: that stays, and no more is sold.
     */
    max: number;
    /** Whether it can be bought on the business's plan, and if not why. */
    available: boolean;
    why: string | null;
}

/** A month's add-on bought on a plan paid one month at a time, to pay now. */
export interface AddonPayment {
    providerOrderId: string;
    /** What opens the provider's window; null when it has none. */
    handoff: CheckoutHandoff | null;
    /**
     * Saroh's own bills (U11): the bill this purchase froze, so the page
     * shows it line by line (credit, new cycle, next bill) before paying.
     */
    quote?: TokenQuoteView;
}

interface MonthPurchase {
    subscriptionId: string;
    currency: string;
    line: AddonChargeLine;
}

/** `GET …/billing/addons`. */
export interface AddonsView {
    /** Whether the business can buy add-ons now, and if not why. */
    canBuy: boolean;
    why: string | null;
    /** The ceiling for any add-on; each one's own is `AddonView.max`. */
    max: number;
    addons: AddonView[];
    /** Every add-on held, a month before GST: the cards' sum (U14). */
    heldPaise: number;
    /**
     * After `PUT`: the order to pay for an add-on bought on a plan paid one
     * month at a time (stage 9); held once it's paid. Absent otherwise.
     */
    payment?: AddonPayment | null;
}

const SUB_SELECT = {
    id: true,
    status: true,
    provider: true,
    providerSubscriptionId: true,
    collection: true,
    currentPeriodEnd: true,
    pendingPlanId: true,
    pendingFrom: true,
    cancelAtPeriodEnd: true,
    pendingPlan: { select: { priceCents: true, interval: true } },
    billingCycle: true,
    plan: {
        select: {
            id: true,
            key: true,
            name: true,
            version: true,
            interval: true,
            priceCents: true,
            currency: true,
        },
    },
    addons: { select: { addonId: true, quantity: true } },
} as const;

type Sub = Prisma.SubscriptionGetPayload<{ select: typeof SUB_SELECT }>;

/**
 * Add-ons from Settings › Plan (pricing catalogue U16, KTD-5): bought,
 * changed and removed by the business, on top of a paid plan billed through
 * Saroh's provider. Their definitions come from the version the business's
 * plan is on, never the live one; what it holds is `SubscriptionAddon`,
 * which the access read (U12) adds to its limits at once. A business sees
 * and buys only the add-ons offered on its plan, up to each one's maximum
 * (DEC-157).
 *
 * Billed monthly with the plan, after the period (`addon-charges.ts`): more
 * bought part-way through a period owes what is left of it, prorated; every
 * period after owes the whole. Removing takes effect at once; what the
 * period already owes stays owed. The client names an add-on and a
 * quantity, nothing else (KTD-18). A plan paid one month at a time (stage
 * 9) pays its add-ons with each month's order instead, whole
 * (`monthAddonLines`); more bought mid-month is a USD order of its own for
 * one whole month, held once it's paid (owner, 8 Nov 2026).
 */
@Injectable()
export class AddonsService {
    constructor(
        @Optional() private readonly audit?: AuditService,
        @Optional() private readonly checkout?: CheckoutService,
        @Optional() private readonly tokens?: TokenCheckoutService,
    ) {}

    /**
     * Switch point 3 (billing map U7): a business on Saroh's own bills
     * changes its add-ons through `TokenCheckoutService` and
     * `token-moves.ts`, before any of the old path's transaction.
     */
    private async onTokens(organizationId: string): Promise<boolean> {
        if (!this.tokens) return false;
        const sub = await prisma.subscription.findUnique({
            where: { organizationId },
            select: { collection: true, providerSubscriptionId: true },
        });
        return collectionOf(sub) === "TOKENS";
    }

    async list(
        ctx: OrganizationContext,
        now: Date = new Date(),
    ): Promise<AddonsView> {
        authorize(ctx, "billing:read");
        const sub = await prisma.subscription.findUnique({
            where: { organizationId: ctx.organizationId },
            select: SUB_SELECT,
        });
        return this.view(sub, now);
    }

    /** Hold `quantity` of an add-on; zero removes it. `billing:manage`. */
    async set(
        ctx: OrganizationContext,
        addonId: string,
        quantity: number,
        now: Date = new Date(),
        /** How a token checkout pays for more (U7); the old path ignores it. */
        autopay?: AutopayChoice,
    ): Promise<AddonsView> {
        authorize(ctx, "billing:manage");
        if (this.tokens && (await this.onTokens(ctx.organizationId))) {
            // Taking one off is upkeep; adding one is a purchase (stage 9).
            await (quantity > 0 ? assertSarohSells : assertSarohKeeps)(
                ctx,
                now,
            );
            const made = await this.tokens.setAddon(
                ctx,
                addonId,
                quantity,
                autopay,
                now,
            );
            const orderId = made?.handoff?.orderId;
            return {
                ...(await this.list(ctx, now)),
                payment:
                    made?.handoff && orderId
                        ? {
                              providerOrderId: orderId,
                              handoff: made.handoff,
                              quote: made.quote,
                          }
                        : null,
            };
        }
        const payment = await this.change(ctx, addonId, () => quantity, now);
        return { ...(await this.list(ctx, now)), payment };
    }

    /**
     * Saroh adds `more` of the business's plan's add-on of `kind`, held and
     * billed as if the owner had bought it (Ask AI's Request more granted
     * from the console, DEC-220): the rest of this period prorated, after
     * it; every period after, whole, until the owner removes it. Staff
     * only: the caller checks the console permission. A plan paid one
     * month at a time can't take it yet (that needs a payment first).
     * `inTx` runs on the add-on's own transaction once it is held, so the
     * caller's ledger row commits with it or not at all (review A7).
     */
    async addBySaroh(
        organizationId: string,
        kind: string,
        more: number,
        staffUserId: string,
        now: Date = new Date(),
        inTx?: (tx: Prisma.TransactionClient, addonId: string) => Promise<void>,
    ): Promise<{ addonId: string }> {
        if (!Number.isInteger(more) || more < 1) {
            throw new BadRequestException("Add at least one.");
        }
        if (await this.onTokens(organizationId)) {
            return this.grantOnTokens(organizationId, kind, more, now, inTx);
        }
        const sub = await prisma.subscription.findUnique({
            where: { organizationId },
            select: SUB_SELECT,
        });
        const catalog = sub
            ? await catalogueOfVersion(prisma, sub.plan.version)
            : null;
        const planId = sub ? catalogPlanIdForKey(sub.plan.key) : null;
        const addon =
            catalog && planId
                ? catalog.addons.find(
                      (a) => a.kind === kind && addonOfferedOn(a, planId),
                  )
                : undefined;
        if (!sub || !addon) {
            throw new ConflictException(
                "This business's plan has no add-on for that.",
            );
        }
        if (!autopayTakes(sub.plan.currency)) {
            throw new ConflictException(
                "This business pays one month at a time, so Saroh can't add this for it yet.",
            );
        }
        // A year paid once has no charge to add it to (review 19 Nov, H-1).
        if (!(await renewsAtProvider(prisma, sub))) {
            throw new ConflictException(
                "This business pays for its year in one payment, so Saroh can't add this for it yet.",
            );
        }
        await this.change(
            { organizationId, userId: staffUserId, role: "OWNER" },
            addon.id,
            (held) => held + more,
            now,
            inTx && ((tx) => inTx(tx, addon.id)),
        );
        return { addonId: addon.id };
    }

    /**
     * Saroh takes back `less` of an add-on it added ({@link addBySaroh}),
     * through the same change as the owner's own Remove: held now, never
     * below none, and what the period already owes stays owed. Ask AI's
     * Request more is granted for its period only (owner, 13 Nov 2026), so
     * its packs come off at the period's end (`ai.grant.end`).
     */
    async removeBySaroh(
        organizationId: string,
        addonId: string,
        less: number,
        staffUserId: string,
        now: Date = new Date(),
    ): Promise<void> {
        if (!Number.isInteger(less) || less < 1) {
            throw new BadRequestException("Take off at least one.");
        }
        if (await this.onTokens(organizationId)) {
            await prisma.$transaction((tx) =>
                takeBackAddonInTx(tx, organizationId, addonId, less, now),
            );
            return;
        }
        await this.change(
            { organizationId, userId: staffUserId, role: "OWNER" },
            addonId,
            (held) => Math.max(0, held - less),
            now,
        );
    }

    /**
     * Ask AI's packs on tokens (DEC-220): on a monthly plan held now with
     * no bill, and billed from the next renewal like the packs held (the
     * open renewal bill is frozen again with them). A yearly plan has no
     * monthly bill to carry them yet.
     */
    private async grantOnTokens(
        organizationId: string,
        kind: string,
        more: number,
        now: Date,
        inTx?: (tx: Prisma.TransactionClient, addonId: string) => Promise<void>,
    ): Promise<{ addonId: string }> {
        const sub = await prisma.subscription.findUnique({
            where: { organizationId },
            select: SUB_SELECT,
        });
        const catalog = sub
            ? await catalogueOfVersion(prisma, sub.plan.version)
            : null;
        const planId = sub ? catalogPlanIdForKey(sub.plan.key) : null;
        const addon =
            catalog && planId
                ? catalog.addons.find(
                      (a) => a.kind === kind && addonOfferedOn(a, planId),
                  )
                : undefined;
        if (!sub || !addon) {
            throw new ConflictException(
                "This business's plan has no add-on for that.",
            );
        }
        if (sub.billingCycle === "year") {
            throw new ConflictException(
                "This business pays for its year in one payment, so Saroh can't add this for it yet.",
            );
        }
        await prisma.$transaction(async (tx) => {
            await grantAddonInTx(tx, organizationId, addon.id, more, now);
            await inTx?.(tx, addon.id);
        });
        return { addonId: addon.id };
    }

    /** {@link set}'s change, once the caller may make it; any payment to start. */
    private async change(
        ctx: OrganizationContext,
        addonId: string,
        quantityFor: (held: number) => number,
        now: Date,
        /** Runs last on the transaction that holds the change. */
        inTx?: (tx: Prisma.TransactionClient) => Promise<void>,
    ): Promise<AddonPayment | null> {
        let quantity = quantityFor(0);
        // Taking one off is upkeep; adding one is a purchase (stage 9).
        await (quantity > 0 ? assertSarohSells : assertSarohKeeps)(ctx, now);
        const toPay: { buy: MonthPurchase | null } = { buy: null };
        const changed = await prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT "id" FROM "Subscription" WHERE "organizationId" = ${ctx.organizationId} FOR UPDATE`;
            const sub = await tx.subscription.findUnique({
                where: { organizationId: ctx.organizationId },
                select: SUB_SELECT,
            });
            const why = cantBuy(sub, now);
            if (why || !sub) throw new ConflictException(why);
            const catalog = await catalogueOfVersion(tx, sub.plan.version);
            const planId = catalogPlanIdForKey(sub.plan.key);
            if (!catalog || !planId) {
                throw new ConflictException(
                    "Add-ons can't be bought right now. Try again later.",
                );
            }
            const addon = catalog.addons.find((a) => a.id === addonId);
            if (!addon) {
                throw new NotFoundException(
                    `There's no add-on "${addonId}" on ${sub.plan.name}.`,
                );
            }
            const held =
                sub.addons.find((a) => a.addonId === addonId)?.quantity ?? 0;
            quantity = quantityFor(held);
            if (quantity === held) return null;
            // More is a charge: never for a closing or deleted business
            // (#921), nor a suspended one (its route is `lower-charges`).
            if (quantity > held) {
                const leaving = leavingWhy(sub);
                if (leaving) throw new ConflictException(leaving);
                await assertBillingMayStart(tx, ctx.organizationId);
                await assertWorkspaceWrite(ctx.organizationId, "new");
            }
            // Less is always allowed; more only where the plan can take it.
            const problem =
                quantity > held
                    ? addonProblem(catalog, planId, addon, quantity)
                    : null;
            if (problem) {
                throw new BadRequestException({
                    message: problem,
                    details: { field: "quantity" },
                });
            }

            // More on a plan with no provider charge to ride on (a month
            // paid on its own, or a year paid once): paid now on an order of
            // its own, and held once it's paid (owner, 8 Nov 2026; review
            // 19 Nov, H-1). A month: one whole month; a year: what is left
            // of it, prorated, as autopay's add-ons are. Nothing changes here yet.
            if (quantity > held && !(await renewsAtProvider(tx, sub))) {
                const line =
                    sub.billingCycle === "year"
                        ? restOfYearLine(addon, quantity - held, sub, now)
                        : addonPeriodLine(
                              addon,
                              quantity - held,
                              "month",
                              now,
                              periodEnd(now, "month"),
                          );
                toPay.buy = {
                    subscriptionId: sub.id,
                    currency: sub.plan.currency,
                    line,
                };
                return null;
            }

            if (quantity === 0) {
                await tx.subscriptionAddon.deleteMany({
                    where: { subscriptionId: sub.id, addonId },
                });
            } else {
                await tx.subscriptionAddon.upsert({
                    where: {
                        subscriptionId_addonId: {
                            subscriptionId: sub.id,
                            addonId,
                        },
                    },
                    create: {
                        organizationId: ctx.organizationId,
                        subscriptionId: sub.id,
                        addonId,
                        quantity,
                    },
                    update: { quantity },
                });
            }

            // More, part-way through a paid period: what is left of it.
            const end = sub.currentPeriodEnd;
            if (
                quantity > held &&
                sub.status === "ACTIVE" &&
                end &&
                end > now &&
                sub.provider &&
                sub.providerSubscriptionId
            ) {
                const cycle = sub.billingCycle === "year" ? "year" : "month";
                const prorated = addonProratedLine({
                    addon,
                    added: quantity - held,
                    cycle,
                    periodStart: periodStart(end, cycle),
                    periodEnd: end,
                    now,
                });
                // A year at its yearly offer: the launch percent on what
                // falls in its first months (DEC-239).
                const line =
                    prorated &&
                    withLaunchOff(
                        prorated,
                        await yearlyExtrasLaunch(tx, {
                            organizationId: ctx.organizationId,
                            // Read, never assumed (R7): Saroh's own grants
                            // (addBySaroh) build a context with no edition.
                            edition: (
                                await tx.organization.findUniqueOrThrow({
                                    where: { id: ctx.organizationId },
                                    select: { edition: true },
                                })
                            ).edition,
                            planRowId: sub.plan.id,
                            planId,
                            cycle,
                            catalog,
                            now,
                        }),
                    );
                if (line) {
                    await queueAddonChargesInTx(tx, {
                        organizationId: ctx.organizationId,
                        subscriptionId: sub.id,
                        provider: sub.provider,
                        providerSubscriptionId: sub.providerSubscriptionId,
                        chargeAt: end,
                        lines: [line],
                    });
                }
            }
            await inTx?.(tx);
            return { subscriptionId: sub.id, from: held };
        });
        if (changed) {
            await this.audit?.record({
                action: AuditAction.PlanAddonChange,
                actorUserId: ctx.userId,
                organizationId: ctx.organizationId,
                targetType: "subscription",
                targetId: changed.subscriptionId,
                outcome: AuditOutcome.Success,
                metadata: { addonId, from: changed.from, to: quantity },
                actorRoleKey: ctx.roleKey,
            });
        }
        return toPay.buy ? this.startPurchase(ctx, toPay.buy) : null;
    }

    /**
     * The order for a month's add-on bought on a plan paid one month at a
     * time, through the same Pay flow as a plan's month: its line kept
     * against the order (SENT), which the webhook holds and invoices once
     * paid (`BillingWebhookService.onAddonOrder`). Removing it later drops
     * it from the next month's order; nothing is refunded.
     */
    private async startPurchase(
        ctx: OrganizationContext,
        buy: MonthPurchase,
    ): Promise<AddonPayment> {
        if (!this.checkout) throw new Error("AddonsService needs checkout");
        const sum = buy.line.quantity * buy.line.unitPaise;
        const order = await this.checkout.startOneOff(ctx, {
            amountPaise: withTaxPaise(planTaxOf(buy.currency), sum),
            reference: randomUUID(),
            itemKey: `addon.${buy.line.addonId}`,
            currency: buy.currency,
        });
        // shortcut: an order made but not recorded here lapses unpaid at
        // the provider; one paid anyway is raised as unmatched (DEC-166).
        await prisma.$transaction((tx) =>
            holdMonthAddonChargesInTx(tx, {
                organizationId: ctx.organizationId,
                subscriptionId: buy.subscriptionId,
                provider: order.provider,
                providerOrderId: order.providerOrderId,
                lines: [buy.line],
            }),
        );
        return {
            providerOrderId: order.providerOrderId,
            handoff: order.handoff,
        };
    }

    private async view(sub: Sub | null, now: Date): Promise<AddonsView> {
        const why = cantBuy(sub, now) ?? (sub && leavingWhy(sub));
        const catalog = sub?.plan.key.startsWith(CATALOG_PLAN_KEY_PREFIX)
            ? await catalogueOfVersion(prisma, sub.plan.version)
            : null;
        const planId = sub ? catalogPlanIdForKey(sub.plan.key) : null;
        const addons =
            catalog && planId && sub
                ? addonViews(catalog, planId, sub, Boolean(why))
                : [];
        return {
            canBuy: !why && Boolean(catalog),
            why,
            max: MAX_ADDON_QUANTITY,
            addons,
            heldPaise: addons.reduce((t, a) => t + a.heldPaise, 0),
        };
    }
}

function addonViews(
    catalog: Catalog,
    planId: string,
    sub: Sub,
    blocked: boolean,
): AddonView[] {
    const { tax } = catalogMoney(catalog);
    // Only what its plan is offered: another plan's add-on is not its to see.
    return catalog.addons
        .filter((a) => addonOfferedOn(a, planId))
        .map((a) => {
            const quantity =
                sub.addons.find((h) => h.addonId === a.id)?.quantity ?? 0;
            const problem = addonProblem(catalog, planId, a, 1);
            return {
                id: a.id,
                kind: a.kind,
                module: a.module ?? null,
                name: a.name,
                mode: a.mode,
                qty: a.mode === "unit" ? 1 : a.qty,
                pricePaise: a.pricePaise,
                gstPaise: taxPaise(tax, a.pricePaise),
                totalPaise: withTaxPaise(tax, a.pricePaise),
                quantity,
                heldPaise: quantity * a.pricePaise,
                max: addonMaxQuantity(a),
                available: !blocked && !problem,
                why: problem,
            };
        });
}

/**
 * More can't be bought once the plan is moving to Free: there is no charge
 * after the period for it to be billed on (review 19 Nov, M-1). Less can.
 */
function leavingWhy(sub: Sub): string | null {
    if (sub.cancelAtPeriodEnd || sub.pendingPlan?.priceCents === 0)
        return "Your plan is moving to Free, so no more add-ons can be added. Keep your plan to add more.";
    // The year's order already carries what is held (02-plans P2): more
    // bought now would ride the whole year unpaid.
    if (sub.pendingPlan?.interval === "year")
        return "Your new yearly plan is paid with the add-ons you hold now. Add more once it starts.";
    return null;
}

/** More bought on a year paid once: what is left of the year, per add-on. */
function restOfYearLine(
    addon: Catalog["addons"][number],
    added: number,
    sub: Sub,
    now: Date,
): AddonChargeLine {
    const end = sub.currentPeriodEnd;
    // One unit prorated, so the paid order holds `added` (onAddonOrder).
    const one =
        end &&
        addonProratedLine({
            addon,
            added: 1,
            cycle: "year",
            periodStart: periodStart(end, "year"),
            periodEnd: end,
            now,
        });
    if (!one) {
        throw new ConflictException(
            "This year of your plan is ending. Add it once the next year starts.",
        );
    }
    return {
        ...one,
        quantity: added,
        description: `${addonInvoiceName(addon, "year")}, from the day it was bought`,
    };
}

/**
 * Why the business can't buy add-ons now, or null: they come with a paid
 * catalogue plan billed through Saroh's provider, trialing or paid up.
 */
function cantBuy(sub: Sub | null, now: Date): string | null {
    const paid =
        sub &&
        sub.plan.key.startsWith(CATALOG_PLAN_KEY_PREFIX) &&
        billedByProvider(sub) &&
        sub.currentPeriodEnd &&
        sub.currentPeriodEnd > now;
    if (!sub || !paid) return "Add-ons come with a paid plan.";
    if (sub.status === "PAST_DUE") {
        return "Your plan's last payment didn't go through. Once it's paid, you can add more.";
    }
    if (sub.status !== "ACTIVE" && sub.status !== "TRIALING") {
        return "Add-ons come with a paid plan.";
    }
    return null;
}
