import { describe, expect, it } from "vitest";

import { billingRules, planMessage } from "./plan-status";
import {
    bill,
    NOW,
    planLine,
    STEPS,
    tokens,
    toPay,
} from "./token-fixtures.test-data";
import {
    autopayRow,
    billBlocks,
    billRows,
    paySheet,
    planOffer,
    tokenBanner,
    tokenNotes,
} from "./token-view";

const opts = { planName: "Plan B", now: NOW };
const kinds = (next = tokens()) => tokenNotes(next, opts).map((n) => n.kind);
const words = (next = tokens()) =>
    tokenNotes(next, opts)
        .map((n) => n.lead)
        .join(" ");

describe("tokenNotes: one note per true state (U11, board 7)", () => {
    it("autopay on, nothing due: no note", () => {
        expect(kinds()).toEqual([]);
    });

    it("each state says exactly its note", () => {
        const off = {
            state: "OFF",
            canCharge: false,
            replacing: false,
        } as const;
        const cases: [ReturnType<typeof tokens>, string][] = [
            [
                tokens({ plan: bill({ autopay: off }), token: null }),
                "setUpAutopay",
            ],
            [
                tokens({
                    plan: bill({
                        autopay: {
                            state: "PAUSED",
                            canCharge: false,
                            replacing: false,
                        },
                    }),
                }),
                "setUpAutopay",
            ],
            [
                tokens({
                    plan: bill({
                        autopay: {
                            state: "SETTING_UP",
                            canCharge: false,
                            replacing: false,
                        },
                    }),
                }),
                "settingUp",
            ],
            [
                tokens({
                    plan: bill({
                        autopay: {
                            state: "BELOW_BILL",
                            canCharge: false,
                            replacing: false,
                        },
                    }),
                }),
                "raiseLimit",
            ],
            [
                tokens({
                    plan: bill({
                        autopay: {
                            state: "EXPIRES_BEFORE_RENEWAL",
                            canCharge: false,
                            replacing: false,
                        },
                    }),
                }),
                "cardExpiring",
            ],
            [tokens({ plan: toPay() }), "billToPay"],
            [tokens({ plan: toPay({ standing: "PAYMENT_DUE" }) }), "billToPay"],
            [
                tokens({
                    plan: toPay({
                        standing: "PAYMENT_FAILED",
                        payLinkReason: "FAILED",
                    }),
                }),
                "paymentFailed",
            ],
            [
                tokens({
                    plan: bill({
                        frozen: true,
                        collectBy: "AUTOPAY",
                        standing: "COLLECTING",
                    }),
                }),
                "collecting",
            ],
        ];
        for (const [next, kind] of cases) expect(kinds(next)).toEqual([kind]);
    });

    it("a yearly plan's autopay notes read its packs bill, the one autopay pays", () => {
        const yearly = bill({
            payLinkReason: "YEARLY",
            collectBy: "PAY_LINK_EXPECTED",
        });
        const packs = (
            state: "BELOW_BILL" | "EXPIRES_BEFORE_RENEWAL" | "OFF",
        ) =>
            bill({
                lines: [planLine({ ref: "more-things" })],
                autopay: { state, canCharge: false, replacing: false },
            });
        expect(
            kinds(tokens({ plan: yearly, addons: packs("BELOW_BILL") })),
        ).toEqual(["raiseLimit"]);
        expect(
            kinds(
                tokens({
                    plan: yearly,
                    addons: packs("EXPIRES_BEFORE_RENEWAL"),
                }),
            ),
        ).toEqual(["cardExpiring"]);
        expect(
            kinds(tokens({ plan: yearly, addons: packs("OFF"), token: null })),
        ).toEqual(["setUpAutopay"]);
        // No packs: a yearly plan alone has no autopay note.
        expect(kinds(tokens({ plan: yearly, addons: null }))).toEqual([]);
    });

    it("the packs bill of a yearly plan says the packs, and Pay now", () => {
        const next = tokens({
            plan: bill({
                payLinkReason: "YEARLY",
                collectBy: "PAY_LINK_EXPECTED",
            }),
            addons: toPay({ lines: [planLine({ ref: "more-things" })] }),
        });
        const n = tokenNotes(next, opts);
        expect(n.map((x) => x.kind)).toEqual(["addonBillToPay"]);
        expect(n[0]?.lead).toContain("Your packs bill is ready");
        expect(n[0]?.action).toEqual({ label: "Pay now", href: "#pay-due" });
    });

    it("a business paying on time by link is never told a payment failed", () => {
        for (const standing of ["BILL_TO_PAY", "PAYMENT_DUE"] as const) {
            const next = tokens({ plan: toPay({ standing }) });
            expect(kinds(next)).not.toContain("paymentFailed");
            expect(words(next)).not.toMatch(/didn.t go through/);
        }
    });

    it("above the limit banks allow: no autopay note, Global: none either", () => {
        expect(
            kinds(
                tokens({
                    plan: bill({
                        payLinkReason: "ABOVE_TOP_STEP",
                        collectBy: "PAY_LINK_EXPECTED",
                        autopay: {
                            state: "OFF",
                            canCharge: false,
                            replacing: false,
                        },
                    }),
                    token: null,
                }),
            ),
        ).toEqual([]);
        expect(
            kinds(
                tokens({
                    plan: bill({
                        currency: "USD",
                        payLinkReason: "GLOBAL",
                        collectBy: "PAY_LINK_EXPECTED",
                        autopay: {
                            state: "OFF",
                            canCharge: false,
                            replacing: false,
                        },
                    }),
                    token: null,
                }),
            ),
        ).toEqual([]);
    });

    it("two true at once: the first is the message, the other waits behind How billing works", () => {
        const next = tokens({
            plan: toPay({
                standing: "PAYMENT_FAILED",
                payLinkReason: "FAILED",
            }),
            addons: toPay({ lines: [planLine({ ref: "more-things" })] }),
        });
        const { message, rest } = planMessage({
            notes: tokenNotes(next, opts),
            path: "tokens",
        });
        expect(message === "pending" ? null : message?.kind).toBe(
            "paymentFailed",
        );
        expect(rest.map((n) => n.kind)).toEqual(["addonBillToPay"]);
    });

    it("a card the bank wouldn't take for autopay: board 7's note in place of 'Autopay is off'", () => {
        const off = {
            state: "OFF",
            canCharge: false,
            replacing: false,
        } as const;
        const next = tokens({
            plan: bill({ autopay: off }),
            token: null,
            cardRefused: true,
        });
        expect(tokenNotes(next, opts)).toMatchObject([
            {
                kind: "setUpAutopay",
                lead: "This card can't be used for autopay. You've paid for this month. Set up autopay with UPI or another card before 16 Jul.",
                action: { label: "Set up autopay" },
            },
        ]);
        // Without it, the plain off note.
        expect(
            words(tokens({ plan: bill({ autopay: off }), token: null })),
        ).toBe("Autopay is off. Set it up, or pay each bill when we email it.");
    });

    it("the offer ending, with the regular price before GST", () => {
        const next = tokens({
            plan: bill({
                offerEndsOn: "2030-12-01",
                postOfferTotalPaise: 13_098,
            }),
        });
        expect(tokenNotes(next, opts)).toMatchObject([
            {
                kind: "offerEnding",
                lead: "Offer price until 30 Nov, then ₹111 + GST a month.",
            },
        ]);
    });
});

