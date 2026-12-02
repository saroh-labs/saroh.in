import { beforeEach, describe, expect, it, vi } from "vitest";

import type { OwnBillingProfile } from "@/lib/billing-profiles/view";
import { profileEdit, profileValues } from "@/lib/billing-profiles/view";

import {
    createBillingProfileAction,
    updateBillingProfileAction,
} from "./billing-actions";

const apiFetch =
    vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
vi.mock("@/lib/api/http", () => ({
    apiFetch: (url: string, init?: RequestInit) => apiFetch(url, init),
    orgBase: () =>
        Promise.resolve("https://api.example.com/organizations/org_1"),
}));
vi.mock("@/lib/api/assert-active-org", () => ({
    writeAsOrg: (_org: string, run: () => unknown) => run(),
}));
vi.mock("@/lib/access/gate-memo", () => ({ forgetGateAfter: vi.fn() }));

function sentBody(): Record<string, unknown> {
    const body = apiFetch.mock.calls[0]?.[1]?.body;
    if (typeof body !== "string") throw new Error("no JSON body was sent");
    return JSON.parse(body) as Record<string, unknown>;
}

const abroad: OwnBillingProfile = {
    id: "bp_1",
    legalName: "Thistlewick Bakery Ltd",
    gstin: null,
    gstState: null,
    addressLine1: "1 Example Street",
    addressLine2: null,
    city: "Leeds",
    postalCode: "LS1 1AA",
    billingEmail: "billing@example.com",
    phone: "+44 113 000 0000",
    country: "GB",
    taxId: "GB000000000",
    businesses: 1,
};

beforeEach(() => {
    apiFetch.mockReset();
    apiFetch.mockResolvedValue(
        new Response(JSON.stringify({ current: null, mine: [] }), {
            status: 200,
        }),
    );
});

// 1 Dec 2026: a Global payer's country, tax number and phone never reached
// the API, so "Add billing profile" was refused for the country.
describe("a payer abroad's profile fields reach the API", () => {
    it("create sends the country, tax number and phone", async () => {
        await createBillingProfileAction(
            {
                legalName: "Thistlewick Bakery Ltd",
                billingEmail: "billing@example.com",
                country: "GB",
                taxId: "GB000000000",
                phone: "+44 113 000 0000",
            },
            true,
        );
        expect(sentBody()).toMatchObject({
            country: "GB",
            taxId: "GB000000000",
            phone: "+44 113 000 0000",
            use: true,
        });
    });

    it("an edit fills them in and sends only what changed", async () => {
        const values = profileValues(abroad);
        expect(values).toMatchObject({
            billCountry: "GB",
            billTaxId: "GB000000000",
            billPhone: "+44 113 000 0000",
        });
        const edit = profileEdit(
            { ...values, billCountry: "ie", billTaxId: "" },
            abroad,
        );
        expect(edit).toEqual({ country: "IE", taxId: "" });

        await updateBillingProfileAction("bp_1", edit);
        expect(sentBody()).toEqual({ country: "IE", taxId: "" });
    });

    it("an India profile's edit sends nothing it didn't change", () => {
        const india: OwnBillingProfile = {
            ...abroad,
            gstState: "29",
            country: "IN",
            taxId: null,
            phone: null,
        };
        expect(profileEdit(profileValues(india), india)).toEqual({});
    });
});
