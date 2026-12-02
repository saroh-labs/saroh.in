import { createHmac } from "node:crypto";

import type { Browser, Page, TestInfo } from "@playwright/test";
import { expect } from "@playwright/test";

import { ignoreHTTPSErrors, urls } from "../playwright.config";
import type { OwnBusiness } from "./own-business";
import { makeBusiness } from "./own-business";
import { stamp } from "./own-data";
import { useSession } from "./sessions";

/**
 * Saroh's own bills in the browser (billing map U11). A business of
 * Asha's own, `SAROH_BILLING_TOKENS` rolled out to it alone, takes a plan
 * through the change dialog with Razorpay's window stood in for; the API
 * confirms against its token provider.
 *
 * The journeys that need a paid token business run when
 * `E2E_SAROH_TOKENS=1` says the stack's API runs on the fake token provider
 * (`SAROH_TOKENS_FAKE=1`, `billing/providers/fake-tokens-stack.ts`): there
 * a correctly signed window return is the payment, so {@link fakeRazorpay}
 * signs its return as Razorpay's handler would.
 */
export const TOKENS_STACK = process.env.E2E_SAROH_TOKENS === "1";
export const TOKENS_SKIP_WHY =
    "needs the browser stack's API on the fake token provider (SAROH_TOKENS_FAKE=1 with E2E_SAROH_TOKENS=1)";

/**
 * The fake token provider's checkout secret (`FAKE_TOKEN_SECRET` in
 * `fake-tokens.ts`): public, a test value that opens nothing.
 */
const FAKE_TOKEN_SECRET = "fake_saroh_token_secret";

/**
 * Razorpay's script, stood in for: its window pays at once, and signs its
 * return (HMAC-SHA256 over `order_id|payment_id`) as Checkout's handler does.
 */
export async function fakeRazorpay(page: Page): Promise<void> {
    await page.route("https://checkout.razorpay.com/v1/checkout.js", (route) =>
        route.fulfill({
            contentType: "application/javascript",
            body: `window.Razorpay = function (options) {
                window.__razorpay = JSON.parse(JSON.stringify(options));
                async function sign(text) {
                    var enc = new TextEncoder();
                    var key = await crypto.subtle.importKey(
                        "raw", enc.encode(${JSON.stringify(FAKE_TOKEN_SECRET)}),
                        { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
                    var sig = await crypto.subtle.sign("HMAC", key, enc.encode(text));
                    return Array.from(new Uint8Array(sig))
                        .map(function (b) { return b.toString(16).padStart(2, "0"); })
                        .join("");
                }
                return {
                    open: function () {
                        var paymentId = "pay_e2e" + Date.now();
                        // For bankConfirmsAutopay, across the page change.
                        sessionStorage.setItem("__razorpayPaid", JSON.stringify({
                            orderId: options.order_id,
                            paymentId: paymentId,
                            amount: options.amount,
                        }));
                        setTimeout(async function () {
                            options.handler({
                                razorpay_order_id: options.order_id,
                                razorpay_payment_id: paymentId,
                                razorpay_signature: await sign(
                                    options.order_id + "|" + paymentId),
                            });
                        }, 200);
                    },
                    close: function () {},
                    on: function () {},
                };
            };`,
        }),
    );
}

/**
 * The stack's Razorpay webhook secret (`STACK_WEBHOOK_SECRET` in
 * `fake-tokens-stack.ts`): public, a test value that opens nothing.
 */
const STACK_WEBHOOK_SECRET = "whsec_stack_sample_only";

/** One Razorpay event, signed as Razorpay signs it, to the stack's API. */
async function sendWebhook(
    page: Page,
    type: string,
    payload: Record<string, unknown>,
): Promise<void> {
    const body = JSON.stringify({
        entity: "event",
        event: type,
        contains: Object.keys(payload),
        payload,
        created_at: Math.floor(Date.now() / 1000),
    });
    const res = await page.request.post(
        `${urls.API_URL}/public/billing/webhooks/razorpay`,
        {
            headers: {
                "content-type": "application/json",
                "x-razorpay-signature": createHmac(
                    "sha256",
                    STACK_WEBHOOK_SECRET,
                )
                    .update(body)
                    .digest("hex"),
                "x-razorpay-event-id": `evt_e2e_${type}_${Date.now()}`,
            },
            data: body,
        },
    );
    expect(res.ok(), `${type}: ${await res.text()}`).toBe(true);
}

