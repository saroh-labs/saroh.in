/**
 * The plan-change rule (pricing catalogue U15): which kind of change, and
 * every amount, from the plan rows alone. Made-up prices (111, 222, 333
 * rupees in paise) — never a real plan.
 */
import { gstPaise, parseCatalog, withGstPaise } from "@saroh/pricing-catalog";

import type { QuotePlanRow, QuoteSubscription } from "./checkout-quote";
import {
    couponMonthPaise,
    prorateDifferencePaise,
    quoteChange,
    yearlyOfferRegular,
} from "./checkout-quote";
import { moveReadiness } from "./plan-moves";

const row = (
    id: string,
    priceCents: number,
    interval = "month",
    key = `catalog.${id.split("@")[0]}`,
): QuotePlanRow => ({ id, key, version: 1, interval, priceCents });

const FREE = row("free@1", 0);
const A = row("a@1", 11_100);
const B = row("b@1", 22_200);
const C = row("c@1", 33_300);
const B_YEAR = row("b-year@1", 222_000, "year", "catalog.b");

const NOW = new Date("2026-03-11T00:00:00Z");
// The period is 21 Feb → 21 Mar (28 days); on 11 Mar, 10 are left.
const END = new Date("2026-03-21T00:00:00Z");

function sub(over: Partial<QuoteSubscription> = {}): QuoteSubscription {
    return {
        status: "ACTIVE",
        provider: "RAZORPAY",
        providerSubscriptionId: "sub_1",
        collection: null,
        currentPeriodEnd: END,
        pendingPlanId: null,
        pendingFrom: null,
        plan: B,
        ...over,
    };
}

describe("quoteChange", () => {
    it("is NONE for the plan it's on", () => {
        expect(
            quoteChange({ subscription: sub(), target: B, now: NOW }).kind,
        ).toBe("NONE");
    });

    it("prices the recurring charge with GST from the row, never anything else", () => {
        const q = quoteChange({ subscription: null, target: C, now: NOW });
        expect(q).toMatchObject({
            kind: "NEW",
            pricePaise: 33_300,
            gstPaise: gstPaise(33_300),
            totalPaise: 33_300 + gstPaise(33_300),
            chargeNowPaise: 0,
            startAt: null,
        });
    });

    it("from Free, a cancelled plan, or one not billed through the provider is NEW", () => {
        const fromFree = sub({
            plan: FREE,
            provider: null,
            providerSubscriptionId: null,
            currentPeriodEnd: null,
        });
        expect(
            quoteChange({ subscription: fromFree, target: B, now: NOW }).kind,
        ).toBe("NEW");
        expect(
            quoteChange({
                subscription: sub({ status: "CANCELLED" }),
                target: C,
                now: NOW,
            }).kind,
        ).toBe("NEW");
        expect(
            quoteChange({
                subscription: sub({
                    plan: row("legacy", 9_900, "month", "business"),
                }),
                target: C,
                now: NOW,
            }).kind,
        ).toBe("NEW");
    });

    it("a pricier plan mid-period is an UPGRADE: the difference for what's left, plan charges from the period's end", () => {
        const q = quoteChange({ subscription: sub(), target: C, now: NOW });
        // Feb 21 → Mar 21 is 28 days; 10 are left.
        const diff = Math.round(((33_300 - 22_200) * 10) / 28);
        expect(q).toMatchObject({
            kind: "UPGRADE",
            chargeNowPaise: diff,
            chargeNowGstPaise: gstPaise(diff),
            chargeNowTotalPaise: diff + gstPaise(diff),
            startAt: END,
            effectiveAt: null,
        });
    });

    it("a cheaper plan, or the other cycle, is SCHEDULED for the period's end", () => {
        const down = quoteChange({
            subscription: sub({ plan: C }),
            target: B,
            now: NOW,
        });
        expect(down).toMatchObject({
            kind: "SCHEDULED",
            startAt: END,
            effectiveAt: END,
            chargeNowPaise: 0,
        });
        expect(
            quoteChange({ subscription: sub(), target: B_YEAR, now: NOW }).kind,
        ).toBe("SCHEDULED");
    });

    it("the plan a move is taking it to is SCHEDULED for the move's date (authorise again, OQ-6)", () => {
        const from = new Date("2026-04-21T00:00:00Z");
        const target = { ...B, id: "b@2", version: 2, priceCents: 23_400 };
        const q = quoteChange({
            subscription: sub({ pendingPlanId: "b@2", pendingFrom: from }),
            target,
            now: NOW,
        });
        expect(q).toMatchObject({ kind: "SCHEDULED", startAt: from });
    });

    it("to a free plan: at the period's end when paid at the provider, else now", () => {
        expect(
            quoteChange({ subscription: sub(), target: FREE, now: NOW }),
        ).toMatchObject({ kind: "TO_FREE", effectiveAt: END });
        expect(
            quoteChange({
                subscription: sub({
                    provider: null,
                    providerSubscriptionId: null,
                }),
                target: FREE,
                now: NOW,
            }),
        ).toMatchObject({ kind: "TO_FREE", effectiveAt: NOW });
    });
});

