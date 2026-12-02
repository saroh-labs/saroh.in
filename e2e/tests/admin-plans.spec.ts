// @covers admin:/plans api:pricing api:feature-flags
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { hiddenSideways } from "../fixtures/hidden-sideways";
import { stamp } from "../fixtures/own-data";
import { useSession } from "../fixtures/sessions";
import { urls } from "../playwright.config";

/**
 * Plans & modules' Plans tab: the pricing table, edited in its cells (admin
 * redesign U11, R20), on the seeded stack's live catalogue (the sample
 * catalogue: Free, Grow highlighted, Pro, Max; made-up prices and limits).
 *
 * Read-only on purpose: cells are opened and cancelled, never committed, so
 * no draft is started on the shared stack and nothing is published. Staff is
 * Sam, a Platform owner, who holds `pricing:edit`.
 */
const PLANS = `${urls.ADMIN_URL}/plans?tab=plans`;

async function openPlans(page: Page): Promise<Locator> {
    await useSession(page, "staff");
    await page.goto(PLANS);
    const grid = page.getByRole("grid");
    await expect(grid).toBeVisible();
    return grid;
}

/** The element the keyboard is on, as "role|name|inside the grid". */
function where(page: Page) {
    return page.evaluate(() => {
        const el = document.activeElement;
        return {
            role: el?.getAttribute("role") ?? el?.tagName.toLowerCase() ?? "",
            label: el?.getAttribute("aria-label") ?? "",
            cell: el?.getAttribute("data-cell") ?? "",
            inGrid: !!el?.closest('[role="grid"]'),
        };
    });
}

