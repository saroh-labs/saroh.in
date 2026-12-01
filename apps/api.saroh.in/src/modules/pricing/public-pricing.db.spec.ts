/**
 * `GET /public/pricing` against a real Postgres (plans catalogue U3): the
 * live version as a visitor sees it, its ETag and cache headers, a scheduled
 * version held back until its go-live, and the draft preview — served only
 * for a token that holds, never cacheable, and the same 404 for every token
 * that doesn't. Also the first-catalogue installer.
 *
 * Every catalogue here is made up (`test/fixtures/pricing-catalog.ts`).
 * Runs in the integration project (TEST_DATABASE_URL).
 */
import type { Prisma } from "@saroh/database";
import { prisma, writeCatalogueVersion } from "@saroh/database";
import type { Catalog } from "@saroh/pricing-catalog";
import { planRows } from "@saroh/pricing-catalog";
import type { Response } from "express";

import { fakeCatalog } from "../../../test/fixtures/pricing-catalog";
import type { FeatureFlagService } from "../feature-flags/feature-flags.service";
import { FlagKey } from "../feature-flags/flags";
import { CatalogueService, SHARED_DRAFT_ID } from "./catalogue.service";
import { ImpactService } from "./impact.service";
import { installFirstCatalogue } from "./install-catalogue";
import { signPreviewToken } from "./preview-token";
import { pricingPreviewSecret } from "./pricing-secrets";
import {
    PUBLIC_PRICING_CACHE,
    PublicPricingController,
} from "./public-pricing.controller";

const DAY = 24 * 60 * 60 * 1000;
const MIN = 60 * 1000;

async function publish(version: number, goLiveAt: Date, catalog: Catalog) {
    return writeCatalogueVersion(prisma, {
        version,
        catalog,
        goLiveAt,
        policy: "keep",
        planRows: planRows(catalog, version),
    });
}

async function saveDraft(catalog: unknown, revision: number, createdAt?: Date) {
    await prisma.pricingCatalogDraft.deleteMany({});
    return prisma.pricingCatalogDraft.create({
        data: {
            id: SHARED_DRAFT_ID,
            catalog: catalog as Prisma.InputJsonValue,
            revision,
            ...(createdAt ? { createdAt } : {}),
        },
    });
}

/** A stand-in for Express's response: what the controller set on it. */
function fakeRes() {
    const headers: Record<string, string> = {};
    let status = 200;
    const res = {
        setHeader: (k: string, v: string) => {
            headers[k.toLowerCase()] = v;
        },
        status: (s: number) => {
            status = s;
            return res;
        },
    };
    return {
        res: res as unknown as Response,
        headers,
        status: () => status,
    };
}

/** A service whose SAROH_BILLING_TOKENS reads `on` for everyone. */
const withTokens = (on: boolean) =>
    new CatalogueService(new ImpactService(), {
        isEnabled: (k: FlagKey) =>
            Promise.resolve(on && k === FlagKey.SAROH_BILLING_TOKENS),
    } as unknown as FeatureFlagService);

/** A made-up launch offer on plans b and c. */
const sampleOffer = (lastSignupDay = "2030-12-31") => ({
    id: "sample-launch",
    plans: {
        b: { monthlyPaise: 16_650 },
        c: { monthlyPaise: 24_975 },
    },
    addonPercentOff: 25,
    months: 5,
    lastSignupDay,
});

