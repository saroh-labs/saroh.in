// @covers web:/ web:/features web:/solutions web:/pricing web:/pricing/draft web:/pricing/preview web:/waitlist web:/api/waitlist web:/api/revalidate api:waitlist api:pricing
// @covers web:/integrations pkg:integrations
// @covers web:/website-library
// @covers web:/about web:/contact web:/api/contact api:contact-messages
import { createRequire } from "node:module";

import AxeBuilder from "@axe-core/playwright";
import type { APIRequestContext, Page, TestInfo } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { expectNothingHiddenSideways } from "../fixtures/hidden-sideways";
import { stamp } from "../fixtures/own-data";
import { sitemapPages } from "../fixtures/sitemap";
import { urls } from "../playwright.config";

/**
 * The marketing site, saroh.in, across every page (plan U29): what no one
 * page's own check sees.
 *
 * - Every page loads with no console error, and does not scroll sideways
 *   at 390 or 320 wide.
 * - axe (WCAG 2.0–2.2 A and AA, and its best practices) finds no
 *   violation, of any impact, on any page, nor in
 *   an open nav menu or the phone's menu sheet.
 * - The nav menus open and close by keyboard, desk and phone.
 * - The waitlist form refuses what it should and takes a join through to
 *   the API (its own address, stamped, so it runs beside everything else).
 * - Pricing's switches work, whether or not the stack has a catalogue
 *   (no catalogue: the placeholder, and no switches). No figure is read.
 * - Every internal link on every page answers 200, or one 301 to a 200;
 *   every redirect in `apps/saroh.in/redirects.js` lands in one hop; the
 *   sitemap lists the indexable pages (plus published Resources pages)
 *   and robots.txt keeps out
 *   the API.
 *
 * - No page loads Google Analytics: the tag is production's alone, so a
 *   test run never counts as a visitor (until 5 Oct they were most of GA's
 *   "visitors", Windows from the desk project and Android from the phone).
 *
 * Read-only but for the waitlist join. The site runs on the seeded stack
 * at `E2E_WEB_URL` (3002 in CI and `pnpm prepush --e2e`), portless's
 * `https://saroh.localhost` otherwise.
 */

const WEB = urls.WEB_URL;

const FEATURES = [
    "dashboard",
    "products",
    "orders",
    "customers",
    "bookings",
    "subscriptions",
    "billing",
    // The Website page (12 Oct 2026): /website and /modules/website land here.
    "website",
    "insights",
    // The release switches (plan 2026-11-13-002): built only when on, as CI
    // and `pnpm prepush --e2e` set them.
    ...(
        [
            ["ai-apps", "NEXT_PUBLIC_AI_APPS"],
            ["ask-ai", "NEXT_PUBLIC_ASK_AI"],
            ["social", "NEXT_PUBLIC_SOCIAL"],
        ] as const
    )
        .filter(([, name]) => process.env[name] === "on")
        .map(([slug]) => slug),
];
// Salons (12 Oct 2026) has no screenshot yet: every check runs on it as on
// the others.
const SOLUTIONS = ["shops", "salons", "gyms", "clinics"];

/** The pages a search engine should find, in the launch mode the stack runs (waitlist). */
/**
 * Whether this stack's site is built with the launch switch open
 * (`NEXT_PUBLIC_LAUNCH_MODE`, plan KTD-16). Before launch, Pricing waits at
 * the waitlist (Gate W) and isn't indexed.
 */
const OPEN = process.env.NEXT_PUBLIC_LAUNCH_MODE === "open";
/** The site built open, wherever this stack serves it (CI: a second copy). */
const OPEN_WEB = urls.WEB_OPEN_URL;

const INDEXED = [
    "/",
    ...(OPEN ? ["/pricing"] : []),
    // How it works, the features' hub (the redesign, Nov 2026).
    "/features",
    ...FEATURES.map((s) => `/features/${s}`),
    ...SOLUTIONS.map((s) => `/solutions/${s}`),
    // Once the launch switch is open the waitlist's address moves to
    // sign-up for good (`launched` in redirects.js) and leaves the sitemap.
    ...(OPEN ? [] : ["/waitlist"]),
    // Who makes Saroh and how to write to it (DEC-137): always listed,
    // whatever the launch mode.
    "/about",
    "/contact",
    // "Bought from a business that uses Saroh?" (DEC-121): always listed,
    // whatever the launch mode.
    "/customers",
];

