import {
    IsIn,
    IsOptional,
    IsString,
    Matches,
    MaxLength,
} from "class-validator";

/**
 * `POST …/billing/checkout/confirm` (billing map U7): what Razorpay's
 * window handed back, every field optional. Never an amount: the payment
 * is read from Razorpay and checked against the frozen bill.
 */
export class ConfirmCheckoutDto {
    @IsOptional()
    @IsString()
    @MaxLength(48)
    @Matches(/^order_[A-Za-z0-9]{1,40}$/)
    razorpay_order_id?: string;

    @IsOptional()
    @IsString()
    @MaxLength(48)
    @Matches(/^pay_[A-Za-z0-9]{1,40}$/)
    razorpay_payment_id?: string;

    @IsOptional()
    @IsString()
    @MaxLength(64)
    @Matches(/^[a-f0-9]{64}$/i)
    razorpay_signature?: string;
}

/**
 * `POST …/billing/autopay/set-up` (billing map U16): how the business
 * approves its next bills. Nothing else, never an amount: the limit is the
 * next bill's autopay step, worked out by Saroh.
 */
export class SetUpAutopayDto {
    @IsIn(["UPI", "CARD"], { message: "method must be UPI or CARD" })
    method!: "UPI" | "CARD";
}
