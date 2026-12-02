import type { CatalogInput } from "@saroh/pricing-catalog";
import { indiaOnlyWord, parseCatalog } from "@saroh/pricing-catalog";
import { describe, expect, it, vi } from "vitest";

import { findClaims } from "../scripts/claims.mjs";

import { faqs, PAY_CARD_ONLINE } from "@/content/faq";
import { FREE_PLAN_LINE } from "@/content/home";
import { planWords } from "@/content/plan-words";
import { PRICING } from "@/content/pricing";

import {
    faqWithPlans,
    freeCardModel,
    freeLimitLines,
    freePlanLine,
    freeUsage,
    paidPlansOn,
    pricingModel,
    readCatalog,
    readPricing,
} from "./plans";

/** Made up on purpose (Plan A, 111): no test carries a real plan's terms. */
const fakeInput = (): CatalogInput => ({
    plans: [
        { id: "free", name: "Plan A", pricePaise: 0, tagline: "For A" },
        { id: "grow", name: "Plan B", pricePaise: 11_100, tagline: "Tag B" },
        { id: "pro", name: "Plan C", pricePaise: 22_200, tagline: "Tag C" },
    ],
    groups: [{ id: "one", name: "Group one" }],
    modules: [
        {
            id: "products",
            name: "Products",
            group: "one",
            cells: {
                free: { inc: true, text: "7", card: "7 things", limit: 7 },
                grow: {
                    inc: true,
                    text: "77",
                    card: "77 paid things",
                    limit: 77,
                },
            },
        },
        {
            id: "storage",
            name: "Storage",
            group: "one",
            cells: {
                free: { inc: true, text: "1", limit: 1, soft: true },
                pro: { inc: true, text: "5", card: "5 paid GB", limit: 5 },
            },
        },
        {
            id: "reviews",
            name: "No cap, no line",
            group: "one",
            cells: { free: { inc: true, text: "Included" } },
        },
        {
            id: "invoicing",
            name: "Tax",
            group: "one",
            cells: { free: { inc: true, text: "x", card: "GST invoices" } },
        },
        {
            id: "blog",
            name: "Hidden",
            group: "one",
            pricing: "hidden",
            cells: { free: { inc: true, text: "x", card: "Hidden line" } },
        },
        {
            id: "sites",
            name: "Soon",
            group: "one",
            pricing: "soon",
            cells: { free: { inc: true, text: "x", card: "Soon line" } },
        },
        {
            id: "payments",
            name: "Off",
            group: "one",
            cells: { grow: { inc: true, text: "x", card: "Paid only" } },
        },
    ],
    yearly: { on: false, paid: 10 },
    gst: { show: "excl" },
    addons: [
        {
            id: "more",
            kind: "products",
            name: "Addon words",
            pricePaise: 33_300,
            mode: "pack",
            qty: 3,
        },
    ],
});
const fake = (edit?: (c: CatalogInput) => void) => {
    const input = fakeInput();
    edit?.(input);
    return parseCatalog(input);
};

describe("what happens at Free's limits", () => {
    it("says each capped row's line and its own words at the limit", () => {
        expect(freeUsage(fake())).toEqual([
            { label: "7 things", at: "You can't add more products." },
            {
                label: "1 GB of photos and videos",
                at: "Nothing is blocked: your uploads keep working, and we'll be in touch about the space you need.",
            },
        ]);
    });

    it("leaves the team out, and any price or paid plan", () => {
        const usage = freeUsage(
            fake((c) => {
                c.modules.push({
                    id: "members",
                    name: "Team",
                    group: "one",
                    cells: { free: { inc: true, text: "1", limit: 1 } },
                });
            }),
        );
        const text = JSON.stringify(usage);
        expect(text).not.toMatch(/team|invite/i);
        for (const word of ["111", "222", "333", "Plan B", "Addon words"]) {
            expect(text).not.toContain(word);
        }
    });

    it("draws nothing with no catalogue", () => {
        expect(freeUsage(null)).toBeNull();
    });
});