/**
 * The plain-text files for AI assistants (#1187), listed in the sitemap but
 * not pages: `/llms.txt` always, `/pricing.md` once the launch switch is open.
 */
const TEXT_FILES = ["/llms.txt", ...(OPEN ? ["/pricing.md"] : [])];

/**
 * The Resources pages (plan U1) the sitemap lists once each is published
 * and built (`apps/saroh.in/content/resources.ts`): which ones depends on
 * the day and on which routes have landed, so the sitemap may list these on
 * top of INDEXED, and nothing else. `resources.spec.ts` checks them.
 */
const RESOURCE_PREFIXES = [
    "/changelog",
    "/help",
    "/integrations",
    "/tools/",
    "/privacy",
    "/terms",
    "/refunds",
    // The gallery and each template's page (`lib/site-pages.ts`), listed
    // with /templates once it is published (17 Oct, or RESOURCES_PREVIEW=1).
    "/templates",
    // API keys and webhooks, a Resources page behind NEXT_PUBLIC_DEVELOPERS (on in CI).
    "/developers",
    // The website library (DEC-228), behind NEXT_PUBLIC_WEBSITE_LIBRARY (on in CI).
    "/website-library",
];

/**
 * The Integrations provider pages (Resources plan U3): every check runs on
 * them; the sitemap lists them through RESOURCE_PREFIXES.
 */
const INTEGRATIONS = ["razorpay", "cashfree", "email"];

/** Every page a visitor can land on: the indexed ones, the integrations, and the pricing draft (no preview cookie: "ended"). */
const PAGES = [
    ...INDEXED,
    "/pricing/draft",
    // Its own root layout split from the previews' (KD11): every check here
    // runs on it while its switch is on, as CI and `pnpm prepush --e2e` set it.
    ...(process.env.NEXT_PUBLIC_WEBSITE_LIBRARY === "on"
        ? ["/website-library"]
        : []),
    ...[
        "/integrations",
        ...INTEGRATIONS.map((s) => `/integrations/${s}`),
    ].filter((p) => !INDEXED.includes(p)),
];

/** Kept out of search: robots.txt disallows each. */
const NOT_INDEXED = ["/api/", "/pricing/draft", "/pricing/preview"];

interface Redirect {
    source: string;
    destination: string;
    statusCode: number;
}
// The site's own list, so a redirect added there is checked here too.
const { REDIRECTS } = createRequire(__filename)(
    "../../apps/saroh.in/redirects.js",
) as { REDIRECTS: Redirect[] };

/** WCAG 2.0–2.2 A and AA, and axe's best practices (heading order, unique landmarks). */
const AXE_TAGS = [
    "wcag2a",
    "wcag2aa",
    "wcag21a",
    "wcag21aa",
    "wcag22aa",
    "best-practice",
];

const isDesk = (testInfo: TestInfo) => testInfo.project.name.startsWith("desk");

/** Opens a page and collects what the browser reports as an error. */
async function openCollecting(page: Page, path: string) {
    const errors: string[] = [];
    page.on("console", (m) => {
        if (m.type() === "error") errors.push(`console: ${m.text()}`);
    });
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("response", (r) => {
        if (r.url().startsWith(WEB) && r.status() >= 400)
            errors.push(`${r.status()} ${r.url()}`);
    });
    const res = await page.goto(`${WEB}${path}`, { waitUntil: "load" });
    expect(res?.status(), `${path} answers 200`).toBe(200);
    await expect(page.locator("main, [role=main]").first()).toBeVisible();
    return errors;
}

function axeReport(
    violations: Awaited<ReturnType<AxeBuilder["analyze"]>>["violations"],
) {
    return violations.map(
        (v) =>
            `${v.impact ?? "?"} ${v.id}: ${v.help} — ${v.nodes
                .slice(0, 3)
                .map((n) => n.target.join(" "))
                .join(" | ")}`,
    );
}

