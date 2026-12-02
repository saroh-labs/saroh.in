/**
 * `periodBill` against the sample catalogue (billing map U4): the AE shapes
 * with the sample figures of U3's spec, then every rule and error. Made-up
 * figures only; real ones never enter the repo.
 */
import {
    sampleGlobalCatalog,
    sampleIndiaCatalog,
} from "../../../test/fixtures/bill-catalog";
import type {
    BillSupply,
    CreditedBill,
    PeriodBill,
    PeriodBillErrorCode,
    PeriodBillInput,
} from "./period-bill";
import {
    autopayStepFor,
    periodBill,
    PeriodBillError,
    periodBillSchema,
} from "./period-bill";

const INTRA: BillSupply = {
    taxType: "INTRA",
    placeOfSupply: "29",
    billToState: "29",
    billToGstin: null,
};
const EXPORT: BillSupply = {
    taxType: "EXPORT",
    placeOfSupply: null,
    billToState: null,
    billToGstin: null,
};
const OFFER = { offerId: "sample-launch", endsOn: "2030-08-01" };
const PACK = "more-things";

function input(over: Partial<PeriodBillInput> = {}): PeriodBillInput {
    const cycleStart = over.cycleStart ?? "2030-06-01";
    return {
        kind: "RENEWAL",
        stream: "PLAN",
        edition: "INDIA",
        catalog: sampleIndiaCatalog(),
        catalogueVersion: 7,
        planId: "b",
        cycle: "month",
        priceOverridePaise: null,
        addons: [],
        offer: OFFER,
        coupon: null,
        cycleStart,
        anchorDay: Number(cycleStart.slice(8, 10)),
        credited: null,
        adjustments: [],
        supply: INTRA,
        sac: "998314",
        names: { plan: "Plan B", addons: { [PACK]: "More things" } },
        ...over,
    };
}

function credited(over: Partial<CreditedBill> = {}): CreditedBill {
    return {
        billId: "bill-june",
        invoiceId: "inv-june",
        invoiceNumber: "SA/30-31/0001",
        stream: "PLAN",
        cycle: "month",
        cycleStart: "2030-06-01",
        cycleEnd: "2030-07-01",
        creditBasis: {
            lines: [{ ref: "plan", taxablePaise: 8_325 }],
            totalPaise: 8_325,
        },
        supply: INTRA,
        ...over,
    };
}

const pack = (quantity: number) => [{ addonId: PACK, quantity }];
const line = (bill: PeriodBill, ref: string) =>
    bill.lines.find((l) => l.ref === ref);

function code(fn: () => unknown): PeriodBillErrorCode | null {
    try {
        fn();
        return null;
    } catch (error) {
        if (error instanceof PeriodBillError) return error.code;
        throw error;
    }
}

