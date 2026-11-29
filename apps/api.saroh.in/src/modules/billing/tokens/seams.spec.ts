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
    // 11: billedByProvider callers (checkout, add-ons, profile switch).
    "billing/change-timing.ts:billedByProvider",
    // 12: catalogue publish writes provider plans only while one is live.
    "pricing/catalogue-writes.service.ts:subscriptionsLiveIn",
];

const CALL = /\b(collectionOf|tokensForNewCheckout)\(/g;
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
                !f.startsWith("billing/tokens/"),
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
    it("calls collectionOf / tokensForNewCheckout only where pinned", () => {
        expect(callSites()).toEqual([...PINNED].sort());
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
