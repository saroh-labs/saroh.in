// @covers admin:/businesses api:admin api:billing pkg:database
import type { Page, TestInfo } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { useSession } from "../fixtures/sessions";
import { urls } from "../playwright.config";

/**
 * Admin › Business › Billing on Saroh's own bills (billing map U10, board
 * 8), as Sam (`staff`, a Platform owner holding `saroh-billing:act`).
 *
 * Each project writes to its own seeded business only
 * (`packages/database/src/seed/token-billing.ts`: "Token Studio Desk" and
 * "Token Studio Phone", on tokens with an open renewal bill to pay by
 * link), in order: add a credit, send a pay link twice, cancel autopay.
 * "Token Studio Staff" is Sam's own business: every action is off there,
 * and nothing is written. Desk puts each action in its row; phone opens
 * them from one Actions menu.
 */
const ADMIN = urls.ADMIN_URL;
const OWN = "You belong to this business, so another admin must do this.";
const ORG = {
    desk: "seed_org_token-billing_desk",
    phone: "seed_org_token-billing_phone",
    staff: "seed_org_token-billing_staff",
} as const;

const onPhone = (testInfo: TestInfo) =>
    testInfo.project.name.startsWith("phone");
const row = (page: Page, id: string) =>
    page.locator(`[data-billing-row="${id}"]`);

/** Open an action: its row's button on desk, the Actions menu on phone. */
async function open(
    page: Page,
    testInfo: TestInfo,
    rowId: string,
    name: string,
) {
    if (onPhone(testInfo)) {
        await page
            .getByRole("button", { name: "Actions", exact: true })
            .click();
        await page.getByRole("menuitem", { name }).click();
    } else {
        await row(page, rowId).getByRole("button", { name }).click();
    }
    return page.getByRole("dialog");
}

async function confirm(page: Page, reason: string, submit: string) {
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/^Reason/).fill(reason);
    await dialog.getByRole("button", { name: submit }).click();
}

test.describe("a business on Saroh's own bills", () => {
    test.describe.configure({ mode: "serial" });

    test.beforeEach(async ({ page }) => {
        await useSession(page, "staff");
    });

    const tab = (testInfo: TestInfo) =>
        `${ADMIN}/businesses/${onPhone(testInfo) ? ORG.phone : ORG.desk}/billing`;

    test("a credit lands on the next bill and in the audit trail", async ({
        page,
    }, testInfo) => {
        await page.goto(tab(testInfo));
        await expect(row(page, "collection")).toContainText("Saroh tokens");
        const dialog = await open(
            page,
            testInfo,
            "next-bill",
            "Add credit or charge",
        );
        await expect(dialog).toContainText(
            "The business sees 'Credit from Saroh' or 'Charge from Saroh' on its next bill.",
        );
        await dialog.getByLabel("Amount (₹)").fill("20");
        await confirm(page, "Booking pages were down for a day", "Add credit");
        await expect(dialog).toBeHidden();
        await expect(row(page, "next-bill")).toContainText("Credit from Saroh");
        await expect(row(page, "adjustments")).toContainText("Credit ₹20");

        await page.goto(
            `${ADMIN}/audit?action=billing.adjustment.added&organizationId=${onPhone(testInfo) ? ORG.phone : ORG.desk}`,
        );
        await expect(
            page.getByText("Booking pages were down for a day").first(),
        ).toBeVisible();
    });

    test("a pay link goes once; a second try within the hour is refused", async ({
        page,
    }, testInfo) => {
        await page.goto(tab(testInfo));
        let dialog = await open(page, testInfo, "next-bill", "Send pay link");
        await expect(dialog).toContainText("The older link stops working");
        await confirm(page, "Owner lost the first email", "Send pay link");
        await expect(dialog).toBeHidden();

        dialog = await open(page, testInfo, "next-bill", "Send pay link");
        await confirm(page, "Sending it again", "Send pay link");
        await expect(dialog.getByRole("alert")).toContainText(
            "less than an hour ago",
        );
    });

    test("Cancel autopay: autopay reads off and the next bill is a pay link", async ({
        page,
    }, testInfo) => {
        await page.goto(tab(testInfo));
        const dialog = await open(page, testInfo, "autopay", "Cancel autopay");
        await expect(dialog).toContainText(
            "Autopay stops now. The plan continues, and the next renewal is a bill to pay by link. The business is emailed.",
        );
        await confirm(page, "Owner asked by phone", "Cancel autopay");
        await expect(dialog).toBeHidden();
        await expect(row(page, "autopay")).toContainText("Off");
        await expect(row(page, "next-bill")).toContainText("pay link");
    });
});

test("on the business Sam belongs to, every action is off and says why", async ({
    page,
}, testInfo) => {
    await useSession(page, "staff");
    await page.goto(`${ADMIN}/businesses/${ORG.staff}/billing`);
    await expect(row(page, "collection")).toContainText("Saroh tokens");
    if (onPhone(testInfo)) {
        await page
            .getByRole("button", { name: "Actions", exact: true })
            .click();
        for (const name of [
            "Add credit or charge",
            "Cancel autopay",
            "Send pay link",
        ]) {
            await expect(page.getByRole("menuitem", { name })).toHaveAttribute(
                "aria-disabled",
                "true",
            );
        }
        await expect(page.getByRole("menu")).toContainText(OWN);
        return;
    }
    for (const [id, name] of [
        ["next-bill", "Add credit or charge"],
        ["next-bill", "Send pay link"],
        ["autopay", "Cancel autopay"],
    ] as const) {
        await expect(
            row(page, id).getByRole("button", { name }),
        ).toBeDisabled();
        await expect(row(page, id)).toContainText(OWN);
    }
});
