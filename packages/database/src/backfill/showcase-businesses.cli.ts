/**
 * Write the showcase businesses, India's and Global's (DEC-284). What it
 * writes is in showcase-businesses.ts; the runbook is
 * docs/architecture/runbooks/SHOWCASE_BUSINESSES.md.
 *
 *   DATABASE_URL=... DATABASE_TARGET_CONFIRM=<database> SEED_PASSWORD=... \
 *     pnpm --filter @saroh/database db:showcase-businesses [--dry-run] [--clear-test-data]
 *
 * `--dry-run` does the same work and rolls it back. `--clear-test-data`
 * deletes the sales in these businesses the seed didn't write (invoices,
 * orders, packs sold, memberships: by hand, or the renewal job's), which
 * can block the seed; the dry run counts them. Safe to run more than once: a second run adds
 * no row. The password is never printed.
 */
import { assertDatabaseTarget } from "../database-target";
import { loadEnvFallback } from "../load-env";

loadEnvFallback();

async function main() {
    const target = assertDatabaseTarget(process.env.DATABASE_URL);
    const dryRun = process.argv.includes("--dry-run");
    const clearTestData = process.argv.includes("--clear-test-data");
    // Imported after the target check: the client reads DATABASE_URL when it
    // loads.
    const { prisma, disconnectDatabase } = await import("../client");
    const { makeShowcaseBusinesses } = await import("./showcase-businesses");
    try {
        const report = await makeShowcaseBusinesses(prisma, {
            dryRun,
            clearTestData,
        });
        for (const b of report.businesses) {
            console.log(
                `[showcase-businesses]   ${b.edition} ${b.name} at ${b.slug} (${b.id})`,
            );
        }
        const { aggregates, ...sales } = report.cleared;
        const theirs = Object.entries(sales)
            .map(([kind, n]) => `${n} ${kind}`)
            .join(", ");
        console.log(
            `[showcase-businesses] ${dryRun ? "would clear" : "cleared"} ${aggregates} analytics aggregate(s) the API computed`,
        );
        console.log(
            `[showcase-businesses] sales in them the seed didn't write: ${theirs}${clearTestData ? (dryRun ? " — would clear them" : " — cleared") : " — left (--clear-test-data clears them)"}`,
        );
        for (const [table, n] of Object.entries(report.changes)) {
            console.log(
                `[showcase-businesses]   ${table} ${n > 0 ? "+" : ""}${n}`,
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
        e instanceof Error ? e.message.trim() : e,
    );
    process.exitCode = 1;
});
