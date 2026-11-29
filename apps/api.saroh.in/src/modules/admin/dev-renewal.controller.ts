import {
    BadRequestException,
    Body,
    ConflictException,
    ForbiddenException,
    Get,
    Logger,
    NotFoundException,
    Param,
    Post,
} from "@nestjs/common";
import { prisma } from "@saroh/database";
import {
    IsIn,
    IsISO8601,
    IsOptional,
    IsString,
    MaxLength,
    MinLength,
} from "class-validator";

import type { PlatformAdminInfo } from "../../common/decorators/platform-admin-context.decorator";
import { PlatformAdminContext } from "../../common/decorators/platform-admin-context.decorator";
import { RequireAdminPermission } from "../../common/decorators/require-admin-permission.decorator";
import { istDayOf } from "../billing/bill-dates";
import {
    RAZORPAY_KEY_ID,
    readPlatformSecret,
} from "../billing/providers/platform-secrets";
import { renewalAtOf } from "../billing/tokens/bill-to-pay";
import { collectionOf } from "../billing/tokens/collection";
import { RenewalChargeHandler } from "../billing/tokens/renewal-charge.job";
import { RenewalSweepHandler } from "../billing/tokens/renewal.job";
import { AdminAuditOutcome, AdminAuditService } from "./admin-audit.service";
import { assertSarohBillingActor } from "./admin-billing-controls.service";
import { requireReason } from "./admin-lifecycle.service";
import { AdminPermission } from "./admin-permissions";
import { AdminRoutes } from "./admin-routes.decorator";

const STEPS = ["SWEEP", "CHARGE", "LAPSE"] as const;
type Step = (typeof STEPS)[number];
const STREAMS = ["PLAN", "ADDONS"] as const;

/** `asOf` may be this far either side of now. */
export const AS_OF_LIMIT_MS = 400 * 24 * 60 * 60 * 1000;
const IN_FLIGHT = ["CREATED", "ORDERED", "DEBITING", "UNKNOWN"];

/** Whether Saroh's platform key is a test key: its id's prefix only, never the secret. */
const testKey = () =>
    readPlatformSecret(RAZORPAY_KEY_ID)?.startsWith("rzp_test_") === true;

export class DevRenewalDto {
    @IsOptional()
    @IsIn(STREAMS)
    stream?: (typeof STREAMS)[number];

    @IsOptional()
    @IsISO8601({ strict: true })
    asOf?: string;

    @IsOptional()
    @IsIn(STEPS)
    step?: Step;

    @IsString()
    @MinLength(4, { message: "Give a reason for this change" })
    @MaxLength(500)
    reason!: string;
}

export interface DevRenewalAnswer {
    ok: true;
    bill: {
        id: string;
        status: string;
        collectBy: string;
        totalPaise: number;
        payBy: string | null;
        dueAt: string | null;
    } | null;
    charge: {
        status: string;
        debitAfter: string | null;
        providerOrderId: string | null;
    } | null;
    message: string;
}

/**
 * Admin's "Run renewal now (dev)" (billing map U13): one business's renewal
 * as the job would run it, at `asOf`, against Razorpay test mode. In
 * `AdminModule` only when `SAROH_BILLING_DEV_TOOLS=on`, so production (which
 * leaves it unset) has no such route; and every call is refused unless the
 * platform key is a test key. It calls U8's own steps, never a copy:
 * `sweepOne` for SWEEP and LAPSE, PREPARE / DEBIT / `lookChargeOnce` for
 * CHARGE. `asOf` never moves Razorpay's clock.
 */
@AdminRoutes()
export class DevRenewalController {
    private readonly logger = new Logger(DevRenewalController.name);

    constructor(
        private readonly renewals: RenewalSweepHandler,
        private readonly charges: RenewalChargeHandler,
        private readonly audit: AdminAuditService,
    ) {}

    /**
     * Whether admin shows the dialog: the route exists only when the switch
     * is on (else 404), and it says true only with a test key.
     */
    @Get("dev/billing/tools")
    @RequireAdminPermission(AdminPermission.SarohBillingAct)
    devTools(): { devTools: boolean } {
        return { devTools: testKey() };
    }

    @Post("dev/billing/organizations/:organizationId/renewal")
    @RequireAdminPermission(AdminPermission.SarohBillingAct)
    async runRenewal(
        @PlatformAdminContext() staff: PlatformAdminInfo,
        @Param("organizationId") organizationId: string,
        @Body() dto: DevRenewalDto,
    ): Promise<DevRenewalAnswer> {
        return this.run(staff, organizationId, dto, new Date());
    }