describe("Free's limits, from a catalogue", () => {
    it("lists Free's card lines, and a capped row's own words, and nothing else", () => {
        expect(freeLimitLines(fake())).toEqual([
            "7 things",
            "1 GB of photos and videos",
        ]);
    });

    it("draws them on Free's card with no footnote", () => {
        const view = pricingModel(fake()).views["month-excl"];
        expect(view.plans[0]?.lines.map((l) => l.t)).toEqual([
            "7 things",
            "1 GB of photos and videos",
            ...PRICING.freeAlways,
        ]);
        expect(view.footnote).toBe("");
    });

    it("lets no price or paid plan's contents reach the page", () => {
        const model = JSON.stringify(pricingModel(fake()));
        for (const word of [
            "111",
            "222",
            "333",
            "paid things",
            "paid GB",
            "Paid only",
            "Addon words",
            "Plan B",
            "Tag B",
            "GST",
        ]) {
            expect(model).not.toContain(word);
        }
        const paid = pricingModel(fake()).views["month-excl"].plans.slice(1);
        for (const plan of paid) {
            expect(plan.price).toBe(PRICING.noPrice);
            expect(plan.lines).toEqual([]);
        }
    });

    it("keeps the general lines and footnote with no free plan to read", () => {
        const noFree = fake((c) => {
            c.plans = c.plans.map((p) => ({
                ...p,
                pricePaise: p.id === "free" ? 500 : p.pricePaise,
            }));
        });
        expect(freeLimitLines(noFree)).toBeNull();
        const view = pricingModel(noFree).views["month-excl"];
        expect(view.footnote).toBe(PRICING.footnote);
    });
});

describe("reading the catalogue at build", () => {
    const answer = (status: number, body: unknown) =>
        vi.fn(() =>
            Promise.resolve(new Response(JSON.stringify(body), { status })),
        ) as unknown as typeof fetch;

    it("is null with no API_URL, and asks nothing", async () => {
        const fetcher = answer(200, {});
        expect(await readCatalog("", fetcher)).toBeNull();
        expect(fetcher).not.toHaveBeenCalled();
    });

    it("reads a published version", async () => {
        const read = await readCatalog(
            "https://api.test",
            answer(200, { catalog: fakeInput() }),
        );
        expect(read && freeLimitLines(read)).toContain("7 things");
    });

    it("is null when nothing is published, the API fails or the answer is bad", async () => {
        const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);
        for (const fetcher of [
            answer(404, {}),
            answer(500, {}),
            answer(200, { catalog: { plans: "no" } }),
            vi.fn(() =>
                Promise.reject(new Error("down")),
            ) as unknown as typeof fetch,
        ]) {
            expect(await readCatalog("https://api.test", fetcher)).toBeNull();
        }
        warn.mockRestore();
    });

    it("a deploy's build tries again, then fails rather than go live without pricing", async () => {
        vi.stubEnv("CF_DEPLOY", "1");
        vi.stubEnv("NEXT_PHASE", "phase-production-build");
        vi.useFakeTimers();
        const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);
        try {
            const down = vi.fn(() =>
                Promise.reject(new Error("down")),
            ) as unknown as typeof fetch;
            const read = readCatalog("https://api.test", down);
            const failed = expect(read).rejects.toThrow("down");
            await vi.runAllTimersAsync();
            await failed;
            expect(down).toHaveBeenCalledTimes(5);
            // Nothing published is no fallback either.
            const none = readCatalog("https://api.test", answer(404, {}));
            const refused = expect(none).rejects.toThrow("404");
            await vi.runAllTimersAsync();
            await refused;
            // A read that comes back during the retries is used.
            const flaky = vi
                .fn()
                .mockRejectedValueOnce(new Error("restarting"))
                .mockResolvedValue(
                    new Response(JSON.stringify({ catalog: fakeInput() })),
                ) as unknown as typeof fetch;
            const later = readCatalog("https://api.test", flaky);
            await vi.runAllTimersAsync();
            expect(await later).not.toBeNull();
        } finally {
            warn.mockRestore();
            vi.useRealTimers();
            vi.unstubAllEnvs();
        }
    });
});

