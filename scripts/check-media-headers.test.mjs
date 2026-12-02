import assert from "node:assert/strict";
import { test } from "node:test";

import {
    MEDIA_HEADERS,
    challenged,
    exitCode,
    headerProblems,
} from "./check-media-headers.mjs";

test("the rule's headers pass, from Headers or a plain object", () => {
    assert.deepEqual(headerProblems(new Headers(MEDIA_HEADERS)), []);
    assert.deepEqual(
        headerProblems({
            "Content-Security-Policy": MEDIA_HEADERS["content-security-policy"],
            "X-Content-Type-Options": "nosniff",
        }),
        [],
    );
});

test("a missing or changed header fails", () => {
    assert.deepEqual(headerProblems(new Headers()), [
        "content-security-policy missing",
        "x-content-type-options missing",
    ]);
    const loose = new Headers({
        ...MEDIA_HEADERS,
        "content-security-policy": "default-src 'none'",
    });
    assert.equal(headerProblems(loose).length, 1);
});

test("a Cloudflare challenge is a 403 that says so, told apart from the file's answer", () => {
    const header = { "cf-mitigated": "challenge" };
    assert.equal(challenged(403, new Headers(header)), true);
    assert.equal(challenged(403, { "CF-Mitigated": "challenge" }), true);
    // The header alone, on any other answer, is not a challenge.
    assert.equal(challenged(200, new Headers(header)), false);
    assert.equal(challenged(404, new Headers(header)), false);
    assert.equal(challenged(403, new Headers(MEDIA_HEADERS)), false);
});

test("a challenged domain beside a verified one warns; nothing verified fails", () => {
    assert.equal(exitCode(["ok", "ok"]), 0);
    assert.equal(exitCode(["ok", "challenged"]), 0);
    assert.equal(exitCode(["ok", "fail"]), 1);
    assert.equal(exitCode(["fail", "challenged"]), 1);
    assert.equal(exitCode(["challenged"]), 1);
    assert.equal(exitCode(["challenged", "challenged"]), 1);
    assert.equal(exitCode([]), 1);
});
