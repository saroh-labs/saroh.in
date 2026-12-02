-- Billing map U10: an override may start later than it is written. A custom
-- price for a business billed on tokens starts at its next cycle (lower) or
-- after 30 days' notice (higher, DEC-161). Null is "from now", as every row
-- before this one. Expand-only: the older API image ignores the column.

-- AlterTable
ALTER TABLE "EntitlementOverride" ADD COLUMN "startsAt" TIMESTAMP(3);