describe("how many charges the autopay covers (DEC-161)", () => {
    it("is the target version's setting, 12 when unset; one for a year paid once", () => {
        expect(
            quoteChange({ subscription: null, target: C, now: NOW })
                .termCharges,
        ).toBe(12);
        expect(
            quoteChange({
                subscription: null,
                target: C,
                now: NOW,
                autopayCharges: 60,
            }).termCharges,
        ).toBe(60);
        expect(
            quoteChange({
                subscription: null,
                target: B_YEAR,
                now: NOW,
                autopayCharges: 60,
            }).termCharges,
        ).toBe(1);
        expect(
            quoteChange({
                subscription: sub(),
                target: FREE,
                now: NOW,
                autopayCharges: 60,
            }).termCharges,
        ).toBe(0);
    });
});

describe("during the first month (DEC-159)", () => {
    const trialing = sub({ status: "TRIALING" });

    it("a dearer plan starts today at its full price: the month ends, nothing of it carries over", () => {
        const q = quoteChange({ subscription: trialing, target: C, now: NOW });
        expect(q).toMatchObject({
            kind: "NEW",
            firstMonth: "NOW",
            startAt: null,
            effectiveAt: null,
            trialEndsAt: null,
            // No first-month amount, no difference: the plan's own charge.
            chargeNowPaise: 0,
            firstChargePaise: 33_300,
            payNowTotalPaise: withGstPaise(33_300),
            mandateCheck: "PAID",
            payment: "AUTOPAY",
            termCharges: 12,
        });
    });

    it("the dearer plan's own first-month offer never applies: the business used its one", () => {
        const q = quoteChange({
            subscription: trialing,
            target: C,
            now: NOW,
            // The service passes none after a trial; the rule holds anyway.
            trialDays: 30,
            trialFirstPaise: 700,
        });
        expect(q).toMatchObject({
            kind: "NEW",
            payNowTotalPaise: withGstPaise(33_300),
        });
    });

    it("a cheaper plan waits for the month's end: authorised now, nothing owed today", () => {
        const q = quoteChange({ subscription: trialing, target: A, now: NOW });
        expect(q).toMatchObject({
            kind: "SCHEDULED",
            firstMonth: "AT_END",
            startAt: END,
            effectiveAt: END,
            chargeNowPaise: 0,
            payNowTotalPaise: 0,
            mandateCheck: "REFUNDED",
            firstChargePaise: 11_100,
        });
    });

    it("a plan at the same price is not a move up: it waits too", () => {
        const twin = row("twin@1", B.priceCents);
        expect(
            quoteChange({ subscription: trialing, target: twin, now: NOW }),
        ).toMatchObject({
            kind: "SCHEDULED",
            firstMonth: "AT_END",
            startAt: END,
            payNowTotalPaise: 0,
        });
    });

    it("Free, or cancelling, runs to the month's end and charges nothing more", () => {
        expect(
            quoteChange({ subscription: trialing, target: FREE, now: NOW }),
        ).toMatchObject({
            kind: "TO_FREE",
            firstMonth: "AT_END",
            effectiveAt: END,
            payNowTotalPaise: 0,
            mandateCheck: "NONE",
        });
    });

    it("a month that is over, or one not at the provider, is no first month", () => {
        const over = sub({ status: "TRIALING", currentPeriodEnd: NOW });
        expect(
            quoteChange({ subscription: over, target: FREE, now: NOW }),
        ).toMatchObject({
            kind: "TO_FREE",
            effectiveAt: NOW,
            firstMonth: null,
        });
        expect(
            quoteChange({ subscription: over, target: C, now: NOW }),
        ).toMatchObject({ kind: "NEW", firstMonth: null });
    });

    it("a coupon goes on the dearer plan it starts, never on the plan that waits", () => {
        const coupon = { discountPaise: 5_000, months: 2 };
        expect(
            quoteChange({
                subscription: trialing,
                target: C,
                now: NOW,
                coupon,
            }),
        ).toMatchObject({
            kind: "NEW",
            discountPaise: 5_000,
            discountCharges: 2,
            payNowTotalPaise: withGstPaise(33_300 - 5_000),
        });
        expect(
            quoteChange({
                subscription: trialing,
                target: A,
                now: NOW,
                coupon,
            }),
        ).toMatchObject({
            kind: "SCHEDULED",
            discountPaise: 0,
            discountCharges: 0,
        });
    });

    it("outside a first month nothing changes: an upgrade pays the difference, a downgrade waits for the period's end", () => {
        expect(
            quoteChange({ subscription: sub(), target: C, now: NOW }),
        ).toMatchObject({ kind: "UPGRADE", firstMonth: null, startAt: END });
        expect(
            quoteChange({ subscription: sub(), target: A, now: NOW }),
        ).toMatchObject({
            kind: "SCHEDULED",
            firstMonth: null,
            effectiveAt: END,
        });
        expect(
            quoteChange({ subscription: sub(), target: FREE, now: NOW }),
        ).toMatchObject({
            kind: "TO_FREE",
            firstMonth: null,
            effectiveAt: END,
        });
    });

    it("a plan with no offer, from Free, charges its full first month at once", () => {
        const fromFree = sub({
            plan: FREE,
            provider: null,
            providerSubscriptionId: null,
            currentPeriodEnd: null,
        });
        expect(
            quoteChange({
                subscription: fromFree,
                target: C,
                now: NOW,
                trialDays: null,
                trialFirstPaise: 0,
            }),
        ).toMatchObject({
            kind: "NEW",
            firstMonth: null,
            startAt: null,
            chargeNowPaise: 0,
            payNowTotalPaise: withGstPaise(33_300),
            mandateCheck: "PAID",
        });
    });
});