/** One request, no redirects followed. */
function head(request: APIRequestContext, url: string) {
    return request.get(url, { maxRedirects: 0 });
}

/** A link resolves: 200, or a single 301/308 whose target answers 200. */
async function resolves(request: APIRequestContext, url: string) {
    const first = await head(request, url);
    if (first.status() === 200) return "200";
    if (![301, 308].includes(first.status()))
        return `${first.status()} (not 200 or one redirect)`;
    const to = new URL(first.headers().location, url).toString();
    const second = await head(request, to);
    return second.status() === 200
        ? "200"
        : `${first.status()} → ${to} answered ${second.status()}`;
}

test.describe("every page", () => {
    for (const path of PAGES) {
        test(`${path} loads clean and passes axe`, async ({ page }) => {
            const errors = await openCollecting(page, path);
            // The website library's previews are separate merchant pages in
            // frames: their own h1/h2 read as skipped levels on this page.
            // Their colours are held by the template palette tests.
            const axe = await new AxeBuilder({ page })
                .withTags(AXE_TAGS)
                .exclude('iframe[src*="/library-preview/"]')
                .analyze();
            expect(axeReport(axe.violations), `axe on ${path}`).toEqual([]);
            expect(errors, `errors on ${path}`).toEqual([]);
        });

        test(`${path} does not scroll sideways at 390 or 320`, async ({
            page,
        }) => {
            for (const width of [390, 320]) {
                await page.setViewportSize({ width, height: 844 });
                await page.goto(`${WEB}${path}`, { waitUntil: "load" });
                // The page is drawn before it is measured: an empty one
                // is never wide.
                await expect(
                    page.locator("main, [role=main]").first(),
                ).toBeVisible();
                // Against the width we set: a phone viewport widens
                // innerWidth to fit an overflow rather than scrolling.
                await expect
                    .poll(
                        () =>
                            page.evaluate(() => ({
                                inner: window.innerWidth,
                                scroll: document.documentElement.scrollWidth,
                            })),
                        { message: `${path} at ${width}` },
                    )
                    .toEqual({ inner: width, scroll: width });
                // Nor anything inside main hiding sideways (audit T10).
                await expectNothingHiddenSideways(page);
            }
        });
    }
});

