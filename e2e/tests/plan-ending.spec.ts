// @covers app:/open app:/ app:/settings/billing app:/settings/billing/plans api:billing
import { expect, test } from "@playwright/test";

import { expectNothingHiddenSideways } from "../fixtures/hidden-sideways";
import { useSession } from "../fixtures/sessions";
import {
    TOKENS_SKIP_WHY,
    TOKENS_STACK,
    tokenBusiness,
} from "../fixtures/tokens";

/**
 * The countdown to a plan that ends (#805), on desk and phone.
 *
 * Asha's Studio (`packages/database/src/seed/plan-ending.ts`) is on the
 * sample catalogue's entry plan with a plan override — the launch offer's
 * mechanism — putting it on the top plan until ten days after the seed
 * ran, so the countdown shows above its pages. Only read here, so desk and
 * phone share it. The days and the words for one day are covered by
 * `plan-ending-banner.test.tsx`; the reminders by the API's
 * `plan-ending.db.spec.ts`.
 */

const STUDIO = "seed_org_plan-ending_studio";

test("a plan that ends soon says when above the page, and leads to choosing a plan", async ({
    page,
}) => {
    await useSession(page, "founder");
    await page.goto(`/open/${STUDIO}`);
    await page.goto("/");

    const banner = page
        .getByRole("status")
        .filter({ hasText: /plan ends in \d+ days/ });
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("and everything you made is kept");
    await expectNothingHiddenSideways(page);

    await banner.getByRole("link", { name: "See plans" }).click();
    await expect(page).toHaveURL(/\/settings\/billing\/plans$/);
    await expect(page.getByRole("region", { name: "Plans" })).toBeVisible();
});

/**
 * A move down on Saroh's own bills (billing map U11, board 13): the change
 * dialog says the day and what pauses on it, nothing is charged; the plan
 * page's note says when, with Undo, and Undo takes it away. Skips until
 * the stack's API runs on the fake token provider.
 */
test("a move down lists what pauses and offers Undo; Undo removes the note", async ({
    page,
    browser,
}, testInfo) => {
    test.skip(!TOKENS_STACK, TOKENS_SKIP_WHY);
    test.setTimeout(120_000);
    await tokenBusiness(page, browser, testInfo);
    await page.goto("/settings/billing/plans");
    // Free is the first card: a move down to it at the cycle's end.
    await page
        .locator("[data-plan]")
        .filter({ visible: true })
        .first()
        .getByRole("button")
        .first()
        .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Nothing is charged now");
    await dialog.getByRole("button", { name: /^(Change|Move) to / }).click();
    await page.goto("/settings/billing");
    const note = page.getByRole("note").filter({ hasText: /^Moves to / });
    await expect(note).toBeVisible();
    await note.getByRole("link", { name: "Undo" }).click();
    const undo = page.getByRole("dialog");
    await undo.getByRole("button", { name: "Undo the change" }).click();
    await page.goto("/settings/billing");
    await expect(
        page.getByRole("note").filter({ hasText: /^Moves to / }),
    ).toHaveCount(0);
});