describe("prorateDifferencePaise", () => {
    it("rounds half-up to the paisa and never charges for a downgrade or a spent period", () => {
        const start = new Date("2026-01-01T00:00:00Z");
        const end = new Date("2026-01-03T00:00:00Z");
        const mid = new Date("2026-01-02T00:00:00Z");
        expect(
            prorateDifferencePaise({
                fromPaise: 0,
                toPaise: 3,
                periodStart: start,
                periodEnd: end,
                now: mid,
            }),
        ).toBe(2); // 1.5 → 2
        expect(
            prorateDifferencePaise({
                fromPaise: 9,
                toPaise: 3,
                periodStart: start,
                periodEnd: end,
                now: mid,
            }),
        ).toBe(0);
        expect(
            prorateDifferencePaise({
                fromPaise: 0,
                toPaise: 300,
                periodStart: start,
                periodEnd: end,
                now: end,
            }),
        ).toBe(0);
        expect(
            prorateDifferencePaise({
                fromPaise: 0,
                toPaise: 300,
                periodStart: start,
                periodEnd: end,
                now: start,
            }),
        ).toBe(300);
    });
});

describe("moveReadiness", () => {
    const PAST = new Date("2026-03-01T00:00:00Z");
    const base = {
        status: "ACTIVE",
        provider: "RAZORPAY",
        providerSubscriptionId: "sub_1",
        cancelAtPeriodEnd: false,
        pendingPlanId: "b@2",
        pendingFrom: PAST,
        plan: B,
        pendingPlan: { ...B, id: "b@2", version: 2 },
    };
    const ready = (
        over: Partial<typeof base> = {},
        scheduledPlanId: string | null = null,
        held: number[] = [],
    ) =>
        moveReadiness({
            subscription: { ...base, ...over },
            scheduledPlanId,
            held: new Set(held),
            now: NOW,
        });

    it("waits for its date and for its version's provider plans", () => {
        expect(ready({ pendingFrom: new Date("2027-01-01T00:00:00Z") })).toBe(
            "not-due",
        );
        expect(ready({}, null, [2])).toBe("held");
        expect(ready({ pendingPlan: null, pendingPlanId: null })).toBe("none");
    });

    it("applies the same amount, anything not billed by the provider, and Free once the provider was told to stop", () => {
        expect(ready()).toBe("ready");
        expect(ready({ provider: null, providerSubscriptionId: null })).toBe(
            "ready",
        );
        expect(
            ready({
                cancelAtPeriodEnd: true,
                pendingPlan: { ...FREE, id: "free@2", version: 2 },
            }),
        ).toBe("ready");
    });

    it("never applies a new amount the business hasn't authorised (OQ-6)", () => {
        const pricier = { ...B, id: "b@2", version: 2, priceCents: 23_400 };
        expect(ready({ pendingPlan: pricier })).toBe("needs-authorisation");
        expect(ready({ pendingPlan: pricier }, "b@2")).toBe("ready");
        expect(
            ready({ pendingPlan: { ...FREE, id: "free@2", version: 2 } }),
        ).toBe("needs-authorisation");
    });
});