test.describe("nav menus by keyboard", () => {
    test("desk: Features and Solutions open, move and close", async ({
        page,
    }, testInfo) => {
        test.skip(!isDesk(testInfo), "the menus are the wide nav's");
        await page.goto(`${WEB}/`);
        const nav = page.getByRole("navigation", { name: "Main" });

        for (const [label, count] of [
            // Each feature, then "All features" to the hub at /features.
            ["Features", FEATURES.length + 1],
            // The trades' pages by group (/for/…, as many as are published),
            // then "All trades": at least one per solution.
            ["Solutions", null],
        ] as const) {
            const button = nav.getByRole("button", { name: label });
            await button.focus();
            await page.keyboard.press("Enter");
            await expect(button).toHaveAttribute("aria-expanded", "true");
            const menu = nav.getByRole("menu", { name: label });
            const items = menu.getByRole("menuitem");
            if (count === null)
                await expect
                    .poll(() => items.count())
                    .toBeGreaterThanOrEqual(SOLUTIONS.length);
            else await expect(items).toHaveCount(count);
            // Opening puts focus on the first item; the arrows move and wrap.
            await expect(items.first()).toBeFocused();
            await page.keyboard.press("ArrowDown");
            await expect(items.nth(1)).toBeFocused();
            await page.keyboard.press("ArrowUp");
            await page.keyboard.press("ArrowUp");
            await expect(items.last()).toBeFocused();

            const axe = await new AxeBuilder({ page })
                .include(`#nav-menu-${label.toLowerCase()}`)
                .withTags(AXE_TAGS)
                .analyze();
            expect(axeReport(axe.violations), `axe, ${label} menu`).toEqual([]);

            await page.keyboard.press("Escape");
            await expect(menu).toBeHidden();
            await expect(button).toHaveAttribute("aria-expanded", "false");
            await expect(button).toBeFocused();
        }

        // Enter on an item goes there, and the menu is closed on arrival.
        await nav.getByRole("button", { name: "Solutions" }).focus();
        await page.keyboard.press("Enter");
        const first = nav
            .getByRole("menu", { name: "Solutions" })
            .getByRole("menuitem")
            .first();
        await expect(first).toBeFocused();
        const href = await first.getAttribute("href");
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(`${WEB}${href}`);
        await expect(nav.getByRole("menu")).toHaveCount(0);
    });

    test("phone: the menu sheet opens, traps focus and closes", async ({
        page,
    }, testInfo) => {
        test.skip(isDesk(testInfo), "the sheet is the narrow nav's");
        await page.goto(`${WEB}/`);
        const menuButton = page.getByRole("button", {
            name: "Menu",
            exact: true,
        });
        await menuButton.focus();
        await page.keyboard.press("Enter");
        const sheet = page.getByRole("dialog", { name: "Menu" });
        await expect(sheet).toBeVisible();
        await expect(menuButton).toHaveAttribute("aria-expanded", "true");
        // Focus is inside the sheet and stays there.
        await expect
            .poll(() =>
                sheet.evaluate((el) => el.contains(document.activeElement)),
            )
            .toBe(true);

        // Each section is a level, in and out from the keyboard.
        for (const [label, count] of [
            ["Features", FEATURES.length],
            ["Solutions", SOLUTIONS.length],
        ] as const) {
            const row = sheet.getByRole("button", { name: label });
            await row.focus();
            await page.keyboard.press("Enter");
            const back = sheet.getByRole("button", { name: "Back" });
            await expect(back).toBeFocused();
            const links = sheet.locator(`#nav-sheet-${label.toLowerCase()} a`);
            // Solutions lists every live trade once /for/ pages are live (the
            // redesign's phone sheet), so it holds at least the solutions.
            if (label === "Solutions")
                await expect
                    .poll(() => links.count())
                    .toBeGreaterThanOrEqual(count);
            else await expect(links).toHaveCount(count);
            await page.keyboard.press("Enter");
            await expect(row).toBeFocused();
        }

        const axe = await new AxeBuilder({ page })
            .include("#nav-sheet")
            .withTags(AXE_TAGS)
            .analyze();
        expect(axeReport(axe.violations), "axe, menu sheet").toEqual([]);

        for (let i = 0; i < 25; i++) await page.keyboard.press("Tab");
        expect(
            await sheet.evaluate((el) => el.contains(document.activeElement)),
            "Tab stays inside the sheet",
        ).toBe(true);

        await page.keyboard.press("Escape");
        await expect(sheet).toBeHidden();
        await expect(menuButton).toBeFocused();

        // × closes it too.
        await menuButton.click();
        await sheet.getByRole("button", { name: "Close menu" }).click();
        await expect(sheet).toBeHidden();
    });
});

test.describe("waitlist", () => {
    test("refuses what it should, then takes a join to the API", async ({
        page,
    }, testInfo) => {
        await page.goto(`${WEB}/waitlist?src=e2e`);
        const form = page.locator("form", {
            has: page.getByRole("heading", { name: "Join the waitlist" }),
        });
        const submit = form.getByRole("button", { name: "Join the waitlist" });

        // Empty: the design's three messages; city is optional.
        await submit.click();
        await expect(form.getByText("Add your business name.")).toBeVisible();
        await expect(form.getByText("Pick the closest one.")).toBeVisible();
        await expect(
            form.getByText("Enter an email like name@shop.in."),
        ).toBeVisible();
        const business = form.getByRole("textbox", { name: "Business name" });
        await expect(business).toBeFocused();
        await expect(business).toHaveAttribute("aria-invalid", "true");

        const name = `U29 ${stamp(testInfo)}`;
        await business.fill(name);
        await expect(form.getByText("Add your business name.")).toBeHidden();
        const kind = form.locator("fieldset").getByRole("button").first();
        await kind.click();
        await expect(kind).toHaveAttribute("aria-pressed", "true");
        await expect(form.getByText("Pick the closest one.")).toBeHidden();

        // A malformed address is refused before anything is sent.
        const email = form.getByRole("textbox", { name: "Email" });
        await email.fill("not-an-email");
        await submit.click();
        await expect(
            form.getByText("Enter an email like name@shop.in."),
        ).toBeVisible();
        await expect(email).toHaveAttribute("aria-invalid", "true");

        const address = `${stamp(testInfo).toLowerCase()}@example.com`;
        await email.fill(address);
        const joined = page.waitForResponse(
            (r) =>
                r.url().endsWith("/api/waitlist") &&
                r.request().method() === "POST",
        );
        await submit.click();
        const res = await joined;
        expect(res.status(), "the API took the join").toBe(200);

        // The done state, focused on its heading: a new entry has its place.
        await expect(page.getByText("YOU'RE IN")).toBeVisible();
        const heading = page.getByRole("heading", { name: name });
        await expect(heading).toBeFocused();
        await expect(heading).toHaveText(
            new RegExp(`^${name} is #\\d+ on the list\\.$`),
        );
        await expect(page.getByText(address)).toBeVisible();

        const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
        expect(axeReport(axe.violations), "axe, done state").toEqual([]);

        // "Add another business" brings the empty form back.
        await page
            .getByRole("button", { name: "Add another business" })
            .click();
        await expect(
            page.getByRole("textbox", { name: "Business name" }),
        ).toHaveValue("");
    });
});