describe("the pricing page's plans, with no catalogue", () => {
    const model = pricingModel();
    const view = model.views["month-excl"];

    it("offers Free alone, with no toggle, tables or tax", () => {
        expect(model.tax.toggle).toBe(false);
        expect(model.yearly).toBeNull();
        expect(view.usage).toBeNull();
        expect(model.rows).toEqual([]);
        expect(view.plans.map((p) => [p.name, p.cta.paid, p.featured])).toEqual(
            [
                ["Free", false, true],
                ["Grow", true, false],
                ["Pro", true, false],
            ],
        );
    });

    it("gives the paid plans no price, and says nothing they would include", () => {
        for (const plan of view.plans.filter((p) => p.cta.paid)) {
            expect(plan.price).toBe("—");
            expect(plan.lines).toEqual([]);
        }
    });

    it("keeps Free's general lines and the footnote", () => {
        expect(view.plans[0]?.lines.map((l) => l.t)).toEqual([
            ...PRICING.freeLines,
        ]);
        expect(view.footnote).toBe(PRICING.footnote);
    });

    it("names no money, limit, tax or provider", () => {
        expect(JSON.stringify(view)).not.toMatch(
            /₹|\$|rupee|GST|\bVAT\b|\btax\b|\d|stripe|paypal|razorpay|cashfree/i,
        );
    });
});

describe("Free's limits beyond /pricing", () => {
    it("says Free's card lines in the hero line, and nothing with no catalogue", () => {
        const catalog = parseCatalog(fakeInput());
        expect(freePlanLine(catalog)).toBe(
            "Free to start: 7 things. No card needed.",
        );
        expect(freePlanLine(null)).toBe(FREE_PLAN_LINE.fallback);
    });

    it("answers Start free with the limits, once they're read", () => {
        const catalog = parseCatalog(fakeInput());
        const answer = (c: typeof catalog | null) =>
            faqWithPlans(c, ["start-free", "tax"], false, false)[0].a;
        expect(answer(catalog)).toMatch(/^Free includes 7 things/);
        expect(answer(catalog)).not.toContain("77");
        expect(answer(null)).toBe(faqs["start-free"].a);
    });

    it("draws Free's card alone, with no price or paid plan", () => {
        for (const c of [null, parseCatalog(fakeInput())]) {
            const { plans } = freeCardModel(c).views["month-excl"];
            expect(plans.map((p) => p.id)).toEqual(["free"]);
        }
    });

    it("doesn't say Free twice on its card", () => {
        const [card] = freeCardModel(null).views["month-excl"].plans;
        expect(card.name).toBe("Free");
        expect(card.price).not.toBe("Free");
    });
});

