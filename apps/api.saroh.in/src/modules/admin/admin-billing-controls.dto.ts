import { Transform, Type } from "class-transformer";
import {
    IsIn,
    IsInt,
    IsOptional,
    IsString,
    Matches,
    Max,
    MaxLength,
    Min,
} from "class-validator";

import { OperatorReasonDto } from "./dto";

const trim = ({ value }: { value: unknown }) =>
    typeof value === "string" ? value.trim() : value;

export const ACTION_STATES = ["open", "resolved"] as const;
export type ActionState = (typeof ACTION_STATES)[number];

/** Admin › Billing › Needs action (DEC-166): open or resolved, a page. */
export class ListBillingActionsDto {
    @IsOptional()
    @IsIn(ACTION_STATES)
    state?: ActionState;

    /** Billing's one search (R25): a business, or a provider id. */
    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(120)
    q?: string;

    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(100_000)
    page?: number;
}

export const EVENT_FILTERS = ["not-applied", "no-business"] as const;
export type EventFilter = (typeof EVENT_FILTERS)[number];

/** Admin › Billing › Provider events (DEC-166). */
export class ListProviderEventsDto {
    @IsOptional()
    @IsIn(EVENT_FILTERS)
    filter?: EventFilter;

    /** Billing's one search (R25): a business, a provider id or an event's id. */
    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(120)
    q?: string;

    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(100_000)
    page?: number;
}

/**
 * A refund the owner made by hand in Razorpay, recorded against a Saroh
 * invoice (DEC-166): its payment, the refund's id and what it gave back.
 */
export class RecordRefundDto extends OperatorReasonDto {
    @Transform(trim)
    @Matches(/^pay_[A-Za-z0-9]{6,40}$/, {
        message: "A Razorpay payment id looks like pay_…",
    })
    providerPaymentId!: string;

    @Transform(trim)
    @Matches(/^rfnd_[A-Za-z0-9]{6,40}$/, {
        message: "A Razorpay refund id looks like rfnd_…",
    })
    providerRefundId!: string;

    @Type(() => Number)
    @IsInt({ message: "The amount is in paise, a whole number" })
    @Min(1)
    @Max(100_000_000)
    amountPaise!: number;
}

export const ADJUSTMENT_DIRECTIONS = ["CREDIT", "CHARGE"] as const;

/**
 * A one-time credit or charge on the business's next Saroh bill (billing
 * map U10, R11): which, how much in the edition's minor units, and why.
 * No line text: the business sees a fixed "Credit from Saroh" or "Charge
 * from Saroh".
 */
export class AdjustmentDto extends OperatorReasonDto {
    @IsIn(ADJUSTMENT_DIRECTIONS)
    direction!: (typeof ADJUSTMENT_DIRECTIONS)[number];

    @Type(() => Number)
    @IsInt({ message: "The amount is in paise, a whole number" })
    @Min(1)
    @Max(10_000_000)
    amountPaise!: number;
}

/** Withdraw an adjustment: a reason only. */
export class CancelAdjustmentDto extends OperatorReasonDto {}
