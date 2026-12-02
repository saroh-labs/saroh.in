-- Billing map U5: Saroh billing on tokens. Four tables (SarohMandate,
-- SarohBill, SarohCharge, SarohBillAdjustment), a few nullable columns on
-- Subscription, SubscriptionAddon, PricingCouponRedemption and SarohInvoice,
-- their CHECKs, RLS, and one backfill. Expand-only: every new column is
-- nullable, nothing is renamed or dropped, so the older API image runs on
-- the migrated database and nothing changes while the flag is off.

-- 1. The four tables.

-- CreateTable
CREATE TABLE "SarohMandate" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "billingProfileId" TEXT,
    "provider" TEXT NOT NULL,
    "providerCustomerId" TEXT,
    "providerTokenId" TEXT,
    "setupOrderId" TEXT,
    "setupBillId" TEXT,
    "setupCheckPaymentId" TEXT,
    "method" TEXT NOT NULL,
    "maxAmountPaise" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "frequency" TEXT NOT NULL,
    "startAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "isCurrent" BOOLEAN NOT NULL DEFAULT false,
    "activatedAt" TIMESTAMP(3),
    "pausedAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "cancelRequestedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancelConfirmedAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "expiresAt" TIMESTAMP(3),
    "failureReason" TEXT,
    "displayHint" TEXT,
    "providerEventAt" TIMESTAMP(3),
    "setupExpiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SarohMandate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SarohBill" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "billingProfileId" TEXT,
    "stream" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "collectBy" TEXT NOT NULL,
    "payLinkReason" TEXT,
    "edition" "Edition" NOT NULL,
    "currency" TEXT NOT NULL,
    "catalogueVersion" INTEGER NOT NULL,
    "engineVersion" INTEGER NOT NULL,
    "cycle" TEXT NOT NULL,
    "cycleStart" DATE NOT NULL,
    "cycleEnd" DATE NOT NULL,
    "anchorDay" INTEGER NOT NULL,
    "bill" JSONB NOT NULL,
    "subtotalPaise" INTEGER NOT NULL,
    "discountPaise" INTEGER NOT NULL,
    "creditPaise" INTEGER NOT NULL,
    "taxablePaise" INTEGER NOT NULL,
    "cgstPaise" INTEGER NOT NULL,
    "sgstPaise" INTEGER NOT NULL,
    "igstPaise" INTEGER NOT NULL,
    "taxPaise" INTEGER NOT NULL,
    "totalPaise" INTEGER NOT NULL,
    "taxType" TEXT NOT NULL,
    "placeOfSupply" TEXT,
    "billToState" TEXT,
    "billToGstin" TEXT,
    "creditedBillId" TEXT,
    "holdsOfferId" TEXT,
    "couponId" TEXT,
    "payBy" TIMESTAMP(3),
    "dueAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "payLinkHash" TEXT,
    "paidAt" TIMESTAMP(3),
    "invoiceId" TEXT,
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT,
    "lapsedAt" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SarohBill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SarohCharge" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "billId" TEXT NOT NULL,
    "mandateId" TEXT,
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "providerOrderId" TEXT,
    "providerPaymentId" TEXT,
    "amountPaise" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "method" TEXT,
    "notificationStatus" TEXT,
    "debitAfter" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'CREATED',
    "failureReason" TEXT,
    "lastLookupAt" TIMESTAMP(3),
    "finalAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SarohCharge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SarohBillAdjustment" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "auditEventId" TEXT NOT NULL,
    "notBeforeCycleStart" DATE,
    "billId" TEXT,
    "consumedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancelledByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SarohBillAdjustment_pkey" PRIMARY KEY ("id")
);

-- 2. The columns on existing tables.

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "addonAnchorDay" INTEGER,
ADD COLUMN     "addonPaymentDueUntil" TIMESTAMP(3),
ADD COLUMN     "addonPeriodEnd" TIMESTAMP(3),
ADD COLUMN     "anchorDay" INTEGER,
ADD COLUMN     "collection" TEXT,
ADD COLUMN     "offerEndsAt" DATE,
ADD COLUMN     "offerId" TEXT,
ADD COLUMN     "offerStampedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PricingCouponRedemption" ADD COLUMN     "endsAt" DATE;