test.describe("about and contact", () => {
    test("About draws no placeholder and links Contact", async ({ page }) => {
        await page.goto(`${WEB}/about`);
        await expect(
            page.getByRole("heading", {
                level: 1,
                name: "Built for the owners who run everything themselves.",
            }),
        ).toBeVisible();
        // The name, in Hindi, marked as Hindi.
        await expect(page.locator('main [lang="hi"]').first()).toHaveText(
            "सारोह",
        );
        // A fact that isn't set is not drawn, and never as a placeholder.
        await expect(page.locator("main")).not.toContainText("[");
        await page
            .locator("main")
            .getByRole("link", { name: "Contact us" })
            .click();
        await expect(page).toHaveURL(`${WEB}/contact`);
    });

    test("Contact refuses what it should, then takes a message to the API", async ({
        page,
    }, testInfo) => {
        await page.goto(`${WEB}/contact`);
        const form = page.getByRole("form", { name: "Send us a message" });
        const send = form.getByRole("button", { name: "Send message" });
        const name = form.getByRole("textbox", { name: "Your name" });
        const email = form.getByRole("textbox", { name: "Email" });
        const message = form.getByRole("textbox", { name: "Message" });

        // Nothing is checked until Send: then one message at a time, the
        // field at fault marked and holding the keyboard.
        await expect(form.getByRole("alert")).toBeHidden();
        await send.click();
        await expect(form.getByRole("alert")).toHaveText("Add your name.");
        await expect(name).toBeFocused();
        await expect(name).toHaveAttribute("aria-invalid", "true");

        const who = `E2E ${stamp(testInfo)}`;
        await name.fill(who);
        await email.fill("not-an-email");
        await send.click();
        await expect(form.getByRole("alert")).toHaveText(
            "Check your email address. We need it to reply.",
        );
        await expect(email).toBeFocused();

        const address = `${stamp(testInfo).toLowerCase()}@example.com`;
        await email.fill(address);
        await expect(form.getByRole("alert")).toHaveText(
            "Write a short message, even one line.",
        );

        // The topic chips are one radio group; the message's hint follows.
        const bug = form.getByRole("radio", {
            name: "Something's not working",
        });
        await bug.click();
        await expect(bug).toHaveAttribute("aria-checked", "true");
        await expect(message).toHaveAttribute(
            "placeholder",
            "What did you click, and what did you see? A screenshot helps.",
        );

        await message.fill("A message from the browser tests.");
        await expect(form.getByRole("alert")).toBeHidden();
        const sent = page.waitForResponse(
            (r) =>
                r.url().endsWith("/api/contact") &&
                r.request().method() === "POST",
        );
        await send.click();
        expect((await sent).status(), "the API took the message").toBe(200);

        // The thanks, by first name, naming the email, holding the keyboard.
        const thanks = page.getByRole("heading", {
            name: "Thanks, E2E. We've got it.",
        });
        await expect(thanks).toBeFocused();
        await expect(page.getByText(address)).toBeVisible();

        const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
        expect(axeReport(axe.violations), "axe, sent state").toEqual([]);

        // "Send another message" keeps who they are and clears the rest.
        await page
            .getByRole("button", { name: "Send another message" })
            .click();
        await expect(name).toHaveValue(who);
        await expect(email).toHaveValue(address);
        await expect(message).toHaveValue("");
        await expect(
            form.getByRole("radio", { name: "A question before signing up" }),
        ).toHaveAttribute("aria-checked", "true");
    });
});

