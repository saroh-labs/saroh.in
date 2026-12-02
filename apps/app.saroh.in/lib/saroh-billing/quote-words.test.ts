import { describe, expect, it } from "vitest";

import type { ChangeQuote } from "./plan-view";
import { cancelWords, endingAddonsNote, quoteSummary } from "./quote-words";
import type { TokenQuote } from "./quote-words-tokens";
import {
    collectNote,
    OFFER_REFUSED,
    offerNote,
    offerStrike,
    packToStart,
    paidWords,
    quoteLines,
    tokenQuoteSummary,
} from "./quote-words-tokens";
import { must } from "./token-fixtures.test-data";

/** Made up on purpose: Plan C at ₹222, a first month of ₹7 — no real prices. */
const quote = (over: Partial<ChangeQuote> = {}): ChangeQuote => ({
    plan: { id: "c", name: "Plan C", version: 3 },
    cycle: "month",
    kind: "NEW",
    pricePaise: 22_200,
    gstPaise: 3_996,
    totalPaise: 26_196,
    chargeNowPaise: 0,
    chargeNowGstPaise: 0,
    chargeNowTotalPaise: 0,
    startAt: null,
    effectiveAt: null,
    trialEndsAt: null,
    coupon: null,
    firstChargePaise: 22_200,
    firstChargeGstPaise: 3_996,
    firstChargeTotalPaise: 26_196,
    payment: "AUTOPAY",
    termCharges: 12,
    payNowTotalPaise: 26_196,
    mandateCheck: "PAID",
    ...over,
});

const values = (q: ChangeQuote, current = "Plan A") =>
    quoteSummary(q, { currentPlan: current }).lines.map((l) => l.value);