test.describe("the Plans tab's pricing table", () => {
    test("plans run across and features down, grouped", async ({ page }) => {
        const grid = await openPlans(page);
        for (const plan of ["Free", "Grow", "Pro"]) {
            await expect(
                grid.getByRole("columnheader", { name: new RegExp(plan) }),
            ).toBeVisible();
        }
        await expect(
            grid.getByRole("rowheader", { name: "Products", exact: true }),
        ).toBeVisible();
        await expect(
            grid.getByRole("rowgroup", { name: "Selling" }),
        ).toBeAttached();
        // One stop in the tab order.
        await expect(grid.locator('[tabindex="0"]')).toHaveCount(1);
    });

    test("the keyboard moves, opens and cancels, and Tab leaves in one stop", async ({
        page,
    }) => {
        const grid = await openPlans(page);
        const products = grid.locator('[data-cell="Products on Free"]');
        await products.focus();
        await page.keyboard.press("ArrowRight");
        expect((await where(page)).cell).toBe("Products on Grow");
        await page.keyboard.press("End");
        expect((await where(page)).cell).toBe("Products on Max");
        await page.keyboard.press("Home");
        expect((await where(page)).cell).toBe("Products on Free");

        // Enter opens it in place; Esc cancels with the keyboard back on it.
        await page.keyboard.press("Enter");
        await expect(
            page.getByLabel("Limit for Products on Free"),
        ).toBeFocused();
        await expect(
            page.getByRole("checkbox", { name: "No limit" }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByLabel("Limit for Products on Free")).toHaveCount(
            0,
        );
        expect((await where(page)).cell).toBe("Products on Free");

        await page.keyboard.press("Tab");
        expect((await where(page)).inGrid).toBe(false);
        // Nothing was changed: no draft was started.
        await expect(page.getByText(/^Draft ·/)).toHaveCount(0);
    });

    test('"/" searches the features, and the filters narrow them', async ({
        page,
    }) => {
        const grid = await openPlans(page);
        await grid.locator('[data-cell="Products on Free"]').focus();
        await page.keyboard.press("/");
        const search = page.getByRole("searchbox", { name: "Search features" });
        await expect(search).toBeFocused();
        await search.fill("variants");
        await expect(grid.getByRole("rowheader")).toHaveText(["Variants"]);
        await search.fill("");

        const show = page.getByRole("group", { name: "Show" });
        await show.getByRole("button", { name: /^Limits/ }).click();
        await expect(
            grid.getByRole("rowheader", { name: "Products", exact: true }),
        ).toBeVisible();
        await expect(
            grid.getByRole("rowheader", {
                name: "Custom roles",
                exact: true,
            }),
        ).toHaveCount(0);
        await show.getByRole("button", { name: /^All/ }).click();
    });

    test("the feature column stays put and the page never scrolls sideways", async ({
        page,
    }, testInfo) => {
        test.skip(
            !testInfo.project.name.startsWith("phone"),
            "a phone's width",
        );
        const grid = await openPlans(page);
        const width = page.viewportSize()?.width ?? 0;
        await expect
            .poll(() => hiddenSideways(page, ['[role="tablist"]']))
            .toEqual({ innerWidth: width, culprits: [] });

        const feature = grid.getByRole("rowheader", {
            name: "Products",
            exact: true,
        });
        const before = await feature.boundingBox();
        await grid
            .locator("xpath=..")
            .evaluate((box) => box.scrollBy({ left: 400 }));
        const after = await feature.boundingBox();
        expect(after?.x).toBe(before?.x);
    });
});

test.describe("the feature and plan sheets", () => {
    test("a feature's name opens it on every plan, and Esc closes it", async ({
        page,
    }) => {
        const grid = await openPlans(page);
        await grid
            .getByRole("rowheader", { name: "Products", exact: true })
            .click();
        const sheet = page.getByRole("dialog", { name: "Products" });
        await expect(sheet).toBeVisible();
        await expect(
            sheet.getByRole("checkbox", { name: "Grow has Products" }),
        ).toBeVisible();
        await expect(
            sheet.getByRole("region", { name: "Who this touches" }),
        ).toBeVisible();
        await expect(sheet.getByRole("button", { name: /save/i })).toHaveCount(
            0,
        );
        await page.keyboard.press("Escape");
        await expect(sheet).toHaveCount(0);
        // Nothing was changed: no draft was started.
        await expect(page.getByText(/^Draft ·/)).toHaveCount(0);
    });

    test("a plan's pencil opens its sheet beside its card", async ({
        page,
    }) => {
        const grid = await openPlans(page);
        await grid.getByRole("button", { name: "Grow's settings" }).click();
        const sheet = page.getByRole("dialog", { name: "Edit Grow" });
        await expect(sheet).toBeVisible();
        await expect(
            sheet.getByRole("region", {
                name: "Preview of Grow on the pricing page",
            }),
        ).toBeVisible();
        await expect(
            sheet.getByRole("region", { name: "Retire Grow" }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(sheet).toHaveCount(0);
        await expect(page.getByText(/^Draft ·/)).toHaveCount(0);
    });
});

/**
 * The launch offer editor (billing map U3) on the seeded sample offer.
 * `@serial`: it starts the shared pricing draft, saves it, reads it back
 * after a reload and discards it, so no other spec meets a draft. Nothing
 * is published: a publish changes every business's pricing page.
 */
test.describe("the launch offer", () => {
    test(
        "enters an offer price, saves the draft, reads it back, and discards it",
        { tag: "@serial" },
        async ({ page }) => {
            await useSession(page, "staff");
            await page.goto(`${urls.ADMIN_URL}/plans?tab=offers`);
            const offer = page.getByRole("region", { name: "Launch offer" });
            await expect(offer.getByLabel("Offer name (id)")).toHaveValue(
                "sample-launch",
            );
            const grow = offer.getByLabel(
                "Grow monthly offer price, before GST",
            );
            await expect(grow).toHaveValue("150");
            await grow.fill("140");
            await grow.blur();
            await expect(page.getByText(/^Saved /)).toBeVisible();

            await page.reload();
            await expect(
                page
                    .getByRole("region", { name: "Launch offer" })
                    .getByLabel("Grow monthly offer price, before GST"),
            ).toHaveValue("140");

            await page.getByRole("button", { name: "Discard…" }).click();
            await page
                .getByRole("dialog")
                .getByRole("button", { name: "Discard draft" })
                .click();
            await expect(page.getByText("Draft discarded")).toBeVisible();
            await expect(
                page
                    .getByRole("region", { name: "Launch offer" })
                    .getByLabel("Grow monthly offer price, before GST"),
            ).toHaveValue("150");
        },
    );
});

/**
 * Coupons on Saroh's own bills (billing map U10, board 9): while
 * `SAROH_BILLING_TOKENS` is on, a coupon needs no Razorpay Offer, so the
 * field is gone. The switch is global, so this runs alone (`@serial`), turns
 * it on through the console's own flag write and always turns it back off.
 */
test.describe("coupons without a Razorpay Offer", () => {
    test(
        "the new-coupon form has no Razorpay offer ID while the token switch is on",
        { tag: "@serial" },
        async ({ page }, testInfo) => {
            await useSession(page, "staff");
            const flip = (enabled: boolean) =>
                page.request.put(
                    `${urls.API_URL}/admin/flags/SAROH_BILLING_TOKENS`,
                    {
                        headers: { origin: urls.ADMIN_URL },
                        data: {
                            enabled,
                            reason: "Browser test of coupons on tokens (U10)",
                            idempotencyKey: `u10-coupons-${enabled}-${stamp(testInfo)}`,
                        },
                    },
                );
            const on = await flip(true);
            expect(on.ok(), `switch on: ${await on.text()}`).toBe(true);
            try {
                await page.goto(`${urls.ADMIN_URL}/plans?tab=offers`);
                await page.getByRole("button", { name: "New coupon" }).click();
                await expect(
                    page.getByLabel("Applies automatically"),
                ).toBeVisible();
                await expect(page.getByLabel("Razorpay offer ID")).toHaveCount(
                    0,
                );
            } finally {
                const off = await flip(false);
                expect(off.ok(), `switch off: ${await off.text()}`).toBe(true);
            }
        },
    );
});
