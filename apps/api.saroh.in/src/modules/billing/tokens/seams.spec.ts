/**
 * The switch points between the provider-subscription path and the token
 * path, pinned (billing map U5). Every place outside `billing/tokens/` that
 * asks how a business pays calls `collectionOf(` or `tokensForNewCheckout(`;
 * this spec lists those call sites as `file:function`, so a new one fails
 * until it is added here with its switch-point number (PLAN.md's KTD
 * table), and U12 knows every seam to remove.
 *
 * A source scan, as `capabilities/module-annotations.spec.ts` is: the
 * question is where the code asks, not what it does.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const MODULES_DIR = join(__dirname, "../..");

const PINNED = [
    // 1: checkout (quote, current, changePlan; not startOneOff, which serves messaging top-ups).
    "billing/checkout.service.ts:onTokens",
    // 1's family: Set up autopay (U16), a route of the token path's own controller.
    "billing/tokens/bills.controller.ts:onTokens",
    // 2: confirm.
    "billing/checkout-confirm.service.ts:tokensFor",
    // 3: add-ons, Saroh's grants and take-backs.
    "billing/addons.service.ts:onTokens",
    // 9: business closing (deletion scheduled; window ended).
    "billing/business-closing.ts:stopRenewalsInTx",
    "billing/business-closing.ts:end",
    // 10: profile switch (a profile's edit re-freezes without asking).
    "billing/profile-switch.ts:profileMoveInTx",
    // 13: no provider charge for a business on tokens.
    "billing/addon-charges.ts:queueAddonChargesInTx",
    // 11: billedByProvider callers (checkout, add-ons, profile switch).
    "billing/change-timing.ts:billedByProvider",
    // 12: catalogue publish writes provider plans only while one is live.
    "pricing/catalogue-writes.service.ts:subscriptionsLiveIn",
    // 4a: the old sweep's due moves skip a business on tokens (U8).
    "billing/moves-apply.handler.ts:sweep",
    // 4b: the old payment-due close skips one too; the token sweep lapses it.
    "billing/payment-due.ts:closeOverduePayments",
    // 5: the renewal reminder reads a token business's frozen bill.
    "billing/renewal-reminder.ts:renewalReminderOf",
    // 6: the webhook routes Saroh's bills and tokens before the old lookups (U9).
    "billing/billing-webhook.service.ts:sarohRoute",
    // 7: the daily reconcile reads Saroh's bills after its own refs (U9).
    "billing/billing-reconcile.job.ts:tokenBills",
    // U13: admin's dev renewal tool refuses a business not on tokens.
    "admin/dev-renewal.controller.ts:run",
    // 8, admin half: Cancel autopay on tokens keeps the plan (U10).
    "admin/admin-billing-controls.service.ts:endAutopay",
    // R11 custom price: on tokens from the next cycle or after notice (U10).
    "admin/admin-overrides.service.ts:setPrice",
    "admin/admin-offer-preview.ts:previewOffer",
    // Admin › Billing's subscription rows say how each pays (U10, read only).
    "admin/admin-billing.service.ts:rows",
    // Admin adjustments go on Saroh's own bills only (U10).
    "admin/admin-bill-adjustments.ts:addAdjustmentInTx",
];

const CALL =
    /\b(collectionOf|tokensForNewCheckout|notTokensWhere|tokenRouteInTx|reconcileBills)\(/g;
const ENCLOSING =
    /(?:function\s+(\w+)\s*[(<])|(?:^\s*(?:(?:public|private|protected|static|async)\s+)*(\w+)\s*\([^)]*\)\s*(?::[^{]+)?\{)/gm;

/** The function or method a call at `index` sits in: the last one opened before it. */
function enclosing(code: string, index: number): string {
    let name = "<top>";
    for (const m of code.slice(0, index).matchAll(ENCLOSING)) {
        const found = m[1] ?? m[2];
        if (
            found &&
            !["if", "for", "while", "switch", "catch"].includes(found)
        ) {
            name = found;
        }
    }
    return name;
}

function callSites(): string[] {
    const files = readdirSync(MODULES_DIR, {
        recursive: true,
        encoding: "utf8",
    })
        .map((f) => f.split("\\").join("/"))
        .filter(
            (f) =>
                f.endsWith(".ts") &&
                !f.endsWith(".spec.ts") &&
                // The token path's own code asks freely; its routes are seams.
                (!f.startsWith("billing/tokens/") ||
                    f.endsWith(".controller.ts")),
        );
    const sites = new Set<string>();
    for (const file of files) {
        const code = readFileSync(join(MODULES_DIR, file), "utf8")
            .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "))
            .replace(/\/\/[^\n]*/g, "");
        for (const m of code.matchAll(CALL)) {
            sites.add(`${file}:${enclosing(code, m.index)}`);
        }
    }
    return [...sites].sort();
}

describe("token path switch points (billing map U5)", () => {
    it("calls collectionOf / tokensForNewCheckout / notTokensWhere only where pinned", () => {
        expect(callSites()).toEqual([...PINNED].sort());
    });

    it("8: nothing in billing/tokens/ queues a provider subscription cancel (U9)", () => {
        const dir = join(MODULES_DIR, "billing/tokens");
        const offenders = readdirSync(dir, {
            recursive: true,
            encoding: "utf8",
        })
            .filter((f) => f.endsWith(".ts") && !f.endsWith(".spec.ts"))
            .filter((f) =>
                readFileSync(join(dir, f), "utf8").includes(
                    "enqueueProviderCancel",
                ),
            );
        expect(offenders).toEqual([]);
    });

    it("never names invoiceRenewalInTx inside billing/tokens/", () => {
        const dir = join(MODULES_DIR, "billing/tokens");
        const offenders = readdirSync(dir, {
            recursive: true,
            encoding: "utf8",
        })
            .filter((f) => f.endsWith(".ts") && f !== "seams.spec.ts")
            .filter((f) =>
                readFileSync(join(dir, f), "utf8").includes(
                    "invoiceRenewalInTx",
                ),
            );
        expect(offenders).toEqual([]);
    });
});
