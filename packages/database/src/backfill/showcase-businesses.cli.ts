/**
 * Write the showcase businesses, India's and Global's (DEC-284). What it
 * writes is in showcase-businesses.ts; the runbook is
 * docs/architecture/runbooks/SHOWCASE_BUSINESSES.md.
 *
 *   DATABASE_URL=... DATABASE_TARGET_CONFIRM=<database> SEED_PASSWORD=... \
 *     pnpm --filter @saroh/database db:showcase-businesses [--dry-run]
 *
 * `--dry-run` does the same work and rolls it back. Safe to run more than
 * once: a second run adds no row. The password is never printed.
 */
import { assertDatabaseTarget } from "../database-target";
import { loadEnvFallback } from "../load-env";

loadEnvFallback();

async function main() {
    const target = assertDatabaseTarget(process.env.DATABASE_URL);
    const dryRun = process.argv.includes("--dry-run");
    // Imported after the target check: the client reads DATABASE_URL when it
    // loads.
    const { prisma, disconnectDatabase } = await import("../client");
    const { makeShowcaseBusinesses } = await import("./showcase-businesses");
    try {
        const report = await makeShowcaseBusinesses(prisma, { dryRun });
        for (const b of report.businesses) {
            console.log(
                `[showcase-businesses]   ${b.edition} ${b.name} at ${b.slug} (${b.id})`,
            );
        }
        console.log(
            `[showcase-businesses] ${target.database}: ${report.businesses.length} showcase business(es); ${dryRun ? "would add" : "added"} ${report.created} row(s)${dryRun ? " — dry run, nothing is written" : ""}`,
        );
    } finally {
        await disconnectDatabase();
    }
}

main().catch((e: unknown) => {
    console.error(
        "[showcase-businesses] failed:",
        e instanceof Error ? e.message : e,
    );
    process.exitCode = 1;
});
