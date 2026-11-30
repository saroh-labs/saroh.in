/**
 * Whether autopay can take the next bill (billing map U5), from the current
 * token, a setup in progress and the bill. Pure: the caller reads the token
 * from the provider first when the plan says so.
 */

export type AutopayStateName =
    | "SETTING_UP"
    | "OFF"
    | "PAUSED"
    | "EXPIRES_BEFORE_RENEWAL"
    | "BELOW_BILL"
    | "ON";

export interface AutopayState {
    state: AutopayStateName;
    canCharge: boolean;
    /** A setup is PENDING while a current token exists. */
    replacing: boolean;
}

export function autopayState(input: {
    /** The `isCurrent` token. */
    current: {
        status: string;
        maxAmountPaise: number;
        expiresAt: Date | null;
    } | null;
    /** The PENDING token, if any. */
    setup: { status: string } | null;
    nextBillTotalPaise: number | null;
    renewalAt: Date | null;
}): AutopayState {
    const { current, nextBillTotalPaise, renewalAt } = input;
    const settingUp = input.setup?.status === "PENDING";
    const replacing = settingUp && current !== null;
    const off = (state: AutopayStateName): AutopayState => ({
        state,
        canCharge: false,
        replacing,
    });

    if (!current) return off(settingUp ? "SETTING_UP" : "OFF");
    if (current.status === "PAUSED") return off("PAUSED");
    if (
        current.expiresAt &&
        renewalAt &&
        current.expiresAt.getTime() <= renewalAt.getTime()
    ) {
        return off("EXPIRES_BEFORE_RENEWAL");
    }
    if (
        nextBillTotalPaise !== null &&
        nextBillTotalPaise > current.maxAmountPaise
    ) {
        return off("BELOW_BILL");
    }
    return { state: "ON", canCharge: true, replacing };
}