describe("How billing works on the token path", () => {
    it("says no autopay term and no price approval", () => {
        const text = billingRules(true, 12, "tokens").join(" ");
        expect(text).not.toMatch(/12/);
        expect(text).not.toMatch(/approve the new price/i);
        expect(text).toMatch(/credited for the days/);
    });
});

describe("billRows: the bill as frozen, line by line", () => {
    it("prints each line as given, the offer struck, GST and the total", () => {
        const rows = billRows(
            bill({ offerEndsOn: "2030-12-01", postOfferTotalPaise: 13_098 }),
            "2030-07-01",
        );
        expect(rows).toMatchObject([
            {
                description: "Plan B, 16 Jul to 15 Aug",
                was: "₹111.00",
                amount: "₹83.25",
                under: "Offer price until 30 Nov, then ₹111 + GST a month.",
            },
            { description: "GST (18%)", amount: "₹14.99" },
            { description: "Total", amount: "₹98.24", total: true },
        ]);
    });

    it("a credit keeps its minus and its invoice number", () => {
        const rows = billRows(
            bill({
                lines: [
                    planLine({ discountPaise: 0, taxablePaise: 11_100 }),
                    planLine({
                        kind: "CREDIT",
                        ref: "credit",
                        description:
                            "Credit for unused days, 16 Jun to 30 Jun (invoice SA/30-31/00012)",
                        discountPaise: 0,
                        taxablePaise: -6_000,
                        amountPaise: -7_080,
                    }),
                ],
                totals: { taxPaise: 918, totalPaise: 6_018 },
            }),
        );
        expect(rows[1]?.description).toContain("(invoice SA/30-31/00012)");
        expect(rows[1]).toMatchObject({
            amount: "−₹60.00",
            credit: true,
        });
    });

    it("Global: dollars, no GST line, a bill by email", () => {
        const next = tokens({
            plan: bill({
                currency: "USD",
                payLinkReason: "GLOBAL",
                collectBy: "PAY_LINK_EXPECTED",
                lines: [
                    planLine({
                        unitPaise: 2_200,
                        discountPaise: 550,
                        taxablePaise: 1_650,
                        gstRateBps: 0,
                        amountPaise: 1_650,
                    }),
                ],
                totals: { taxPaise: 0, totalPaise: 1_650 },
            }),
            token: null,
        });
        const [block] = billBlocks(next, { ...opts, yearly: false });
        expect(block.rows.map((r) => r.description)).toEqual([
            "Plan B, 16 Jul to 15 Aug",
            "Total",
        ]);
        expect(block.rows[1].amount).toBe("$16.50");
        expect(block.foot).toBe(
            "Each month we email you a bill to pay by card.",
        );
        // A yearly plan's bill comes once a year, not each month.
        expect(billBlocks(next, { ...opts, yearly: true })[0].foot).toBe(
            "Before each year, we email you a bill to pay by card.",
        );
        expect(autopayRow(next, { ...opts, topStepPaise: null })).toBeNull();
    });

    it("a yearly plan with packs: two blocks, each with its own date", () => {
        const next = tokens({
            plan: bill({
                renewsOn: "2031-04-01",
                payLinkReason: "YEARLY",
                collectBy: "PAY_LINK_EXPECTED",
            }),
            addons: bill({
                renewsOn: "2030-11-01",
                lines: [planLine({ ref: "more-things" })],
            }),
        });
        const blocks = billBlocks(next, { ...opts, yearly: true });
        expect(blocks.map((b) => b.head)).toEqual([
            "Plan B yearly · 1 Apr 2031",
            "Packs · 1 Nov",
        ]);
        expect(blocks[0]?.foot).toBe(
            "We'll email you this bill on 2 Mar 2031 to pay by 1 Apr 2031.",
        );
        expect(blocks[1]?.foot).toBe("Autopay pays this from 30 Oct.");
    });
});

