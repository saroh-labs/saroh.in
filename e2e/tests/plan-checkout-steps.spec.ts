// @covers accounts:/login app:/open app:/settings/billing app:/settings/billing/plans api:billing api:pricing api:admin api:organizations
import type { Browser, Page, TestInfo } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { makeBusiness } from "../fixtures/own-business";
import { stamp } from "../fixtures/own-data";
import { pressUntil } from "../fixtures/press";
import {
    fakeRazorpay,
    TOKENS_SKIP_WHY,
    TOKENS_STACK,
    tokensOn,
} from "../fixtures/tokens";

/**
 * Change plan's checkout in two short steps (board CKB, 2 Dec 2026), on
 * desk and phone, each on a business of Asha's own with a billing profile
 * made for it.
 *
 * Details missing: step 1 is the bill with "Continue" and no Pay; step 2 is
 * the details alone, with the total and "Pay ‹amount›" in view without
 * scrolling; Back keeps what was typed; paying says "You're on ‹plan›." in
 * the dialog, and Plan and billing shows the plan. Details saved: one step,
 * with a "Billed to" row and Pay. No price is asserted: the catalogue's are
 * the business's, not the test's. Skips until the stack's API runs on the
 * fake token provider.
 */

const ADDRESS = {
    addressLine1: "14, 2nd Cross, Indiranagar",
    city: "Bengaluru",
    postalCode: "560038",
};

/** A token business of its own on a new billing profile, its first paid plan's checkout open. */
async function openCheckout(
    page: Page,
    browser: Browser,
    testInfo: TestInfo,
    details: Record<string, string>,
): Promise<{ plan: string; legalName: string }> {
    const tag = stamp(testInfo);
    const legalName = `Checkout Steps ${tag}`;
    const b = await makeBusiness(page, testInfo, "ckb", {
        newBillingProfile: {
            legalName,
            // Short, so a phone shows it whole.
            billingEmail: `ckb-${tag}@example.com`.toLowerCase(),
            ...details,
        },
    });
    await tokensOn(browser, b, testInfo);
    await fakeRazorpay(page);
    await page.goto(`/open/${b.id}`);
    await page.goto("/settings/billing/plans");
    // The first paid plan's card.
    const card = page.locator("[data-plan]").filter({ visible: true }).nth(1);
    const plan = (await card.getByRole("heading").first().innerText()).trim();
    const dialog = page.getByRole("dialog");
    await pressUntil(card.getByRole("button").first(), dialog);
    await expect(dialog.getByText("Total", { exact: true })).toBeVisible();
    return { plan, legalName };
}

test.describe("Change plan's checkout in two steps (board CKB)", () => {
    test("details missing: the bill and Continue, then the details with Pay in view, and paid", async ({
        page,
        browser,
    }, testInfo) => {
        test.skip(!TOKENS_STACK, TOKENS_SKIP_WHY);
        test.setTimeout(120_000);
        const { plan } = await openCheckout(page, browser, testInfo, {});
        const dialog = page.getByRole("dialog");
        const next = dialog.getByRole("button", {
            name: "Continue",
            exact: true,
        });
        const pay = dialog.getByRole("button", { name: /^Pay / });

        // Step 1: the bill and how to pay; Pay is not there yet.
        await expect(next).toBeVisible();
        await expect(pay).toHaveCount(0);
        await expect(dialog.getByText("Billed to")).toHaveCount(0);

        // Step 2: the details alone, the total and Pay in view without scrolling.
        await next.click();
        await expect(
            dialog.getByRole("heading", {
                name: "Details for Saroh's invoice",
            }),
        ).toBeVisible();
        await expect(dialog.getByText("Step 2 of 2")).toBeVisible();
        await expect(pay).toBeInViewport({ ratio: 1 });
        const back = dialog.getByRole("button", { name: "Back", exact: true });
        await expect(back).toBeInViewport({ ratio: 1 });

        // Back keeps what was typed.
        const line1 = dialog.getByLabel("Address line 1");
        const city = dialog.getByLabel("City", { exact: true });
        await line1.fill(ADDRESS.addressLine1);
        await city.fill(ADDRESS.city);
        await back.click();
        await expect(pay).toHaveCount(0);
        await next.click();
        await expect(line1).toHaveValue(ADDRESS.addressLine1);
        await expect(city).toHaveValue(ADDRESS.city);

        // Pay with the PIN and the state missing: said in place, nothing opened.
        await pay.click();
        await expect(dialog.getByText("Add the PIN code.")).toBeVisible();
        await expect(pay).toBeInViewport({ ratio: 1 });

        await dialog.getByLabel("PIN code").fill(ADDRESS.postalCode);
        await dialog
            .getByRole("combobox", {
                name: "State your business is registered in",
            })
            .click();
        await page.getByRole("option", { name: "Karnataka" }).click();
        await pay.click();

        // Paid: said in the dialog, then Plan and billing shows the plan.
        const done = page.getByRole("dialog");
        await expect(
            done.getByRole("heading", { name: `You're on ${plan}.` }),
        ).toBeVisible({ timeout: 45_000 });
        await done.getByRole("button", { name: "Done", exact: true }).click();
        await expect(page).toHaveURL(/\/settings\/billing$/);
        await expect(
            page
                .getByRole("main")
                .getByText(`You're on ${plan}`)
                .filter({ visible: true })
                .first(),
        ).toBeVisible({ timeout: 20_000 });
    });

    test("details saved: one step, with a Billed to row and Pay", async ({
        page,
        browser,
    }, testInfo) => {
        test.skip(!TOKENS_STACK, TOKENS_SKIP_WHY);
        test.setTimeout(120_000);
        const { legalName } = await openCheckout(page, browser, testInfo, {
            ...ADDRESS,
            gstState: "29",
        });
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByText("Billed to")).toBeVisible();
        await expect(
            dialog.getByText(
                `${legalName}, ${ADDRESS.city} ${ADDRESS.postalCode}`,
            ),
        ).toBeVisible();
        await expect(
            dialog.getByRole("button", { name: /^Pay / }),
        ).toBeVisible();
        await expect(
            dialog.getByRole("button", { name: "Continue", exact: true }),
        ).toHaveCount(0);
        await expect(dialog.getByText("Step 2 of 2")).toHaveCount(0);
    });
});
