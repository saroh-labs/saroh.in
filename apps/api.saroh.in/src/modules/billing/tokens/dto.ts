import {
    IsBoolean,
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

/** `POST …/billing/bills/:billId/pay` (billing map U8): the bill, by id. */
export class PayBillParams {
    @IsString()
    @Matches(/^c[a-z0-9]{20,32}$/, { message: "billId isn't a bill" })
    billId!: string;
}

/**
 * Pay now's body: never an amount (the bill's frozen total is paid).
 * `setUpAutopay`: pay and set up autopay in one step (U11's "Pay and set up
 * autopay").
 */
export class PayBillDto {
    @IsOptional()
    @IsBoolean()
    setUpAutopay?: boolean;

    @IsOptional()
    @IsIn(["UPI", "CARD"], { message: "method must be UPI or CARD" })
    method?: "UPI" | "CARD";
}

/** A bill's public pay link: the token alone (base64url, 32 bytes). */
export class PublicPayParams {
    @IsString()
    @Matches(/^[A-Za-z0-9_-]{43}$/, { message: "That link isn't one of ours." })
    token!: string;
}

/** What Razorpay's window handed back on a public pay link. */
export class PublicPayConfirmDto {
    @IsString()
    @MaxLength(48)
    @Matches(/^pay_[A-Za-z0-9]{1,40}$/)
    razorpay_payment_id!: string;

    @IsString()
    @MaxLength(48)
    @Matches(/^order_[A-Za-z0-9]{1,40}$/)
    razorpay_order_id!: string;

    @IsString()
    @MaxLength(64)
    @Matches(/^[a-f0-9]{64}$/i)
    razorpay_signature!: string;
}

/** `POST …/billing/autopay/off`: no body; the confirm words are on screen. */
export class TurnOffAutopayDto {}
