import { autopayState } from "./autopay-state";

const RENEWAL = new Date("2030-07-16T00:00:00Z");
const token = (
    over: Partial<{
        status: string;
        maxAmountPaise: number;
        expiresAt: Date | null;
    }> = {},
) => ({
    status: "ACTIVE",
    maxAmountPaise: 20_000,
    expiresAt: null,
    ...over,
});
const base = {
    current: token(),
    setup: null,
    nextBillTotalPaise: 13_098,
    renewalAt: RENEWAL,
};

describe("autopayState", () => {
    it("is SETTING_UP with no current token and a setup PENDING", () => {
        expect(
            autopayState({
                ...base,
                current: null,
                setup: { status: "PENDING" },
            }),
        ).toEqual({ state: "SETTING_UP", canCharge: false, replacing: false });
    });

    it("is OFF with no current token", () => {
        expect(autopayState({ ...base, current: null })).toEqual({
            state: "OFF",
            canCharge: false,
            replacing: false,
        });
        expect(
            autopayState({
                ...base,
                current: null,
                setup: { status: "FAILED" },
            }).state,
        ).toBe("OFF");
    });

    it("is PAUSED for a paused token, before its expiry or the bill", () => {
        expect(
            autopayState({
                ...base,
                current: token({
                    status: "PAUSED",
                    expiresAt: RENEWAL,
                    maxAmountPaise: 1,
                }),
            }).state,
        ).toBe("PAUSED");
    });

    it("is EXPIRES_BEFORE_RENEWAL when the token expires at or before the renewal, before the bill", () => {
        expect(
            autopayState({
                ...base,
                current: token({ expiresAt: RENEWAL, maxAmountPaise: 1 }),
            }).state,
        ).toBe("EXPIRES_BEFORE_RENEWAL");
        expect(
            autopayState({
                ...base,
                current: token({
                    expiresAt: new Date(RENEWAL.getTime() + 1),
                }),
            }).state,
        ).toBe("ON");
    });

    it("is BELOW_BILL when the next bill is above the token's limit", () => {
        expect(autopayState({ ...base, nextBillTotalPaise: 20_001 })).toEqual({
            state: "BELOW_BILL",
            canCharge: false,
            replacing: false,
        });
        expect(
            autopayState({ ...base, nextBillTotalPaise: 20_000 }).state,
        ).toBe("ON");
    });

    it("is ON otherwise, and can charge", () => {
        expect(autopayState(base)).toEqual({
            state: "ON",
            canCharge: true,
            replacing: false,
        });
        expect(
            autopayState({
                ...base,
                nextBillTotalPaise: null,
                renewalAt: null,
            }),
        ).toMatchObject({ state: "ON", canCharge: true });
    });

    it("is replacing while a setup is PENDING beside a current token", () => {
        expect(autopayState({ ...base, setup: { status: "PENDING" } })).toEqual(
            { state: "ON", canCharge: true, replacing: true },
        );
        expect(
            autopayState({
                ...base,
                current: token({ status: "PAUSED" }),
                setup: { status: "PENDING" },
            }),
        ).toEqual({ state: "PAUSED", canCharge: false, replacing: true });
    });
});
