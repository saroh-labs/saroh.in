-- U17: the credit line on Saroh's invoice. A credit-kind line (CREDIT, or an
-- admin's ADJUSTMENT_CREDIT) is stored negative, quantity 1, no discount, its
-- GST zero or below ("GST on the net"); the invoice keeps its magnitude in
-- "creditPaise" and its taxable value is subtotal less discount less credit.
-- Every row the old checks allowed is still allowed: old lines default to
-- CHARGE and old invoices to a credit of 0. Brief locks while the checks are
-- validated; the tables are small.
ALTER TABLE "SarohInvoice" ADD COLUMN "creditPaise" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "SarohInvoiceLine" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'CHARGE',
ADD COLUMN "creditedInvoiceId" TEXT;

ALTER TABLE "SarohInvoiceLine" ADD CONSTRAINT "SarohInvoiceLine_kind_known"
  CHECK ("kind" IN ('CHARGE', 'CREDIT', 'ADJUSTMENT_CREDIT', 'ADJUSTMENT_CHARGE'));

ALTER TABLE "SarohInvoiceLine" DROP CONSTRAINT "SarohInvoiceLine_amounts_whole";
ALTER TABLE "SarohInvoiceLine" ADD CONSTRAINT "SarohInvoiceLine_amounts_whole"
  CHECK (("kind" IN ('CHARGE', 'ADJUSTMENT_CHARGE')
          AND "quantity" > 0 AND "unitPaise" >= 0 AND "discountPaise" >= 0
          AND "taxablePaise" >= 0 AND "gstRateBps" >= 0
          AND "cgstPaise" >= 0 AND "sgstPaise" >= 0 AND "igstPaise" >= 0)
      OR ("kind" IN ('CREDIT', 'ADJUSTMENT_CREDIT')
          AND "quantity" = 1 AND "unitPaise" < 0 AND "discountPaise" = 0
          AND "taxablePaise" = "unitPaise" AND "gstRateBps" >= 0
          AND "cgstPaise" <= 0 AND "sgstPaise" <= 0 AND "igstPaise" <= 0));

ALTER TABLE "SarohInvoiceLine" ADD CONSTRAINT "SarohInvoiceLine_credit_ref"
  CHECK ("creditedInvoiceId" IS NULL OR "kind" = 'CREDIT');

ALTER TABLE "SarohInvoice" ADD CONSTRAINT "SarohInvoice_credit_whole"
  CHECK ("creditPaise" >= 0);

ALTER TABLE "SarohInvoice" DROP CONSTRAINT "SarohInvoice_sums";
ALTER TABLE "SarohInvoice" ADD CONSTRAINT "SarohInvoice_sums"
  CHECK ("taxablePaise" = "subtotalPaise" - "discountPaise" - "creditPaise"
     AND "taxPaise" = "cgstPaise" + "sgstPaise" + "igstPaise"
     AND "totalPaise" = "taxablePaise" + "taxPaise");

ALTER TABLE "SarohInvoice" DROP CONSTRAINT "SarohInvoice_source_known";
ALTER TABLE "SarohInvoice" ADD CONSTRAINT "SarohInvoice_source_known"
  CHECK ("source" IN ('NEW', 'UPGRADE', 'SCHEDULED', 'RENEWAL', 'TOPUP', 'ADDON',
                      'CHANGE', 'ADDON_CYCLE'));
