#!/usr/bin/env node
/**
 * The media domains can't run a page (docs/patterns/backend-integrations.md
 * → Media storage). A Cloudflare response-header rule on each media domain
 * sets the headers below on every answer, a 404 from the bucket included, so
 * any path proves the rule is on. This fetches one per domain and fails if a
 * header is missing or differs. A domain Cloudflare challenges (a 403 with
 * `cf-mitigated: challenge`) is a warning, unless every domain was: then
 * nothing was checked and the run fails.
 *
 *   node scripts/check-media-headers.mjs                  # every domain
 *   node scripts/check-media-headers.mjs media.saroh.io   # one
 *
 * Live network check: not in prepush. Runs after every API deploy
 * (.github/workflows/deploy-api.yml → media-headers). The comparison is proved
 * offline by check-media-headers.test.mjs.
 */

/** The one place the expected values live; the docs quote them. */
export const MEDIA_HEADERS = {
    "content-security-policy":
        "default-src 'none'; img-src 'self'; media-src 'self'; sandbox",
    "x-content-type-options": "nosniff",
};

export const MEDIA_HOSTS = [
    "media.saroh.in",
    "media.saroh.io",
    "media.saroh.tech",
];

/** Problems with one answer's headers (a Headers or a plain object); [] when right. */
export function headerProblems(headers) {
    const read = (name) =>
        headers.get?.(name) ??
        Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];
    return Object.entries(MEDIA_HEADERS).flatMap(([name, want]) => {
        const got = read(name);
        if (got == null) return [`${name} missing`];
        return got.trim() === want
            ? []
            : [`${name} is "${got}", want "${want}"`];
    });
}

/**
 * Did Cloudflare answer with a bot challenge instead of the file? Bot Fight
 * Mode on a zone (on for saroh.tech, 29 Nov) challenges CI runners, and the
 * Free plan can't skip it, so the real headers can't be read from CI. A
 * challenge is a 403 that says so: the header on any other answer is not one.
 */
export function challenged(status, headers) {
    const read = (name) =>
        headers.get?.(name) ??
        Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];
    return status === 403 && read("cf-mitigated")?.trim() === "challenge";
}

/**
 * The run's exit code, from each host's "ok", "fail" or "challenged". A
 * challenged host beside verified ones is a warning; every host challenged
 * means nothing was checked, which is never a pass.
 */
export function exitCode(outcomes) {
    if (outcomes.includes("fail")) return 1;
    return outcomes.includes("ok") ? 0 : 1;
}

async function main() {
    const hosts = process.argv.slice(2).length
        ? process.argv.slice(2)
        : MEDIA_HOSTS;
    const outcomes = [];
    for (const host of hosts) {
        // Any path: the rule answers a bucket 404 with the same headers.
        const url = `https://${host}/__media-header-check`;
        const res = await fetch(url, { redirect: "manual" }).catch((e) => e);
        if (!(res instanceof Error) && challenged(res.status, res.headers)) {
            // Not a pass: a warning on the run, and the release checks it by hand.
            console.log(
                `::warning::${host}: Cloudflare challenged the check, so its headers weren't verified. Check by hand: node scripts/check-media-headers.mjs ${host}`,
            );
            outcomes.push("challenged");
            continue;
        }
        const problems =
            res instanceof Error
                ? [`fetch failed: ${res.message}`]
                : headerProblems(res.headers);
        console.log(
            problems.length
                ? `FAIL ${host}: ${problems.join("; ")}`
                : `ok   ${host}`,
        );
        outcomes.push(problems.length ? "fail" : "ok");
    }
    if (!outcomes.includes("ok") && !outcomes.includes("fail")) {
        console.log(
            "::error::Cloudflare challenged every media domain, so no headers were verified. Check each by hand before the release goes on.",
        );
    }
    process.exit(exitCode(outcomes));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