describe("public pricing (DB, U3)", () => {
    const service = new CatalogueService(new ImpactService());
    const controller = new PublicPricingController(service);

    afterEach(async () => {
        await prisma.pricingCatalogDraft.deleteMany({});
        await prisma.pricingCatalogVersion.deleteMany({});
        await prisma.plan.deleteMany({
            where: { key: { startsWith: "catalog." } },
        });
    });

    it("is a 404 before any version is installed", async () => {
        await expect(
            service.publicPricing("INDIA", new Date()),
        ).rejects.toMatchObject({
            status: 404,
        });
    });

    it("serves the live version without its retired plan, with a stable ETag and a five-minute cache", async () => {
        const goLiveAt = new Date(Date.now() - DAY);
        await publish(
            1,
            goLiveAt,
            fakeCatalog((c) => {
                c.plans[2]!.retired = true;
            }),
        );

        const first = fakeRes();
        const body = await controller.get(
            undefined,
            undefined,
            undefined,
            first.res,
        );
        // goLiveAt dates saroh.in's /pricing in its sitemap (R3).
        expect(body).toMatchObject({
            version: 1,
            goLiveAt: goLiveAt.toISOString(),
            preview: false,
        });
        expect(body!.catalog.plans.map((p) => p.id)).toEqual(["free", "b"]);
        expect(first.headers["cache-control"]).toBe(PUBLIC_PRICING_CACHE);

        const second = fakeRes();
        await controller.get(undefined, undefined, undefined, second.res);
        expect(second.headers.etag).toBe(first.headers.etag);

        const revalidate = fakeRes();
        const nothing = await controller.get(
            undefined,
            undefined,
            first.headers.etag,
            revalidate.res,
        );
        expect(revalidate.status()).toBe(304);
        expect(nothing).toBeUndefined();
    });

    it("leaves out a hidden plan, its offer entry and its only-on-it add-ons; shown plans carry their offer (billing map U3)", async () => {
        await publish(
            1,
            new Date(Date.now() - DAY),
            fakeCatalog((c) => {
                c.plans[2]!.hidden = true;
                c.addons.push({
                    id: "people-on-c",
                    kind: "members",
                    name: "More people on C",
                    pricePaise: 111,
                    mode: "unit",
                    qty: 1,
                    plans: ["c"],
                });
                c.offer = sampleOffer();
            }),
        );

        const body = await withTokens(true).publicPricing("INDIA", new Date());
        expect(body.catalog.plans.map((p) => p.id)).toEqual(["free", "b"]);
        expect(body.catalog.addons.map((a) => a.id)).not.toContain(
            "people-on-c",
        );
        expect(body.catalog.offer).toMatchObject({
            id: "sample-launch",
            plans: { b: { monthlyPaise: 16_650 } },
        });
        expect(Object.keys(body.catalog.offer!.plans)).toEqual(["b"]);
    });

    describe("the launch offer is served only while checkout charges it (review #1, #7)", () => {
        beforeEach(async () => {
            await publish(
                1,
                new Date(Date.now() - DAY),
                fakeCatalog((c) => {
                    c.offer = sampleOffer("2030-06-15");
                }),
            );
        });

        it("goes out with SAROH_BILLING_TOKENS on for everyone", async () => {
            const body = await withTokens(true).publicPricing(
                "INDIA",
                new Date("2030-06-01T00:00:00Z"),
            );
            expect(body.catalog.offer?.id).toBe("sample-launch");
        });

        it("is left out while the switch is off: the old path charges list price", async () => {
            const body = await withTokens(false).publicPricing(
                "INDIA",
                new Date("2030-06-01T00:00:00Z"),
            );
            expect(body.catalog.offer).toBeUndefined();
            expect("offer" in body.catalog).toBe(false);
        });

        it("goes out through the last sign-up day (IST) and is left out the day after", async () => {
            const svc = withTokens(true);
            // 23:59 IST on the last day.
            const lastDay = await svc.publicPricing(
                "INDIA",
                new Date("2030-06-15T18:29:00Z"),
            );
            expect(lastDay.catalog.offer?.id).toBe("sample-launch");
            // 00:00 IST the next day, still the 15th in UTC.
            const after = await svc.publicPricing(
                "INDIA",
                new Date("2030-06-15T18:30:00Z"),
            );
            expect(after.catalog.offer).toBeUndefined();
        });

        it("a draft preview follows the same rule", async () => {
            await saveDraft(
                fakeCatalog((c) => {
                    c.offer = sampleOffer();
                }),
                2,
            );
            const { token } = await service.mintPreviewToken(
                "INDIA",
                2,
                new Date(),
            );
            const off = await withTokens(false).previewPricing(
                "INDIA",
                token,
                new Date(),
            );
            expect(off.catalog.offer).toBeUndefined();
            const on = await withTokens(true).previewPricing(
                "INDIA",
                token,
                new Date(),
            );
            expect(on.catalog.offer?.id).toBe("sample-launch");
        });
    });

    it("keeps serving the previous version until a scheduled one goes live", async () => {
        const now = new Date();
        await publish(1, new Date(now.getTime() - DAY), fakeCatalog());
        await publish(
            2,
            new Date(now.getTime() + DAY),
            fakeCatalog((c) => {
                c.plans[1]!.pricePaise = 33_300;
            }),
        );

        const today = await service.publicPricing("INDIA", now);
        expect(today.version).toBe(1);
        expect(today.catalog.plans[1]!.pricePaise).toBe(22_200);

        const tomorrow = await service.publicPricing(
            "INDIA",
            new Date(now.getTime() + 2 * DAY),
        );
        expect(tomorrow.version).toBe(2);
        expect(tomorrow.catalog.plans[1]!.pricePaise).toBe(33_300);
    });

    describe("draft preview", () => {
        const draftCatalog = fakeCatalog((c) => {
            c.plans[0]!.name = "Plan A (draft)";
        });

        beforeEach(async () => {
            await publish(1, new Date(Date.now() - DAY), fakeCatalog());
        });

        it("serves the draft for a token minted for its revision, never cacheable", async () => {
            await saveDraft(draftCatalog, 3);
            const { token, revision } = await service.mintPreviewToken(
                "INDIA",
                3,
                new Date(),
            );
            expect(revision).toBe(3);

            const out = fakeRes();
            const body = await controller.get(
                undefined,
                token,
                undefined,
                out.res,
            );
            expect(body).toMatchObject({
                version: null,
                goLiveAt: null,
                preview: true,
            });
            expect(body!.catalog.plans[0]!.name).toBe("Plan A (draft)");
            expect(out.headers["cache-control"]).toBe("no-store");
            expect(out.headers["x-robots-tag"]).toBe("noindex, nofollow");
            expect(out.headers["referrer-policy"]).toBe("no-referrer");
            expect(out.headers.etag).toBeUndefined();
        });

        async function refused(token: string) {
            const out = fakeRes();
            await expect(
                controller.get(undefined, token, undefined, out.res),
            ).rejects.toMatchObject({ status: 404 });
            // A refusal is not cacheable either.
            expect(out.headers["cache-control"]).toBe("no-store");
        }

        it("is a 404 for an expired token", async () => {
            const draft = await saveDraft(draftCatalog, 3);
            const { token } = signPreviewToken(
                pricingPreviewSecret(),
                { revision: 3, draftEpoch: draft.createdAt.getTime() },
                new Date(Date.now() - 16 * MIN),
            );
            await refused(token);
        });

        it("is a 404 for a forged token", async () => {
            const draft = await saveDraft(draftCatalog, 3);
            const { token } = signPreviewToken(
                "someone-elses-secret-that-is-long-enough",
                { revision: 3, draftEpoch: draft.createdAt.getTime() },
                new Date(),
            );
            await refused(token);
            await refused("not-a-token");
        });

        it("is a 404 once the draft has been saved again", async () => {
            await saveDraft(draftCatalog, 3);
            const { token } = await service.mintPreviewToken(
                "INDIA",
                3,
                new Date(),
            );
            await prisma.pricingCatalogDraft.update({
                where: { id: SHARED_DRAFT_ID },
                data: { revision: 4 },
            });
            await refused(token);
        });

        it("is a 404 for a new draft that happens to reach the same revision", async () => {
            const first = await saveDraft(draftCatalog, 3);
            const { token } = await service.mintPreviewToken(
                "INDIA",
                3,
                new Date(),
            );
            // A later draft, told apart by its createdAt rather than a sleep.
            await saveDraft(
                draftCatalog,
                3,
                new Date(first.createdAt.getTime() + 1000),
            );
            await refused(token);
        });

        it("is a 404 once the draft is gone", async () => {
            await saveDraft(draftCatalog, 3);
            const { token } = await service.mintPreviewToken(
                "INDIA",
                3,
                new Date(),
            );
            await prisma.pricingCatalogDraft.deleteMany({});
            await refused(token);
        });

        it("won't mint for a stale revision, a draft that doesn't validate, or no draft", async () => {
            await expect(
                service.mintPreviewToken("INDIA", 3, new Date()),
            ).rejects.toMatchObject({ status: 404 });

            await saveDraft(draftCatalog, 5);
            await expect(
                service.mintPreviewToken("INDIA", 4, new Date()),
            ).rejects.toMatchObject({ status: 409 });

            const twoFeatured = JSON.parse(JSON.stringify(draftCatalog)) as {
                plans: { featured: boolean }[];
            };
            for (const p of twoFeatured.plans) p.featured = true;
            await saveDraft(twoFeatured, 6);
            await expect(
                service.mintPreviewToken("INDIA", 6, new Date()),
            ).rejects.toMatchObject({ status: 422 });
        });
    });
});

