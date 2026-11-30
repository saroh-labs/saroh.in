#!/usr/bin/env node
/**
 * The local gate's `tech-claims` step: saroh.tech built as the Global
 * development deploy builds it, so its postbuild `check-claims` reads what
 * that deploy would publish. The deploy sets `cf-global-dev.mjs`'s vars and an
 * `API_URL`, so /pricing draws the live Global catalogue's own words (a row's
 * description among them); a build with neither drew a placeholder and passed
 * while the deploy failed (DEV_LEARNINGS, 30 Nov 2026).
 *
 * The catalogue comes from a local database: `TECH_CLAIMS_DATABASE_URL`, else
 * `DATABASE_URL` in apps/api.saroh.in/.env. It is served from a stand-in
 * `GET /public/pricing` on a free local port. With no database or no live
 * Global catalogue the build goes on without one, and says so.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { parseJsonc } from "./cf-env.mjs";
import { globalDevConfig, SITE } from "./cf-global-dev.mjs";

const root = join(import.meta.dirname, "..");

function databaseUrl() {
    if (process.env.TECH_CLAIMS_DATABASE_URL) {
        return process.env.TECH_CLAIMS_DATABASE_URL;
    }
    const file = join(root, "apps/api.saroh.in/.env");
    if (!existsSync(file)) return null;
    const line = readFileSync(file, "utf8")
        .split("\n")
        .find((l) => l.startsWith("DATABASE_URL="));
    return (
        line?.slice("DATABASE_URL=".length).replace(/^["']|["']$/g, "") || null
    );
}

/** `/public/pricing`'s answer for the live Global catalogue, or null. */
function globalPricing() {
    const url = databaseUrl();
    if (!url) return null;
    try {
        const out = execFileSync(
            "psql",
            [
                url,
                "-Atc",
                `SELECT json_build_object('catalog', catalog, 'offered', true, 'cardOnline', false)
                   FROM "PricingCatalogVersion"
                  WHERE edition = 'GLOBAL' AND "goLiveAt" <= now()
                  ORDER BY version DESC LIMIT 1`,
            ],
            { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
        ).trim();
        return out || null;
    } catch {
        return null;
    }
}

const config = parseJsonc(
    readFileSync(join(root, SITE, "wrangler.jsonc"), "utf8"),
);
// The deploy's vars; the domain is the deploy's secret, so a stand-in one.
const {
    DEV_ACCESS_COOKIE_DOMAIN: _cookie,
    API_URL: _api,
    ...vars
} = globalDevConfig(config, SITE, "example.invalid").vars;

const pricing = globalPricing();
let server = null;
const env = { ...process.env, ...vars, NEXT_TELEMETRY_DISABLED: "1" };
delete env.API_URL;
if (pricing) {
    server = createServer((req, res) => {
        if (req.url?.startsWith("/public/pricing")) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(pricing);
        } else {
            res.writeHead(404);
            res.end();
        }
    });
    await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
    env.API_URL = `http://127.0.0.1:${server.address().port}`;
    console.log(
        "tech-claims: built with the live Global catalogue from the local database",
    );
} else {
    console.warn(
        "tech-claims: no local Global catalogue (TECH_CLAIMS_DATABASE_URL or apps/api.saroh.in/.env): /pricing is checked without one, unlike the deploy",
    );
}

const build = spawn("pnpm", ["--filter", "tech", "build"], {
    cwd: root,
    env,
    stdio: "inherit",
});
build.on("exit", (code) => {
    server?.close();
    process.exit(code ?? 1);
});