describe("offers in the quote (U16)", () => {
    const DAY = 24 * 60 * 60 * 1000;

    it("a paid plan with a trial the business may have is TRIAL: nothing now, the first charge at the trial's end", () => {
        const q = quoteChange({
            subscription: sub({ plan: FREE, provider: null }),
            target: B,
            now: NOW,
            trialDays: 7,
        });
        const ends = new Date(NOW.getTime() + 7 * DAY);
        expect(q).toMatchObject({
            kind: "TRIAL",
            startAt: ends,
            trialEndsAt: ends,
            effectiveAt: null,
            chargeNowPaise: 0,
            firstChargePaise: 22_200,
        });
        // No trial offered (or had already): NEW.
        expect(
            quoteChange({ subscription: null, target: B, now: NOW }).kind,
        ).toBe("NEW");
    });

    it("a trial is never quoted while one runs, whatever the target plan offers (DEC-159)", () => {
        const trialing = sub({ status: "TRIALING" });
        for (const target of [A, C, FREE, B_YEAR]) {
            const q = quoteChange({
                subscription: trialing,
                target,
                now: NOW,
                trialDays: 30,
                trialFirstPaise: 700,
            });
            expect(q.kind).not.toBe("TRIAL");
            expect(q.trialEndsAt).toBeNull();
        }
    });

    it("a monthly coupon comes off each of its months; the provider is told the GST-inclusive difference", () => {
        const q = quoteChange({
            subscription: null,
            target: B,
            now: NOW,
            coupon: { discountPaise: 111, months: 3 },
        });
        expect(q).toMatchObject({
            kind: "NEW",
            discountPaise: 111,
            discountCharges: 3,
            firstChargePaise: 22_089,
            firstChargeGstPaise: gstPaise(22_089),
            firstChargeTotalPaise: 22_089 + gstPaise(22_089),
            discountTotalPaise:
                22_200 + gstPaise(22_200) - (22_089 + gstPaise(22_089)),
            // The recurring charge itself is unchanged.
            pricePaise: 22_200,
        });
    });

    it("a yearly coupon is its months' worth once, off the first yearly charge, never more than it", () => {
        expect(
            quoteChange({
                subscription: null,
                target: B_YEAR,
                now: NOW,
                coupon: { discountPaise: 111, months: 3 },
            }),
        ).toMatchObject({
            discountPaise: 333,
            discountCharges: 1,
            firstChargePaise: 222_000 - 333,
        });
        expect(
            quoteChange({
                subscription: null,
                target: B,
                now: NOW,
                coupon: { discountPaise: 99_999, months: 1 },
            }),
        ).toMatchObject({ discountPaise: 22_200, firstChargePaise: 0 });
    });

    it("a coupon never touches a change that doesn't start a plan", () => {
        expect(
            quoteChange({
                subscription: sub(),
                target: C,
                now: NOW,
                coupon: { discountPaise: 111, months: 3 },
            }),
        ).toMatchObject({
            kind: "UPGRADE",
            discountPaise: 0,
            discountCharges: 0,
            firstChargePaise: 33_300,
        });
    });
});

