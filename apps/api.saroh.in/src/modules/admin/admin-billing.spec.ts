import type {
    InvoiceForAttribution,
    InvoiceForCsv,
    LinkForAttribution,
} from "./admin-billing";
import {
    ATTRIBUTION_CSV_HEADER,
    attributionCsv,
    attributionCsvFileName,
    csvCell,
    INVOICE_CSV_HEADER,
    invoicesCsv,
    isPaying,
    istDay,
    istMonthRange,
    linkAt,
    monthlyPaise,
    mrrPaise,
    nextChargeOf,
    signupSrcOf,
    subscriptionViewWhere,
} from "./admin-billing";

/** Made-up amounts: the repo is public and no real price lives in code. */
function invoice(over: Partial<InvoiceForCsv> = {}): InvoiceForCsv {
    return {
        number: "TST/26-27/0001",
        issuedAt: new Date("2026-10-16T20:00:00.000Z"),
        billToName: "Example Studio",
        billToGstin: null,
        placeOfSupply: "29",
        taxType: "INTRA",
        currency: "INR",
        taxablePaise: 11_100,
        cgstPaise: 999,
        sgstPaise: 999,
        igstPaise: 0,
        totalPaise: 13_098,
        lines: [{ sac: "999999" }],
        ...over,
    };
}

describe("istMonthRange", () => {
    it("runs from midnight IST on the 1st to midnight IST on the next 1st", () => {
        expect(istMonthRange("2026-10")).toEqual({
            from: new Date("2026-09-30T18:30:00.000Z"),
            to: new Date("2026-10-31T18:30:00.000Z"),
        });
    });

    it("crosses the year in December", () => {
        expect(istMonthRange("2026-12")?.to).toEqual(
            new Date("2026-12-31T18:30:00.000Z"),
        );
    });

    it("is null for anything that is not a month", () => {
        for (const bad of [
            undefined,
            "",
            "2026-13",
            "2026-1",
            "Oct",
            "2026-10-01",
        ]) {
            expect(istMonthRange(bad)).toBeNull();
        }
    });
});

describe("istDay", () => {
    it("reads the day as it is in India", () => {
        // 20:00 UTC on the 16th is 01:30 on the 17th in India.
        expect(istDay(new Date("2026-10-16T20:00:00.000Z"))).toBe("2026-10-17");
        expect(istDay(new Date("2026-10-16T18:29:00.000Z"))).toBe("2026-10-16");
    });
});

describe("csvCell", () => {
    it("quotes commas, quotes and line breaks", () => {
        expect(csvCell('A "B", C')).toBe('"A ""B"", C"');
        expect(csvCell("one\ntwo")).toBe('"one\ntwo"');
        expect(csvCell(null)).toBe("");
        expect(csvCell(12)).toBe("12");
    });

    it("never lets a typed name run as a spreadsheet formula, and leaves numbers alone", () => {
        expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
        expect(csvCell("+91 trick")).toBe("'+91 trick");
        expect(csvCell("@sum")).toBe("'@sum");
        expect(csvCell("-12.50")).toBe("-12.50");
    });
});

describe("invoicesCsv", () => {
    it("has the header, then one row per invoice with rupees, the state and B2B/B2C", () => {
        const csv = invoicesCsv([
            invoice(),
            invoice({
                number: "TST/26-27/0002",
                billToName: "Other, Ltd",
                billToGstin: "27AAAAA0000A1Z5",
                placeOfSupply: "27",
                taxType: "INTER",
                cgstPaise: 0,
                sgstPaise: 0,
                igstPaise: 1_998,
                lines: [{ sac: "999999" }, { sac: "999999" }, { sac: null }],
                providerPaymentId: "pay_T2",
                providerSubscriptionId: "sub_T2",
                providerCustomerId: "cust_T2",
            }),
        ]);
        const rows = csv.trimEnd().split("\r\n");
        expect(rows).toHaveLength(3);
        expect(rows[0]).toBe(INVOICE_CSV_HEADER.join(","));
        expect(rows[1]).toBe(
            "Invoice,TST/26-27/0001,2026-10-17,Example Studio,,Karnataka,29,B2C,999999,INR,111.00,9.99,9.99,0.00,130.98,,,",
        );
        expect(rows[2]).toBe(
            'Invoice,TST/26-27/0002,2026-10-17,"Other, Ltd",27AAAAA0000A1Z5,Maharashtra,27,B2B,999999,INR,111.00,0.00,0.00,19.98,130.98,pay_T2,sub_T2,cust_T2',
        );
    });

    it("marks a Global invoice Export, in its own currency", () => {
        const row = invoicesCsv([
            invoice({
                number: "SG/26-27/0001",
                billToName: "Example Co",
                placeOfSupply: null,
                taxType: "EXPORT",
                currency: "USD",
                taxablePaise: 12_000,
                cgstPaise: 0,
                sgstPaise: 0,
                igstPaise: 0,
                totalPaise: 12_000,
            }),
        ])
            .trimEnd()
            .split("\r\n")[1];
        expect(row).toBe(
            "Invoice,SG/26-27/0001,2026-10-17,Example Co,,,,Export,999999,USD,120.00,0.00,0.00,0.00,120.00,,,",
        );
    });

    it("is just the header for a month with no invoices", () => {
        expect(invoicesCsv([])).toBe(`${INVOICE_CSV_HEADER.join(",")}\r\n`);
    });
});

