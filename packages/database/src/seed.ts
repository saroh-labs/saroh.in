/**
 * Dev database seed (#136).
 *
 * Builds one believable organization — Northwind Supply, a hybrid business that
 * both sells products and takes bookings — with a working login, capabilities in
 * mixed readiness states, and enough volume that every screen has something real
 * on it.
 *
 * The previous fixture left the product unreviewable: 0 contacts, 0 services,
 * 0 bookings, 3 products, and a demo user with no credential, so nobody could
 * even sign in as it. A UX audit run against that data reported "onboarding
 * enables all eight modules by default" — a conclusion drawn from a bootstrap
 * script's leftovers rather than from the product, which defaults every module
 * to DISABLED. Unrealistic fixtures do not merely look sparse; they generate
 * confident, wrong findings.
 *
 * IDEMPOTENT and REVERSIBLE. Every row is upserted on a `seed_`-prefixed id, so
 * re-running changes nothing and `--reset` removes what was seeded, with
 * everything made inside the seeded businesses, in one transaction; a
 * business a developer made by hand is never touched.
 *
 *   pnpm --filter @saroh/database db:seed
 *   pnpm --filter @saroh/database db:seed:showcase   # + five businesses for the film
 *   pnpm --filter @saroh/database db:seed:showcase -- --now=2027-01-01T09:00:00+05:30
 *                                                    # the showcase as seeded at another time
 *   pnpm --filter @saroh/database db:seed:reset      # removes both
 *   pnpm --filter @saroh/database db:seed:global     # + the Global edition's demo businesses
 *
 * The target database is checked before any write — see `database-target.ts`.
 */
import { loadEnvFallback } from "./load-env";

loadEnvFallback();

if (!process.env.DATABASE_URL) {
    console.error(
        "[seed] DATABASE_URL is not set (and no packages/database/.env found). " +
            "Point DATABASE_URL at a local/dev database and re-run.",
    );
    process.exit(1);
}

async function main() {
    // Imported lazily so the database-target guard inside runs before the
    // Prisma client is constructed — the pg adapter reads DATABASE_URL at
    // module-eval time.
    const { seed, reset } = await import("./seed/run");
    if (process.argv.includes("--reset")) {
        await reset();
        return;
    }
    await seed();
    // The showcase is layered on the base seed, never instead of it.
    if (process.argv.includes("--global")) {
        const { seedGlobal } = await import("./seed/global/run");
        await seedGlobal();
    }
    if (process.argv.includes("--showcase")) {
        const { seedShowcase } = await import("./seed/showcase/run");
        const at = process.argv
            .find((arg) => arg.startsWith("--now="))
            ?.slice("--now=".length);
        await seedShowcase(at ? new Date(at) : undefined);
    }
}

main()
    .catch((error: unknown) => {
        console.error(
            `\n[seed] ${error instanceof Error ? error.message : String(error)}\n`,
        );
        process.exitCode = 1;
    })
    .finally(() => {
        void import("./client").then(({ prisma }) => prisma.$disconnect());
    });
