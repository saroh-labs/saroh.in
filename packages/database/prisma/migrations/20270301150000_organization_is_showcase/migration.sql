-- DEC-284: a showcase business, seeded with logins for the team's examples,
-- checks and load tests. Product numbers and the admin dashboards leave it
-- out, as they leave out a public demo (`isDemo`); nothing else reads it.
-- Expand-only: the older API image ignores the column. RLS is untouched.

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN "isShowcase" BOOLEAN NOT NULL DEFAULT false;