describe("the referrals and managers export (#1189)", () => {
    const issuedAt = new Date("2026-10-16T20:00:00.000Z");
    const link = (over: Partial<LinkForAttribution> = {}) => ({
        organizationId: "org_1",
        platformAdminId: "pa_1",
        source: "LINK",
        startedAt: new Date("2026-09-01T00:00:00.000Z"),
        endedAt: null,
        ...over,
    });

    it("finds the manager whose link was open at the invoice, not one ended before it", () => {
        const ended = link({
            platformAdminId: "pa_old",
            endedAt: new Date("2026-10-01T00:00:00.000Z"),
        });
        expect(linkAt([ended], "org_1", issuedAt)).toBeNull();
        const open = link({
            platformAdminId: "pa_new",
            source: "ASSIGNED",
            startedAt: new Date("2026-10-01T00:00:00.000Z"),
        });
        expect(linkAt([ended, open], "org_1", issuedAt)).toBe(open);
        // Another business's link, and one started after the invoice, count for nothing.
        expect(
            linkAt(
                [
                    link({ organizationId: "org_2" }),
                    link({ startedAt: new Date("2026-10-20T00:00:00.000Z") }),
                ],
                "org_1",
                issuedAt,
            ),
        ).toBeNull();
    });

    it("reads src from a signup source, and nothing from anything else", () => {
        expect(signupSrcOf({ src: "solutions-salons-hero" })).toBe(
            "solutions-salons-hero",
        );
        expect(signupSrcOf({ utmSource: "google" })).toBeNull();
        expect(signupSrcOf(null)).toBeNull();
        expect(signupSrcOf("src")).toBeNull();
    });

    const row = (over: Partial<InvoiceForAttribution> = {}) => ({
        businessName: "Example Studio",
        number: "TST/26-27/0001",
        issuedAt,
        planName: "Grow",
        taxablePaise: 11_100,
        refunded: false,
        managerName: "Asha",
        linkSource: "LINK",
        signupSrc: "solutions-salons-hero",
        referrerName: "Other Studio",
        ...over,
    });

    it("has the header, then one row per invoice with the manager, source and referrer", () => {
        const rows = attributionCsv([
            row(),
            row({
                number: "TST/26-27/0002",
                refunded: true,
                managerName: null,
                linkSource: null,
                signupSrc: null,
                referrerName: null,
            }),
        ])
            .trimEnd()
            .split("\r\n");
        expect(rows).toEqual([
            ATTRIBUTION_CSV_HEADER.join(","),
            "Example Studio,TST/26-27/0001,2026-10-17,Grow,111.00,no,Asha,Their link,solutions-salons-hero,Other Studio",
            "Example Studio,TST/26-27/0002,2026-10-17,Grow,111.00,yes,,,,",
        ]);
    });

    it("never lets a typed business name run as a formula", () => {
        const [, line] = attributionCsv([
            row({ businessName: "=HYPERLINK(1)", referrerName: "@sum" }),
        ]).split("\r\n");
        expect(line).toMatch(/^'=HYPERLINK\(1\),/);
        expect(line).toMatch(/,'@sum$/);
    });

    it("names the file by its month", () => {
        expect(attributionCsvFileName("2026-10")).toBe(
            "saroh-referrals-and-managers-2026-10.csv",
        );
    });
});

describe("subscriptionViewWhere", () => {
    const now = new Date("2026-10-17T00:00:00.000Z");

    it("ending soon: a move or a chosen end inside 30 days, never a cancelled one", () => {
        expect(subscriptionViewWhere("ending-soon", now)).toEqual({
            status: { not: "CANCELLED" },
            OR: [
                {
                    pendingFrom: {
                        not: null,
                        lte: new Date("2026-11-16T00:00:00.000Z"),
                    },
                },
                {
                    cancelAtPeriodEnd: true,
                    currentPeriodEnd: {
                        not: null,
                        lte: new Date("2026-11-16T00:00:00.000Z"),
                    },
                },
            ],
        });
    });

    it("first month is TRIALING, past due is PAST_DUE, none is everything", () => {
        expect(subscriptionViewWhere("first-month", now)).toEqual({
            status: "TRIALING",
        });
        expect(subscriptionViewWhere("past-due", now)).toEqual({
            status: "PAST_DUE",
        });
        expect(subscriptionViewWhere(undefined, now)).toEqual({});
    });

    it("paying is ACTIVE on a plan with a list price, so Free is left out", () => {
        expect(subscriptionViewWhere("paying", now)).toEqual({
            status: "ACTIVE",
            plan: { priceCents: { gt: 0 } },
        });
        expect(
            isPaying("ACTIVE", { priceCents: 22_200, interval: "month" }),
        ).toBe(true);
        expect(isPaying("ACTIVE", { priceCents: 0, interval: "month" })).toBe(
            false,
        );
        expect(
            isPaying("PAST_DUE", { priceCents: 22_200, interval: "month" }),
        ).toBe(false);
    });
});

describe("monthly figure", () => {
    const monthly = { priceCents: 22_200, interval: "month" };
    const yearly = { priceCents: 33_300, interval: "year" };
    const free = { priceCents: 0, interval: "month" };

    it("takes a month's price as it is and spreads a year's over twelve", () => {
        expect(monthlyPaise(monthly)).toBe(22_200);
        expect(monthlyPaise(yearly)).toBe(2_775);
        expect(monthlyPaise(free)).toBe(0);
    });

    it("counts ACTIVE and PAST_DUE only, from the plan rows given", () => {
        expect(
            mrrPaise([
                { status: "ACTIVE", count: 3, plan: monthly },
                { status: "PAST_DUE", count: 1, plan: monthly },
                { status: "ACTIVE", count: 2, plan: yearly },
                { status: "TRIALING", count: 5, plan: monthly },
                { status: "CANCELLED", count: 9, plan: monthly },
                { status: "ACTIVE", count: 40, plan: free },
            ]),
        ).toBe(4 * 22_200 + 2 * 2_775);
    });
});

describe("nextChargeOf: when and how a subscription is charged next", () => {
    const now = new Date("2026-10-18T00:00:00.000Z");
    const day = 24 * 60 * 60 * 1000;
    const periodEnd = new Date(now.getTime() + 10 * day);
    const sub = (over: Partial<Parameters<typeof nextChargeOf>[0]> = {}) => ({
        status: "ACTIVE",
        cancelAtPeriodEnd: false,
        currentPeriodEnd: periodEnd,
        billingCycle: "month",
        providerSubscriptionId: "sub_Test0001",
        plan: { priceCents: 22_200 },
        ...over,
    });
    const autopay = (days: number) => ({
        payment: "AUTOPAY" as const,
        endsAt: new Date(now.getTime() + days * day),
    });

    it("an autopay charges at the end of its period", () => {
        expect(nextChargeOf(sub(), autopay(200), now)).toEqual({
            nextChargeAt: periodEnd,
            nextChargeHow: "AUTOPAY",
            autopayRunsOutSoon: false,
        });
    });

    it("an autopay running out within 30 days is marked", () => {
        expect(nextChargeOf(sub(), autopay(25), now).autopayRunsOutSoon).toBe(
            true,
        );
    });

    it("an autopay that ends with this period charges nothing more", () => {
        expect(nextChargeOf(sub(), autopay(10), now)).toEqual({
            nextChargeAt: null,
            nextChargeHow: "NONE",
            autopayRunsOutSoon: true,
        });
    });

    it("a year paid at once is paid for the year", () => {
        const yearly = sub({
            billingCycle: "year",
            providerSubscriptionId: "order_Test0001",
        });
        const term = {
            payment: "ONE_TIME" as const,
            endsAt: new Date(now.getTime() + 300 * day),
        };
        expect(nextChargeOf(yearly, term, now).nextChargeHow).toBe(
            "PAID_FOR_YEAR",
        );
        // Its checkout unread, its order id still says so.
        expect(nextChargeOf(yearly, null, now).nextChargeHow).toBe(
            "PAID_FOR_YEAR",
        );
    });

    it("ended, ending, free or not on the checkout: no charge", () => {
        for (const row of [
            sub({ status: "CANCELLED" }),
            sub({ cancelAtPeriodEnd: true }),
            sub({ plan: { priceCents: 0 } }),
            sub({ providerSubscriptionId: null }),
        ]) {
            expect(nextChargeOf(row, null, now).nextChargeHow).toBe("NONE");
        }
    });
});