test.describe("pricing", () => {
    test("before launch, Pricing waits at the waitlist (Gate W)", async ({
        request,
    }) => {
        test.skip(OPEN, "the launch switch is open: Pricing is published");
        const res = await request.get(`${WEB}/pricing`, { maxRedirects: 0 });
        // Temporary, so nothing remembers it: Pricing comes back at launch.
        expect(res.status()).toBe(302);
        expect(new URL(res.headers().location, WEB).pathname).toBe("/waitlist");
    });

    test("the switches work, or the placeholder shows without them", async ({
        page,
    }) => {
        test.skip(!OPEN_WEB, "this stack has no site built open");
        await page.goto(`${OPEN_WEB}/pricing`);
        const plans = page.getByRole("region", { name: "Plans" });
        await expect(plans.locator("[data-plan]").first()).toBeVisible();
        const billing = plans.getByRole("radiogroup", { name: "Billing" });
        const gst = plans.getByRole("radiogroup", { name: "Show prices" });

        if ((await billing.count()) === 0 && (await gst.count()) === 0) {
            // No catalogue on this stack: names and the placeholder only.
            await expect(
                page.getByText("Prices aren't available right now").first(),
            ).toBeVisible();
            return;
        }

        if (await billing.count()) {
            const monthly = billing.getByRole("radio").first();
            const yearly = billing.getByRole("radio").last();
            await expect(monthly).toHaveAttribute("aria-checked", "true");
            await yearly.click();
            await expect(yearly).toHaveAttribute("aria-checked", "true");
            await expect(monthly).toHaveAttribute("aria-checked", "false");
            // One tab stop; the arrows choose as they move.
            await page.keyboard.press("ArrowLeft");
            await expect(monthly).toHaveAttribute("aria-checked", "true");
            await expect(monthly).toBeFocused();
        }
        if (await gst.count()) {
            const before = gst.getByRole("radio").first();
            const withGst = gst.getByRole("radio").last();
            await withGst.click();
            await expect(withGst).toHaveAttribute("aria-checked", "true");
            await page.keyboard.press("ArrowLeft");
            await expect(before).toHaveAttribute("aria-checked", "true");
        }
        await expect(plans.locator("[data-plan]").first()).toBeVisible();
    });
});

/**
 * The launch offer is served only while checkout charges it (review P0,
 * `CatalogueService.visitorCatalog`): `SAROH_BILLING_TOKENS` on for
 * everyone and its last sign-up day not passed. The seeded catalogue has an
 * offer, but the switch is off on this stack (admin-plans' coupon spec turns
 * it on alone, `@serial`, and back off), so this proves the "off" side:
 * `GET /public/pricing` carries no offer and, once Pricing is published, the
 * page shows no offer note. The "on" side (offer on the
 * cards, the calculator and the FAQ) is covered by public-pricing.db.spec.ts
 * and the pricing-view, calculator and pricing-faq unit tests. No price is
 * written here.
 */
test("pricing: no launch offer while token billing is off", async ({
    request,
}) => {
    // The seeded stack always publishes its sample catalogue.
    const res = await request.get(`${urls.API_URL}/public/pricing`);
    expect(res.ok(), await res.text()).toBe(true);
    const { catalog } = (await res.json()) as { catalog: { offer?: unknown } };
    expect(catalog.offer).toBeUndefined();
});

