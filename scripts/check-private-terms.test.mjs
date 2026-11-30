// The private-values check (scripts/check-private-terms.sh) on a throwaway git
// repo: a tracked file holding a listed value fails with its line, never the
// list's own lines; no list or an empty list skips with a reason, never passes
// silently; untracked files are not read. Run by `pnpm run check:private-terms`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const SCRIPT = join(import.meta.dirname, "check-private-terms.sh");
// A made-up value in a made-up unit: nothing real is ever written here.
const LISTED = "zorbles 4242";
// Inside a git hook (pre-push) git exports GIT_DIR and friends; inherited, they
// point these throwaway repos at the real one, whose config they then rewrote.
const ENV = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
);

function repo() {
    const root = mkdtempSync(join(tmpdir(), "private-terms-"));
    const git = (...args) =>
        spawnSync("git", args, { cwd: root, encoding: "utf8", env: ENV });
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    const commit = (path, text) => {
        writeFileSync(join(root, path), text);
        git("add", path);
        git("commit", "-q", "-m", path);
    };
    const run = (termsText) => {
        const terms = join(root, "..", `${root.split("/").pop()}.terms`);
        if (termsText !== undefined) writeFileSync(terms, termsText);
        const skip = join(root, "..", `${root.split("/").pop()}.skip`);
        writeFileSync(skip, "");
        const result = spawnSync("bash", [SCRIPT, skip], {
            cwd: root,
            encoding: "utf8",
            env: { ...ENV, SAROH_PRIVATE_TERMS: terms },
        });
        const skipText = readFileSync(skip, "utf8");
        rmSync(terms, { force: true });
        rmSync(skip, { force: true });
        return { ...result, skipText };
    };
    return { root, commit, run, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("a tracked file holding a listed value fails, with its line and not the list", () => {
    const r = repo();
    r.commit("readme.md", "intro\nthe price is zorbles 4242 a month\n");
    const out = r.run(`# private\n${LISTED.replace(" ", "\\s")}\n`);
    assert.equal(out.status, 1);
    assert.match(out.stdout, /readme\.md:2:/);
    assert.doesNotMatch(out.stdout, /# private/);
    assert.doesNotMatch(out.stdout, /zorbles\\s4242/);
    r.done();
});

test("no listed value passes and writes no skip reason", () => {
    const r = repo();
    r.commit("readme.md", "nothing private here\n");
    const out = r.run(`${LISTED}\n`);
    assert.equal(out.status, 0);
    assert.equal(out.skipText, "");
    r.done();
});

test("no list skips with a reason instead of passing", () => {
    const r = repo();
    r.commit("readme.md", `${LISTED}\n`);
    const out = r.run(undefined);
    assert.equal(out.status, 0);
    assert.match(out.skipText, /no private terms file at /);
    r.done();
});

test("a list of only comments and blank lines skips as empty", () => {
    const r = repo();
    r.commit("readme.md", `${LISTED}\n`);
    const out = r.run("# nothing yet\n\n   \n");
    assert.equal(out.status, 0);
    assert.match(out.skipText, /empty/);
    r.done();
});

test("an untracked file is not read", () => {
    const r = repo();
    r.commit("readme.md", "clean\n");
    writeFileSync(join(r.root, "scratch.md"), `${LISTED}\n`);
    const out = r.run(`${LISTED}\n`);
    assert.equal(out.status, 0);
    r.done();
});
