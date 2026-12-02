// @covers app:/pay api:billing
import { expect, test } from "@playwright/test";

import { ignoreHTTPSErrors, urls } from "../playwright.config";

/**
 * A Saroh bill's single-bill pay page (billing map U8, U11, R35), on desk
 * and phone, signed out: the link is the whole credential. An unknown or
 * ended link says the same words as an expired one, so a guess learns
 * nothing, and gives nothing away. The page shows only the amount, the
 * bill's dates and the business's name.
 *
 * A seeded bill's link (pay it with the fake, then "This bill is paid.")
 * waits on the stack's fake token provider: there is no way yet to make a
 * bill to pay through the API in the browser stack (U13's dev tools).
 */

const EXPIRED =
    "This link has ended. Pay from Plan and billing in Saroh, or reply to the bill's email.";

/** A link-shaped token that names no bill (43 url-safe characters). */
const unknownToken = (tail: string) =>
    `${"x".repeat(43 - tail.length)}${tail}`.slice(0, 43);

test("an unknown link says it has expired, and nothing else", async ({
    browser,
}, testInfo) => {
    // Signed out: no saved session in this context.
    const context = await browser.newContext({
        ignoreHTTPSErrors,
        ...(testInfo.project.use.viewport
            ? { viewport: testInfo.project.use.viewport }
            : {}),
    });
    try {
        const page = await context.newPage();
        await page.goto(
            `${urls.APP_URL}/pay/${unknownToken(testInfo.project.name.replace(/\W/g, ""))}`,
        );
        await expect(page.getByText(EXPIRED)).toBeVisible();
        await expect(page).toHaveTitle("Pay your Saroh bill");
        await expect(page.getByRole("button", { name: /^Pay / })).toHaveCount(
            0,
        );
        // No plan, email or GSTIN in the page. The ended words name "Plan
        // and billing" and "the bill's email" on purpose, so judge the rest.
        const rest = (await page.locator("body").innerText()).replace(
            EXPIRED,
            "",
        );
        expect(rest).not.toMatch(/GSTIN|@|plan|email/i);
        // Not sent to sign in: the page is public.
        expect(new URL(page.url()).pathname).toMatch(/^\/pay\//);
    } finally {
        await context.close();
    }
});

test("a link that can't be one says the same words, with the same answer", async ({
    browser,
}) => {
    const context = await browser.newContext({ ignoreHTTPSErrors });
    try {
        const page = await context.newPage();
        const res = await page.goto(`${urls.APP_URL}/pay/${"y".repeat(32)}`);
        expect(res?.status()).toBe(200);
        await expect(page.getByText(EXPIRED)).toBeVisible();
    } finally {
        await context.close();
    }
});