describe("installFirstCatalogue (DB, U3)", () => {
    afterEach(async () => {
        await prisma.pricingCatalogVersion.deleteMany({});
        await prisma.plan.deleteMany({
            where: { key: { startsWith: "catalog." } },
        });
    });

    it("installs version 1 live, with its Plan rows, then does nothing", async () => {
        const now = new Date();
        const first = await installFirstCatalogue(prisma, {
            catalog: fakeCatalog(),
            note: "fake first",
            now,
        });
        expect(first).toEqual({ installed: true, version: 1 });
        expect(
            await prisma.plan.count({
                where: { key: { startsWith: "catalog." }, version: 1 },
            }),
        ).toBe(6);
        const live = await new CatalogueService(
            new ImpactService(),
        ).publicPricing("INDIA", new Date(now.getTime() + 1));
        expect(live.version).toBe(1);

        const again = await installFirstCatalogue(prisma, {
            catalog: fakeCatalog((c) => {
                c.plans[1]!.pricePaise = 1;
            }),
            note: "fake again",
            now,
        });
        expect(again).toEqual({ installed: false, version: 1 });
        expect(await prisma.pricingCatalogVersion.count()).toBe(1);
    });

    it("leaves a database that already has a later version alone", async () => {
        await publish(4, new Date(), fakeCatalog());
        expect(
            await installFirstCatalogue(prisma, {
                catalog: fakeCatalog(),
                note: "fake",
                now: new Date(),
            }),
        ).toEqual({ installed: false, version: 4 });
    });
});
