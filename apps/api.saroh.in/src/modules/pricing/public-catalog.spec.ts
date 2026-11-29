import { cardLines, parseCatalog } from "@saroh/pricing-catalog";

import { fakeCatalog } from "../../../test/fixtures/pricing-catalog";
import type { PublicPricing } from "./public-catalog";
import { etagMatches, pricingEtag, publicCatalog } from "./public-catalog";

describe("publicCatalog", () => {
    const retiredC = () =>
        fakeCatalog((c) => {
            c.plans[2]!.retired = true;
        });

    it("leaves out retired plans and their cells", () => {
        const out = publicCatalog(retiredC());
        expect(out.plans.map((p) => p.id)).toEqual(["free", "b"]);
        for (const m of out.modules) {
            expect(Object.keys(m.cells)).not.toContain("c");
        }
    });

    it("leaves out modules hidden from the pricing page, their add-ons, and an emptied group", () => {
        const c = fakeCatalog((x) => {
            const themes = x.modules.find((m) => m.id === "themes")!;
            themes.pricing = "hidden";
        });
        const out = publicCatalog(c);
        expect(out.modules.map((m) => m.id)).toEqual([
            "products",
            "invoicing",
            "members",
        ]);
        expect(out.addons.map((a) => a.id)).toEqual(["things-pack", "bills"]);
        expect(out.groups.map((g) => g.id)).toEqual(["sell", "team"]);
    });

    it("names only plans a visitor sees on an add-on, and drops one left with none", () => {
        const c = fakeCatalog((x) => {
            x.plans[2]!.retired = true;
            x.addons.push(
                {
                    id: "person-b",
                    kind: "members",
                    name: "One more person",
                    pricePaise: 222,
                    mode: "unit",
                    qty: 1,
                    plans: ["free", "b"],
                },
                {
                    id: "person-c",
                    kind: "members",
                    name: "One more person on C",
                    pricePaise: 111,
                    mode: "unit",
                    qty: 1,
                    plans: ["c"],
                },
            );
        });
        const out = publicCatalog(c);
        expect(out.addons.map((a) => a.id)).not.toContain("person-c");
        expect(out.addons.find((a) => a.id === "person-b")?.plans).toEqual([
            "free",
            "b",
        ]);
        const retiredB = publicCatalog(
            fakeCatalog((x) => {
                x.plans[1]!.retired = true;
                x.addons.push({
                    id: "person",
                    kind: "members",
                    name: "One more person",
                    pricePaise: 222,
                    mode: "unit",
                    qty: 1,
                    plans: ["b", "c"],
                });
            }),
        );
        expect(retiredB.addons.find((a) => a.id === "person")?.plans).toEqual([
            "c",
        ]);
        expect(() => parseCatalog(retiredB)).not.toThrow();
    });

    it("leaves out a hidden plan, its offer entry and its only-on-it add-ons (billing map U3)", () => {
        const c = fakeCatalog((x) => {
            x.plans[2]!.hidden = true;
            x.addons.push({
                id: "things-on-c",
                kind: "members",
                name: "More people on C",
                pricePaise: 111,
                mode: "unit",
                qty: 1,
                plans: ["c"],
            });
            x.offer = {
                id: "sample-launch",
                plans: {
                    b: { monthlyPaise: 16_650 },
                    c: { monthlyPaise: 24_975 },
                },
                addonPercentOff: 25,
                months: 5,
                lastSignupDay: "2030-12-31",
            };
        });
        const out = publicCatalog(c);
        expect(out.plans.map((p) => p.id)).toEqual(["free", "b"]);
        expect(out.addons.map((a) => a.id)).not.toContain("things-on-c");
        expect(out.offer).toEqual({
            ...c.offer,
            plans: { b: { monthlyPaise: 16_650 } },
        });
        expect(() => parseCatalog(out)).not.toThrow();
        // No offer published: none served.
        expect(publicCatalog(fakeCatalog())).not.toHaveProperty("offer");
    });

    it("keeps coming-soon modules", () => {
        const out = publicCatalog(fakeCatalog());
        expect(out.modules.find((m) => m.id === "themes")?.pricing).toBe(
            "soon",
        );
    });

    it("drops the dashboard rail wiring", () => {
        const out = publicCatalog(fakeCatalog());
        const products = out.modules.find((m) => m.id === "products")!;
        expect(products).not.toHaveProperty("menu");
        expect(products).not.toHaveProperty("child");
    });

    it("still validates, and gives every offered plan the same card lines", () => {
        const c = retiredC();
        const out = parseCatalog(JSON.parse(JSON.stringify(publicCatalog(c))));
        for (const p of out.plans) {
            expect(cardLines(out, p.id)).toEqual(cardLines(c, p.id));
        }
    });
});

describe("pricing ETag", () => {
    const body = (version: number): PublicPricing => ({
        version,
        goLiveAt: "2026-10-01T00:00:00.000Z",
        preview: false,
        catalog: publicCatalog(fakeCatalog()),
    });

    it("is the same for the same body and differs for another", () => {
        expect(pricingEtag(body(1))).toBe(pricingEtag(body(1)));
        expect(pricingEtag(body(1))).not.toBe(pricingEtag(body(2)));
        expect(pricingEtag(body(1))).toMatch(/^W\/"[A-Za-z0-9_-]+"$/);
    });

    it("matches If-None-Match, weak or strong, in a list, or *", () => {
        const tag = pricingEtag(body(1));
        const bare = tag.replace(/^W\//, "");
        expect(etagMatches(tag, tag)).toBe(true);
        expect(etagMatches(bare, tag)).toBe(true);
        expect(etagMatches(`"x", ${tag}`, tag)).toBe(true);
        expect(etagMatches("*", tag)).toBe(true);
        expect(etagMatches('"x"', tag)).toBe(false);
        expect(etagMatches(undefined, tag)).toBe(false);
    });
});