describe("Global's paid plans, at their prices (owner, 15 Nov 2026: shown before they're sold)", () => {
    const usd = () =>
        parseCatalog({
            ...fakeInput(),
            currency: "USD",
            tax: "none",
            yearly: { on: false, paid: 10 },
        });

    it("the offer banner: Global's own line and last day, never an India-only word", () => {
        const c = parseCatalog({
            ...fakeInput(),
            currency: "USD",
            tax: "none",
            yearly: { on: true, paid: 10 },
            offer: {
                id: "sample-global",
                // Plan B's offer is its regular price: it isn't named.
                plans: {
                    grow: { monthlyPaise: 11_100 },
                    pro: { monthlyPaise: 11_100 },
                },
                addonPercentOff: 0,
                months: 4,
                lastSignupDay: "2030-12-31",
            },
        });
        for (const yearly of [false, true]) {
            const view = pricingModel(c, true).views[
                yearly ? "year-excl" : "month-excl"
            ];
            expect(view.notice).toEqual({
                title: "50% off Plan C for your first 4 months",
                body: "Sign up by 31 Dec 2030. Once per person.",
            });
            expect(indiaOnlyWord(JSON.stringify(view.notice))).toBeNull();
        }
    });

    it("draws no launch offer on a Coming soon card (review #1)", () => {
        const c = parseCatalog({
            ...fakeInput(),
            currency: "USD",
            tax: "none",
            yearly: { on: true, paid: 10 },
            offer: {
                id: "sample-global",
                plans: { pro: { monthlyPaise: 11_100 } },
                addonPercentOff: 0,
                months: 4,
                lastSignupDay: "2030-12-31",
            },
        });
        for (const key of ["month-excl", "year-excl"] as const) {
            const view = pricingModel(c, false).views[key];
            expect(view.notice).toBeFalsy();
            expect(view.plans.some((p) => p.was !== undefined)).toBe(false);
        }
        expect(pricingModel(c, true).views["month-excl"].notice).toBeTruthy();
    });

    it("shows Plan B and Plan C at their dollar prices, with no tax", () => {
        const model = pricingModel(usd());
        const all = JSON.stringify(model.views["month-excl"]);
        expect(model.placeholder).toBe(false);
        expect(all).toContain("$111");
        expect(all).toContain("$222");
        // No rupee and no tax line; row words are the Global catalogue's own.
        expect(all).not.toMatch(/₹/);
        expect(all).not.toMatch(/\+ GST|incl\. GST/);
        expect(model.tax.toggle).toBe(false);
    });

    it("every catalogue text /pricing prints passes this site's claim rules (30 Nov 2026: Stripe, who can change); harmless words stay", () => {
        const input = fakeInput();
        input.currency = "USD";
        input.tax = "none";
        const bad =
            "Paid into your own Stripe account. People who can change things.";
        input.plans[1].tagline = bad;
        input.plans[1].cta = "Pay by UPI";
        input.groups.push({ id: "bad", name: "Your team and permissions" });
        input.modules[0].what = "Things you sell.";
        input.modules[1].what = bad;
        input.modules[1].menu = "Stripe";
        input.modules[6].cells = {
            grow: {
                inc: true,
                text: "Stripe",
                card: "Card payments through Stripe",
            },
        };
        input.modules.push(
            {
                id: "integrations",
                name: "Stripe and email",
                group: "one",
                cells: { grow: { inc: true, text: "Included" } },
            },
            {
                id: "members",
                name: "Members",
                group: "bad",
                cells: { grow: { inc: true, text: "3" } },
            },
        );
        input.addons = (input.addons ?? []).map((a) => ({
            ...a,
            name: "Razorpay packs",
        }));
        const model = pricingModel(parseCatalog(input));
        const printed = JSON.stringify(model);
        expect(findClaims("/pricing", printed)).toEqual([]);
        expect(printed).toContain("Things you sell.");
        expect(printed).toContain("Storage");
        expect(model.placeholder).toBe(false);
    });

    it("leaves out rows and words that only mean something in India (owner, 8 Nov 2026)", () => {
        const input = fakeInput();
        input.modules.push(
            {
                id: "upi-pay",
                name: "UPI payments",
                group: "one",
                cells: { grow: { inc: true, text: "Included", card: "" } },
            },
            {
                id: "zones",
                name: "Delivery",
                group: "one",
                cells: {
                    grow: {
                        inc: true,
                        text: "By PIN code",
                        card: "Rates by PIN code",
                    },
                    pro: { inc: true, text: "Zones", card: "Delivery zones" },
                },
            },
        );
        const catalog = parseCatalog({
            ...input,
            currency: "USD",
            tax: "none",
            yearly: { on: false, paid: 10 },
        });
        const model = pricingModel(catalog);
        const all = JSON.stringify([model.views["month-excl"], model.rows]);
        expect(all).not.toMatch(/\bUPI\b|\bPIN\b|\bGST\b/);
        expect(all).toContain("Delivery");
        expect(all).toContain("Delivery zones");
        expect(all).toContain("Products");
    });

    it("leaves out renewing memberships while Global can't do them (15 Nov 2026)", () => {
        const input = fakeInput();
        input.modules.push({
            id: "subscriptions",
            name: "Memberships that renew",
            group: "one",
            cells: {
                grow: { inc: true, text: "Included", card: "Renewing members" },
                pro: { inc: true, text: "Included", card: "Renewing members" },
            },
        });
        const catalog = parseCatalog({
            ...input,
            currency: "USD",
            tax: "none",
            yearly: { on: false, paid: 10 },
        });
        const model = pricingModel(catalog);
        const all = JSON.stringify([model.views["month-excl"], model.rows]);
        expect(all).not.toMatch(/Memberships that renew|Renewing members/);
        expect(all).toContain("Products");
    });

    it("shows the prices before Saroh sells them: the paid cards say Coming soon", () => {
        const view = pricingModel(usd()).views["month-excl"];
        expect(JSON.stringify(view)).toMatch(/\$111/);
        expect(planWords(false).paidCard).toBe("Coming soon");
    });

    it("draws a yearly offer only once paid plans are on sale (DEC-211, E4)", () => {
        const input = {
            ...fakeInput(),
            currency: "USD",
            tax: "none",
            yearly: { on: true, paid: 10 },
        } as CatalogInput;
        for (const p of input.plans) {
            if (p.pricePaise > 0) p.yearlyOfferPaise = p.pricePaise * 8;
        }
        const catalog = parseCatalog(input);
        const struck = (on: boolean) =>
            pricingModel(catalog, on).views["year-excl"].plans.some(
                (p) => p.was !== undefined,
            );
        expect(struck(false)).toBe(false);
        expect(pricingModel(catalog, false).yearly?.label).not.toMatch(/save/);
        expect(struck(true)).toBe(true);
        expect(pricingModel(catalog, true).yearly?.label).toMatch(/save up to/);
    });

    it("never draws an India catalogue's prices", () => {
        const view = pricingModel(parseCatalog(fakeInput())).views[
            "month-excl"
        ];
        expect(JSON.stringify(view)).not.toMatch(/₹|111|222/);
    });

    it("reads offered from the API's answer", async () => {
        const fetcher = vi.fn(() =>
            Promise.resolve(
                new Response(
                    JSON.stringify({ catalog: usd(), offered: true }),
                    { status: 200 },
                ),
            ),
        ) as unknown as typeof fetch;
        const read = await readPricing("https://api.example.test", fetcher);
        expect(read?.offered).toBe(true);
        expect(read?.catalog.currency).toBe("USD");
    });
});

