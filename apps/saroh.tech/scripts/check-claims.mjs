#!/usr/bin/env node
/**
 * What saroh.tech may not say. The product has no quotes to accept, no client
 * approvals, and no plan on sale yet (the private ledger, DEC-203). Online
 * payment is the business's own Stripe, named only where it may be. Runs over the built HTML as `postbuild`, because that's what a
 * visitor reads, whichever file the words came from, so a hit fails the build.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { findClaims } from "./claims.mjs";

export { BANNED, findClaims, ONE_PERSON } from "./claims.mjs";

/** The words a visitor, a screen reader or a search engine reads. The India bar is the Worker's. */
export function visibleText(html) {
    const description =
        /<meta name="description" content="([^"]*)"/.exec(html)?.[1] ?? "";
    const page = html.replace(
        /<aside[^>]*data-region-bar[\s\S]*?<\/aside>/g,
        " ",
    );
    const attributes = [
        ...page.matchAll(/\b(?:alt|aria-label)="([^"]*)"/g),
    ].map((m) => m[1]);
    const jsonLd = [
        ...page.matchAll(
            /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g,
        ),
    ].map((m) => m[1]);
    return `${description} ${attributes.join(" ")} ${jsonLd.join(" ")} ${page}`
        .replace(/<(script|style)\b[\s\S]*?<\/\1>/g, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&#x27;|&#39;/g, "'")
        .replace(/&amp;/g, "&")
        .replace(/\s+/g, " ");
}

export function checkSite(out) {
    if (!existsSync(out))
        throw new Error(`${out} is missing: build the site first`);
    const pages = readdirSync(out, { recursive: true })
        .map(String)
        .filter((f) => f.endsWith(".html"));
    // A build that wrote no page would pass with nothing checked, and deploy.
    if (pages.length === 0) throw new Error(`${out} has no HTML pages`);
    return pages.flatMap((f) => {
        const path = `/${relative(".", f).replace(/\.html$/, "")}`.replace(
            /^\/index$/,
            "/",
        );
        return findClaims(
            path,
            visibleText(readFileSync(join(out, f), "utf8")),
        );
    });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const out = fileURLToPath(new URL("../out", import.meta.url));
    let found;
    try {
        found = checkSite(out);
    } catch (err) {
        console.error(`check-claims: ${err.message}`);
        process.exit(1);
    }
    for (const f of found) console.error(`${f.path}: "${f.phrase}"`);
    console.log(`check-claims: ${found.length} found`);
    if (found.length) process.exit(1);
}
