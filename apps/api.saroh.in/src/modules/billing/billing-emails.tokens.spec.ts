import {
    addonsLapsedEmail,
    autopayEndedTokenEmail,
    autopayOffEmail,
    billDueSoonEmail,
    billToPayDueEmail,
    billToPayOpenedEmail,
    cardExpiringEmail,
    offerEndingEmail,
    paymentDueReminderEmail,
} from "./billing-emails-tokens";

const base = {
    businessName: "Asha's Shop",
    planName: "Plan B",
    amount: "₹127.45",
    inr: true,
    payUrl: "https://app.example.com/pay/tok",
};
const opened = (
    over: Partial<Parameters<typeof billToPayOpenedEmail>[0]> = {},
) =>
    billToPayOpenedEmail({
        ...base,
        variant: "NO_AUTOPAY",
        reason: "AUTOPAY_OFF",
        cycle: "month",
        payBy: "16 Jul 2030",
        dueAt: "23 Jul 2030",
        planUrl: "https://app.example.com/settings/billing",
        ...over,
    });
const text = (html: string) =>
    html
        .replace(/<[^>]+>/g, " ")
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, "&");

describe("token-path billing mail (billing map U8)", () => {
    it("BILL_TO_PAY OPENED, no autopay: ready, GST included, pay by, the link's privacy, one Pay button", () => {
        const e = opened();
        expect(e.subject).toBe("Asha's Shop's bill for Plan B is ready");
        expect(text(e.html)).toContain(
            "next month of Plan B is ₹127.45, GST included. Pay by 16 Jul 2030 to keep going without a break.",
        );
        expect(text(e.html)).toContain(
            "It shows only the amount and your business name.",
        );
        expect(e.html).toContain("Pay ₹127.45");
        expect(text(e.html)).not.toMatch(/fail|due/i);
        // The payer may not be the owner: the link can go on to them.
        expect(text(e.html)).toContain(
            "You can forward this link to whoever pays.",
        );
        expect(text(e.html)).not.toContain("Anyone with this link");
    });

    it.each([
        ["YEARLY", "year 2 is at the regular yearly price"],
        ["ABOVE_TOP_STEP", "paid by link each month"],
        ["KILL_SWITCH", "Your autopay stays set up."],
    ])("BILL_TO_PAY OPENED %s adds its line", (reason, line) => {
        expect(text(opened({ reason, offerEnded: true }).html)).toContain(line);
    });

    it("YEARLY: the offer-price line only on the renewal after a year at an offer price", () => {
        expect(text(opened({ reason: "YEARLY" }).html)).not.toContain(
            "offer price",
        );
        expect(
            text(opened({ reason: "YEARLY", offerEnded: true }).html),
        ).toContain(
            "Your offer price was for the first year, so year 2 is at the regular yearly price.",
        );
    });

    it("ABOVE_TOKEN asks for a higher limit, with both buttons", () => {
        const e = opened({
            variant: "ABOVE_TOKEN",
            reason: "ABOVE_TOKEN",
            limit: "₹200",
        });
        expect(e.subject).toBe(
            "Approve a higher autopay limit for Asha's Shop",
        );
        expect(text(e.html)).toContain(
            "more than the ₹200 a month you approved for autopay",
        );
        expect(e.html).toContain("Set up autopay");
        expect(e.html).toContain("Pay ₹127.45");
    });

    it("AUTOPAY_FAILED says it didn't go through, and NOTICE_FAILED says why", () => {
        const failed = opened({ variant: "AUTOPAY_FAILED", reason: "FAILED" });
        expect(failed.subject).toContain("didn't go through");
        expect(text(failed.html)).toContain("Your autopay couldn't pay");
        expect(text(failed.html)).toContain(
            "Pay by 23 Jul 2030 to keep Plan B",
        );
        const notice = opened({
            variant: "AUTOPAY_FAILED",
            reason: "NOTICE_FAILED",
        });
        expect(text(notice.html)).toContain(
            "This month's autopay couldn't run.",
        );
        expect(text(notice.html)).not.toContain("advance notice");
    });

    it("ADDONS: the packs bill, and the yearly plan paid to its end; never a failed word", () => {
        const e = opened({ variant: "ADDONS", yearEnd: "31 Mar 2031" });
        expect(e.subject).toContain("packs bill is ready");
        expect(text(e.html)).toContain(
            "Plan B yearly itself is paid to 31 Mar 2031",
        );
        expect(text(e.html)).not.toMatch(/fail/i);
    });

    it("RENEWAL_DAY: payment due, Free after, nothing lost; ADDONS: the packs stop, the plan stays; DISPUTE_LOST says the bank took it back", () => {
        const due = billToPayDueEmail({
            ...base,
            dueAt: "23 Jul 2030",
            addons: false,
        });
        expect(due.subject).toContain("Plan B payment is due");
        expect(text(due.html)).toContain(
            "moves to the Free plan. Nothing you made is lost.",
        );
        const packs = billToPayDueEmail({
            ...base,
            dueAt: "23 Jul 2030",
            addons: true,
        });
        expect(text(packs.html)).toContain(
            "your packs stop; Plan B yearly stays",
        );
        const dispute = billToPayDueEmail({
            ...base,
            dueAt: "23 Jul 2030",
            addons: false,
            disputedCycle: "16 Jun 2030 to 15 Jul 2030",
        });
        expect(text(dispute.html)).toContain(
            "after a dispute, so this bill is due again",
        );
    });

    it("the bill-to-pay RENEWAL reminder never says failed", () => {
        const e = billDueSoonEmail({ ...base, payBy: "16 Jul 2030" });
        // R18: "pay by", never "due", to a payer who isn't late.
        expect(e.subject).toBe("Pay Asha's Shop's bill by 16 Jul 2030");
        expect(text(e.html)).toContain("Pay it by 16 Jul 2030");
        expect(e.subject + text(e.html)).not.toMatch(/fail|due/i);
    });

    it("PAYMENT_DUE_REMINDER: 2 days left", () => {
        const e = paymentDueReminderEmail({
            ...base,
            dueAt: "23 Jul 2030",
            addons: false,
        });
        expect(e.subject).toBe("2 days left to keep Plan B");
        expect(text(e.html)).toContain(
            "Pay by 23 Jul 2030 or Asha's Shop moves to the Free plan",
        );
    });

    it("dollar bills carry no GST words", () => {
        const e = opened({ amount: "USD 22.00", inr: false, reason: "GLOBAL" });
        expect(text(e.html)).toContain("is USD 22.00. Pay by");
        expect(text(e.html)).not.toMatch(/GST/);
    });

    it("ADDONS_LAPSED, CARD_EXPIRING, OFFER_ENDING and AUTOPAY_OFF name their one action", () => {
        expect(
            addonsLapsedEmail({
                businessName: "B",
                planName: "Plan B",
                dueAt: "23 Jul 2030",
                planUrl: "u",
            }).subject,
        ).toBe("B's packs have stopped");
        const card = cardExpiringEmail({
            businessName: "B",
            planName: "Plan B",
            last4: "4242",
            renewsOn: "16 Jul 2030",
            planUrl: "u",
        });
        expect(text(card.html)).toContain(
            "The card ending 4242 expires before 16 Jul 2030",
        );
        const offer = offerEndingEmail({
            businessName: "B",
            planName: "Plan B",
            endsOn: "31 Jul 2030",
            firstFullDay: "16 Aug 2030",
            postOfferAmount: "₹131.00",
            inr: true,
            addons: false,
            collect: "AUTOPAY",
            planUrl: "u",
        });
        expect(text(offer.html)).toContain(
            "From 16 Aug 2030, Plan B is ₹131.00 a month, GST included.",
        );
        expect(text(offer.html)).toContain(
            "Your autopay pays it. Nothing to do.",
        );
        const off = autopayOffEmail({
            businessName: "B",
            planName: "Plan B",
            lastDay: "15 Jul 2030",
            renewsOn: "16 Jul 2030",
            planUrl: "u",
        });
        expect(off.subject).toBe("Autopay is off for B");
        expect(text(off.html)).toContain(
            "Plan B stays until 15 Jul 2030. On 16 Jul 2030 we'll email you a bill to pay.",
        );
    });

    it("AUTOPAY_ENDED's token variant says the plan continues", () => {
        const e = autopayEndedTokenEmail({
            businessName: "B",
            planName: "Plan B",
            renewsOn: "16 Jul 2030",
            cycle: "month",
        });
        expect(text(e.html)).toContain(
            "Your plan continues. From 16 Jul 2030 you'll get a bill to pay each month.",
        );
    });
});