/**
 * The bank confirms the autopay set up in the window (stack only): what
 * Razorpay sends after it, the setup payment naming its token and then
 * `token.confirmed`. The fake names a setup's token after its order.
 */
export async function bankConfirmsAutopay(page: Page): Promise<void> {
    const paid = await page.evaluate(() =>
        sessionStorage.getItem("__razorpayPaid"),
    );
    expect(paid, "a window paid on this page").not.toBeNull();
    const { orderId, paymentId, amount } = JSON.parse(paid ?? "{}") as {
        orderId: string;
        paymentId: string;
        amount: number;
    };
    const tokenId = orderId.replace(/^fake_setup_/, "fake_token_");
    await sendWebhook(page, "payment.captured", {
        payment: {
            entity: {
                id: paymentId,
                entity: "payment",
                order_id: orderId,
                amount,
                currency: "INR",
                status: "captured",
                method: "upi",
                token_id: tokenId,
                notes: {},
            },
        },
    });
    await sendWebhook(page, "token.confirmed", {
        token: {
            entity: {
                id: tokenId,
                entity: "token",
                method: "upi",
                recurring: true,
                recurring_details: {
                    status: "confirmed",
                    failure_reason: null,
                },
                vpa: { username: "sample", handle: "okbank" },
            },
        },
    });
}

/** Roll the token switch out to this business alone, as Sam would in admin. */
export async function tokensOn(
    browser: Browser,
    b: OwnBusiness,
    testInfo: TestInfo,
): Promise<void> {
    const context = await browser.newContext({ ignoreHTTPSErrors });
    try {
        const staff = await context.newPage();
        await useSession(staff, "staff");
        const res = await staff.request.put(
            `${urls.API_URL}/admin/flags/SAROH_BILLING_TOKENS/organizations/${b.id}`,
            {
                headers: { origin: urls.ADMIN_URL },
                data: {
                    enabled: true,
                    reason: "Browser test of Saroh's own bills (U11)",
                    idempotencyKey: `sbt-${b.id}-${stamp(testInfo)}`,
                },
            },
        );
        expect(res.ok(), `roll out tokens: ${await res.text()}`).toBe(true);
    } finally {
        await context.close();
    }
}

/**
 * A business of its own on a paid monthly plan, paid through the change
 * dialog with UPI autopay: Settings › Plan reads the token path.
 */
export async function tokenBusiness(
    page: Page,
    browser: Browser,
    testInfo: TestInfo,
    /** Which card: 1 is the first paid plan (Grow), 2 the next (Pro). */
    plan = 1,
): Promise<OwnBusiness> {
    const b = await makeBusiness(page, testInfo, "tok");
    await tokensOn(browser, b, testInfo);
    await fakeRazorpay(page);
    await page.goto(`/open/${b.id}`);
    await page.goto("/settings/billing/plans");
    const card = page
        .locator("[data-plan]")
        .filter({ visible: true })
        .nth(plan);
    await card.getByRole("button").first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Total", { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: /^Pay / }).click();
    // The confirm's own outcome first (it applies the payment), never a guess at its timing:
    // said in the dialog, "You're on ‹plan›." or still waiting for Razorpay, each with Done.
    await expect(
        dialog
            .getByRole("heading", { name: /^You're on / })
            .or(dialog.getByText(/You don't need to pay again/)),
    ).toBeVisible({ timeout: 45_000 });
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    await expect(async () => {
        await page.goto("/settings/billing");
        await expect(page.getByText(/^Next bill · /).first()).toBeVisible({
            timeout: 3_000,
        });
    }).toPass({ timeout: 45_000 });
    return b;
}
