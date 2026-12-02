// @covers web:/pricing api:pricing
import { expect, test } from "@playwright/test";

import { pressUntil } from "../fixtures/press";
import { urls } from "../playwright.config";

/**
 * The pricing page's cost calculator (board PRO, owner 30 Nov 2026), on
 * whatever catalogue the stack has: no price is asserted, only what a
 * browser alone can answer. It reads the page and writes nothing, so it
 * owns no data.
 *
 * - The server draws the first preset's answer (it reads without script).
 * - A preset and a typed number change the answer; past every plan it is
 *   Talk to us by email, with no made-up total.
 * - Nothing scrolls sideways; on a touch phone every control in it is at
 *   least 44px, and its answer rides at the bottom once it scrolls away.
 */

// /pricing is drawn only once the launch switch is open (marketing.spec.ts).
const OPEN = process.env.NEXT_PUBLIC_LAUNCH_MODE === "open";
const PRICING = `${urls.WEB_URL}/pricing`;

test.skip(!OPEN, "/pricing is the waitlist until the launch switch is open");

test("answers from the server, then follows presets and numbers", async ({
    page,
}) => {
    const response = await page.goto(PRICING);
    expect(response?.status()).toBe(200);
    const calc = page.locator("#calculator");
    // A catalogue with no paid price has nothing to work out: no section.
    test.skip(
        (await calc.count()) === 0,
        "the stack's catalogue has no paid plan",
    );
    await expect(
        calc.getByRole("heading", {
            level: 2,
            name: "What would Saroh cost you?",
        }),
    ).toBeVisible();
    const answer = page.locator("[data-answer]");
    await expect(answer).toHaveAttribute("data-answer", /\w+/);
    await expect(answer).toContainText("For 1 place");

    // A preset sets its numbers (pressed again until hydrated).
    const start = calc.getByRole("button", { name: "Just starting" });
    await pressUntil(
        start,
        async () => (await start.getAttribute("aria-pressed")) === "true",
    );
    await expect(
        calc.getByLabel("People who change things", { exact: true }).first(),
    ).toHaveValue("1");

    // A real amount worked out from the stack's catalogue (any price, never a
    // fixed one): "Just starting" lands on a plan, with its money shown.
    await expect(answer).not.toHaveAttribute("data-answer", "talk");
    await expect(answer.locator("[data-calc-total]")).toHaveText(
        /\p{Sc}\s?\d[\d,.]*/u,
    );
    // Its button carries that plan on to sign-up, where it is picked up.
    await expect(
        answer.locator('a[href*="src=pricing-calculator"]').first(),
    ).toHaveAttribute("href", /[?&]plan=[a-z0-9-]+/);

    // A typed number changes the answer: its summary names what was typed.
    const places = calc
        .getByLabel("Places customers visit", { exact: true })
        .first();
    await places.fill("2");
    await expect(answer).toContainText("For 2 places");

    // Where the catalogue sells a year and the answer is a plan that costs
    // something, Pay yearly says it is one payment for the year.
    const yearly = answer.getByRole("radio", { name: "Pay yearly" });
    const kind = await answer.getAttribute("data-answer");
    if (
        (await yearly.count()) > 0 &&
        ["fits", "cheaper", "reason"].includes(kind ?? "")
    ) {
        await pressUntil(
            yearly,
            async () => (await yearly.getAttribute("aria-checked")) === "true",
        );
        await expect(answer).toContainText("paid once for the year");
    }

    // Past every plan: Talk to us, no total.
    await calc
        .getByLabel("Places customers visit", { exact: true })
        .first()
        .fill("999");
    await expect(answer).toHaveAttribute("data-answer", "talk");
    await expect(answer).toContainText("Let’s talk");
    await expect(
        answer.getByRole("link", { name: "Talk to us by email" }),
    ).toHaveAttribute("href", /^mailto:/);

    await expect
        .poll(() =>
            page.evaluate(
                () =>
                    document.documentElement.scrollWidth -
                    document.documentElement.clientWidth,
            ),
        )
        .toBe(0);
});

test("on a touch phone: 44px controls and the answer bar", async ({
    page,
}, testInfo) => {
    test.skip(!testInfo.project.name.startsWith("phone"), "phone only");
    await page.goto(PRICING);
    const calc = page.locator("#calculator");
    test.skip(
        (await calc.count()) === 0,
        "the stack's catalogue has no paid plan",
    );
    // Guard: without a coarse pointer the touch rules are never checked.
    expect(
        await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    await expect
        .poll(() =>
            page.evaluate(
                () =>
                    [
                        ...document.querySelectorAll<HTMLElement>(
                            "#calculator button, #calculator input[type=number], [data-answer] a",
                        ),
                    ]
                        .map((el) => el.getBoundingClientRect().height)
                        .filter((h) => h > 0 && h < 44).length,
            ),
        )
        .toBe(0);

    // Once the calculator is above the window, its answer rides at the
    // bottom until the plan cards: with "When Pro starts to pay" between
    // them there is room to see it (none on a catalogue without packs).
    test.skip(
        (await page.locator("#cross").count()) === 0,
        "no crossing section on this catalogue",
    );
    const bar = page.locator("[data-calc-bar]");
    await expect(bar).not.toHaveAttribute("data-shown");
    await expect(async () => {
        await page.evaluate(() => {
            const el = document.querySelector("#calculator section");
            if (el)
                window.scrollTo(
                    0,
                    el.getBoundingClientRect().bottom + window.scrollY + 10,
                );
        });
        await expect(bar).toHaveAttribute("data-shown", "true", {
            timeout: 2_000,
        });
    }).toPass({ timeout: 15_000 });
});
