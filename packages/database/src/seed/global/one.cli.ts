/**
 * One Global demo business, torn down and written again alone, without the
 * base seed: `pnpm --filter @saroh/database db:seed:global-one yoga`. For the
 * saroh.tech demo film's studio (CEDARLINE), reset before each recording.
 * Needs DATABASE_URL, DATABASE_TARGET_CONFIRM and, off this machine,
 * SEED_PASSWORD; the base seed's demo owner must already exist.
 */
import { seedGlobal } from "./run";

const key = process.argv[2];
if (!key) {
    console.error("Usage: db:seed:global-one <business key>");
    process.exit(1);
}
seedGlobal(new Date(), key)
    .then(() => process.exit(0))
    .catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
    });