describe("quoteSummary (DEC-093)", () => {
    it("shows every amount the API sent, never one of its own", () => {
        const s = quoteSummary(quote(), { currentPlan: "Plan A" });
        expect(s.title).toBe("Start Plan C");
        expect(s.lines[0]).toEqual({
            label: "Plan C, monthly",
            value: "₹222 + ₹39.96 GST = ₹261.96 a month",
        });
        expect(s).toMatchObject({
            confirm: "Continue to payment",
            toPayment: true,
        });
    });

    it("monthly: today's payment is the first month and isn't refunded; the autopay covers 12 charges, then we ask (DEC-161)", () => {
        const s = quoteSummary(quote(), { currentPlan: "Plan A" });
        expect(s.lead).toMatch(/isn't refunded/);
        expect(s.lead).toMatch(/you stay on Plan A\.$/);
        expect(values(quote())).toEqual(
            expect.arrayContaining([
                "₹261.96 (incl. GST)",
                "Covers 12 monthly charges. Before it runs out, we ask you to approve the next one",
            ]),
        );
    });

    it("a nominal first month: named, its amount, kept, and when the plan's own charges start", () => {
        const q = quote({
            kind: "TRIAL",
            chargeNowPaise: 700,
            chargeNowGstPaise: 126,
            chargeNowTotalPaise: 826,
            payNowTotalPaise: 826,
            trialEndsAt: "2026-11-06T00:00:00.000Z",
        });
        const s = quoteSummary(q, { currentPlan: "Plan A" });
        expect(s.title).toBe("Start Plan C with your first month");
        expect(s.lead).toContain("₹8.26 (incl. GST)");
        expect(s.lead).toContain("isn't refunded");
        expect(s.lead).not.toMatch(/nothing is (owed|charged) today/i);
        // The promise names the action that keeps it (17 Oct 2026).
        expect(s.lead).toContain(
            "Cancel plan under Your plan before the month ends and you pay nothing more.",
        );
        expect(s.lines[1]).toMatchObject({
            label: "Then from",
            iso: "2026-11-06T00:00:00.000Z",
        });
    });

    it("free first days: nothing owed, and the autopay check named as refunded", () => {
        const s = quoteSummary(
            quote({
                kind: "TRIAL",
                payNowTotalPaise: 0,
                mandateCheck: "REFUNDED",
                trialEndsAt: "2026-10-18T00:00:00.000Z",
            }),
            { currentPlan: "Plan A" },
        );
        expect(s.title).toBe("Start your Plan C trial");
        expect(s.lead).toMatch(/Razorpay takes a small amount and refunds it/);
        expect(s.lead).toContain(
            "Cancel plan under Your plan before the trial ends and you pay nothing.",
        );
    });

    it("words the failure from the plan it's on, never 'back on Free'", () => {
        const s = quoteSummary(quote({ kind: "TRIAL", chargeNowPaise: 700 }), {
            currentPlan: "Plan B",
        });
        expect(s.lead).toContain("you stay on Plan B");
        expect(s.lead).not.toContain("back on Free");
    });

    it("yearly: one payment for 12 months, no autopay", () => {
        const q = quote({
            cycle: "year",
            payment: "ONE_TIME",
            termCharges: 1,
            mandateCheck: "NONE",
            payNowTotalPaise: 261_960,
        });
        const s = quoteSummary(q, { currentPlan: "Plan A" });
        expect(s.lead).toMatch(/^One payment for 12 months, no autopay/);
        expect(values(q)).toEqual(
            expect.arrayContaining([
                "₹2,619.60 (incl. GST)",
                "Before the year ends, we ask you to pay for the next one",
            ]),
        );
    });

    it("a yearly offer: the regular year struck before what is charged (DEC-239)", () => {
        const year = {
            cycle: "year" as const,
            payment: "ONE_TIME" as const,
            termCharges: 1,
            mandateCheck: "NONE" as const,
        };
        const offered = quoteSummary(
            quote({ ...year, regularPricePaise: 333_000 }),
            { currentPlan: "Plan A" },
        );
        const line = (q: typeof offered) =>
            q.lines.find((l) => l.label === "Plan C, yearly");
        expect(line(offered)).toMatchObject({
            was: "₹3,330",
            value: "₹222 + ₹39.96 GST = ₹261.96 a year",
        });
        const plain = quoteSummary(quote(year), { currentPlan: "Plan A" });
        expect(line(plain)?.was).toBeUndefined();
    });

    it("says an upgrade's charge today and when the plan's own start", () => {
        const s = quoteSummary(
            quote({
                kind: "UPGRADE",
                chargeNowPaise: 5_550,
                chargeNowGstPaise: 999,
                chargeNowTotalPaise: 6_549,
                payNowTotalPaise: 6_549,
                startAt: "2026-11-01T00:00:00.000Z",
            }),
        );
        expect(s.lines[0].value).toBe("₹55.50 + ₹9.99 GST = ₹65.49");
        expect(s.lines[2]).toMatchObject({
            label: "Then from",
            iso: "2026-11-01T00:00:00.000Z",
        });
    });

    it("the next autopay starts the day this one runs out, at today's price", () => {
        const s = quoteSummary(
            quote({
                kind: "RENEW",
                startAt: "2027-10-01T00:00:00.000Z",
                payNowTotalPaise: 0,
                mandateCheck: "REFUNDED",
            }),
        );
        expect(s.title).toBe("Approve your next Plan C autopay");
        expect(s.lead).toMatch(
            /^Your next autopay starts the day this one runs out, at today's price\./,
        );
        expect(s.lines[0]).toMatchObject({
            label: "From",
            iso: "2027-10-01T00:00:00.000Z",
        });
    });

    it("says how many charges the autopay covers, and never a term or a price promise (DEC-161)", () => {
        const s = quoteSummary(quote({ termCharges: 60 }), {
            currentPlan: "Plan A",
        });
        expect(s.lines.at(-1)).toEqual({
            label: "Autopay",
            value: "Covers 60 monthly charges. Before it runs out, we ask you to approve the next one",
        });
        for (const kind of ["NEW", "RENEW", "SCHEDULED", "UPGRADE"] as const) {
            const said = quoteSummary(
                quote({ kind, startAt: "2027-10-01T00:00:00.000Z" }),
                { currentPlan: "Plan A" },
            );
            expect(
                [
                    said.title,
                    said.lead,
                    ...said.lines.map((l) => `${l.label} ${l.value}`),
                ].join(" "),
            ).not.toMatch(/\bterm\b|price doesn't change|pay for the next 12/i);
        }
    });

    it("the plan it's on at a new price: approve it, and keep the price until it starts (DEC-161)", () => {
        const s = quoteSummary(
            quote({
                kind: "SCHEDULED",
                startAt: "2026-12-01T00:00:00.000Z",
                effectiveAt: "2026-12-01T00:00:00.000Z",
                payNowTotalPaise: 0,
                mandateCheck: "REFUNDED",
            }),
            { currentPlan: "Plan C", now: new Date("2026-10-20T00:00:00Z") },
        );
        expect(s.title).toBe("Approve Plan C's new price");
        expect(s.lead).toMatch(
            /You keep paying your current price until it starts\.$/,
        );
        expect(s.from).toBeNull();
        expect(s.lines.map((l) => l.label)).toEqual([
            "Starts",
            "Plan C, monthly",
            "Autopay",
        ]);
    });

    it("says a coupon's discount and the first charge after it", () => {
        const q = quote({
            coupon: { code: "HELLO", discountPaise: 2_200, charges: 2 },
            firstChargePaise: 20_000,
            firstChargeGstPaise: 3_600,
            firstChargeTotalPaise: 23_600,
        });
        expect(values(q)).toContain("₹22 off each of the first 2 months");
        expect(values(q)).toContain("₹200 + ₹36 GST = ₹236");
    });

    it("names the plan's automatic offer as an offer, never a code", () => {
        const q = quote({
            coupon: { code: null, discountPaise: 2_200, charges: 2 },
        });
        const lines = quoteSummary(q, { currentPlan: "Plan A" }).lines;
        expect(lines.map((l) => l.label)).toContain("Offer");
        expect(lines.map((l) => l.label).join()).not.toContain("Coupon");
    });

    it("needs no payment to move to free, and nothing for no change", () => {
        expect(
            quoteSummary(
                quote({
                    kind: "TO_FREE",
                    plan: { id: "a", name: "Plan A", version: 3 },
                }),
            ),
        ).toMatchObject({ confirm: "Move to Plan A", toPayment: false });
        expect(quoteSummary(quote({ kind: "NONE" })).confirm).toBeNull();
    });
});

describe("quoteSummary: when a change starts (DEC-159)", () => {
    const NOW = new Date("2026-10-13T00:00:00.000Z");
    const END = "2026-11-06T00:00:00.000Z";
    const at = (q: ChangeQuote, currentPlan = "Plan B") =>
        quoteSummary(q, { currentPlan, now: NOW });

    it("a dearer plan chosen during the first month starts today at its full price, and says the month ends", () => {
        const s = at(quote({ kind: "NEW", firstMonth: "NOW" }));
        expect(s.title).toBe("Upgrade to Plan C");
        expect(s.from).toBeNull();
        expect(s.lines[0]).toEqual({
            label: "Starts today",
            value: "₹261.96 now (incl. GST)",
        });
        expect(s.lead).toBe(
            "Plan C starts today at its full price, so your first month on Plan B ends now. What you paid for it isn't refunded. You pay Plan C's first month today as you set up UPI Autopay or a card for it. If it doesn't go through, you stay on Plan B.",
        );
        // The plan's own price and its autopay, never a first-month amount.
        expect(s.lines.map((l) => l.label)).toEqual([
            "Starts today",
            "Plan C, monthly",
            "Autopay",
        ]);
        expect(s).toMatchObject({
            confirm: "Continue to payment",
            toPayment: true,
        });
    });

    it("the same on yearly: one payment today, the month ends", () => {
        const s = at(
            quote({
                kind: "NEW",
                firstMonth: "NOW",
                cycle: "year",
                payment: "ONE_TIME",
                termCharges: 1,
                mandateCheck: "NONE",
                payNowTotalPaise: 261_960,
            }),
        );
        expect(s.lines[0]).toEqual({
            label: "Starts today",
            value: "₹2,619.60 now (incl. GST)",
        });
        expect(s.lead).toContain("your first month on Plan B ends now");
        expect(s.lead).toContain("One payment for 12 months, no autopay.");
    });

    it("a plan started from Free keeps its own words", () => {
        const s = at(quote({ firstMonth: null }), "Plan A");
        expect(s.title).toBe("Start Plan C");
        expect(s.lines.map((l) => l.label)).not.toContain("Starts today");
    });

    it("a cheaper plan says the date and the plan kept until then", () => {
        const s = at(
            quote({
                kind: "SCHEDULED",
                plan: { id: "b", name: "Plan B", version: 3 },
                startAt: END,
                effectiveAt: END,
                payNowTotalPaise: 0,
                mandateCheck: "REFUNDED",
            }),
            "Plan C",
        );
        expect(s.title).toBe("Move to Plan B");
        expect(s.from).toEqual({ iso: END, keep: "Plan C" });
        expect(s.lead).toMatch(/^Nothing is owed today\./);
        expect(s.lead).toMatch(/Nothing changes until it starts\.$/);
        expect(s.lines[0]).toMatchObject({ label: "Starts", iso: END });
    });

    it("during the first month it says the month runs out first, with nothing more charged", () => {
        const s = at(
            quote({
                kind: "SCHEDULED",
                firstMonth: "AT_END",
                plan: { id: "b", name: "Plan B", version: 3 },
                startAt: END,
                effectiveAt: END,
                payNowTotalPaise: 0,
                mandateCheck: "REFUNDED",
            }),
            "Plan C",
        );
        expect(s.from).toEqual({ iso: END, keep: "Plan C" });
        expect(s.lead).toMatch(
            /^Your first month runs to its end first, and nothing more is charged for Plan C\. /,
        );
    });

    it("Free waits for what was paid, and says nothing more is charged", () => {
        const free = (over: Partial<ChangeQuote>) =>
            at(
                quote({
                    kind: "TO_FREE",
                    plan: { id: "a", name: "Plan A", version: 3 },
                    payNowTotalPaise: 0,
                    mandateCheck: "NONE",
                    ...over,
                }),
            );
        const paid = free({ effectiveAt: END });
        expect(paid.from).toEqual({ iso: END, keep: "Plan B" });
        expect(paid.lead).toBe(
            "Nothing more is charged. After that, anything over Free's limits stays readable, but you can't add more.",
        );
        const first = free({ effectiveAt: END, firstMonth: "AT_END" });
        expect(first.from).toEqual({ iso: END, keep: "Plan B" });
        expect(first.lead).toMatch(
            /^Your first month runs to its end and nothing more is charged\./,
        );
        // Nothing paid ahead: today, and no "until then".
        const today = free({ effectiveAt: NOW.toISOString() });
        expect(today.from).toBeNull();
        expect(today.lead).toMatch(/^From today, /);
    });

    it("an upgrade in a paid period and a renewal say no date to wait for", () => {
        expect(at(quote({ kind: "UPGRADE", startAt: END })).from).toBeNull();
        expect(at(quote({ kind: "RENEW", startAt: END })).from).toBeNull();
    });
});

describe("endingAddonsNote (DEC-157)", () => {
    const person = {
        id: "person-b",
        name: "One more person",
        quantity: 2,
        onNewPlan: "One more person on C",
    };

    it("names one add-on that ends, how many are held, and the new plan's own", () => {
        expect(
            endingAddonsNote(quote({ addonsEnding: [person] }), {
                currentPlan: "Plan B",
            }),
        ).toBe(
            "This add-on ends with Plan B: One more person × 2. After the change you can add One more person on C on Plan C, from Add-ons on this page. Nothing is added for you.",
        );
    });

    it("lists several, and says nothing of the new plan when it has none of the kind", () => {
        expect(
            endingAddonsNote(
                quote({
                    addonsEnding: [
                        { ...person, onNewPlan: null },
                        {
                            id: "bills",
                            name: "Bills on their own",
                            quantity: 1,
                            onNewPlan: null,
                        },
                    ],
                }),
                { currentPlan: "Plan B" },
            ),
        ).toBe(
            "These add-ons end with Plan B: One more person × 2, Bills on their own.",
        );
    });

    it("names a new plan's add-on once, however many it stands in for", () => {
        const note = endingAddonsNote(
            quote({
                addonsEnding: [
                    person,
                    { ...person, id: "person-old", name: "A person" },
                ],
            }),
        );
        expect(note).toContain("end with your current plan:");
        expect(note?.match(/One more person on C/g)).toHaveLength(1);
    });

    it("is nothing when none ends, or the API sent none", () => {
        expect(endingAddonsNote(quote({ addonsEnding: [] }))).toBeNull();
        expect(endingAddonsNote(quote())).toBeNull();
    });
});

describe("cancelWords: Cancel plan's confirm (17 Oct 2026)", () => {
    const NOW = new Date("2026-10-13T00:00:00.000Z");
    const END = "2026-11-06T00:00:00.000Z";
    const free = (over: Partial<ChangeQuote> = {}) =>
        quote({
            kind: "TO_FREE",
            plan: { id: "a", name: "Plan A", version: 3 },
            effectiveAt: END,
            ...over,
        });
    const said = (w: ReturnType<typeof cancelWords>) =>
        `${w.lead}${w.iso ? "‹date›" : ""}${w.tail}`;

    it("monthly: autopay stops, the plan is kept to the API's date, then Free", () => {
        const w = cancelWords(free(), {
            planName: "Plan B",
            yearly: false,
            now: NOW,
        });
        expect(w).toMatchObject({
            title: "Cancel your plan?",
            confirm: "Cancel plan",
            keep: "Keep Plan B",
            iso: END,
        });
        expect(said(w)).toBe(
            "Autopay stops, so nothing more is charged. You keep Plan B until ‹date›, then move to Plan A. After that, anything over Free's limits stays readable, but you can't add more. This cannot be undone.",
        );
    });

    it("in the first month: nothing more after it, as the first month's copy promised", () => {
        const w = cancelWords(free({ firstMonth: "AT_END" }), {
            planName: "Plan B",
            yearly: false,
            now: NOW,
        });
        expect(w.lead).toBe(
            "Autopay stops, so nothing more is charged after your first month. You keep Plan B until ",
        );
        expect(w.iso).toBe(END);
    });

    it("yearly: no autopay to stop; the year paid for runs out, and the next isn't asked for", () => {
        const w = cancelWords(free(), {
            planName: "Plan B",
            yearly: true,
            now: NOW,
        });
        expect(said(w)).toMatch(
            /^We won't ask you to pay for another year\. You keep Plan B until ‹date›, the end of the year you paid for, then move to Plan A\./,
        );
        expect(said(w)).not.toMatch(/autopay/i);
    });

    it("nothing paid ahead: Free from today, with no date", () => {
        const w = cancelWords(free({ effectiveAt: NOW.toISOString() }), {
            planName: "Plan B",
            yearly: false,
            now: NOW,
        });
        expect(w.iso).toBeNull();
        expect(w.lead).toBe(
            "Autopay stops and you move to Plan A today. From then, anything over Free's limits stays readable, but you can't add more. This cannot be undone.",
        );
    });
});

describe("a plan paid one month at a time (Global, stage 9)", () => {
    it("says a month, never a year", () => {
        const words = quoteSummary(
            quote({ kind: "NEW", cycle: "month", payment: "ONE_TIME" }),
            { currentPlan: "Free" },
        );
        const all = JSON.stringify(words);
        expect(all).toContain("One payment for one month");
        expect(all).not.toMatch(/12 months|year/);
    });

    it("names the add-ons a month paid on carries, and none otherwise", () => {
        const withAddons = quoteSummary(
            quote({
                kind: "NEW",
                cycle: "month",
                payment: "ONE_TIME",
                addonsNowPaise: 500,
            }),
            { currentPlan: "Grow" },
        );
        expect(
            withAddons.lines.find(
                (l) => l.label === "Your add-ons, for the month",
            ),
        ).toBeTruthy();
        const without = quoteSummary(
            quote({ kind: "NEW", cycle: "month", payment: "ONE_TIME" }),
            { currentPlan: "Free" },
        );
        expect(JSON.stringify(without)).not.toContain("add-ons, for");
    });
});

describe("a change's quote on Saroh's own bills (U11, boards 2, 15)", () => {
    // Sample catalogue (U3): plan b 11,100, its offer 8,325; pack 3,300.
    const tq = (over: Partial<TokenQuote> = {}): TokenQuote => ({
        collection: "TOKENS",
        kind: "CHANGE",
        plan: { id: "b", name: "Plan B", version: 3 },
        cycle: "month",
        bill: {
            lines: [
                {
                    kind: "CHARGE",
                    ref: "more-things",
                    description: "More things × 1, 16 Jun to 15 Jul",
                    quantity: 1,
                    unitPaise: 3_300,
                    discountPaise: 825,
                    taxablePaise: 2_475,
                    gstRateBps: 1_800,
                    amountPaise: 2_921,
                },
                {
                    kind: "CREDIT",
                    ref: "credit",
                    description:
                        "Credit for unused days, 16 Jun to 30 Jun (invoice SA/30-31/00012)",
                    quantity: 1,
                    unitPaise: 0,
                    discountPaise: 0,
                    taxablePaise: -600,
                    gstRateBps: 1_800,
                    amountPaise: -708,
                },
            ],
            totals: { taxPaise: 337, totalPaise: 2_212 },
            cycleStart: "2030-06-16",
            cycleLast: "2030-07-15",
        },
        next: {
            renewalOn: "2030-07-16",
            renewalTotalPaise: 12_745,
            postOfferFrom: null,
            postOfferTotalPaise: null,
        },
        collect: {
            by: "ONE_TIME",
            stepPaise: null,
            reason: "WITHIN_STEP",
            problem: null,
        },
        offer: { applied: true, endsOn: null, refusal: null },
        coupon: null,
        effectiveOn: null,
        pausesOnMove: [],
        message: "the API's line",
        then: null,
        currency: "INR",
        ...over,
    });

    it("a credit prints with its minus and its invoice number; the offer is its own minus line", () => {
        const lines = quoteLines(tq(), "INR");
        expect(lines).toContainEqual({
            label: "Credit for unused days, 16 Jun to 30 Jun (invoice SA/30-31/00012)",
            value: "−₹6.00",
        });
        expect(lines).toContainEqual({
            label: "Launch offer",
            value: "−₹8.25",
        });
        // Board 2: the last line is "Total"; the cycle and the next bill sit outside the bill.
        expect(lines.at(-1)).toEqual({ label: "Total", value: "₹22.12" });
        expect(JSON.stringify(lines)).not.toMatch(
            /New cycle|Next bill|Pay now/,
        );
    });

    it("board 2: the price after the offer is said once, by the offer's line or, on a move up, by its date", () => {
        const after = {
            renewalOn: "2030-07-16",
            renewalTotalPaise: 12_745,
            postOfferFrom: "2030-09-16",
            postOfferTotalPaise: 47_200,
        };
        const offer = { applied: true, endsOn: "2030-09-01", refusal: null };
        const notesOf = (kind: "CHANGE" | "UPGRADE") =>
            tokenQuoteSummary(
                { ...tq(), kind, next: after, offer },
                { currency: "INR", title: "x", today: "2030-06-16" },
            ).notes;
        expect(notesOf("CHANGE").filter((n) => n.startsWith("From "))).toEqual(
            [],
        );
        expect(notesOf("CHANGE").some((n) => n.startsWith("Offer price"))).toBe(
            true,
        );
        expect(notesOf("UPGRADE")).toEqual(["From 16 Sep: ₹472 a month"]);
    });

    it("board 2: the title, the new cycle under it, no lead line; within the step the autopay line says the next bill", () => {
        const s = tokenQuoteSummary(tq(), {
            currency: "INR",
            title: "Add 1 more things",
            today: "2030-06-16",
        });
        expect(s).toMatchObject({
            title: "Add 1 more things",
            lead: "New cycle 16 Jun to 15 Jul",
            next: null,
            autopay: {
                text: "Your autopay continues. Next bill ₹127.45 on 16 Jul.",
                mark: "continues",
            },
            cancel: "Cancel",
            confirm: "Pay ₹22.12",
        });
        const off = tokenQuoteSummary(
            tq({
                collect: {
                    by: "ONE_TIME",
                    stepPaise: null,
                    reason: "AUTOPAY_OFF",
                    problem: null,
                },
            }),
            { currency: "INR", today: "2030-06-16" },
        );
        expect(off.next).toEqual({
            label: "Next bill · 16 Jul",
            value: "₹127.45",
        });
        expect(off.autopay).toEqual({
            text: "Paid once now. Autopay stays off.",
            mark: "info",
        });
    });

    it("board 11: paid while the bank confirms autopay says so, never 'stays off'", () => {
        const s = tokenQuoteSummary(
            tq({
                collect: {
                    by: "ONE_TIME",
                    stepPaise: null,
                    reason: "AUTOPAY_OFF",
                    problem: null,
                    settingUp: true,
                },
            }),
            { currency: "INR" },
        );
        expect(s.autopay?.text).toBe(
            "Paid once now. Your bank is confirming autopay. This can take up to a day.",
        );
        expect(JSON.stringify(s)).not.toContain("stays off");
    });

    it("within the step: autopay continues, with the next bill", () => {
        expect(collectNote(tq(), "INR")).toBe(
            "Your autopay continues. Next bill ₹127.45 on 16 Jul 2030.",
        );
    });

    it("the step rises: the new limit, approved with this payment", () => {
        expect(
            collectNote(
                tq({
                    collect: {
                        by: "SETUP",
                        stepPaise: 40_000,
                        reason: null,
                        problem: null,
                    },
                }),
                "INR",
            ),
        ).toBe(
            "This raises your autopay limit to ₹400. You'll approve it in your UPI app with this payment.",
        );
    });

    it("above the limit banks allow (R37): paid now, then by link, the autopay stops", () => {
        expect(
            collectNote(
                tq({
                    collect: {
                        by: "ONE_TIME",
                        stepPaise: null,
                        reason: "ABOVE_TOP_STEP",
                        problem: null,
                    },
                    next: {
                        renewalOn: "2030-07-16",
                        renewalTotalPaise: 70_000,
                        postOfferFrom: null,
                        postOfferTotalPaise: null,
                    },
                }),
                "INR",
            ),
        ).toBe(
            "This brings your monthly bill to ₹700, above the limit banks allow for autopay. Pay ₹22.12 now. From 16 Jul 2030 we'll email you a bill each month to pay by link. Your current autopay stops.",
        );
    });

    it("the offer refused (R36): its line, and no offer line on the bill", () => {
        const refused = tq({
            offer: { applied: false, endsOn: null, refusal: "refused" },
        });
        expect(offerNote(refused, "INR")).toBe(OFFER_REFUSED);
        const summary = tokenQuoteSummary(refused, { currency: "INR" });
        // Board 2, frame 9: said above the bill, not among the notes under it.
        expect(summary.offerRefused).toBe(OFFER_REFUSED);
        expect(summary.notes).not.toContain(OFFER_REFUSED);
        // Outside India no GSTIN is named.
        expect(offerNote(refused, "USD")).toBe(
            "The launch offer has already been used on an account linked to you, so this plan is at the regular price.",
        );
    });

    it("a credit covering the whole bill: nothing to pay, Confirm", () => {
        const s = tokenQuoteSummary(
            tq({
                bill: {
                    lines: [],
                    totals: { taxPaise: 0, totalPaise: 0 },
                    cycleStart: "2030-06-16",
                    cycleLast: "2030-07-15",
                },
            }),
            { currency: "INR" },
        );
        expect(s.autopay).toEqual({
            text: "Nothing to pay. Your new cycle starts today.",
            mark: "info",
        });
        expect(s).toMatchObject({
            lead: "New cycle 16 Jun 2030 to 15 Jul 2030",
            confirm: "Confirm",
            toPayment: false,
            free: true,
        });
    });

    it("a move down: when, nothing charged, and what pauses (board 13)", () => {
        const s = tokenQuoteSummary(
            tq({
                kind: "SCHEDULED",
                bill: null,
                next: null,
                collect: null,
                effectiveOn: "2030-07-16",
                pausesOnMove: ["2 team members", "140 products", "1 place"],
                message:
                    "From 16 Jul 2030 you're on Plan A. Nothing is charged now.",
                plan: { id: "a", name: "Plan A", version: 3 },
            }),
            { currency: "INR", currentPlan: "Plan B", today: "2030-06-16" },
        );
        // This year's day has no year (the API's words do).
        expect(s).toMatchObject({
            title: "Move to Plan A",
            lead: "From 16 Jul you're on Plan A. Nothing is charged now.",
            pauses: {
                on: "16 Jul",
                items: ["2 team members", "140 products", "1 place"],
            },
            cancel: "Keep Plan B",
            confirm: "Move to Plan A",
            toPayment: false,
        });
    });

    it("a first checkout offers UPI, card or a bill by link each month", () => {
        const s = tokenQuoteSummary(
            tq({
                kind: "NEW",
                collect: {
                    by: "SETUP",
                    stepPaise: 20_000,
                    reason: null,
                    problem: null,
                },
            }),
            { currency: "INR" },
        );
        // Board 2, frame 7: the limit is said under its choice, not in a line of its own.
        expect(s.chooses).toEqual({
            link: true,
            approves:
                "You approve up to ₹200 a month. We only ever charge your bill.",
        });
        expect(s.autopay).toBeNull();
    });

    it("board 2: the offer is one line after the items, each at its full price", () => {
        const item = (ref: string, unit: number, off: number) => ({
            kind: "CHARGE",
            ref,
            description: `Item ${ref}`,
            quantity: 1,
            unitPaise: unit,
            discountPaise: off,
            taxablePaise: 1,
            gstRateBps: 1_800,
            amountPaise: 1,
        });
        const credit = must(must(tq().bill).lines[1]);
        const q = tq({
            bill: {
                lines: [
                    item("plan", 11_100, 2_775),
                    item("p", 3_300, 825),
                    credit,
                ],
                totals: {
                    taxPaise: 337,
                    totalPaise: 2_212,
                    discountPaise: 3_600,
                },
                cycleStart: "2030-06-16",
                cycleLast: "2030-07-15",
            },
        });
        expect(
            quoteLines(q, "INR").map((l) => `${l.label} ${l.value}`),
        ).toEqual([
            "Item plan ₹111.00",
            "Item p ₹33.00",
            "Launch offer −₹36.00",
            `${credit.description} −₹6.00`,
            "GST 18% ₹3.37",
            "Total ₹22.12",
        ]);
        // An item of two units: its full price isn't the API's to print, so nothing is summed here.
        const two = tq({
            bill: {
                ...must(q.bill),
                lines: [
                    {
                        ...item("p", 3_300, 1_650),
                        quantity: 2,
                        taxablePaise: 4_950,
                    },
                ],
            },
        });
        expect(quoteLines(two, "INR").map((l) => l.label)).toEqual([
            "Item p",
            "GST 18%",
            "Total",
        ]);
    });

    it("boards 5 and 14: a first plan paid once is 'Start ‹plan›', one payment, the price struck, 'Total, paid today'", () => {
        const first = (over: Partial<TokenQuote>) =>
            tq({
                kind: "NEW",
                bill: {
                    lines: [
                        {
                            kind: "CHARGE",
                            ref: "plan",
                            description: "Plan B, 16 Jun to 15 Jul",
                            quantity: 1,
                            unitPaise: 11_100,
                            discountPaise: 2_775,
                            taxablePaise: 8_325,
                            gstRateBps: 0,
                            amountPaise: 8_325,
                        },
                    ],
                    totals: {
                        taxPaise: 0,
                        totalPaise: 8_325,
                        discountPaise: 2_775,
                    },
                    cycleStart: "2030-06-16",
                    cycleLast: "2030-07-15",
                },
                collect: {
                    by: "ONE_TIME",
                    stepPaise: null,
                    reason: "NOT_INR",
                    problem: null,
                },
                offer: { applied: true, endsOn: "2030-12-16", refusal: null },
                message: "Each month we email you a bill to pay by card.",
                currency: "USD",
                ...over,
            });
        const s = tokenQuoteSummary(first({}), {
            currentPlan: "Free",
            today: "2030-06-16",
            offerLine: "the card's offer line.",
            yearlyPaid: 9,
        });
        expect(s).toMatchObject({
            title: "Start Plan B",
            lead: "One payment for one month, no autopay. You're on Plan B as soon as it goes through. If it doesn't go through, you stay on Free.",
            lines: [
                {
                    label: "Plan B, monthly · 16 Jun to 15 Jul",
                    was: "$111.00",
                    value: "$83.25",
                },
                { label: "Total, paid today", value: "$83.25" },
            ],
            strong: "the card's offer line.",
            notes: [],
            payBy: {
                label: "How you pay",
                value: "Card only",
                note: "Each month we email you a bill to pay by card.",
            },
            next: null,
            autopay: null,
            chooses: null,
            cancel: "Cancel",
            confirm: "Continue to payment",
            toPayment: true,
        });
        // Board 14: a year, in rupees. The months are the catalogue's, never typed here.
        const year = tokenQuoteSummary(
            first({
                kind: "YEARLY",
                cycle: "year",
                currency: "INR",
                collect: {
                    by: "ONE_TIME",
                    stepPaise: null,
                    reason: "YEARLY",
                    problem: null,
                },
            }),
            {
                currentPlan: "Free",
                today: "2030-06-16",
                offerLine: "the card's offer line.",
                yearlyPaid: 9,
            },
        );
        expect(year).toMatchObject({
            title: "Start Plan B",
            lead: "One payment for 12 months, no autopay. You're on Plan B as soon as it goes through. If it doesn't go through, you stay on Free.",
            strong: "the card's offer line (pay 9 months, get 12).",
            payBy: null,
            confirm: "Continue to payment",
        });
        expect(year.lines[0]?.label).toBe("Plan B, yearly · 16 Jun to 15 Jul");
        // A year bought from a monthly plan (its credit on the bill) keeps "Change to" and the API's line.
        const moved = tokenQuoteSummary(
            first({
                kind: "YEARLY",
                cycle: "year",
                currency: "INR",
                bill: must(tq().bill),
                collect: {
                    by: "ONE_TIME",
                    stepPaise: null,
                    reason: "YEARLY",
                    problem: null,
                },
            }),
            { currentPlan: "Plan B" },
        );
        expect(moved.title).toBe("Change to Plan B");
        expect(moved.autopay?.text).toBe(
            "Each month we email you a bill to pay by card.",
        );
    });

    it("board 11: once paid, the bank confirming autopay and the next bill", () => {
        expect(paidWords(tq(), true, "2030-06-16")).toBe(
            "Your bank is confirming autopay. This can take up to a day. Next bill ₹127.45 on 16 Jul.",
        );
        expect(paidWords(tq(), false, "2030-06-16")).toBe(
            "Next bill ₹127.45 on 16 Jul.",
        );
        expect(paidWords(tq({ next: null }), false)).toBe("");
    });

    it("paid once with no autopay: to which day, and Global's next bill by email (owner, 2 Dec 2026)", () => {
        const once = (reason: "YEARLY" | "NOT_INR") => ({
            by: "ONE_TIME" as const,
            stepPaise: null,
            reason,
            problem: null,
        });
        const year = tq({
            kind: "YEARLY",
            cycle: "year",
            collect: once("YEARLY"),
            next: { ...must(tq().next), renewalTotalPaise: null },
        });
        must(year.bill).cycleLast = "2031-06-15";
        const lines = must(year.bill).lines;
        must(year.bill).lines = lines.filter((l) => l.kind === "CHARGE");
        expect(paidWords(year, false, "2030-06-16")).toBe(
            "Paid for 12 months, to 15 Jun 2031. No autopay.",
        );
        // A year bought mid-cycle is credited for what was paid: not said as twelve months.
        expect(
            paidWords(
                { ...year, bill: { ...must(year.bill), lines } },
                false,
                "2030-06-16",
            ),
        ).toBe("Paid to 15 Jun 2031. No autopay.");
        expect(
            paidWords(
                tq({ kind: "NEW", collect: once("NOT_INR"), currency: "USD" }),
                false,
                "2030-06-16",
            ),
        ).toBe(
            "Paid for one month, to 15 Jul. No autopay. Next bill $127.45 on 16 Jul. We email it to you to pay by card.",
        );
    });

    it("Free: kept to the cycle's end, autopay stopped, packs end, no refund (board 12)", () => {
        const free = tq({
            kind: "TO_FREE",
            bill: null,
            next: null,
            collect: null,
            effectiveOn: "2030-07-16",
            pausesOnMove: ["1 place"],
            plan: { id: "a", name: "Free", version: 3 },
        });
        const later = tokenQuoteSummary(free, {
            currentPlan: "Plan B",
            today: "2030-07-01",
        });
        expect(later).toMatchObject({
            title: "Choose Free",
            lead: "Plan B stays until 15 Jul, then Free. Autopay stops now and nothing more is charged. Packs end with the plan. Payments aren't refunded.",
            pauses: { on: "16 Jul", items: ["1 place"] },
            cancel: "Keep Plan B",
            confirm: "Choose Free",
        });
        const now = tokenQuoteSummary(
            { ...free, effectiveOn: "2030-07-01" },
            { currentPlan: "Plan B", today: "2030-07-01" },
        );
        expect(now.lead).toBe(
            "Your open bill is cancelled and you move to Free now.",
        );
    });

    it("Undo: the change waiting for the cycle's end is called off", () => {
        const s = tokenQuoteSummary(
            tq({ kind: "NONE", bill: null, next: null, collect: null }),
            { currentPlan: "Plan B" },
        );
        expect(s).toMatchObject({
            title: "Stay on Plan B",
            confirm: "Undo the change",
            toPayment: false,
        });
    });

    it("board 13: a move down past a bill being collected says so in its own note", () => {
        const s = tokenQuoteSummary(
            tq({
                kind: "SCHEDULED",
                bill: null,
                next: null,
                collect: null,
                effectiveOn: "2030-08-16",
                message:
                    "From 16 Aug 2030 you're on Plan A. Nothing is charged now.",
                notice: "Your 16 Jul 2030 bill is already being collected, so this applies from 16 Aug 2030.",
                pausesOnMove: ["1 place"],
            }),
            { currentPlan: "Plan B" },
        );
        expect(s.notice).toBe(
            "Your 16 Jul 2030 bill is already being collected, so this applies from 16 Aug 2030.",
        );
        expect(s.pauses).toEqual({ on: "16 Aug 2030", items: ["1 place"] });
        expect(tokenQuoteSummary(tq(), {}).notice).toBeNull();
    });
});

describe("offerStrike: the picker's launch-offer price (U11, board 5)", () => {
    // Sample catalogue (U3): plan b 11,100, its offer 8,325.
    const planB = {
        kind: "CHARGE",
        ref: "plan",
        description: "Plan B, 16 Jun to 15 Jul",
        quantity: 1,
        unitPaise: 11_100,
        discountPaise: 2_775,
        taxablePaise: 8_325,
        gstRateBps: 1_800,
        amountPaise: 9_824,
    };
    const quote = (over: Partial<TokenQuote> = {}): TokenQuote => ({
        collection: "TOKENS",
        kind: "NEW",
        plan: { id: "b", name: "Plan B", version: 3 },
        cycle: "month",
        bill: {
            lines: [planB],
            totals: { taxPaise: 1_499, totalPaise: 9_824 },
            cycleStart: "2030-06-16",
            cycleLast: "2030-07-15",
        },
        next: null,
        collect: null,
        offer: { applied: true, endsOn: "2030-12-16", refusal: null },
        coupon: null,
        effectiveOn: null,
        pausesOnMove: [],
        message: null,
        then: null,
        ...over,
    });

    it("a first plan in the offer: the regular price struck, the offer's, and its months", () => {
        expect(offerStrike(quote(), { months: 6 })).toEqual({
            was: "₹111",
            amount: "₹83.25",
            line: "₹83.25 a month for 6 months, then ₹111 + GST.",
        });
    });

    it("a change during the offer says its last day, not the catalogue's months", () => {
        expect(
            offerStrike(quote({ kind: "UPGRADE" }), {
                months: 6,
                today: "2030-06-16",
            })?.line,
        ).toBe("Offer price until 15 Dec, then ₹111 + GST a month.");
    });

    it("yearly: the first year, then year 2 at the regular price", () => {
        expect(offerStrike(quote({ cycle: "year" }), { months: 6 })?.line).toBe(
            "₹83.25 + GST for your first year. Year 2 is ₹111 + GST.",
        );
    });

    it("no strike when the offer is refused (R36), not applied, a coupon gave it, or on the old path", () => {
        expect(
            offerStrike(
                quote({
                    offer: {
                        applied: false,
                        endsOn: null,
                        refusal: OFFER_REFUSED,
                    },
                }),
                { months: 6 },
            ),
        ).toBeNull();
        expect(
            offerStrike(
                quote({
                    offer: { applied: false, endsOn: null, refusal: null },
                }),
                { months: 6 },
            ),
        ).toBeNull();
        expect(
            offerStrike(
                quote({ coupon: { code: "SAMPLE", applied: true, why: null } }),
                { months: 6 },
            ),
        ).toBeNull();
        expect(
            offerStrike(
                quote({
                    bill: {
                        lines: [
                            {
                                ...planB,
                                discountPaise: 0,
                                taxablePaise: 11_100,
                            },
                        ],
                        totals: { taxPaise: 1_998, totalPaise: 13_098 },
                        cycleStart: "2030-06-16",
                        cycleLast: "2030-07-15",
                    },
                }),
                { months: 6 },
            ),
        ).toBeNull();
        // The old path's quote has no `collection: "TOKENS"`.
        expect(
            offerStrike(
                { kind: "UPGRADE", payNowTotalPaise: 100 },
                { months: 6 },
            ),
        ).toBeNull();
        expect(offerStrike(null, { months: 6 })).toBeNull();
    });
});

describe("packToStart (U16 Y3b)", () => {
    it("the first held pack at its quantity; none without a pack line", () => {
        const q = {
            collection: "TOKENS",
            kind: "CHANGE",
            plan: { id: "b", name: "Plan B", version: 3 },
            cycle: "month",
            bill: {
                lines: [
                    {
                        kind: "CHARGE",
                        ref: "more-things",
                        description: "More things × 2",
                        quantity: 2,
                        amountPaise: 7_788,
                    },
                ],
                totals: { taxPaise: 1_188, totalPaise: 7_788 },
                cycleStart: "2030-10-01",
                cycleLast: "2030-10-31",
            },
            next: null,
            collect: null,
            offer: { applied: false, endsOn: null, refusal: null },
            coupon: null,
            effectiveOn: null,
            pausesOnMove: [],
            message: null,
            then: null,
        } satisfies TokenQuote;
        expect(packToStart(q)).toEqual({ addonId: "more-things", quantity: 2 });
        expect(packToStart({ ...q, bill: null })).toBeNull();
    });
});