describe("percent coupons (owner, 18 Nov 2026)", () => {
    const pct = (percentOff: number, months = 3) => ({
        discountPaise: 0,
        months,
        percentOff,
    });

    it("a percent of the monthly price before tax, rounded half up to the paisa", () => {
        // 11,100 × 7% = 777 exactly; 22,250 × 3% = 667.5 → 668; 22,249 ×
        // 3% = 667.47 → 667.
        expect(couponMonthPaise(pct(7), 11_100)).toBe(777);
        expect(couponMonthPaise(pct(3), 22_250)).toBe(668);
        expect(couponMonthPaise(pct(3), 22_249)).toBe(667);
        // An amount coupon is its amount, whatever the price.
        expect(couponMonthPaise({ discountPaise: 111, months: 1 }, 1)).toBe(
            111,
        );
    });

    it("monthly: off each of its months, through the same quote as an amount", () => {
        const q = quoteChange({
            subscription: null,
            target: B,
            now: NOW,
            coupon: pct(15),
        });
        // 22,200 × 15% = 3,330.
        expect(q).toMatchObject({
            kind: "NEW",
            discountPaise: 3_330,
            discountCharges: 3,
            firstChargePaise: 22_200 - 3_330,
            discountTotalPaise:
                withGstPaise(22_200) - withGstPaise(22_200 - 3_330),
        });
        // One coupon, two plans: each its own percent.
        expect(
            quoteChange({
                subscription: null,
                target: C,
                now: NOW,
                coupon: pct(15),
            }).discountPaise,
        ).toBe(4_995);
    });

    it("yearly: its months' worth of the monthly price once, off the first yearly charge, capped", () => {
        expect(
            quoteChange({
                subscription: null,
                target: B_YEAR,
                now: NOW,
                targetMonthlyPaise: 22_200,
                coupon: pct(15),
            }),
        ).toMatchObject({
            discountPaise: 3 * 3_330,
            discountCharges: 1,
            firstChargePaise: 222_000 - 3 * 3_330,
        });
        // Never more than the yearly charge.
        expect(
            quoteChange({
                subscription: null,
                target: B_YEAR,
                now: NOW,
                targetMonthlyPaise: 22_200,
                coupon: pct(90, 36),
            }),
        ).toMatchObject({ discountPaise: 222_000, firstChargePaise: 0 });
        // Without the monthly price, a twelfth of the year (rounded up).
        expect(
            quoteChange({
                subscription: null,
                target: B_YEAR,
                now: NOW,
                coupon: pct(10, 1),
            }).discountPaise,
        ).toBe(1_850);
    });
});