describe("autopayRow (board 1, 4, 11, 12)", () => {
    const row = (next = tokens()) =>
        autopayRow(next, { ...opts, topStepPaise: 60_000 });

    it("on: method, the masked hint, the limit and R27, with Turn off", () => {
        expect(row()).toMatchObject({
            kind: "on",
            lead: "Autopay on · UPI ",
            hint: "••••@okaxis",
            tail: " · up to ₹200 a month",
            sub: "You approve up to ₹200 a month. We only ever charge your bill.",
            action: "turnOff",
            turnOff:
                "Autopay stops now. Plan B stays, and on 16 Jul we'll email you a bill to pay. To stop the plan, choose Free.",
        });
    });

    it("replacing: the token in use, and the higher limit being approved", () => {
        const r = row(
            tokens({
                plan: bill({
                    autopay: { state: "ON", canCharge: true, replacing: true },
                }),
            }),
        );
        expect(r).toMatchObject({
            kind: "on",
            replacing: "Approving a higher limit",
        });
    });

    it("set up again beside a paused or too-small token: being set up, never a second Set up", () => {
        for (const state of ["PAUSED", "BELOW_BILL"] as const) {
            const next = tokens({
                plan: bill({
                    autopay: { state, canCharge: false, replacing: true },
                }),
            });
            expect(kinds(next)).toEqual(["settingUp"]);
            expect(row(next)).toMatchObject({
                kind: "settingUp",
                action: null,
            });
        }
    });

    it("off and paused: Set up autopay", () => {
        const off = {
            state: "OFF",
            canCharge: false,
            replacing: false,
        } as const;
        expect(
            row(tokens({ plan: bill({ autopay: off }), token: null })),
        ).toMatchObject({
            kind: "off",
            lead: "Autopay is off. We'll email you a bill to pay on 16 Jul.",
            action: "setUp",
        });
        expect(
            row(
                tokens({
                    plan: bill({
                        autopay: {
                            state: "PAUSED",
                            canCharge: false,
                            replacing: false,
                        },
                    }),
                }),
            ),
        ).toMatchObject({
            kind: "paused",
            // Board 1: the note says paused; the row says when the bill comes.
            lead: "Autopay is off. We'll email you a bill to pay on 16 Jul.",
            action: "setUp",
        });
    });

    it("a limit below the bill or a card expiring: Set up autopay, never 'Autopay on'", () => {
        for (const state of ["BELOW_BILL", "EXPIRES_BEFORE_RENEWAL"] as const) {
            const r = row(
                tokens({
                    plan: bill({
                        autopay: { state, canCharge: false, replacing: false },
                    }),
                }),
            );
            // The banner and note open setup only when the row offers it (#set-up-autopay).
            expect(r).toMatchObject({ kind: "off", action: "setUp" });
            expect(r?.lead).not.toMatch(/Autopay on/);
            expect(r?.sub).toContain("16 Jul");
        }
    });

    it("being set up: never 'Autopay on'", () => {
        const r = row(
            tokens({
                plan: bill({
                    autopay: {
                        state: "SETTING_UP",
                        canCharge: false,
                        replacing: false,
                    },
                }),
                token: {
                    method: "CARD",
                    hint: "•••• 4242",
                    limitPaise: 20_000,
                    pending: true,
                },
            }),
        );
        expect(r).toMatchObject({
            kind: "settingUp",
            lead: "Card ",
            action: null,
        });
        expect(r?.lead).not.toMatch(/Autopay on/);
    });

    it("above the limit banks allow: no autopay, and why", () => {
        expect(
            row(
                tokens({
                    plan: bill({
                        payLinkReason: "ABOVE_TOP_STEP",
                        collectBy: "PAY_LINK_EXPECTED",
                    }),
                    token: null,
                }),
            ),
        ).toMatchObject({
            kind: "aboveLimit",
            sub: "Banks don't allow automatic payments above ₹600 a month, so we email you a bill each month.",
            action: null,
        });
    });
});