test("pricing: a card per plan the catalogue returns, and no offer note", async ({
    page,
    request,
}) => {
    test.skip(!OPEN_WEB, "this stack has no site built open");
    const res = await request.get(`${urls.API_URL}/public/pricing`);
    test.skip(!res.ok(), "no published catalogue on this stack");
    const { catalog } = (await res.json()) as {
        catalog: { plans: { id: string; retired?: boolean }[] };
    };
    await page.goto(`${OPEN_WEB}/pricing`);
    const plans = page.getByRole("region", { name: "Plans" });
    // The page may hold a catalogue from a minute ago while another test
    // publishes one (first real run, 2 Dec 2026: 3 cards against 4 plans),
    // so every card must be a plan on offer, not the counts equal.
    const offered = catalog.plans.filter((p) => !p.retired).map((p) => p.id);
    const cards = plans.locator("[data-plan]").filter({ visible: true });
    await expect(cards.first()).toBeVisible();
    const ids = await cards.evaluateAll((els) =>
        els.map((el) => el.getAttribute("data-plan")),
    );
    for (const id of ids) expect(offered).toContain(id);
    await expect(page.getByText(/Once per person and GSTIN\./)).toHaveCount(0);
});

test.describe("links, redirects and the sitemap", () => {
    test("every internal link on every page resolves", async ({
        page,
        request,
    }) => {
        const found = new Map<string, string>(); // url -> first page it was on
        for (const path of PAGES) {
            await page.goto(`${WEB}${path}`);
            const hrefs = await page
                .locator("a[href]")
                .evaluateAll((as) =>
                    as.map((a) => (a as HTMLAnchorElement).href),
                );
            for (const href of hrefs) {
                const u = new URL(href);
                if (u.origin !== new URL(WEB).origin) continue;
                u.hash = "";
                if (!found.has(u.toString())) found.set(u.toString(), path);
            }
        }
        expect(found.size).toBeGreaterThan(PAGES.length);
        const broken: string[] = [];
        for (const [url, on] of found) {
            const r = await resolves(request, url);
            if (r !== "200") broken.push(`${url} (on ${on}): ${r}`);
        }
        expect(broken).toEqual([]);
    });

    test("every redirect in redirects.js lands in one hop", async ({
        request,
    }, testInfo) => {
        test.skip(!isDesk(testInfo), "HTTP only; once is enough");
        expect(REDIRECTS.length).toBeGreaterThan(0);
        for (const r of REDIRECTS) {
            // A pattern gets a made-up value: it is the catch-all for slugs
            // that no longer exist.
            const source = r.source.replace(/:(\w+)/g, "no-such-$1");
            const first = await head(request, `${WEB}${source}`);
            expect(first.status(), `${source}`).toBe(r.statusCode);
            const to = new URL(first.headers().location, WEB);
            expect(to.pathname, `${source} goes to`).toBe(r.destination);
            const landed = await head(request, to.toString());
            expect(landed.status(), `${source} → ${to.pathname}`).toBe(200);
        }
    });

    test("the sitemap lists exactly the indexable pages; robots keeps out the rest", async ({
        request,
    }, testInfo) => {
        test.skip(!isDesk(testInfo), "HTTP only; once is enough");
        // The index and every group sitemap, none with changefreq or priority.
        const listed = (await sitemapPages(request, WEB)).sort();
        expect(listed).toEqual(
            expect.arrayContaining([...INDEXED, ...TEXT_FILES]),
        );
        const extra = listed.filter(
            (p) => !INDEXED.includes(p) && !TEXT_FILES.includes(p),
        );
        expect(
            extra.filter(
                (p) => !RESOURCE_PREFIXES.some((r) => p.startsWith(r)),
            ),
            "only Resources pages beyond the fixed list",
        ).toEqual([]);
        for (const path of listed) {
            expect((await head(request, `${WEB}${path}`)).status(), path).toBe(
                200,
            );
        }

        const robots = await (await request.get(`${WEB}/robots.txt`)).text();
        for (const path of NOT_INDEXED)
            expect(robots, `robots.txt disallows ${path}`).toContain(
                `Disallow: ${path}`,
            );
        expect(robots).toMatch(/Sitemap: \S+\/sitemap\.xml/);
        // No non-standard Host line; and /welcome stays readable, so its
        // own noindex is seen (a blocked page can still be listed bare).
        expect(robots).not.toMatch(/^Host:/m);
        expect(robots).not.toContain("Disallow: /welcome");

        // The draft and its link say noindex themselves too.
        const draft = await head(request, `${WEB}/pricing/draft`);
        expect(draft.headers()["x-robots-tag"]).toContain("noindex");
        const preview = await head(request, `${WEB}/pricing/preview`);
        expect(preview.status()).toBe(303);
        expect(preview.headers()["x-robots-tag"]).toContain("noindex");
        expect(new URL(preview.headers().location, WEB).pathname).toBe(
            "/pricing",
        );
    });

    test("the site's API routes refuse what they should", async ({
        request,
    }, testInfo) => {
        test.skip(!isDesk(testInfo), "HTTP only; once is enough");
        // A join with no email never reaches the API.
        const bad = await request.post(`${WEB}/api/waitlist`, {
            data: { business: "No address" },
        });
        expect(bad.status()).toBe(400);
        // Nor does a contact message with no name, or about nothing the
        // form offers.
        const noName = await request.post(`${WEB}/api/contact`, {
            data: {
                topic: "question",
                email: "no.name@example.com",
                message: "A message with nobody's name on it.",
            },
        });
        expect(noName.status()).toBe(400);
        expect(await noName.json()).toEqual({ sent: false, failure: "name" });
        const noTopic = await request.post(`${WEB}/api/contact`, {
            data: { name: "No Topic", email: "no.topic@example.com" },
        });
        expect(noTopic.status()).toBe(400);
        // The revalidate hook wants its secret.
        const hook = await request.post(`${WEB}/api/revalidate`);
        expect(hook.status()).toBe(401);
    });
});