describe("how it's paid (DEC-093)", () => {
    const DAY = 24 * 60 * 60 * 1000;
    const C_YEAR = row("c-year@1", 333_000, "year", "catalog.c");
    const fromFree = sub({
        plan: FREE,
        provider: null,
        providerSubscriptionId: null,
        currentPeriodEnd: null,
    });

    it("monthly is autopay for 12 charges; the first charge is the mandate's payment", () => {
        expect(
            quoteChange({ subscription: fromFree, target: B, now: NOW }),
        ).toMatchObject({
            kind: "NEW",
            payment: "AUTOPAY",
            termCharges: 12,
            payNowTotalPaise: 22_200 + gstPaise(22_200),
            mandateCheck: "PAID",
        });
    });

    it("a nominal first month is taken now, GST added, and is the mandate's payment", () => {
        const q = quoteChange({
            subscription: fromFree,
            target: B,
            now: NOW,
            trialDays: 30,
            trialFirstPaise: 700,
        });
        expect(q).toMatchObject({
            kind: "TRIAL",
            chargeNowPaise: 700,
            chargeNowGstPaise: gstPaise(700),
            chargeNowTotalPaise: 700 + gstPaise(700),
            payNowTotalPaise: 700 + gstPaise(700),
            mandateCheck: "PAID",
            trialEndsAt: new Date(NOW.getTime() + 30 * DAY),
        });
    });

    it("free first days owe nothing now: the provider's check is refunded", () => {
        expect(
            quoteChange({
                subscription: fromFree,
                target: B,
                now: NOW,
                trialDays: 30,
            }),
        ).toMatchObject({
            kind: "TRIAL",
            payNowTotalPaise: 0,
            mandateCheck: "REFUNDED",
        });
        // A scheduled change, authorised now, owes nothing now either.
        expect(
            quoteChange({
                subscription: sub({ plan: C }),
                target: B,
                now: NOW,
            }),
        ).toMatchObject({ kind: "SCHEDULED", mandateCheck: "REFUNDED" });
    });

    it("never charges more for the first month than a month", () => {
        expect(
            quoteChange({
                subscription: fromFree,
                target: B,
                now: NOW,
                trialDays: 30,
                trialFirstPaise: 99_999_999,
            }).chargeNowPaise,
        ).toBe(22_200);
    });

    it("yearly is one payment, never autopay, and never a trial", () => {
        const q = quoteChange({
            subscription: fromFree,
            target: B_YEAR,
            now: NOW,
            trialDays: 30,
            trialFirstPaise: 700,
            coupon: { discountPaise: 111, months: 1 },
        });
        expect(q).toMatchObject({
            kind: "NEW",
            payment: "ONE_TIME",
            termCharges: 1,
            mandateCheck: "NONE",
            payNowTotalPaise: withGstPaise(222_000 - 111),
        });
    });

    it("yearly from monthly is paid now for a year that starts at the period's end", () => {
        expect(
            quoteChange({ subscription: sub(), target: B_YEAR, now: NOW }),
        ).toMatchObject({
            kind: "SCHEDULED",
            startAt: END,
            payment: "ONE_TIME",
            payNowTotalPaise: withGstPaise(222_000),
        });
    });

    it("a pricier year mid-year pays the difference now, once", () => {
        const yearEnd = new Date(NOW.getTime() + 100 * DAY);
        const q = quoteChange({
            subscription: sub({ plan: B_YEAR, currentPeriodEnd: yearEnd }),
            target: C_YEAR,
            now: NOW,
        });
        expect(q.kind).toBe("UPGRADE");
        expect(q.payment).toBe("ONE_TIME");
        expect(q.payNowTotalPaise).toBe(q.chargeNowTotalPaise);
        expect(q.chargeNowPaise).toBeGreaterThan(0);
    });

    it("yearly during the first month: a dearer plan's year starts now; the same plan's waits for the month's end", () => {
        const trialing = sub({ status: "TRIALING" });
        // The plan it's on, billed yearly: not a move up.
        const same = quoteChange({
            subscription: trialing,
            target: B_YEAR,
            now: NOW,
            targetMonthlyPaise: B.priceCents,
        });
        expect(same).toMatchObject({
            kind: "SCHEDULED",
            payment: "ONE_TIME",
            startAt: END,
            effectiveAt: END,
            firstMonth: "AT_END",
            payNowTotalPaise: withGstPaise(B_YEAR.priceCents),
        });
        const dearer = quoteChange({
            subscription: trialing,
            target: C_YEAR,
            now: NOW,
            targetMonthlyPaise: C.priceCents,
        });
        expect(dearer).toMatchObject({
            kind: "NEW",
            payment: "ONE_TIME",
            startAt: null,
            effectiveAt: null,
            firstMonth: "NOW",
            payNowTotalPaise: withGstPaise(C_YEAR.priceCents),
        });
        // Not told what the plan costs a month: a twelfth of the year.
        expect(
            quoteChange({ subscription: trialing, target: B_YEAR, now: NOW })
                .kind,
        ).toBe("SCHEDULED");
        expect(
            quoteChange({ subscription: trialing, target: C_YEAR, now: NOW })
                .kind,
        ).toBe("NEW");
    });

    it("the plan it's on is a renewal from its term's end, inside the last 30 days only", () => {
        const soon = new Date(NOW.getTime() + 10 * DAY);
        expect(
            quoteChange({
                subscription: sub(),
                target: B,
                now: NOW,
                termEndsAt: soon,
            }),
        ).toMatchObject({
            kind: "RENEW",
            startAt: soon,
            effectiveAt: soon,
            payment: "AUTOPAY",
            termCharges: 12,
            mandateCheck: "REFUNDED",
        });
        // At today's price: a later version's row of the same plan.
        expect(
            quoteChange({
                subscription: sub(),
                target: { ...B, id: "b@2", version: 2, priceCents: 23_300 },
                now: NOW,
                termEndsAt: soon,
            }),
        ).toMatchObject({ kind: "RENEW", pricePaise: 23_300 });
        const later = new Date(NOW.getTime() + 60 * DAY);
        expect(
            quoteChange({
                subscription: sub(),
                target: B,
                now: NOW,
                termEndsAt: later,
            }).kind,
        ).toBe("NONE");
        // A year paid once renews as one payment for the next year.
        expect(
            quoteChange({
                subscription: sub({ plan: B_YEAR }),
                target: B_YEAR,
                now: NOW,
                termEndsAt: soon,
            }),
        ).toMatchObject({
            kind: "RENEW",
            payment: "ONE_TIME",
            payNowTotalPaise: withGstPaise(222_000),
        });
    });
});

