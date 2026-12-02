/**
 * The app works no money out (billing map U11, KTD "one bill"): every
 * amount on Plan and billing, its checkout and the pay page is one the API
 * sent. Fails on `+ - * /` beside a `…Paise` name anywhere in those files
 * but `money.ts`, which only prints.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const APP = join(__dirname, "..", "..");
const SCANNED = [
    "lib/saroh-billing",
    "components/billing",
    "components/settings/plan-billing",
    "app/pay",
];

function files(dir: string): string[] {
    const abs = join(APP, dir);
    let names: string[];
    try {
        names = readdirSync(abs);
    } catch {
        return [];
    }
    return names.flatMap((name) => {
        const path = join(abs, name);
        if (statSync(path).isDirectory()) return files(join(dir, name));
        return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)
            ? [path]
            : [];
    });
}

/** Code only: comments and strings say "Paise" without doing sums. */
function code(text: string): string {
    return text
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "")
        .replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, '""');
}

const SUM = /\w*Paise\w*\s*[-+*/](?![=>])|[-+*/]\s*[\w.?!]*Paise\b/;

describe("no arithmetic on amounts in the app (U11)", () => {
    it("finds none outside money.ts", () => {
        const hits = SCANNED.flatMap(files)
            .filter((f) => !f.endsWith("money.ts"))
            .flatMap((f) =>
                code(readFileSync(f, "utf8"))
                    .split("\n")
                    .filter((line) => SUM.test(line))
                    .map((line) => `${relative(APP, f)}: ${line.trim()}`),
            );
        expect(hits).toEqual([]);
    });

    it("would catch one", () => {
        expect(SUM.test("const t = a.totalPaise - b;")).toBe(true);
        expect(SUM.test("const t = x * limitPaise;")).toBe(true);
        expect(SUM.test("const t = q.totalPaise;")).toBe(false);
    });
});