test("no page loads Google Analytics outside production", async ({ page }) => {
    const gaRequests: string[] = [];
    page.on("request", (req) => {
        const url = req.url();
        if (/googletagmanager\.com|google-analytics\.com/.test(url)) {
            gaRequests.push(url);
        }
    });
    for (const path of PAGES) {
        await page.goto(`${WEB}${path}`);
        await expect(page.locator("main")).toBeVisible();
        await expect(
            page.locator('script[src*="googletagmanager"]'),
        ).toHaveCount(0);
    }
    expect(gaRequests).toEqual([]);
});

test.describe("integrations", () => {
    test("live cards link to their pages; planned rows never link", async ({
        page,
    }) => {
        await openCollecting(page, "/integrations");
        const main = page.locator("main");
        for (const slug of INTEGRATIONS) {
            await expect(
                main.locator(`a[href="/integrations/${slug}"]`),
            ).toHaveCount(1);
        }
        const planned = main.locator("section", {
            has: page.getByRole("heading", {
                name: "Planned · not available yet",
            }),
        });
        await expect(planned.getByRole("listitem")).not.toHaveCount(0);
        await expect(planned.locator("a")).toHaveCount(0);
    });

    for (const slug of INTEGRATIONS) {
        test(`/integrations/${slug} walks its steps and never links to itself`, async ({
            page,
        }) => {
            await openCollecting(page, `/integrations/${slug}`);
            const main = page.locator("main");
            await expect(main.getByRole("heading", { level: 1 })).toHaveCount(
                1,
            );
            await expect(
                main.locator(`a[href="/integrations/${slug}"]`),
            ).toHaveCount(0);
            const steps = main
                .getByRole("list", { name: "Steps" })
                .getByRole("button");
            expect(await steps.count()).toBeGreaterThanOrEqual(3);
            const current = main.locator('[aria-current="step"]');
            await expect(current).toHaveCount(1);

            // Each step, by click: it becomes the current one and its words show.
            const count = await steps.count();
            for (let i = 0; i < count; i++) {
                await steps.nth(i).click();
                await expect(steps.nth(i)).toHaveAttribute(
                    "aria-current",
                    "step",
                );
                const panel = page.locator(
                    `#${await steps.nth(i).getAttribute("aria-controls")}`,
                );
                await expect(panel).toBeVisible();
            }

            // And by keyboard: Home, then Down, from the focused step.
            await steps.nth(0).focus();
            await page.keyboard.press("End");
            await expect(steps.nth(count - 1)).toHaveAttribute(
                "aria-current",
                "step",
            );
            await expect(steps.nth(count - 1)).toBeFocused();
            await page.keyboard.press("ArrowDown");
            await expect(steps.nth(0)).toHaveAttribute("aria-current", "step");
        });
    }
});