describe("faqWithPlans: card payment online follows the API (STRIPE_PAYMENTS, #7)", () => {
    it("says customers can pay by card online only while cardOnline is true", () => {
        const pay = (on: boolean) =>
            faqWithPlans(null, ["pay"], on, false).find((q) =>
                q.q.includes("pay"),
            )?.a ?? "";
        expect(pay(false)).not.toContain("card online");
        expect(pay(true)).toContain(PAY_CARD_ONLINE);
    });
});

describe("faqWithPlans: the domain answer follows the paid-plans switch (#45)", () => {
    it("says a domain comes with a paid plan once they're on sale", () => {
        const domain = (plansOn: boolean) =>
            faqWithPlans(null, ["domain"], false, plansOn)[0].a;
        expect(domain(true)).toBe(`${faqs.domain.a} ${planWords(true).domain}`);
        expect(domain(false)).toContain("which open soon");
    });
});

describe("paidPlansOn: the API's offered, and off with no answer", () => {
    it("reads offered, and is off when the API couldn't be read", async () => {
        expect(await paidPlansOn({ offered: true })).toBe(true);
        expect(await paidPlansOn({ offered: false })).toBe(false);
        expect(await paidPlansOn(null)).toBe(false);
    });
});

describe("the usage notes under the plans", () => {
    it("say a monthly limit restarts on the 1st on Free only (a paid plan's month follows its cycle)", () => {
        const reset = PRICING.usageNotes.find((n) => n.includes("the 1st"));
        expect(reset).toMatch(/^On Free, /);
    });
});
