// Admin shows money in the currency it was charged in, from the data: the
// row's own currency, else the business's (`money` from the API), else the
// catalogue's (`lib/plan-money.ts`). A "₹" or "in rupees" written into a
// screen says rupees to a Global business billed in dollars (owner, 1 Dec
// 2026: a USD checkout read "₹120.00 before GST"). Only the helpers that
// format or parse an amount by its currency may name the rupee.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const ADMIN = join("apps", "admin.saroh.in");
const SCOPE = ["app", "components", "lib"].map((d) => join(ADMIN, d));
const SKIP = /(^|\/)(node_modules|\.next|\.open-next|out|dist|\.turbo)(\/|$)/;
// The helpers that say or read an amount by its currency.
const ALLOWED = new Set(
    [
        "lib/billing-words.ts", // formatPaise, currencyWord
        "lib/billing-action-words.ts", // rupeesToPaise strips a typed sign
        "lib/overrides.ts", // the same, for overrides
    ].map((f) => join(ADMIN, f)),
);
const RUPEE = /₹|\bin rupees\b/i;

let checked = 0;
for (const dir of SCOPE) {
    const files = existsSync(join(root, dir))
        ? readdirSync(join(root, dir), { recursive: true })
        : [];
    for (const f of files) {
        const file = join(dir, String(f));
        if (SKIP.test(file) || !/\.(ts|tsx)$/.test(file)) continue;
        if (/\.test\.(ts|tsx)$/.test(file) || ALLOWED.has(file)) continue;
        checked += 1;
        readFileSync(join(root, file), "utf8")
            .split("\n")
            .forEach((line, i) => {
                const code = line.replace(/\/\/.*$/, "");
                if (/^\s*(\*|\/\*)/.test(code)) return; // a doc comment's line
                if (RUPEE.test(code)) {
                    console.error(
                        `${file}:${i + 1}: rupees written into admin. Say money by its own currency: formatPaise(amount, row.currency), the business's \`money\`, or lib/plan-money.ts for the catalogue.`,
                    );
                    process.exitCode = 1;
                }
            });
    }
}
// A moved folder must not pass by scanning nothing.
if (checked === 0) {
    console.error(`admin-money: nothing to check in ${ADMIN}`);
    process.exitCode = 1;
}
if (!process.exitCode)
    console.log(`admin-money: ${checked} files, no rupees written in`);