    async run(
        staff: PlatformAdminInfo,
        organizationId: string,
        dto: DevRenewalDto,
        now: Date,
    ): Promise<DevRenewalAnswer> {
        assertSarohBillingActor(staff);
        if (!testKey()) {
            throw new ForbiddenException("Dev tools need a Razorpay test key");
        }
        // No assertNotOwnBusiness: the owner walks their own test business.
        const reason = requireReason(dto.reason);
        const asOf = dto.asOf ? new Date(dto.asOf) : now;
        if (Math.abs(asOf.getTime() - now.getTime()) > AS_OF_LIMIT_MS) {
            throw new BadRequestException("Pick a time within the next year.");
        }
        const sub = await prisma.subscription.findUnique({
            where: { organizationId },
            select: { collection: true, providerSubscriptionId: true },
        });
        if (!sub) throw new NotFoundException("Business not found");
        if (collectionOf(sub) !== "TOKENS") {
            throw new ConflictException(
                "This business isn't billed by Saroh's autopay.",
            );
        }
        const steps: readonly Step[] = dto.step ? [dto.step] : STEPS;
        const stream = dto.stream ?? "PLAN";
        // Before U8's first write; its steps open their own transactions.
        await this.audit.write(prisma, {
            actorUserId: staff.userId,
            permission: AdminPermission.SarohBillingAct,
            action: "billing.dev.renewal.run",
            targetType: "organization",
            targetId: organizationId,
            organizationId,
            reason,
            outcome: AdminAuditOutcome.Success,
            metadata: {
                step: dto.step ?? "ALL",
                stream,
                asOf: asOf.toISOString(),
            },
        });
        this.logger.log(
            `billing_dev_renewal org=${organizationId} step=${dto.step ?? "ALL"} asOf=${asOf.toISOString()}`,
        );

        const messages: string[] = [];
        for (const step of steps) {
            const before = await this.latestBill(organizationId, stream);
            if (step === "CHARGE") {
                messages.push(await this.charge(before?.id ?? null, asOf));
                continue;
            }
            await this.renewals.sweepOne(organizationId, asOf);
            const after = await this.latestBill(organizationId, stream);
            if (step === "SWEEP") {
                messages.push(
                    !after
                        ? "Nothing to freeze yet."
                        : after.id === before?.id
                          ? `Bill already frozen for ${istDayOf(renewalAtOf(after))}.`
                          : `Bill frozen for ${istDayOf(renewalAtOf(after))}.`,
                );
            } else if (after?.status === "LAPSED") {
                messages.push(
                    before?.id === after.id && before.status === "LAPSED"
                        ? "Already moved to Free."
                        : "Moved to Free.",
                );
            } else {
                messages.push("Nothing to lapse yet.");
            }
        }

        const bill = await this.latestBill(organizationId, stream);
        const charge = bill
            ? await prisma.sarohCharge.findFirst({
                  where: { billId: bill.id, kind: "RENEWAL_DEBIT" },
                  orderBy: { attempt: "desc" },
                  select: {
                      status: true,
                      debitAfter: true,
                      providerOrderId: true,
                  },
              })
            : null;
        return {
            ok: true,
            bill: bill && {
                id: bill.id,
                status: bill.status,
                collectBy: bill.collectBy,
                totalPaise: bill.totalPaise,
                payBy: bill.payBy?.toISOString() ?? null,
                dueAt: bill.dueAt?.toISOString() ?? null,
            },
            charge: charge && {
                status: charge.status,
                debitAfter: charge.debitAfter?.toISOString() ?? null,
                providerOrderId: charge.providerOrderId,
            },
            message: messages.join(" "),
        };
    }

    /** The business's latest renewal bill on the stream. */
    private latestBill(organizationId: string, stream: string) {
        return prisma.sarohBill.findFirst({
            where: { organizationId, stream, kind: "RENEWAL" },
            orderBy: { cycleStart: "desc" },
            select: {
                id: true,
                status: true,
                collectBy: true,
                totalPaise: true,
                payBy: true,
                dueAt: true,
                cycleStart: true,
            },
        });
    }

    /** U8's PREPARE, then DEBIT once `asOf` reaches `debitAfter`, then LOOK. */
    private async charge(billId: string | null, asOf: Date): Promise<string> {
        const read = () =>
            billId
                ? prisma.sarohCharge.findFirst({
                      where: {
                          billId,
                          kind: "RENEWAL_DEBIT",
                          status: { in: IN_FLIGHT },
                      },
                      orderBy: { attempt: "desc" },
                      select: { id: true, status: true, debitAfter: true },
                  })
                : null;
        let charge = await read();
        if (!charge) return "No charge to make yet.";
        if (charge.status === "CREATED") {
            await this.charges.prepare(charge.id, asOf);
            charge = await read();
        }
        if (charge?.status === "ORDERED") {
            if (charge.debitAfter && charge.debitAfter > asOf) {
                return `Razorpay won't debit before ${charge.debitAfter.toISOString()}.`;
            }
            await this.charges.debit(charge.id, asOf);
            charge = await read();
            // Razorpay answered "not yet" (its own clock, not `asOf`).
            if (charge?.status === "ORDERED") {
                return `Razorpay won't debit before ${charge.debitAfter?.toISOString() ?? "its notice clears"}.`;
            }
        }
        if (charge?.status === "DEBITING" || charge?.status === "UNKNOWN") {
            await this.charges.lookChargeOnce(charge.id, asOf);
        }
        const done = billId
            ? await prisma.sarohCharge.findFirst({
                  where: { billId, kind: "RENEWAL_DEBIT" },
                  orderBy: { attempt: "desc" },
                  select: { status: true },
              })
            : null;
        if (done?.status === "DEBITING" || done?.status === "CAPTURED") {
            return "Charged; the invoice follows when Razorpay confirms.";
        }
        return `The charge is ${done?.status.toLowerCase() ?? "gone"}.`;
    }
}