describe("a yearly offer price (DEC-239)", () => {
    // Made up: a plan at 222 a month, its year paying for 10 months, and a
    // yearly offer of 1,777 the plan row was written at.
    const catalog = (offer?: number) =>
        parseCatalog({
            plans: [
                {
                    id: "b",
                    name: "Plan B",
                    pricePaise: 22_200,
                    yearlyOfferPaise: offer,
                },
            ],
            groups: [],
            modules: [],
            yearly: { on: true, paid: 10 },
            gst: { show: "excl" },
        });
    const OFFER_YEAR = row("b-year@2", 177_700, "year", "catalog.b");

    it("is the regular year only for a yearly row charged at its offer", () => {
        expect(yearlyOfferRegular(catalog(177_700), "b", OFFER_YEAR)).toBe(
            222_000,
        );
        expect(yearlyOfferRegular(catalog(), "b", B_YEAR)).toBeNull();
        expect(yearlyOfferRegular(catalog(177_700), "b", B)).toBeNull();
        expect(yearlyOfferRegular(null, "b", OFFER_YEAR)).toBeNull();
    });

    it("charges the offer and carries the regular price to strike", () => {
        const q = quoteChange({
            subscription: null,
            target: OFFER_YEAR,
            now: NOW,
            regularPaise: 222_000,
        });
        expect(q).toMatchObject({
            kind: "NEW",
            pricePaise: 177_700,
            regularPricePaise: 222_000,
            payNowTotalPaise: withGstPaise(177_700),
            discountPaise: 0,
        });
        expect(
            quoteChange({ subscription: null, target: B_YEAR, now: NOW })
                .regularPricePaise,
        ).toBeNull();
    });
});
