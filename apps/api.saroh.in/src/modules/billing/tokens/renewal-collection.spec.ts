import { sampleBill } from "../../../../test/fixtures/token-bills";
import { istStartOf } from "../bill-dates";
import type { PeriodBill } from "../period-bill";
import type { AutopayState, AutopayStateName } from "./autopay-state";
import { chooseRenewalCollection } from "./renewal-collection";

const RENEWAL = istStartOf("2030-07-16");
const DUE = new Date(RENEWAL.getTime() + 7 * 24 * 60 * 60 * 1000);
const bill = sampleBill({ cycleStart: "2030-07-16" });
const withReason = (reason: PeriodBill["autopay"]["reason"]): PeriodBill => ({
    ...bill,
    autopay: { eligible: false, limitStepPaise: null, reason },
});
const state = (s: AutopayStateName): AutopayState => ({
    state: s,
    canCharge: s === "ON",
    replacing: false,
});
const choose = (
    over: Partial<Parameters<typeof chooseRenewalCollection>[0]> = {},
) =>
    chooseRenewalCollection({
        bill,
        autopay: state("ON"),
        chargesOn: true,
        currentMandateId: "m1",
        renewalAt: RENEWAL,
        ...over,
    });
const link = (payLinkReason: string) => ({
    collectBy: "PAY_LINK",
    payLinkReason,
    payBy: RENEWAL,
    dueAt: DUE,
});

describe("chooseRenewalCollection (billing map U8)", () => {
    it.each([
        ["NOT_INR", "GLOBAL"],
        ["YEARLY", "YEARLY"],
        ["ABOVE_TOP_STEP", "ABOVE_TOP_STEP"],
        ["NO_STEPS", "AUTOPAY_OFF"],
    ] as const)(
        "rows 1-4: the bill's autopay reason %s is a bill to pay %s, whatever the token",
        (reason, payLinkReason) => {
            expect(choose({ bill: withReason(reason) })).toEqual(
                link(payLinkReason),
            );
        },
    );

    it("row 5: a token ON with the charges flag off is KILL_SWITCH", () => {
        expect(choose({ chargesOn: false })).toEqual(link("KILL_SWITCH"));
    });

    it("row 6: a token ON is AUTOPAY on that token, the charge deferred to T-2, no dates", () => {
        expect(choose()).toEqual({
            collectBy: "AUTOPAY",
            mandateId: "m1",
            payBy: null,
            dueAt: null,
            deferCharge: true,
        });
    });

    it("row 7: a token whose max is below the bill is ABOVE_TOKEN", () => {
        expect(choose({ autopay: state("BELOW_BILL") })).toEqual(
            link("ABOVE_TOKEN"),
        );
    });

    it.each(["OFF", "PAUSED", "SETTING_UP", "EXPIRES_BEFORE_RENEWAL"] as const)(
        "row 8: %s is AUTOPAY_OFF",
        (s) => {
            expect(
                choose({ autopay: state(s), currentMandateId: null }),
            ).toEqual(link("AUTOPAY_OFF"));
        },
    );

    it("the flag off never turns a token that is off into KILL_SWITCH", () => {
        expect(choose({ autopay: state("OFF"), chargesOn: false })).toEqual(
            link("AUTOPAY_OFF"),
        );
    });
});