-- AlterTable
ALTER TABLE "SubscriptionAddon" ADD COLUMN     "pendingQuantity" INTEGER;

-- AlterTable
ALTER TABLE "SarohInvoice" ADD COLUMN     "billId" TEXT;

-- 1, continued. Indexes, partial uniques and foreign keys, after step 2
-- because SarohInvoice.billId needs its column first.

-- CreateIndex
CREATE INDEX "SarohMandate_organizationId_idx" ON "SarohMandate"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "SarohMandate_id_organizationId_key" ON "SarohMandate"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "SarohMandate_one_current" ON "SarohMandate"("organizationId") WHERE ("isCurrent");

-- CreateIndex
CREATE UNIQUE INDEX "SarohMandate_one_setup" ON "SarohMandate"("organizationId") WHERE (status = 'PENDING');

-- CreateIndex
CREATE UNIQUE INDEX "SarohMandate_provider_token" ON "SarohMandate"("provider", "providerTokenId");

-- CreateIndex
CREATE UNIQUE INDEX "SarohMandate_provider_setup" ON "SarohMandate"("provider", "setupOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "SarohBill_payLinkHash_key" ON "SarohBill"("payLinkHash");

-- CreateIndex
CREATE UNIQUE INDEX "SarohBill_invoiceId_key" ON "SarohBill"("invoiceId");

-- CreateIndex
CREATE INDEX "SarohBill_organizationId_idx" ON "SarohBill"("organizationId");

-- CreateIndex
CREATE INDEX "SarohBill_status_dueAt_idx" ON "SarohBill"("status", "dueAt");

-- CreateIndex
CREATE INDEX "SarohBill_status_payBy_idx" ON "SarohBill"("status", "payBy");

-- CreateIndex
CREATE INDEX "SarohBill_status_expiresAt_idx" ON "SarohBill"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "SarohBill_subscriptionId_stream_cycleStart_idx" ON "SarohBill"("subscriptionId", "stream", "cycleStart");

-- CreateIndex
CREATE INDEX "SarohBill_organizationId_status_idx" ON "SarohBill"("organizationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SarohBill_id_organizationId_key" ON "SarohBill"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "SarohBill_one_live_renewal_per_cycle" ON "SarohBill"("organizationId", "stream", "cycleStart") WHERE (kind = 'RENEWAL' AND (status = 'OPEN' OR status = 'PAID'));

-- CreateIndex
CREATE UNIQUE INDEX "SarohBill_one_open_renewal" ON "SarohBill"("organizationId", "stream") WHERE (kind = 'RENEWAL' AND status = 'OPEN');

-- CreateIndex
CREATE UNIQUE INDEX "SarohBill_one_open_checkout" ON "SarohBill"("organizationId") WHERE ((kind = 'FIRST' OR kind = 'CHANGE') AND status = 'OPEN');

-- CreateIndex
CREATE UNIQUE INDEX "SarohBill_credited_once" ON "SarohBill"("creditedBillId") WHERE (status = 'OPEN' OR status = 'PAID');

-- CreateIndex
CREATE UNIQUE INDEX "SarohCharge_key_key" ON "SarohCharge"("key");

-- CreateIndex
CREATE UNIQUE INDEX "SarohCharge_providerOrderId_key" ON "SarohCharge"("providerOrderId");

-- CreateIndex
CREATE INDEX "SarohCharge_organizationId_idx" ON "SarohCharge"("organizationId");

-- CreateIndex
CREATE INDEX "SarohCharge_organizationId_status_idx" ON "SarohCharge"("organizationId", "status");

-- CreateIndex
CREATE INDEX "SarohCharge_status_debitAfter_idx" ON "SarohCharge"("status", "debitAfter");

-- CreateIndex
CREATE INDEX "SarohCharge_status_lastLookupAt_idx" ON "SarohCharge"("status", "lastLookupAt");

-- CreateIndex
CREATE UNIQUE INDEX "SarohCharge_id_organizationId_key" ON "SarohCharge"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "SarohCharge_one_in_flight" ON "SarohCharge"("billId") WHERE (status = 'CREATED' OR status = 'ORDERED' OR status = 'DEBITING' OR status = 'UNKNOWN');

-- CreateIndex
CREATE UNIQUE INDEX "SarohCharge_bill_attempt" ON "SarohCharge"("billId", "attempt");

-- CreateIndex
CREATE INDEX "SarohBillAdjustment_organizationId_idx" ON "SarohBillAdjustment"("organizationId");

-- CreateIndex
CREATE INDEX "SarohBillAdjustment_organizationId_consumedAt_idx" ON "SarohBillAdjustment"("organizationId", "consumedAt");

-- CreateIndex
CREATE INDEX "SarohBillAdjustment_billId_idx" ON "SarohBillAdjustment"("billId");

-- CreateIndex
CREATE UNIQUE INDEX "SarohBillAdjustment_id_organizationId_key" ON "SarohBillAdjustment"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "SarohInvoice_billId_key" ON "SarohInvoice"("billId");

-- AddForeignKey
ALTER TABLE "SarohInvoice" ADD CONSTRAINT "SarohInvoice_billId_fkey" FOREIGN KEY ("billId") REFERENCES "SarohBill"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SarohMandate" ADD CONSTRAINT "SarohMandate_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SarohBill" ADD CONSTRAINT "SarohBill_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SarohBill" ADD CONSTRAINT "SarohBill_subscriptionId_organizationId_fkey" FOREIGN KEY ("subscriptionId", "organizationId") REFERENCES "Subscription"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SarohBill" ADD CONSTRAINT "SarohBill_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SarohBill" ADD CONSTRAINT "SarohBill_creditedBillId_fkey" FOREIGN KEY ("creditedBillId") REFERENCES "SarohBill"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SarohBill" ADD CONSTRAINT "SarohBill_couponId_fkey" FOREIGN KEY ("couponId") REFERENCES "PricingCoupon"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SarohCharge" ADD CONSTRAINT "SarohCharge_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SarohCharge" ADD CONSTRAINT "SarohCharge_billId_organizationId_fkey" FOREIGN KEY ("billId", "organizationId") REFERENCES "SarohBill"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SarohCharge" ADD CONSTRAINT "SarohCharge_mandateId_fkey" FOREIGN KEY ("mandateId") REFERENCES "SarohMandate"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SarohBillAdjustment" ADD CONSTRAINT "SarohBillAdjustment_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SarohBillAdjustment" ADD CONSTRAINT "SarohBillAdjustment_billId_fkey" FOREIGN KEY ("billId") REFERENCES "SarohBill"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 3. CHECKs. Each value list mirrors an `as const` array in
-- apps/api.saroh.in/src/modules/billing/tokens/values.ts (a spec compares them).
ALTER TABLE "SarohMandate" ADD CONSTRAINT "SarohMandate_values"
  CHECK ("method" IN ('UPI', 'CARD')
     AND "currency" = 'INR'
     AND "frequency" = 'MONTHLY'
     AND "status" IN ('PENDING', 'ACTIVE', 'PAUSED', 'CANCELLED', 'FAILED')
     AND ("cancelReason" IS NULL OR "cancelReason" IN ('REPLACED', 'CUSTOMER', 'STAFF', 'PLAN_ENDED', 'PROVIDER', 'PROFILE_SWITCHED', 'ABOVE_TOP_STEP', 'BUSINESS_CLOSED'))
     AND "maxAmountPaise" > 0);
ALTER TABLE "SarohMandate" ADD CONSTRAINT "SarohMandate_current_live"
  CHECK (NOT "isCurrent" OR "status" IN ('ACTIVE', 'PAUSED'));
ALTER TABLE "SarohMandate" ADD CONSTRAINT "SarohMandate_cancelled_at"
  CHECK ("status" <> 'CANCELLED' OR "cancelledAt" IS NOT NULL);

ALTER TABLE "SarohBill" ADD CONSTRAINT "SarohBill_values"
  CHECK ("stream" IN ('PLAN', 'ADDONS')
     AND "kind" IN ('FIRST', 'CHANGE', 'RENEWAL', 'REBILL')
     AND "status" IN ('OPEN', 'PAID', 'VOID', 'EXPIRED', 'LAPSED')
     AND "collectBy" IN ('AUTOPAY', 'SETUP', 'ONE_TIME', 'PAY_LINK')
     AND ("payLinkReason" IS NULL OR "payLinkReason" IN ('FAILED', 'NOTICE_FAILED', 'AUTOPAY_OFF', 'ABOVE_TOKEN', 'ABOVE_TOP_STEP', 'GLOBAL', 'YEARLY', 'KILL_SWITCH', 'DISPUTE_LOST'))
     AND ("voidReason" IS NULL OR "voidReason" IN ('CHANGE_OPENED', 'REFROZEN', 'PLAN_ENDED'))
     AND "cycle" IN ('month', 'year')
     AND "taxType" IN ('INTRA', 'INTER', 'EXPORT')
     AND "anchorDay" BETWEEN 1 AND 31
     AND "cycleEnd" > "cycleStart");
ALTER TABLE "SarohBill" ADD CONSTRAINT "SarohBill_amounts_whole"
  CHECK ("subtotalPaise" >= 0 AND "discountPaise" >= 0 AND "creditPaise" >= 0
     AND "taxablePaise" >= 0 AND "cgstPaise" >= 0 AND "sgstPaise" >= 0
     AND "igstPaise" >= 0 AND "taxPaise" >= 0 AND "totalPaise" >= 0);
ALTER TABLE "SarohBill" ADD CONSTRAINT "SarohBill_sums"
  CHECK ("taxablePaise" = "subtotalPaise" - "discountPaise" - "creditPaise"
     AND "taxPaise" = "cgstPaise" + "sgstPaise" + "igstPaise"
     AND "totalPaise" = "taxablePaise" + "taxPaise");
ALTER TABLE "SarohBill" ADD CONSTRAINT "SarohBill_tax_split"
  CHECK (("taxType" <> 'INTRA' OR "igstPaise" = 0)
     AND ("taxType" <> 'INTER' OR ("cgstPaise" = 0 AND "sgstPaise" = 0))
     AND ("taxType" <> 'EXPORT' OR ("cgstPaise" = 0 AND "sgstPaise" = 0 AND "igstPaise" = 0)));
ALTER TABLE "SarohBill" ADD CONSTRAINT "SarohBill_paid"
  CHECK (("status" = 'PAID') = ("paidAt" IS NOT NULL AND "invoiceId" IS NOT NULL));
ALTER TABLE "SarohBill" ADD CONSTRAINT "SarohBill_void"
  CHECK (("status" = 'VOID') = ("voidedAt" IS NOT NULL AND "voidReason" IS NOT NULL));
ALTER TABLE "SarohBill" ADD CONSTRAINT "SarohBill_lapsed"
  CHECK ("status" <> 'LAPSED' OR "lapsedAt" IS NOT NULL);
ALTER TABLE "SarohBill" ADD CONSTRAINT "SarohBill_pay_link"
  CHECK ("collectBy" <> 'PAY_LINK' OR ("payLinkReason" IS NOT NULL AND "dueAt" IS NOT NULL));
ALTER TABLE "SarohBill" ADD CONSTRAINT "SarohBill_change_credits"
  CHECK ("kind" <> 'CHANGE' OR "creditedBillId" IS NOT NULL);

ALTER TABLE "SarohCharge" ADD CONSTRAINT "SarohCharge_values"
  CHECK ("kind" IN ('SETUP', 'RENEWAL_DEBIT', 'ONE_TIME', 'PAY_LINK')
     AND "status" IN ('CREATED', 'ORDERED', 'DEBITING', 'CAPTURED', 'FAILED', 'UNKNOWN', 'ABANDONED')
     AND ("notificationStatus" IS NULL OR "notificationStatus" IN ('PENDING', 'DELIVERED', 'FAILED', 'NOT_NEEDED'))
     AND "amountPaise" > 0
     AND "attempt" >= 1);
ALTER TABLE "SarohCharge" ADD CONSTRAINT "SarohCharge_debit_has_token"
  CHECK ("kind" <> 'RENEWAL_DEBIT' OR "mandateId" IS NOT NULL);

ALTER TABLE "SarohBillAdjustment" ADD CONSTRAINT "SarohBillAdjustment_values"
  CHECK ("direction" IN ('CREDIT', 'CHARGE')
     AND "amountPaise" > 0
     AND length(trim("reason")) > 0);
ALTER TABLE "SarohBillAdjustment" ADD CONSTRAINT "SarohBillAdjustment_one_end"
  CHECK ("consumedAt" IS NULL OR "cancelledAt" IS NULL);

-- Existing rows hold NULL in every new column, so these validate at once.
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_collection_known"
  CHECK ("collection" IS NULL OR "collection" IN ('SUBSCRIPTIONS', 'TOKENS'));
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_anchor_days"
  CHECK (("anchorDay" IS NULL OR "anchorDay" BETWEEN 1 AND 31)
     AND ("addonAnchorDay" IS NULL OR "addonAnchorDay" BETWEEN 1 AND 31));
ALTER TABLE "SubscriptionAddon" ADD CONSTRAINT "SubscriptionAddon_pending_quantity"
  CHECK ("pendingQuantity" IS NULL OR "pendingQuantity" >= 0);

-- 4. Row-level security, as on SarohInvoice.
ALTER TABLE "SarohMandate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SarohMandate" FORCE ROW LEVEL SECURITY;
CREATE POLICY "org_isolation" ON "SarohMandate"
  USING (NULLIF(current_setting('app.current_organization_id', true), '') IS NULL
         OR "organizationId" = current_setting('app.current_organization_id', true))
  WITH CHECK (NULLIF(current_setting('app.current_organization_id', true), '') IS NULL
         OR "organizationId" = current_setting('app.current_organization_id', true));

ALTER TABLE "SarohBill" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SarohBill" FORCE ROW LEVEL SECURITY;
CREATE POLICY "org_isolation" ON "SarohBill"
  USING (NULLIF(current_setting('app.current_organization_id', true), '') IS NULL
         OR "organizationId" = current_setting('app.current_organization_id', true))
  WITH CHECK (NULLIF(current_setting('app.current_organization_id', true), '') IS NULL
         OR "organizationId" = current_setting('app.current_organization_id', true));

ALTER TABLE "SarohCharge" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SarohCharge" FORCE ROW LEVEL SECURITY;
CREATE POLICY "org_isolation" ON "SarohCharge"
  USING (NULLIF(current_setting('app.current_organization_id', true), '') IS NULL
         OR "organizationId" = current_setting('app.current_organization_id', true))
  WITH CHECK (NULLIF(current_setting('app.current_organization_id', true), '') IS NULL
         OR "organizationId" = current_setting('app.current_organization_id', true));

ALTER TABLE "SarohBillAdjustment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SarohBillAdjustment" FORCE ROW LEVEL SECURITY;
CREATE POLICY "org_isolation" ON "SarohBillAdjustment"
  USING (NULLIF(current_setting('app.current_organization_id', true), '') IS NULL
         OR "organizationId" = current_setting('app.current_organization_id', true))
  WITH CHECK (NULLIF(current_setting('app.current_organization_id', true), '') IS NULL
         OR "organizationId" = current_setting('app.current_organization_id', true));

-- 5. Backfill, idempotent: a business already on a provider subscription is
-- on SUBSCRIPTIONS. Nothing else; a Free business stays null (never paid).
UPDATE "Subscription" SET "collection" = 'SUBSCRIPTIONS'
WHERE "providerSubscriptionId" IS NOT NULL AND "collection" IS NULL;