describe("paySheet (board 6 frame 2)", () => {
    it("a monthly bill under the top step: Pay, and Pay and set up autopay with its step", () => {
        const sheet = paySheet(tokens({ plan: toPay() }), {
            steps: STEPS,
            now: NOW,
        });
        expect(sheet).toMatchObject({
            billId: "cbill000000000000000000001",
            title: "Bill · 16 Jul to 15 Aug",
            collecting:
                "Your renewal is being collected. Try again after 16 Jul.",
            pay: "Pay ₹98.24",
            setUp: {
                stepPaise: 20_000,
                approve:
                    "You approve up to ₹200 a month. We only ever charge your bill.",
                pay: "Pay ₹98.24 and set up autopay",
            },
        });
    });

    it("no autopay step for a yearly plan's packs, Global, or above the top step", () => {
        const packs = paySheet(
            tokens({
                plan: bill({ payLinkReason: "YEARLY" }),
                addons: toPay({ lines: [planLine({ ref: "more-things" })] }),
            }),
            { steps: STEPS, now: NOW },
        );
        expect(packs).toMatchObject({
            title: "Bill · 16 Jul to 15 Aug",
            setUp: null,
        });
        const above = paySheet(
            tokens({
                plan: toPay({
                    payLinkReason: "ABOVE_TOP_STEP",
                    totals: { taxPaise: 9_000, totalPaise: 70_000 },
                }),
            }),
            { steps: STEPS, now: NOW },
        );
        expect(above?.setUp).toBeNull();
    });

    it("the plan card's offer: struck regular price, the price now, until when (board 1); the price alone once the note says it (board 14)", () => {
        const inOffer = bill({ offerEndsOn: "2030-12-01" });
        expect(planOffer(tokens({ plan: inOffer }), NOW)).toEqual({
            was: "₹111",
            amount: "₹83.25",
            offer: "Offer price until 30 Nov, then ₹111 + GST a month.",
        });
        expect(
            planOffer(
                tokens({
                    plan: bill({
                        offerEndsOn: "2030-12-01",
                        postOfferTotalPaise: 13_098,
                    }),
                }),
                NOW,
            ),
        ).toEqual({ was: null, amount: "₹83.25", offer: null });
        expect(planOffer(tokens(), NOW)).toBeNull();
    });

    it("nothing open: no sheet", () => {
        expect(paySheet(tokens(), { steps: STEPS, now: NOW })).toBeNull();
    });
});

