/**
 * The local gate's `tech-claims` step: saroh.tech built as the Global
 * development deploy builds it, so its postbuild `check-claims` reads what
 * that deploy would publish. The deploy sets `cf-global-dev.mjs`'s vars and
 * an `API_URL` (the Global dev API), so /pricing draws the Global
 * catalogue's own words; a build with neither drew a placeholder and passed
 * while the deploy failed (DEV_LEARNINGS, 30 Nov 2026).
 *
 * The catalogue is a stand-in `GET /public/pricing` on a free local port,
 * serving `fixtures/tech-claims-catalogue.json`: made-up plans and prices
 * whose every kind of text (taglines, button words, groups, row names and
 * descriptions, cells, add-ons) says something saroh.tech may not claim
 * ("Stripe", "who can change", "UPI", "Razorpay", "permissions"). The page
 * must filter each one, or the build fails here as the deploy would.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { parseJsonc } from "./cf-env.mjs";
import { globalDevConfig, SITE } from "./cf-global-dev.mjs";

const root = join(import.meta.dirname, "..");

const config = parseJsonc(
    readFileSync(join(root, SITE, "wrangler.jsonc"), "utf8"),
);
// The deploy's vars; the domain is the deploy's secret, so a stand-in one.
const {
    DEV_ACCESS_COOKIE_DOMAIN: _cookie,
    API_URL: _api,
    ...vars
} = globalDevConfig(config, SITE, "example.invalid").vars;

const pricing = JSON.stringify({
    catalog: JSON.parse(
        readFileSync(
            join(import.meta.dirname, "fixtures/tech-claims-catalogue.json"),
            "utf8",
        ),
    ),
    offered: true,
    cardOnline: true,
});
const server = createServer((req, res) => {
    if (req.url?.startsWith("/public/pricing")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(pricing);
    } else {
        res.writeHead(404);
        res.end();
    }
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const env = {
    ...process.env,
    ...vars,
    API_URL: `http://127.0.0.1:${server.address().port}`,
    NEXT_TELEMETRY_DISABLED: "1",
};

const build = spawn("pnpm", ["--filter", "tech", "build"], {
    cwd: root,
    env,
    stdio: "inherit",
});
build.on("exit", (code) => {
    server.close();
    process.exit(code ?? 1);
});