describe("periodBill (billing map U4)", () => {
    describe("the AE shapes", () => {
        it("AE1: a renewal in the offer", () => {
            const bill = periodBill(input());
            expect(line(bill, "plan")).toMatchObject({
                unitPaise: 11_100,
                discountPaise: 2_775,
                taxablePaise: 8_325,
                cgstPaise: 750,
                sgstPaise: 749,
            });
            expect(bill.totals).toMatchObject({
                taxPaise: 1_499,
                totalPaise: 9_824,
            });
            expect(bill.applied).toMatchObject({ offer: true, coupon: false });
            expect(bill.period).toEqual({
                cycleStart: "2030-06-01",
                cycleEnd: "2030-07-01",
                anchorDay: 1,
                cycleDays: 30,
            });
            expect(periodBillSchema.parse(bill)).toEqual(bill);
        });

        it("AE2: a pack added on 16 Jun credits the June bill's unused days", () => {
            const bill = periodBill(
                input({
                    kind: "CHANGE",
                    cycleStart: "2030-06-16",
                    addons: pack(1),
                    credited: credited(),
                }),
            );
            expect(bill.lines.map((l) => [l.kind, l.taxablePaise])).toEqual([
                ["CHARGE", 8_325],
                ["CHARGE", 2_475],
                ["CREDIT", -4_163],
            ]);
            const credit = line(bill, "credit");
            expect(credit).toMatchObject({
                taxPaise: -750,
                creditedInvoiceId: "inv-june",
                description:
                    "Credit for unused days, 16 Jun to 30 Jun (invoice SA/30-31/0001)",
            });
            expect(bill.totals).toMatchObject({
                creditPaise: 4_163,
                taxPaise: 1_195,
                totalPaise: 7_832,
            });
            expect(bill.period).toMatchObject({
                cycleStart: "2030-06-16",
                cycleEnd: "2030-07-16",
            });
            expect(bill.applied.credit).toEqual({
                unusedDays: 15,
                cycleDays: 30,
                creditPaise: 4_163,
            });
            expect(bill.next).toEqual({
                renewalTotalPaise: 12_745,
                postOfferTotalPaise: 16_992,
            });
            expect(bill.autopay).toEqual({
                eligible: true,
                limitStepPaise: 20_000,
                reason: null,
            });
            expect(line(bill, "plan")?.description).toBe(
                "Plan B, 16 Jun to 15 Jul",
            );
            expect(line(bill, PACK)?.description).toBe(
                "More things × 1, 16 Jun to 15 Jul",
            );
        });

        it("a month across the new year carries the year on its last day only (board 11)", () => {
            const bill = periodBill(
                input({ cycleStart: "2030-12-30", anchorDay: 30 }),
            );
            expect(line(bill, "plan")?.description).toBe(
                "Plan B, 30 Dec to 29 Jan 2031",
            );
        });

        it("AE2: a change at 23:59 on 15 Jun credits a day more than at 00:01 on 16 Jun", () => {
            const on = (cycleStart: string) =>
                periodBill(
                    input({
                        kind: "CHANGE",
                        cycleStart,
                        addons: pack(1),
                        credited: credited(),
                    }),
                ).totals.creditPaise;
            expect(on("2030-06-15")).toBe(4_440);
            expect(on("2030-06-16")).toBe(4_163);
        });

        it("AE3: the renewal after, tax per line and no credit", () => {
            const bill = periodBill(
                input({ cycleStart: "2030-07-16", addons: pack(1) }),
            );
            expect(bill.lines.map((l) => [l.taxablePaise, l.taxPaise])).toEqual(
                [
                    [8_325, 1_499],
                    [2_475, 446],
                ],
            );
            expect(bill.totals.totalPaise).toBe(12_745);
        });

        it("AE4: an upgrade to c on 16 Jun", () => {
            const bill = periodBill(
                input({
                    kind: "CHANGE",
                    planId: "c",
                    cycleStart: "2030-06-16",
                    credited: credited(),
                }),
            );
            expect(line(bill, "plan")?.taxablePaise).toBe(16_650);
            expect(line(bill, "credit")).toMatchObject({
                taxablePaise: -4_163,
                taxPaise: -749,
            });
            expect(bill.totals).toMatchObject({
                taxPaise: 2_248,
                totalPaise: 14_735,
            });
            expect(bill.next).toEqual({
                renewalTotalPaise: 19_647,
                postOfferTotalPaise: 26_196,
            });
            expect(bill.autopay.limitStepPaise).toBe(40_000);
        });

        it("AE4: the offer's last cycle starts the day before it ends", () => {
            const at = (cycleStart: string) =>
                periodBill(input({ planId: "c", cycleStart })).totals
                    .totalPaise;
            expect(at("2030-07-31")).toBe(19_647);
            expect(at("2030-08-01")).toBe(26_196);
        });

        it("AE5: two packs in the offer need the second step after it", () => {
            const bill = periodBill(input({ addons: pack(2) }));
            expect(bill.totals.totalPaise).toBe(15_665);
            expect(bill.next.postOfferTotalPaise).toBe(20_886);
            expect(bill.autopay.limitStepPaise).toBe(40_000);
        });

        it("AE5: above the top step there is no autopay", () => {
            const bill = periodBill(
                input({
                    planId: "c",
                    cycleStart: "2030-09-01",
                    addons: pack(9),
                }),
            );
            expect(bill.totals.totalPaise).toBe(61_242);
            expect(bill.autopay).toEqual({
                eligible: false,
                limitStepPaise: null,
                reason: "ABOVE_TOP_STEP",
            });
        });

        it("AE6: Global, an export with no tax and no autopay", () => {
            const global = (over: Partial<PeriodBillInput>) =>
                periodBill(
                    input({
                        kind: "FIRST",
                        edition: "GLOBAL",
                        catalog: sampleGlobalCatalog(),
                        supply: EXPORT,
                        offer: {
                            offerId: "sample-launch-global",
                            endsOn: "2030-08-01",
                        },
                        ...over,
                    }),
                );
            const c = global({ planId: "c" });
            expect(c.lines).toHaveLength(1);
            expect(c.lines[0]).toMatchObject({
                unitPaise: 2_200,
                discountPaise: 550,
                taxPaise: 0,
            });
            expect(c.totals.totalPaise).toBe(1_650);
            expect(c.currency).toBe("USD");
            expect(c.next.postOfferTotalPaise).toBe(2_200);
            expect(c.autopay.reason).toBe("NOT_INR");
            const b = global({ planId: "b", addons: pack(1) });
            expect(b.lines.map((l) => [l.unitPaise, l.discountPaise])).toEqual([
                [1_100, 0],
                [330, 0],
            ]);
        });

        describe("AE7: packs on a yearly plan are their own monthly bill", () => {
            const yearlyOffer = {
                offerId: "sample-launch",
                endsOn: "2030-09-01",
            };
            const addons = (over: Partial<PeriodBillInput>) =>
                periodBill(
                    input({
                        stream: "ADDONS",
                        kind: "FIRST",
                        cycle: "year",
                        offer: yearlyOffer,
                        addons: pack(1),
                        ...over,
                    }),
                );

            it("after the offer months: full price, monthly, on the plan's step", () => {
                const bill = addons({ cycleStart: "2030-10-01" });
                expect(bill.lines).toHaveLength(1);
                expect(bill.totals.totalPaise).toBe(3_894);
                expect(bill.cycle).toBe("month");
                expect(bill.period).toMatchObject({
                    cycleStart: "2030-10-01",
                    cycleEnd: "2030-11-01",
                });
                expect(bill.autopay.limitStepPaise).toBe(20_000);
            });

            it("inside the offer months: the add-on percent", () => {
                const total = (kind: "FIRST" | "RENEWAL", cycleStart: string) =>
                    addons({ kind, cycleStart }).totals.totalPaise;
                expect(total("FIRST", "2030-06-01")).toBe(2_921);
                expect(total("RENEWAL", "2030-07-01")).toBe(2_921);
                expect(total("RENEWAL", "2030-08-01")).toBe(2_921);
                expect(total("RENEWAL", "2030-09-01")).toBe(3_894);
            });

            it("a second pack mid add-on cycle credits only the add-on days", () => {
                const bill = addons({
                    kind: "CHANGE",
                    cycleStart: "2030-06-16",
                    addons: pack(2),
                    credited: credited({
                        stream: "ADDONS",
                        creditBasis: {
                            lines: [{ ref: PACK, taxablePaise: 2_475 }],
                            totalPaise: 2_475,
                        },
                    }),
                });
                expect(line(bill, "plan")).toBeUndefined();
                expect(line(bill, PACK)?.taxablePaise).toBe(4_950);
                expect(bill.totals.creditPaise).toBe(1_238);
                expect(bill.period).toMatchObject({
                    cycleStart: "2030-06-16",
                    cycleEnd: "2030-07-16",
                });
            });
        });
    });

    describe("yearly", () => {
        it("the yearly offer", () => {
            const bill = periodBill(
                input({
                    kind: "FIRST",
                    cycle: "year",
                    cycleStart: "2030-04-01",
                    offer: { offerId: "sample-launch", endsOn: "2030-09-01" },
                }),
            );
            expect(line(bill, "plan")).toMatchObject({
                unitPaise: 99_900,
                discountPaise: 11_100,
                taxablePaise: 88_800,
                description: "Plan B yearly, 1 Apr 2030 to 31 Mar 2031",
            });
            expect(bill.totals).toMatchObject({
                taxPaise: 15_984,
                totalPaise: 104_784,
            });
            expect(bill.next.renewalTotalPaise).toBeNull();
            expect(bill.autopay.reason).toBe("YEARLY");
        });

        it("after the last day: the regular pay-9 price", () => {
            const bill = periodBill(
                input({
                    kind: "FIRST",
                    cycle: "year",
                    cycleStart: "2031-01-05",
                    offer: null,
                }),
            );
            expect(line(bill, "plan")).toMatchObject({
                taxablePaise: 99_900,
                discountPaise: 0,
            });
        });

        it("a dearer yearly plan mid-year prorates the line and the credit, the year's end kept", () => {
            const bill = periodBill(
                input({
                    kind: "CHANGE",
                    planId: "c",
                    cycle: "year",
                    cycleStart: "2030-10-01",
                    offer: { offerId: "sample-launch", endsOn: "2030-09-01" },
                    credited: credited({
                        cycle: "year",
                        cycleStart: "2030-04-01",
                        cycleEnd: "2031-04-01",
                        creditBasis: {
                            lines: [{ ref: "plan", taxablePaise: 88_800 }],
                            totalPaise: 88_800,
                        },
                    }),
                }),
            );
            // 199,800 and 88,800 by 182/365.
            expect(line(bill, "plan")).toMatchObject({
                unitPaise: 99_626,
                discountPaise: 0,
            });
            expect(bill.totals.creditPaise).toBe(44_278);
            expect(bill.applied.credit).toMatchObject({
                unusedDays: 182,
                cycleDays: 365,
            });
            expect(bill.period.cycleEnd).toBe("2031-04-01");
        });

        describe("monthly → yearly", () => {
            const toYear = (
                over: Partial<CreditedBill>,
                cycleStart = "2030-06-16",
            ) =>
                periodBill(
                    input({
                        kind: "CHANGE",
                        cycle: "year",
                        cycleStart,
                        credited: credited(over),
                    }),
                );

            it("the full yearly price less the monthly cycle's unused days, a new year from today", () => {
                const bill = toYear({});
                expect(line(bill, "plan")).toMatchObject({
                    unitPaise: 99_900,
                    discountPaise: 11_100,
                });
                expect(bill.totals.creditPaise).toBe(4_163);
                expect(bill.period).toMatchObject({
                    cycleStart: "2030-06-16",
                    cycleEnd: "2031-06-16",
                    anchorDay: 16,
                });
                expect(bill.lines.filter((l) => l.ref === PACK)).toEqual([]);
                expect(bill.autopay.reason).toBe("YEARLY");
            });

            it("credits a held pack with the plan", () => {
                const bill = toYear({
                    creditBasis: {
                        lines: [
                            { ref: "plan", taxablePaise: 8_325 },
                            { ref: PACK, taxablePaise: 2_475 },
                        ],
                        totalPaise: 10_800,
                    },
                });
                expect(bill.totals.creditPaise).toBe(5_400);
                expect(line(bill, PACK)).toBeUndefined();
            });

            it("on the monthly bill's own first day, credits all of it", () => {
                expect(toYear({}, "2030-06-01").totals.creditPaise).toBe(8_325);
            });
        });
    });

    describe("the year-end merge (rule 1c)", () => {
        const addonBill = (cycleStart: string, cycleEnd: string) =>
            credited({
                billId: "bill-addons",
                invoiceId: "inv-addons",
                stream: "ADDONS",
                cycleStart,
                cycleEnd,
                creditBasis: {
                    lines: [{ ref: PACK, taxablePaise: 3_300 }],
                    totalPaise: 3_300,
                },
            });
        const merge = (credit: CreditedBill | null) =>
            periodBill(
                input({
                    cycleStart: "2031-04-01",
                    anchorDay: 1,
                    offer: { offerId: "sample-launch", endsOn: "2030-09-01" },
                    addons: pack(1),
                    credited: credit,
                }),
            );

        it("folds the pack in and credits the add-on cycle's unused days", () => {
            const bill = merge(addonBill("2031-03-15", "2031-04-15"));
            expect(bill.period).toMatchObject({
                cycleStart: "2031-04-01",
                cycleEnd: "2031-05-01",
                anchorDay: 1,
            });
            expect(line(bill, "plan")?.taxablePaise).toBe(11_100);
            expect(line(bill, PACK)?.taxablePaise).toBe(3_300);
            expect(line(bill, "credit")).toMatchObject({
                taxablePaise: -1_490,
                creditedInvoiceId: "inv-addons",
            });
            expect(bill.autopay).toEqual({
                eligible: true,
                limitStepPaise: 20_000,
                reason: null,
            });
        });

        it("an add-on cycle left unbilled in the last days: the pack joins at full price", () => {
            const bill = merge(null);
            expect(bill.lines.map((l) => [l.ref, l.taxablePaise])).toEqual([
                ["plan", 11_100],
                [PACK, 3_300],
            ]);
        });

        it("an add-on cycle 8 days before the end: billed, and its unused days credited", () => {
            const bill = merge(addonBill("2031-03-24", "2031-04-24"));
            expect(bill.totals.creditPaise).toBe(2_448);
        });

        it("refuses any other credit", () => {
            expect(
                code(() =>
                    merge({
                        ...addonBill("2031-03-15", "2031-04-15"),
                        stream: "PLAN",
                    }),
                ),
            ).toBe("CREDIT_NOT_ALLOWED");
            expect(
                code(() =>
                    periodBill(
                        input({
                            stream: "ADDONS",
                            cycle: "year",
                            addons: pack(1),
                            credited: credited({ stream: "ADDONS" }),
                        }),
                    ),
                ),
            ).toBe("CREDIT_NOT_ALLOWED");
            expect(
                code(() =>
                    periodBill(input({ kind: "FIRST", credited: credited() })),
                ),
            ).toBe("CREDIT_NOT_ALLOWED");
        });

        it("refuses a credit at another place of supply", () => {
            expect(
                code(() =>
                    merge({
                        ...addonBill("2031-03-15", "2031-04-15"),
                        supply: {
                            ...INTRA,
                            billToState: "27",
                            placeOfSupply: "27",
                        },
                    }),
                ),
            ).toBe("CREDIT_SUPPLY_MISMATCH");
        });
    });

    describe("the coupon and the offer never stack", () => {
        const coupon = (
            over: Partial<NonNullable<PeriodBillInput["coupon"]>>,
        ) => ({
            couponId: "cpn",
            planIds: ["b", "c"],
            percentOff: null,
            discountPaise: 0,
            months: 3,
            endsOn: "2030-09-01",
            ...over,
        });
        const plan = (bill: PeriodBill) => line(bill, "plan")?.discountPaise;

        it("the offer when it is larger; add-ons keep the offer's percent", () => {
            const bill = periodBill(
                input({ coupon: coupon({ percentOff: 10 }), addons: pack(1) }),
            );
            expect(plan(bill)).toBe(2_775);
            expect(line(bill, PACK)?.discountPaise).toBe(825);
            expect(bill.applied).toMatchObject({
                offer: true,
                coupon: false,
                addonOffer: true,
            });
        });

        it("the coupon when it is larger", () => {
            const bill = periodBill(
                input({ coupon: coupon({ percentOff: 50 }), addons: pack(1) }),
            );
            expect(plan(bill)).toBe(5_550);
            expect(line(bill, PACK)?.discountPaise).toBe(825);
            expect(bill.applied).toMatchObject({ offer: false, coupon: true });
        });

        it("the offer on a tie", () => {
            const bill = periodBill(
                input({ coupon: coupon({ discountPaise: 2_775 }) }),
            );
            expect(bill.applied).toMatchObject({ offer: true, coupon: false });
        });

        it("yearly: months' worth of coupon against the yearly offer", () => {
            const year = (discountPaise: number) =>
                line(
                    periodBill(
                        input({
                            kind: "FIRST",
                            cycle: "year",
                            cycleStart: "2030-04-01",
                            coupon: coupon({ discountPaise, months: 5 }),
                        }),
                    ),
                    "plan",
                )?.taxablePaise;
            expect(year(1_000)).toBe(88_800);
            expect(year(4_000)).toBe(79_900);
        });

        it("a CHANGE to yearly takes only the coupon months it has left", () => {
            const bill = periodBill(
                input({
                    kind: "CHANGE",
                    cycle: "year",
                    cycleStart: "2030-06-16",
                    offer: null,
                    coupon: coupon({
                        discountPaise: 1_000,
                        months: 5,
                        endsOn: "2030-08-16",
                    }),
                    credited: credited(),
                }),
            );
            // two months left of five: 2 x 1,000, not 5 x 1,000.
            expect(plan(bill)).toBe(2_000);
        });

        it("a yearly in-year CHANGE prorates the coupon like the offer", () => {
            const bill = periodBill(
                input({
                    kind: "CHANGE",
                    planId: "c",
                    cycle: "year",
                    cycleStart: "2030-10-01",
                    offer: null,
                    coupon: coupon({
                        discountPaise: 1_000,
                        months: 12,
                        endsOn: "2031-04-01",
                    }),
                    credited: credited({
                        cycle: "year",
                        cycleStart: "2030-04-01",
                        cycleEnd: "2031-04-01",
                        creditBasis: {
                            lines: [{ ref: "plan", taxablePaise: 88_800 }],
                            totalPaise: 88_800,
                        },
                    }),
                }),
            );
            // six months left: 6,000 prorated by 182/365.
            expect(plan(bill)).toBe(2_992);
        });

        it("chosen each cycle: the offer once the coupon has ended", () => {
            const c = coupon({ percentOff: 50, endsOn: "2030-07-01" });
            expect(plan(periodBill(input({ coupon: c })))).toBe(5_550);
            const july = periodBill(
                input({ coupon: c, cycleStart: "2030-07-01" }),
            );
            expect(plan(july)).toBe(2_775);
            expect(july.applied.offer).toBe(true);
        });

        it("nothing once both have ended", () => {
            const bill = periodBill(
                input({
                    coupon: coupon({ percentOff: 50, endsOn: "2030-07-01" }),
                    cycleStart: "2030-08-01",
                }),
            );
            expect(plan(bill)).toBe(0);
            expect(bill.applied).toMatchObject({ offer: false, coupon: false });
        });

        it("a coupon not for the plan is no discount", () => {
            const bill = periodBill(
                input({
                    coupon: coupon({ percentOff: 50, planIds: ["c"] }),
                    offer: null,
                }),
            );
            expect(plan(bill)).toBe(0);
        });
    });

    describe("credits and adjustments", () => {
        it("credits from the frozen basis, not today's price", () => {
            const bill = periodBill(
                input({
                    kind: "CHANGE",
                    cycleStart: "2030-06-16",
                    catalog: sampleIndiaCatalog((c) => {
                        c.plans[1].pricePaise = 10_000;
                    }),
                    offer: null,
                    priceOverridePaise: 8_000,
                    credited: credited(),
                }),
            );
            expect(bill.totals.creditPaise).toBe(4_163);
        });

        it("refuses a change at another place of supply", () => {
            expect(
                code(() =>
                    periodBill(
                        input({
                            kind: "CHANGE",
                            cycleStart: "2030-06-16",
                            credited: credited(),
                            supply: {
                                ...INTRA,
                                billToGstin: "29AAAAA0000A1ZY",
                            },
                        }),
                    ),
                ),
            ).toBe("CREDIT_SUPPLY_MISMATCH");
        });

        it("caps the credit at what is charged", () => {
            const bill = periodBill(
                input({
                    kind: "CHANGE",
                    cycleStart: "2030-06-01",
                    coupon: {
                        couponId: "cpn",
                        planIds: ["b"],
                        percentOff: 90,
                        discountPaise: 0,
                        months: 1,
                        endsOn: "2030-07-01",
                    },
                    credited: credited({
                        creditBasis: {
                            lines: [{ ref: "plan", taxablePaise: 20_000 }],
                            totalPaise: 20_000,
                        },
                    }),
                }),
            );
            expect(bill.totals.creditPaise).toBe(1_110);
            expect(bill.totals.totalPaise).toBe(0);
        });

        it("defers an admin credit that doesn't fit; one that fits exactly makes it 0", () => {
            const big = periodBill(
                input({
                    adjustments: [
                        {
                            id: "a1",
                            direction: "CREDIT",
                            amountPaise: 9_000,
                            currency: "INR",
                        },
                        {
                            id: "a2",
                            direction: "CREDIT",
                            amountPaise: 300,
                            currency: "INR",
                        },
                    ],
                }),
            );
            expect(big.applied.adjustmentIds).toEqual(["a2"]);
            expect(big.applied.deferredAdjustmentIds).toEqual(["a1"]);
            expect(line(big, "a2")).toMatchObject({
                kind: "ADJUSTMENT_CREDIT",
                taxablePaise: -300,
                description: "Credit from Saroh",
            });
            expect(big.totals.totalPaise).toBeGreaterThan(0);
            const all = periodBill(
                input({
                    adjustments: [
                        {
                            id: "a1",
                            direction: "CREDIT",
                            amountPaise: 8_325,
                            currency: "INR",
                        },
                    ],
                }),
            );
            expect(all.totals.totalPaise).toBe(0);
        });

        it("an admin charge is its own line, outside the credit basis", () => {
            const bill = periodBill(
                input({
                    adjustments: [
                        {
                            id: "a1",
                            direction: "CHARGE",
                            amountPaise: 500,
                            currency: "INR",
                        },
                    ],
                }),
            );
            expect(line(bill, "a1")).toMatchObject({
                kind: "ADJUSTMENT_CHARGE",
                taxablePaise: 500,
                description: "Charge from Saroh",
            });
            expect(bill.applied.adjustmentIds).toEqual(["a1"]);
            expect(bill.creditBasis).toEqual({
                lines: [{ ref: "plan", taxablePaise: 8_325 }],
                totalPaise: 8_325,
            });
        });

        it("a USD credit rounds half up", () => {
            const bill = periodBill(
                input({
                    kind: "CHANGE",
                    edition: "GLOBAL",
                    catalog: sampleGlobalCatalog(),
                    supply: EXPORT,
                    planId: "c",
                    addons: pack(1),
                    offer: {
                        offerId: "sample-launch-global",
                        endsOn: "2030-12-01",
                    },
                    cycleStart: "2030-07-16",
                    credited: credited({
                        cycleStart: "2030-07-01",
                        cycleEnd: "2030-08-01",
                        supply: EXPORT,
                        creditBasis: {
                            lines: [{ ref: "plan", taxablePaise: 1_650 }],
                            totalPaise: 1_650,
                        },
                    }),
                }),
            );
            expect(bill.totals.creditPaise).toBe(852);
        });
    });

    describe("price override and lower holdings", () => {
        it("a custom price takes no offer; add-ons keep it off too", () => {
            const bill = periodBill(
                input({ priceOverridePaise: 9_000, addons: pack(1) }),
            );
            expect(line(bill, "plan")).toMatchObject({
                unitPaise: 9_000,
                discountPaise: 0,
            });
            expect(bill.applied.offer).toBe(false);
        });

        it("a renewal with lower holdings is the lower bill, with no credit", () => {
            const bill = periodBill(input({ addons: pack(0) }));
            expect(bill.lines.map((l) => l.ref)).toEqual(["plan"]);
            expect(bill.totals.totalPaise).toBe(9_824);
        });
    });

    it("autopayStepFor picks the smallest step covering everything", () => {
        expect(autopayStepFor([12_745, 16_992], 20_000, [20_000, 40_000])).toBe(
            20_000,
        );
        expect(autopayStepFor([20_001], null, [20_000, 40_000])).toBe(40_000);
        expect(autopayStepFor([70_000], null, [20_000, 40_000])).toBeNull();
        expect(autopayStepFor([1], null, [])).toBeNull();
    });

    it("throws each error code", () => {
        const cases: [PeriodBillErrorCode, Partial<PeriodBillInput>][] = [
            ["UNKNOWN_PLAN", { planId: "zz" }],
            ["FREE_PLAN", { planId: "a" }],
            ["UNKNOWN_ADDON", { addons: [{ addonId: "zz", quantity: 1 }] }],
            [
                "ADDON_NOT_ON_PLAN",
                {
                    planId: "c",
                    addons: [{ addonId: "one-person", quantity: 1 }],
                },
            ],
            [
                "ADDON_QUANTITY",
                { addons: [{ addonId: "one-person", quantity: 5 }] },
            ],
            [
                "YEARLY_NOT_SOLD",
                {
                    cycle: "year",
                    catalog: {
                        ...sampleIndiaCatalog(),
                        yearly: { on: false, paid: 9 },
                    },
                },
            ],
            ["ADDONS_ON_YEARLY_PLAN_BILL", { cycle: "year", addons: pack(1) }],
            ["ADDONS_STREAM_NOT_YEARLY", { stream: "ADDONS", addons: pack(1) }],
            ["CREDIT_REQUIRED", { kind: "CHANGE" }],
            ["CREDIT_NOT_ALLOWED", { kind: "REBILL", credited: credited() }],
            [
                "CREDIT_SUPPLY_MISMATCH",
                {
                    kind: "CHANGE",
                    credited: credited({
                        supply: { ...INTRA, taxType: "INTER" },
                    }),
                },
            ],
            ["SUPPLY_EDITION_MISMATCH", { supply: EXPORT }],
            ["SUPPLY_EDITION_MISMATCH", { edition: "GLOBAL" }],
            [
                "CURRENCY_MISMATCH",
                {
                    adjustments: [
                        {
                            id: "a1",
                            direction: "CHARGE",
                            amountPaise: 1,
                            currency: "USD",
                        },
                    ],
                },
            ],
            ["BAD_DATES", { cycleStart: "2030-02-30" }],
            [
                "BAD_DATES",
                {
                    kind: "CHANGE",
                    cycleStart: "2030-07-02",
                    credited: credited(),
                },
            ],
        ];
        for (const [expected, over] of cases) {
            expect([expected, code(() => periodBill(input(over)))]).toEqual([
                expected,
                expected,
            ]);
        }
    });
});