describe("tokenBanner (board 7)", () => {
    it("a failed payment, a bill to pay, a bill due, the packs bill", () => {
        expect(
            tokenBanner(
                tokens({
                    plan: toPay({
                        standing: "PAYMENT_FAILED",
                        payLinkReason: "FAILED",
                    }),
                }),
                opts,
            ),
        ).toMatchObject({ why: "failed", action: "pay" });
        expect(tokenBanner(tokens({ plan: toPay() }), opts)).toMatchObject({
            why: "billToPay",
            words: "Your Saroh bill is ready. Pay ₹98.24 by 16 Jul.",
        });
        expect(
            tokenBanner(
                tokens({ plan: toPay({ standing: "PAYMENT_DUE" }) }),
                opts,
            ),
        ).toMatchObject({
            why: "due",
            words: "Your Saroh bill is due. Pay by 23 Jul to keep Plan B.",
        });
    });

    it("info notes are never a banner", () => {
        expect(
            tokenBanner(
                tokens({
                    plan: bill({
                        autopay: {
                            state: "SETTING_UP",
                            canCharge: false,
                            replacing: false,
                        },
                    }),
                }),
                opts,
            ),
        ).toBeNull();
    });
});

describe("planOffer while a move waits", () => {
    it("says what this cycle was charged, struck from the regular price, with no 'then'", async () => {
        const { planOffer } = await import("./token-view");
        const next = {
            collection: "TOKENS",
            plan: { currency: "INR" },
            addons: null,
            planNow: { unitPaise: 3_300, taxablePaise: 2_475 },
        } as unknown as Parameters<typeof planOffer>[0];
        expect(planOffer(next, new Date("2030-06-20T06:00:00Z"), true)).toEqual(
            {
                was: "₹33",
                amount: "₹24.75",
                offer: null,
            },
        );
        expect(
            planOffer(
                { ...next, planNow: null },
                new Date("2030-06-20T06:00:00Z"),
                true,
            ),
        ).toBeNull();
    });
});
