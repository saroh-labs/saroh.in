---
title: "feat: Saroh works out every bill, Razorpay only collects"
type: feat
status: active
date: 2026-11-28
decision: DEC-283
---

# Saroh works out every bill, Razorpay only collects

Behaviour only. Every price, limit step, percentage, offer length and offer date is a catalogue
value entered in admin; this plan names values by their catalogue field, never by amount. Specs and
fixtures in the repo use the **sample catalogue's** figures.

**Target repo:** saroh.in. Paths are repo-relative. `B/` = `apps/api.saroh.in/src/modules/billing/`,
`P/` = `apps/api.saroh.in/src/modules/payments/`, `S/` = `apps/api.saroh.in/src/modules/subscriptions/`.

## Summary

This plan replaces Razorpay Subscriptions in Saroh's own billing.

- **Working out bills:** one pure `periodBill` function produces every amount (plan, offer, packs,
  seats, credit for unused days, admin adjustments, GST). Each bill is frozen when its order is made
  and invoiced exactly as frozen.
- **Collecting:** Razorpay Recurring Payments (tokens) collects. India pays by autopay (UPI or card,
  under a per-plan limit step from the catalogue's autopay ladder). Everything else uses Saroh's own
  pay page: bills above the top step, autopay off, failed charges, yearly plans and every Global
  bill.
- **Bill to pay before payment due.** A bill paid by link opens at T-7 (T-30 for a yearly plan), so
  a business that pays on time never sees a "payment failed" banner.
- **Also in this effort:** Max, a plan hidden in production, and Global's paid plans.
- **Rollout:** screens are designed before code. New checkouts move behind a switch, and production
  switches together with the pricing page redesign (#1505).

Why: Razorpay Subscriptions refuses packs (add-ons) and plan changes on UPI, and its hand-made
Offers stop applying after every catalogue publish, because publishing makes new Razorpay plan ids.
So Saroh's prices live in two places and the launch offer can fail silently. No business pays Saroh
yet, so there is nothing to migrate.

---

## Requirements

**Bill**

- **R1. Prepaid.** Paying starts the cycle and raises limits.
- **R2. Mid-cycle change on a monthly plan.** A pack, seat or upgrade is paid at once. The unused
  part of the current cycle is credited and the cycle restarts that day. The credit is based on
  what the credited bill actually charged: its taxable value after offer and coupon, before GST and
  before any earlier credit, prorated by days.
- **R2a. Yearly plan plus packs** (owner, 2026-11-28):
    - Buying a pack or seat never restarts the yearly cycle.
    - Packs and seats on a yearly plan run on their own **monthly add-on cycle**, anchored on the day
      the first one is bought, paid monthly by autopay or by pay link. The autopay step is the
      smallest on the ladder covering the add-on bill, never below the plan's own step.
    - Buying another pack mid add-on cycle follows R2 on that cycle: credit for the unused days, and
      the add-on cycle restarts. Removing a pack takes effect at the add-on cycle's end.
    - A failed or unpaid add-on bill lapses only the packs after DEC-210's grace; the yearly plan
      stays.
    - Launch offer: an add-on cycle that starts inside the yearly plan's offer months gets the offer's
      add-on percent (R8 applied to the add-on cycle).
    - A dearer yearly plan costs the difference to the year's end, with the same end date. Yearly →
      monthly happens only at the year's end; held packs then join the monthly bill, with credit for
      their add-on cycle's unused days. It is never refused for held packs.
- **R3. Cheaper at cycle end.** Removing a pack or moving to a cheaper plan takes effect at the end
  of the cycle. No refunds.
- **R4. Credit on the invoice.** The credit is a minus line on the new tax invoice, and GST is on
  the net amount. A change of billing state or GSTIN takes effect from the next cycle, so a credit
  line never mixes two places of supply.
    - A mid-cycle change bill takes the **frozen supply of the bill it credits**, never the profile's
      current state. A renewal bill takes the profile's supply when it is frozen. A state or GSTIN
      edit re-freezes any open renewal bill that has no charge yet.
    - No credit note path is built (`SarohCreditNote` does not exist and is not added).
- **R5. No metered charges.**

**Offer and prices**

- **R6. Admin owns prices.** Offers, prices and discounts live in Saroh's admin. No Razorpay Offers
  or plans.
- **R7. India launch offer:** the edition's offer block: offer prices per plan, an add-on percent,
  a number of months, a last sign-up day. A business is eligible when its **first paid checkout**
  falls on or before the last sign-up day.
- **R7a. Once per person and GSTIN (DEC-227).** The offer, trials and typed coupons are given once
  per person and once per GSTIN. A business is refused them if another business sharing an owner,
  billing-profile person or GSTIN already had the offer, a trial or the coupon, or has paid for a
  plan. This is checked again under the payer lock when the checkout is recorded, and the reason is
  shown.
- **R8. Offer by cycle start.** A cycle that **starts** before the stamped offer end gets the offer
  for the whole cycle. The stamped offer end is the first payment date plus the offer's months,
  clamped to the month's end, and is exclusive.
- **R9. Yearly prices:**
    - Yearly plans use their yearly offer price from the offer block, with no add-on percent on top.
      Without an offer price, the catalogue's regular yearly price applies.
    - Packs on a yearly plan get the add-on percent when bought within its offer months.
    - A plan can be marked as not sold yearly (`plan.yearlyOff`).
- **R10. Global prices:** the Global edition's offer block holds fixed offer prices per plan,
  monthly and yearly, beside the regular prices, with the same offer months and last sign-up day.
  Packs, memberships and extra seats are priced per plan in the Global catalogue, with no discount
  on packs.
- **R11. Admin adjustments.** An admin can set a custom plan price and custom limits for one
  business, and add a one-time credit or charge line to its next bill. Rules:
    - admins only, with a reason, audited in the same transaction;
    - refused when the admin is a member of that business;
    - a credit is capped at the next bill's total before credit;
    - a custom price applies from the next cycle.
- **R12. Typed coupons stay**, worked out by Saroh. A coupon's duration is stamped like the offer and
  is never re-applied by a mid-cycle change. A typed coupon and the launch offer never stack: per
  cycle the plan line takes the better one for the business, a tie takes the offer; add-ons keep the
  offer's percent.

**Collection**

- **R13. Methods.** India autopay is UPI Autopay or card, with no eMandate. Netbanking goes through
  the pay link.
- **R14. Limit step.** The autopay limit includes GST. It is the smallest step on the catalogue's
  autopay ladder that covers both the next full monthly bill and the first monthly bill after the
  offer ends. It is never below the plan's own step (`plan.autopayStepPaise`).
- **R15. A new setup only when needed** (owner, 2026-11-28).
    - A mid-cycle change creates a new autopay setup whose first payment is the new bill, but only
      when the limit step must rise or the plan changes to one with a higher step. Otherwise the
      change is paid once at checkout, and the current autopay renews from the new cycle date.
    - The old token is cancelled only after the new one is confirmed.
    - With autopay off or paused, a change is a one-time payment and autopay stays off.
    - A downgrade keeps the existing autopay.
- **R16. Bills above the top step** (the RBI limit for automatic debits) get no autopay, but a bill
  and a pay link each month. Admin suggests yearly, except for a plan not sold yearly.
- **R17. Renewal timing** (owner, 2026-11-28: a cycle renews on the same day next month):
    - The renewal bill is frozen at T-7 (T-30 for a yearly plan). Pending changes are inputs to it
      (R3); the live plan and quantities change only on the renewal date.
    - The renewal charge is created at T-2.
    - The token's `start_time` is set to the first renewal date, so every renewal falls at the start
      of a token cycle and the setup payment sits outside all cycles.
    - The cycle starts on the renewal date.
    - The existing renewal reminder stays.
- **R18. Failure or autopay off.** When a charge fails, or autopay is off or paused, the business
  gets a bill and a pay link with DEC-210's grace to pay, then moves to Free. The tax invoice is
  issued when payment arrives.
    - Two different states. **Bill to pay**: a bill meant to be paid by link (autopay off, above the
      token, above the top step, Global, yearly). It opens when the bill is frozen (R17), says "Pay by
      ‹renewal date›", and is not overdue. **Payment due**: the bill is still unpaid on the renewal
      date, or an autopay charge finally failed. Only then does DEC-210's clock run, from the later of
      the renewal date and the failure.
    - The pay link is emailed when the bill to pay opens and again on the renewal date.
    - A charge whose outcome is UNKNOWN is resolved (LOOK, reconcile) before any bill-to-pay email,
      payment due or "autopay off" is declared.
- **R18a. Bill above the token.** If a renewal bill exceeds the token's max (after an admin charge
  or a price change), the business gets an email and a banner from the freeze at T-7: "Approve a
  higher autopay limit". If nothing changes by renewal, it gets a bill and a pay link.
- **R18b. Expiring card.** A card token that expires before the next renewal gets the banner and
  email "Card expiring: set up autopay again", ahead of the renewal.
- **R19. Global** bills are card only, by bill and pay link each month (Razorpay tokens take INR
  only), with DEC-210's grace, then Free.

**Product surface**

- **R20. Max is a plan in the catalogue**, hidden in production and shown on development.
  It stays hidden in production until the owner switches it on in admin, after a check on
  development. The switch is the catalogue plan's `hidden` mark, per database.
- **R21. Settings › Plan** shows:
    - the next bill, line by line;
    - autopay status: method, limit, Turn off / Set up (setting up with nothing owed uses DEC-064's
      small autopay check);
    - Pay now when a bill is due;
    - invoices.

    Checkout shows the credit line and the new cycle. Only the Owner and roles with the billing
    permission see or change any of it; others see the plan name and limits only.

- **R22. Admin Billing**, per business:
    - shows bills, autopay (status, limit, token, last charge) and the next bill;
    - actions: Send pay link, Add credit or charge, Cancel autopay.
- **R23. Designs first.** The screens for R21 and R22 and the admin offer editor are designed and
  reviewed by the owner before code.
- **R24. #1505 ships with this**, updated for the offer line, struck pack prices and the Max column.
- **R25. Behind a switch, old path kept.** The switch picks the path for **new checkouts**; existing
  businesses renew on the path they paid on. Production switches after the owner's test-mode
  walkthrough on development, together with #1505, and the walkthrough is repeated in Live.
- **R26. Remove Subscriptions after the switch.** The Razorpay Subscriptions code for Saroh billing
  is removed once production has switched. Merchant-side autopay is untouched.

**Notices, cancel and safety**

- **R27. Autopay setup copy:** "You approve up to ‹limit› a month. We only ever charge your bill."
  The same line shows in Settings › Plan.
- **R28. Price changes for payers** (amends DEC-161): the notice DEC-161 sets, by email. No approval
  is asked when the new bill fits the autopay limit; otherwise the business approves a higher limit
  or pays by link.
- **R29. Offer ending:** shortly before the first full-price cycle, an email and a Settings › Plan
  line ("Offer price until ‹date›, then ‹amount›"). It replaces the #805 email, which is not created
  under the switch.
- **R30. Cancel:** the plan runs to the cycle's end, autopay is cancelled at once, no refund, and
  packs end with the plan. Closing the business does the same.
- **R31. Disputes:** open = the plan continues and a Needs-action row; lost = the bill is unpaid
  (DEC-210's grace, then Free); won = nothing.
- **R32. Claims:** drop "usage based"; keep "add-ons"; "update subscriptions" becomes "change your
  plan any time; you're credited for unused days"; add "autopay by UPI or card, or pay by link".
- **R33. Downgrade over limits:** DEC-114's pause at the cycle's end. The downgrade screen lists
  what will be paused.
- **R34. Alerts:** an admin Needs-action row, plus Saroh's own email to the addresses in the env
  list `SAROH_BILLING_ALERT_EMAILS`. Never hard-coded.
- **R35. Single-bill pay link without login:** an unguessable link that shows only the amount and
  the business name, pays only that bill, and expires on the bill's due date. The signed-in Pay now
  stays as well.
- **R36. Offer refusal copy:** "The launch offer has already been used on an account linked to you
  or your GSTIN, so this plan is at the regular price." The picker asks the API for eligibility
  first, so no page shows a strike that checkout would take away.
- **R37. Above the top step mid-cycle:** a change that takes the monthly bill above the top step is
  paid once now, then by monthly pay link. The business is told before paying.
- **R38. Emergency stop:** the flag `SAROH_BILLING_TOKEN_CHARGES`. Off, every renewal is a bill to
  pay and a pay link; no renewal order is created. Charges already claimed are left to LOOK.
- **R39. Live check:** the Live walkthrough uses DEC-064's small autopay check; everything else is
  walked in test mode.

---

## Scope Boundaries

- No metered or usage-based charging. No Stripe for Saroh's own billing. No eMandate for Saroh
  billing.
- Merchant-side autopay and payments are unchanged.
- The parked Starter templates commit ships on its own batch.

### Deferred to Follow-Up Work

- USD card autopay for Global, if Razorpay confirms it exists: a later change in U6.
- UPI approval-each-month for bills above the top step. Such bills use the pay link.

---

## Key Technical Decisions

- **One pure `periodBill`, frozen per order.** Checkout, renewal, the next-bill screen, admin, the
  invoice and the charge amount all use it.
    - No endpoint accepts an amount, price or line from the client.
    - When an order is created, the bill (lines, totals, currency, catalogue version, credit basis,
      supply type) is frozen on a bill row, and that frozen bill is what gets invoiced.
    - Razorpay's captured amount is only compared with it.
    - `B/tokens/bill-inputs.ts` (`billInputsInTx`) is the only code that reads the catalogue,
      overrides, stamps, adjustments and held add-ons to build the input, so checkout, renewal, the
      next-bill read and the admin preview all get the same bill. `periodBill` itself has no Prisma,
      no clock and no flags.
- **Saroh token tables of its own**, mirroring `PaymentMandate`/`PaymentIntent` at the organization
  level: `SarohMandate`, `SarohBill`, `SarohCharge`, `SarohBillAdjustment` (U5). The merchant
  tables are tied to `Contact`/`CustomerSubscription`, and keeping the two money flows apart keeps
  audits and limits clean. The HTTP adapter is shared by composition, with its own flag; the
  merchant event and check modules are ported as shapes, not called.
- **One folder, one boundary.** The new path lives in `B/tokens/` plus three pure files at the
  module root (`B/period-bill.ts`, `B/bill-dates.ts`, `taxSarohBill` in
  `B/saroh-invoice-terms.ts`). ESLint `no-restricted-imports` forbids those files from importing
  old-path modules (`provider-plan-sync.service`, `addon-charges`, `term-ending`, `billing-term`,
  `checkout-quote` except pure helpers, `invoiceRenewalInTx`). Everything stays in `BillingModule`.
- **The bill is the checkout on the token path.** No `BillingCheckout` row is written under the
  flag; its CHECKs encode the Subscriptions model. Readers of `BillingCheckout` get a token branch
  that reads `SarohBill`.
- **At most one current token per business.** "Current" is a flag (`isCurrent`), not a status:
  during a replacement the old ACTIVE token and the new PENDING one coexist. A partial unique index
  enforces one current token, and another one setup in progress.
    - **Autopay state is derived**, never stored on `Subscription`: one pure function `autopayState`
      reads the current token, any setup in progress, the next bill and the renewal date.
    - When a new token is confirmed, it becomes current and the old one is marked for cancel, in one
      transaction (old flag off first, then new on). The cancel job then cancels it at Razorpay.
    - When a new token is rejected, or not confirmed within 24 h (after reading the token from
      Razorpay once), the new token fails and the **old token stays current**. If its max is below
      the next bill, the business sees "Approve a higher autopay limit" (R18a).
    - The old token is never cancelled at checkout confirm.
- **The change follows the money, not the token.** A mid-cycle change is applied on
  `payment.captured`, whatever the new token's state.
- **One capture function.** Checkout confirm, the webhook and reconcile all call
  `applyBillCaptureInTx`. A second call for the same payment is a no-op; a capture on a bill that is
  PAID by another payment, VOID, EXPIRED or LAPSED goes to DEC-164's refund. `payment.captured` and
  `order.paid` arrive with different event ids, so idempotence comes from the bill's status and the
  invoice's `chargeKey`, not the inbox.
- **Open renewals block changes.**
    - A mid-cycle checkout is refused while a renewal charge is in flight (CREATED to its outcome):
      "Your renewal is being collected; try again after ‹date›". So are Turn off autopay, Pay now and
      admin Cancel autopay and Send pay link (they say what is happening instead).
    - Opening a checkout voids an open renewal bill that has no charge yet.
    - The DEBIT claim re-checks the token (it must be current and ACTIVE, and its max must cover the
      amount), the cycle start and the bill status, in one guarded update.
    - These rules are race-free only under one lock: the advisory lock `billing-cycle:<organizationId>`
      (a new row in the `backend-jobs.md` registry), taken by checkout, the renewal freeze, PREPARE
      and confirm.
- **One lock order for every flow.** Take only what a flow needs, in this order, and never a
  provider call inside a transaction:
    1. `offer-payer:<organizationId>` advisory locks, sorted (via `holdPayerOffersInTx`), only where
       an offer or coupon is held or stamped;
    2. the coupon lock (`takeCouponPlaceInTx`);
    3. `billing-cycle:<organizationId>`;
    4. `Subscription` FOR UPDATE;
    5. `SarohBill` FOR UPDATE, sorted by id;
    6. `SarohBillAdjustment` (claimed by guarded update);
    7. `SarohCharge` FOR UPDATE;
    8. `SarohMandate`, sorted by id (FOR UPDATE only when `isCurrent` changes);
    9. the invoice sequence (inside `invoiceFromBillInTx`), always last, nothing slow after it.

    A webhook resolves the business with no locks first (charge by order id → bill → organization),
    then takes the locks in this order. A lock timeout in a webhook maps to a 5xx so Razorpay
    retries.

- **Renewal flow per method: the notice mode is an adapter input, decided by U15, repo evidence
  first.** The repo's D11 spike (`docs/patterns/backend-integrations.md`, `PRE_DEBIT_METHODS =
{UPI}`) says:
    - **UPI:** the order carries `notification` (`token_id`, `payment_after`);
      `/payments/create/recurring` on an order without it is refused. Razorpay refuses a UPI debit
      too soon after the notice (`PRE_DEBIT_LEAD_HOURS` in the repo).
    - **Card:** no `notification`; the bank sends the notice and Razorpay debits later.

    Razorpay's docs describe a coupled UPI flow and a 36h05m card rule. The adapter takes
    `notice: "ORDER" | "NONE"` per call from one constant, `TOKEN_NOTICE_MODE`, starting from the repo
    evidence. U15 tests both shapes on both methods and sets the constant in a one-line commit.
    `debitAfter` is stored per charge from what Razorpay returns. A card failure has no Razorpay
    retries, so it goes straight to payment due.

- **Bill to pay before the invoice.** A bill exists as Saroh data before payment. The GST tax
  invoice and its number are created only when payment is captured. The number series has no gaps.
- **Frozen means frozen.** A frozen bill is never recomputed; a changed catalogue, override,
  adjustment or profile voids it (`REFROZEN`) and freezes a new one, and only while it has no
  charge. `invoiceFromBillInTx` copies the frozen lines, totals and supply; it reads the profile
  only for name, address, email and phone. If the GSTIN or state changed after freeze it still
  issues as frozen and raises `saroh_bill_supply_changed`.
- **Pending changes are inputs, not writes.** A removal or downgrade is written as
  `pendingQuantity` / `pendingPlanId` and is an input to the renewal bill. The live plan and
  quantities change at the cycle's start (midnight IST), so limits never drop before the paid cycle
  ends.
- **Dates.** All cycle, offer and due dates are Asia/Kolkata calendar dates, on both editions.
    - The cycle end is the anchor day plus n months, clamped to the month's last day. The anchor day
      is stored, so the cycle never drifts (an anchor on the 31st gives February's last day, then the
      31st of March).
    - Credit is prorated by actual days, half-up, in paise or cents.
- **The offer lives in the edition, stamped per business.** An `offer` block in the catalogue
  edition holds the monthly and yearly offer price per plan, the add-on percent, the months and the
  last sign-up day. The offer's prices are read from the catalogue version of the business's own
  plan row, so a later publish can't take the offer away.
    - **Hold, then stamp.** The offer is claimed when the first bill is frozen, under the payer locks
      (R7a): the bill carries `holdsOfferId`. Confirm and the webhook only turn the hold into the
      stamp (`Subscription.offerId`, `offerEndsAt`). A hold dies with its bill (VOID, EXPIRED). After
      money is captured nothing is refused (DEC-068).
    - The stamp is written once and never cleared, not even by a move to Free. A business that comes
      back keeps its original offer end.
    - R7a's readers (`B/extras-launch.ts`, `B/same-payer.ts`) also read `Subscription.offerId` and
      open holds on `SarohBill`.
    - Under the switch, the plan-override launch offer and its #805 end email are not created. A spec
      asserts that a `TOKENS` business never gets such an override; `plan` overrides keep their
      other meaning (which plan) and the offer comes only from the stamp.
- **Reuse existing columns.** `Subscription.currentPeriodEnd` stays the renewal instant (cycle end at
  midnight IST); `status`, `paymentDueUntil`, `planId`, `pendingPlanId` keep their meaning, so
  entitlement, payment-due, change-timing and over-limit readers don't change. A coupon's stamped
  duration goes on `PricingCouponRedemption.endsAt`, not on `Subscription`. No "next renewal date"
  or "autopay state" column is added.
- **Reuse overrides.** Custom price and limits use the existing `price`/`limit` override kinds. One
  new table holds one-time admin adjustment lines.
- **The renewal bill is frozen at T-7 (T-30 yearly) for every collection**, not only pay-link bills,
  so the renewal reminder, R18a's warning and the bill to pay all read one frozen amount. The
  charge is still created at T-2.
- **Switch by collection kind.** The flag `SAROH_BILLING_TOKENS` picks the path for new checkouts
  only.
    - Renewals and webhooks follow the subscription's own `collection` (`SUBSCRIPTIONS` or `TOKENS`),
      set in the first payment's transaction. It is **nullable**: null means never paid on either
      path (most Free businesses).
    - `Subscription.provider` stays `RAZORPAY` and `providerSubscriptionId` stays null on `TOKENS`, so
      no old reader keyed on the subscription id matches a token business.
    - Only `B/tokens/collection.ts` reads the flag or the column (`collectionOf`,
      `tokensForNewCheckout`). Turning the flag off never strands a token-paid business.
    - Max visibility is catalogue data (`plan.hidden`), not a flag.
    - **The switch points**, each a one-line `if (collection === "TOKENS") return tokens.X(...)` in
      front of untouched old code, pinned by `B/tokens/seams.spec.ts` (it greps the call sites, so a
      new one fails until listed, and U12 has its checklist):

        | #   | Where                                                                                                                                                    | Token behaviour                                                                                                                     | Unit    |
        | --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------- |
        | 1   | `CheckoutService.quote/current/changePlan`                                                                                                               | delegate to `TokenCheckoutService` (`startOneOff` is not redirected: it also serves messaging top-ups, which are not bills)         | U7, U16 |
        | 2   | `CheckoutConfirmService.confirm`                                                                                                                         | a bill id goes to `B/tokens/token-confirm.ts`                                                                                       | U7      |
        | 3   | `AddonsService` buy and remove (and the Ask AI grants, DEC-220)                                                                                          | prepaid bill, or `pendingQuantity`; a granted pack writes no bill                                                                   | U7, U16 |
        | 4a  | `MovesApplyHandler` hourly sweep                                                                                                                         | skip `TOKENS` via `notTokensWhere()` (the cycle-start step applies pending changes)                                                 | U8      |
        | 4b  | `payment-due.ts` `closeOverduePayments`                                                                                                                  | skip `TOKENS` via `notTokensWhere()` (the token sweep lapses its own bills)                                                         | U8      |
        | 5   | `renewal-reminder.ts` `renewalTotalPaise`                                                                                                                | read the frozen renewal bill                                                                                                        | U8      |
        | 6   | `BillingWebhookService.handle`                                                                                                                           | bill and token branch first                                                                                                         | U9      |
        | 7   | `billing-reconcile.job.ts`                                                                                                                               | bills by order id                                                                                                                   | U9      |
        | 8   | `ProviderCancelHandler` and admin `endAutopay`                                                                                                           | token cancel                                                                                                                        | U9, U10 |
        | 9   | `business-closing.ts` (`DeletedBusinessBilling`)                                                                                                         | cancel the token, void open bills (R30)                                                                                             | U7      |
        | 10  | `profile-switch.ts`, `billing-profiles.service.ts` (`update`, the profile edit)                                                                          | a profile switch marks the token for cancel (another Razorpay customer); a state or GSTIN edit re-freezes open bills with no charge | U7      |
        | 11  | `billedByProvider` callers (`checkout-quote.ts`, `addons.service.ts`, `checkout.service.ts`, `profile-switch.ts`, `billing-profiles-account.service.ts`) | collection-aware                                                                                                                    | U5      |
        | 12  | `catalogue-writes.service.ts` publish                                                                                                                    | no `PricingProviderPlan` rows under the flag                                                                                        | U3      |
        | 13  | `addon-charges.ts` `queueAddonChargesInTx`                                                                                                               | never called for `TOKENS` (asserted)                                                                                                | U7      |

- **Provider fit, not bypass.** Tokens are an optional capability on `BillingProvider`
  (`readonly tokens?: BillingTokenCapability`), next to `plans`, `orders`, `refunds` and
  `reconcile`, so the webhook keeps resolving the provider through `BILLING_PROVIDER_FACTORY` and
  every db.spec keeps injecting `FakeBillingProviderFactory`. Cashfree has no `tokens`, so
  `tokensForNewCheckout` answers false for it.
- **Data sent to Razorpay.** The Razorpay customer is the billing profile's existing customer
  (DEC-167); the adapter never creates a second one. Order notes carry one opaque key,
  `saroh_bill` = the bill id; never `billingNotes()`. Webhooks are routed by the Razorpay
  `order_id`, stored **only on the charge row** (one bill can have several orders: autopay, then
  pay links), unique there; notes are only a cross-check.
- **Charge keys don't collide.** The order receipt is `sb_<billId>_<attempt>`, never the merchant
  `inv_<invoiceId>_<attempt>`, because both key spaces could share one Razorpay account.
- **Logs and alerts.** Log lines carry ids only (`billing_tokens_*`, `saroh_*` event names); never
  a VPA, phone, full token id or amount. Amounts go only in Needs-action notes. Alerts reach people
  through Needs-action rows, Health rows and alert emails to `SAROH_BILLING_ALERT_EMAILS` (R34). No
  log alerting exists, so a log line is only the trail.
- **Remove, don't park**, the Subscriptions path once production has switched.

Bill statuses: `OPEN`, `PAID`, `VOID` (with `voidReason`: `CHANGE_OPENED`, `REFROZEN`,
`PLAN_ENDED`), `EXPIRED` (a FIRST or CHANGE bill nobody paid), `LAPSED` (a renewal bill still
unpaid when payment due ran out). What the business sees for an open bill (`BILL_TO_PAY`,
`PAYMENT_FAILED`, `PAYMENT_DUE`) is derived by `billStanding` (U5).

---

## Implementation Units

### Phase A: records, terms and designs (no product code)

### U1. Record the decisions; start the terms notice; add the leak check

**Goal:** decisions are written down, the slow outside steps start now, and no real price can reach
the public repo.

**Requirements:** all (records), R4, R25.

**Dependencies:** none.

**Files:**

- `docs/architecture/DECISIONS.md` (DEC-283, behaviour only);
- this behaviour-only plan;
- the leak check extends the existing `scripts/check-private-terms.sh` (already run by
  `scripts/prepush.sh`) with the billing figures, so it fails when any of them appears in the
  staged diff. The list stays outside the repo (`$SAROH_PRIVATE_TERMS` or the owner's private
  list), and the check says it was skipped when the list is absent (CI). No second script;
- terms drafts (`terms.ts`, `refunds.ts`, `privacy.ts` wording), sent to the owner for acceptance.
  They cover prepaid cycles, credit on change, the launch offer, no refunds, autopay limits and the
  pay link, and that Razorpay stores payment tokens; also R28 (price-change notice), R30 (cancel)
  and R35 (a single-bill pay link anyone holding it can pay).

**Approach:**

- DEC-283 supersedes how DEC-093 and DEC-161 collect money, and the Razorpay Offer half of the
  launch offer. It keeps DEC-064, DEC-164, DEC-210, DEC-211, DEC-227 and DEC-239's yearly offer
  price. Re-read those DECs before writing, and say what is kept and what is superseded.
- The minus credit line is the owner's choice; the accountant's confirmation is recorded and blocks
  nothing.
- The policy-change email to users goes out once the terms are accepted, so the notice period runs
  while the build happens.

**Test scenarios:**

- The leak check fails on a staged line containing a listed private figure.
- The leak check passes when the private list is missing and prints that it was skipped.

**Verification:** the public files contain no price, limit, percentage or offer date.

### U2. Design the screens

**Goal:** the owner reviews the designs before code (R23).

**Requirements:** R11, R16, R18a, R18b, R21, R22, R23.

**Dependencies:** U1.

**Files:** the design project (`.dc.html` via DesignSync). One board each:

1. Settings › Plan.
2. Checkout for a mid-cycle change: credit line, new cycle, autopay approval only when the step
   rises.
3. "Your renewal is being collected".
4. Above the top step.
5. Global card, including the refusal while international cards are not active.
6. Bill to pay: the email, the signed-in Pay now (with "Pay and set up autopay") and the
   single-bill pay page without login (amount and business name only, R35).
7. The banners and notes in one order (below).
8. Admin › Business › Billing: also the offer stamp and end, collection, the add-on cycle, freeze
   time, `debitAfter`, and which R7a rule refused an offer.
9. Admin › Plans › Offer editor.
10. Custom price and limits.
11. Autopay being set up (paid, token not yet confirmed) and "this card can't be used for autopay".
12. Turn off autopay (says a bill to pay follows; to stop the plan, choose Free) next to Choose
    Free and Cancel (R30).
13. Downgrade: what will be paused (R33), with Undo of a scheduled change.
14. Offer ending line and email (R29); yearly checkout says what year two costs.
15. Above the top step: told before paying that later months come by pay link (R37).

**The one-message order.** Banners: only the first true one shows across the shell. Plan page note:
the first true one. Closing > payment failed > bill to pay > add-on bill to pay > approve a higher
limit > card expiring > set up autopay > renewal being collected > autopay being set up > scheduled
change > offer ending > plan ending / paused. "Checkout waiting for its payment" overrides all on
the Plan page. Banners are only: closing, payment failed, bill to pay, add-on bill to pay, approve a
higher limit, card expiring, plan ending / paused. The rest sit behind "How billing works".

**Approach:** house rules (one message at a time; read-first rows with a side sheet; shoot phone,
small phone and desk widths; publish each board when done; match design fidelity). Copy follows
`docs/patterns/saroh-product.md`.

**Test scenarios:** none (design). **Verification:** the owner signs off each board.

### Phase B: the engine

### U3. Catalogue: edition offer, Max, Global packs

**Goal:** the catalogue holds what `periodBill` needs, and admin can edit it.

**Requirements:** R6, R7, R9, R10, R12, R14, R20.

**Dependencies:** U1.

**Files:**

- `packages/pricing-catalog/src/schema.ts`:
    - an optional `offer` block per edition catalogue (`id`, per-plan `monthlyPaise` and
      `yearlyPaise`, `addonPercentOff`, `months`, `lastSignupDay`);
    - `autopay.stepsPaise` (the ladder, INR only) and `plan.autopayStepPaise`;
    - `plan.hidden` (Max hidden per database, switched by the owner in admin) and `plan.yearlyOff`
      (a plan sold monthly only);
    - helpers: `offerFor`, `offerPlanPaise`, `autopayStepsOf`, `planStepPaise`, `sellablePlans`;
- Max is a plan row plus its cells; Global packs are add-on rows of the Global catalogue with
  `plans` per plan (DEC-157 already allows it). Data only, no schema;
- `packages/pricing-catalog/src/seed.ts`, `catalog.fixture.ts` (sample figures only);
- `pricing/catalogue-writes.service.ts`: no `PricingProviderPlan` rows under the flag (switch
  point 12); `pricing/public-catalog.ts` and `pricing/catalogue.service.ts`: hidden plans are not
  shown or sold; `B/plans.service.ts` (`resolveCatalogue` returns `hidden`) and one old-path refusal
  in `B/checkout.service.ts`;
- `pricing/coupons.service.ts`, `pricing/dto.ts`: no Offer id needed under the flag;
- `apps/api.saroh.in/src/modules/feature-flags/flags.ts`: `SAROH_BILLING_TOKENS`, default off, with
  its metadata;
- admin `components/plans/offers/*` (new offer editor and autopay steps), `lib/pricing-types.ts`;
- tests: `packages/pricing-catalog/src/schema.test.ts`, `pricing/catalogue-writes.db.spec.ts`,
  `pricing/public-pricing.db.spec.ts`, `components/plans/offers/offers.test.tsx`,
  `e2e/tests/admin-plans.spec.ts`.

**Approach:** real figures are entered in admin only. Eligibility means the first paid checkout
falls on or before the last sign-up day. `plan.yearlyOfferPaise` (DEC-239) stays for the old path;
the token path reads the offer block's `yearlyPaise`. Coupon duration is stamped at capture by U4.

**Test scenarios:**

- The schema refuses an offer price above the regular price.
- No yearly offer price gives the catalogue's regular yearly price.
- A plan with `yearlyOff` has no yearly price and refuses a yearly offer price.
- A hidden plan is left out of the public catalogue and the picker, and existing businesses keep it.
- Autopay steps on a USD catalogue are refused; a plan step not on the ladder is refused.
- Publishing under the flag writes no provider plans.

**Verification:** admin can enter the India and Global offers (R7, R10) on development.

### U4. `periodBill`, the bill rows, capture and the one invoice writer

**Goal:** a pure, fully tested bill function; the code that loads its inputs, freezes, voids and
lapses bill rows; the one capture function; and one new writer that invoices a frozen bill. U7, U8,
U9 and U16 only orchestrate these.

**Requirements:** R1, R2, R2a, R3, R4, R5, R7, R7a, R8, R9, R10, R11, R12, R14, R16.

**Dependencies:** U3, U5, U17.

**Files:**

- new `B/bill-dates.ts` (IST days, anchor clamp, offer end) and `B/bill-dates.spec.ts`;
- new `B/period-bill.ts` and `B/period-bill.spec.ts` (pure);
- new `B/tokens/bill-inputs.ts` (`billInputsInTx`) and `bill-inputs.db.spec.ts`;
- new `B/tokens/bills.ts` (`freezeBillInTx`, `voidBillInTx`, `expireBillInTx`, `lapseBillInTx`)
  and `bills.db.spec.ts`;
- new `B/tokens/bill-capture.ts` (`applyBillCaptureInTx`) and `bill-capture.db.spec.ts`;
- `B/saroh-invoices.service.ts`: extract the number-and-insert tail of `recordInTx` into a private
  `writeInvoiceInTx` (move-only commit), then add `invoiceFromBillInTx`. The old
  `invoiceRenewalInTx` stays for the old path;
- `docs/patterns/backend-jobs.md`: the `billing-cycle:<organizationId>` lock row;
- R7a and coupon readers: `B/same-payer.ts`, `B/extras-launch.ts`, `B/coupon-checkout.ts` also see
  `Subscription.offerId` and OPEN `SarohBill` holds, so neither path double-dips;
- `B/billing-actions.ts` + `billing-action-words.ts`: `saroh_bill_amount_mismatch`,
  `saroh_bill_supply_changed`.
- **Not** moved onto `periodBill`: `B/checkout-quote.ts`, `B/offers.ts`, `B/extras-launch.ts`. They
  are the old path; U12 deletes them.

**Execution note:** test-first. The AE shapes below, in sample figures, are the first failing tests.

**Approach:** the new path is prepaid; `SubscriptionAddonCharge` is not written under the flag.
Amounts are integer paise or cents, rounded half-up. Tax goes through U17's `taxSarohBill`; Global
(EXPORT) has none. The credit reads the credited bill's stored `creditBasis`, supply and invoice
number, never the current catalogue. R7a eligibility is an input, decided under the payer locks by
`freezeBillInTx`, never inside `periodBill`. `applyBillCaptureInTx` applies everything in the
capture transaction, `invoiceFromBillInTx` last; it sets `collection`, plan, add-on quantities,
`anchorDay`, `currentPeriodEnd`, status, and clears payment due. Lowering changes wait for the cycle
start (U8). The invoice writer sets `periodStart`/`periodEnd` from the bill's cycle and
`chargeKey = bill:<billId>`.

**Test scenarios** (sample figures; named by shape):

- AE1: a full cycle with the offer: plan minus offer, GST, total.
- AE2: a pack on day 16 of 30 credits half the credited bill's basis, then GST on the net; the
  limit stays on the same step (no new setup).
- AE3: the renewal with the pack held.
- AE4: an upgrade mid-cycle to a plan with a higher step. A cycle starting the day before the offer
  end is discounted; the one after is not.
- AE5: the step covers the bill after the offer ends: an in-offer bill under one step whose
  post-offer bill crosses it gets the next step from the start. A bill above the top step has no
  autopay.
- AE6: Global fixed offer price, then regular, with no GST line. Global packs are not discounted.
- AE7: a yearly plan plus a pack after the offer's months: a one-month add-on bill, no discount, the
  yearly cycle unchanged. A pack bought inside the offer's months gets the add-on percent on add-on
  cycles starting before the offer end. A second pack mid add-on cycle credits unused days and
  restarts only the add-on cycle.
- The credit uses the stored basis, even after an admin custom price or a catalogue publish since.
- A CHANGE bill keeps the credited bill's supply after the profile's state changed; the next
  renewal bill takes the new state.
- Two freezes for one payer group at once: one offer hold; the other quotes the regular price.
- Two change checkouts crediting the same bill: the second is refused (`SarohBill_credited_once`).
- A profile state edit between freeze and capture: the invoice is issued as frozen, and
  `saroh_bill_supply_changed` is raised.
- A renewal bill voided by an abandoned checkout: the next freeze makes a new one for the same cycle
  start.
- `applyBillCaptureInTx` twice for one payment: one invoice. On a VOID bill: the DEC-164 refund
  claim, no invoice. Amount differs: `saroh_bill_amount_mismatch`, no invoice.
- Dates: a 31st anchor clamps to February's last day, then returns to the 31st; a leap-year
  February; a change just before and just after midnight IST lands on different days; USD credit
  rounds to cents, half-up.
- A total is never negative: an admin credit is capped, and the credit is capped at the pre-credit
  total.
- A `plan` override that carries the old launch offer does not stack with the edition offer.
- A typed coupon's stamped duration is not re-applied by a mid-cycle change.
- A downgrade or removal asked mid-cycle changes only the next cycle, with no credit line.
- `invoiceFromBillInTx` writes exactly the frozen lines and totals. A second call for the same bill
  writes nothing.

**Verification:** the existing quote and invoice specs still pass on the old path; the new path's
specs pass.

### U17. The credit line on the invoice

**Goal:** a minus line can be written, taxed and printed before U4 builds on it. Today
`SarohInvoiceLine_amounts_whole` forbids negative amounts, `SarohInvoice_sums` has no credit term,
`taxSarohLine`'s `whole()` silently turns a negative into 0, `gstPaise` throws on a negative, and
`recordInTx` re-derives the supply from the profile at issue time.

**Requirements:** R4, R11.

**Dependencies:** U1.

**Files:**

- `packages/database/prisma/schema.prisma` and one expand-only migration: `SarohInvoice.creditPaise`
  (default 0), `SarohInvoiceLine.kind` (default `CHARGE`) and `creditedInvoiceId`; the line amount
  CHECK widened per kind; `SarohInvoice_sums` gains the credit term; `SarohInvoice_source_known`
  gains `CHANGE` and `ADDON_CYCLE`;
- `B/saroh-invoice-terms.ts`: `taxSarohBill` (new), `SAROH_INVOICE_SOURCES`, `SAROH_LINE_KINDS`.
  `taxSarohLine` and `taxSarohLines` stay as they are for the old path;
- `B/saroh-invoice-paper.ts`: credit lines print with a minus sign and the credited invoice number;
- admin `components/billing/invoice-table.tsx` and `subscription-history.tsx`, if they sum or format
  lines themselves;
- tests: `B/saroh-invoice-terms.spec.ts`, `B/saroh-invoices.db.spec.ts` (CHECKs under
  `TEST_RLS=on`).

**Approach:** GST per line as today when a bill has no credit line; with one, GST on the net and the
credit line takes the difference, so the invoice still sums line by line. `periodBill` and the
writer call the same function, so the frozen total is the charged total is the invoice total.

**Test scenarios:**

- A bill with a credit line: invoice tax equals GST on the net; lines still sum to the totals.
- A negative CHARGE input throws; it never becomes 0.
- A full credit gives tax columns of 0, and the CHECKs hold.
- The paper shows the credit with a minus sign and the credited invoice number.
- Every existing invoice row passes the widened CHECKs.

**Verification:** the migration replays on an empty database and applies on a copy of dev's.

### U5. Data model

**Goal:** tables for tokens, charges, bills, adjustments and pending changes, and the few pure
readers every later unit uses.

**Requirements:** R11, R13–R19, R25, R35.

**Dependencies:** U1.

**Files:**

- `packages/database/prisma/schema.prisma`:
    - `SarohMandate` (the token): `isCurrent` flag with a partial unique (one current per
      organization) and one PENDING setup per organization; `setupOrderId`, `setupBillId`,
      `billingProfileId`, `startAt`, `maxAmountPaise`, `expiresAt`, `providerEventAt`,
      `setupExpiresAt`, `cancelRequestedAt`, `cancelReason`;
    - `SarohBill` (the frozen bill, and the checkout on the token path): `stream` (PLAN or ADDONS),
      `kind`, `status`, `collectBy`, `payLinkReason`, the frozen totals as columns with the invoice's
      sums CHECK, frozen supply, `bill` JSON, `cycleStart`/`cycleEnd` (IST dates, end exclusive),
      `anchorDay`, `creditedBillId`, `holdsOfferId`, `couponId`, `payBy`, `dueAt`, `expiresAt`,
      `payLinkHash`, `invoiceId`. **No order id**;
    - `SarohCharge` (one attempt to collect one bill): `key` = `sb_<billId>_<attempt>`,
      `providerOrderId` unique (the webhook routing key), `notificationStatus`, `debitAfter`, status;
    - `SarohBillAdjustment`: positive amount + `direction`, reason, audit event id, claimed bill;
    - **Partial uniques:** one live RENEWAL bill per organization, stream and cycle start; one open
      RENEWAL bill per stream; one open FIRST/CHANGE bill per organization; a paid bill credited at
      most once; one charge in flight per bill;
    - columns on existing tables: `Subscription.collection` (nullable), `anchorDay`, `offerId`,
      `offerEndsAt`, `offerStampedAt`, `addonAnchorDay`, `addonPeriodEnd`, `addonPaymentDueUntil`;
      `SubscriptionAddon.pendingQuantity`; `PricingCouponRedemption.endsAt`; `SarohInvoice.billId`;
    - RLS (`org_isolation`, ENABLE + FORCE) on every new table, and `rls-coverage.test.ts`;
- the migration, following `.agents/skills/saroh-migrations/SKILL.md`; partial indexes declared in
  `schema.prisma` with `where: raw(...)` and a `map:` name; backfill `collection = 'SUBSCRIPTIONS'`
  where `providerSubscriptionId` is set;
- `B/change-timing.ts`: `billedByProvider` collection-aware, with a spec per caller (switch point
  11), in the same release as the column;
- new `B/tokens/collection.ts` (`collectionOf`, `tokensForNewCheckout`), `B/tokens/bill-state.ts`
  (`BILL_STATUSES`, `assertBillTransition`, `billStanding`), `B/tokens/autopay-state.ts`
  (`autopayState`), `B/tokens/seams.spec.ts` (the switch-point list, empty to start);
- `apps/api.saroh.in/eslint.config.mjs`: the `no-restricted-imports` boundary for `B/tokens/**`,
  `B/period-bill.ts`, `B/bill-dates.ts`.

**Approach:** expand-only. Every column nullable or defaulted, so the older API image runs on it.
Before release, one read on the production database (check the host first: dev and prod share the
database name): the count of subscriptions with a provider subscription id; expected none.

**Test scenarios:**

- A second live RENEWAL bill for the same organization, stream and cycle start is refused; one for
  a VOID bill's cycle start is accepted.
- A FIRST and a CHANGE bill on the same day are both accepted.
- A second current token for one organization is refused; an old ACTIVE and a new PENDING coexist.
- A second charge in flight on one bill is refused; a reused key finds the existing row.
- A paid bill credited twice is refused.
- `billedByProvider` is true for a live `TOKENS` subscription and unchanged for every old case.
- `collectionOf` answers null for a never-paid business.
- `autopayState` and `billStanding` cover every state.
- The new tables are covered by RLS.

**Verification:** `db:verify:replay` on an empty database; the integration suite with
`TEST_RLS=on`; the migration applies on a copy of dev's database; the old-path specs are untouched.

### Phase C: collection

### U6. Razorpay token adapter for Saroh billing

**Goal:** autopay setup with its first payment, renewal charges per method, token read and cancel,
and one-time orders, all on Saroh's platform keys.

**Requirements:** R13, R14, R15, R17, R19.

**Dependencies:** U5.

**Files:**

- `P/providers/razorpay-mandates.ts` and `P/providers/provider.port.ts`: additive inputs only, with
  defaults that keep merchant behaviour byte-identical (`startAt` → `token.start_time`,
  `providerCustomerId` to skip `POST /customers`, `notice` to override `PRE_DEBIT_METHODS`,
  `notesKey`). One commit; the merchant specs run unchanged;
- `B/providers/billing-provider.port.ts`: the optional `tokens?: BillingTokenCapability` and its
  types;
- `B/providers/platform-secrets.ts`: `platformRazorpayCredentials()` (still the one place platform
  keys are read);
- new `B/providers/razorpay-tokens.ts` (`SarohRazorpayTokens`, `TOKEN_NOTICE_MODE`,
  `billChargeKey`), wrapping `RazorpayMandates` by composition;
- `B/providers/razorpay.provider.ts`: `readonly tokens`, wired but unreachable without the flag;
- new `B/providers/fake-tokens.ts` (`FakeBillingTokens`), wrapping the mandate half of
  `P/providers/fake.provider.ts`'s `FakeMerchantProvider`; `B/providers/fake.provider.ts` exposes
  it as `tokens`;
- `B/providers/razorpay-tokens.spec.ts`, `B/providers/fake-tokens.spec.ts`.

**Approach:**

- The adapter checks `SAROH_BILLING_TOKENS` on setup, one-time orders and charges, never
  `RAZORPAY_AUTOPAY`, and checks it before reading keys. Read, cancel and LOOK never wait on the
  flag, so turning it off never strands a token.
- The setup order: method UPI or card; token max = the step; frequency monthly; `start_time` = the
  first renewal date (R17); amount = the bill.
- The Razorpay customer is the billing profile's existing `cust_…` (DEC-167). A contact number is
  required for card recurring: refused before any call.
- One-time and pay-link orders go through the same capability (`createBillOrder`), never
  `orders.createOrder` (whose `billingNotes()` carries PII). Notes are `{ saroh_bill: <billId> }`
  only; the receipt is `sb_<billId>_<attempt>`.
- The notice mode comes from `TOKEN_NOTICE_MODE` (UPI `ORDER`, card `NONE` from the repo's
  evidence) until U15 settles it.
- Every call goes through `providerCallSignal()` (15 s). Errors: `MandateCallError` REFUSED or
  UNKNOWN becomes `BillingProviderError`; NOT_YET is a result, not an error; "Amount exceeds
  maximum amount allowed" is REFUSED with `aboveLimit`.

**Test scenarios:**

- The setup body has method, max, frequency monthly, `start_time`, the bill amount, the existing
  customer id, and INR only.
- A card setup with no contact is refused before any call.
- A renewal order carries `notification` exactly when `TOKEN_NOTICE_MODE` says ORDER for its method.
- A charge above the token's max is refused locally (ABOVE_LIMIT).
- Razorpay's "Amount exceeds maximum amount allowed" maps to refused with `aboveLimit`.
- USD never reaches a token call; it takes `createBillOrder`.
- Order notes have exactly the key `saroh_bill`; the receipt starts `sb_`.
- A 429 is UNKNOWN; a timeout leaves the outcome UNKNOWN, and `findCharge` resolves it.
- Cancel is read-first and idempotent.
- The merchant flag being off does not block Saroh's adapter, and the other way round; the merchant
  mandate specs pass unchanged.

**Verification:** the unit specs pass.

### U15. Test-mode spike: confirm setup and cycle behaviour before checkout is built

**Goal:** settle, on Razorpay test mode, what U7's flow relies on.

**Requirements:** R15, R17.

**Dependencies:** U6.

**Files:** `B/providers/razorpay-tokens.testmode.spec.ts` (run by hand, guarded as in U13), and a
private results note.

**Approach:** in test mode, check card now and UPI once UPI Autopay is on:

- a setup whose first payment is a full bill;
- `start_time` in the future;
- a renewal at the very start of the token's first cycle;
- whether the setup payment counts as a cycle's debit;
- the retry count per method;
- **the notice mode**, both shapes on both methods: an order with `notification` and one without,
  then `/payments/create/recurring`. Record which is accepted and the lead time Razorpay enforces,
  and set `TOKEN_NOTICE_MODE` and the `debitAfter` rule from it in a one-line follow-up commit;
- **a renewal after a cycle restart:** a mid-cycle change paid once moves the renewal date, but the
  token's `start_time` stays. Check a debit on the new date succeeds and that no order lands on a
  token cycle's last day.

The production gate is this spike: a renewal debit on a token whose `start_time` is the first
renewal date succeeds, and so does the next one a month later.

**Test scenarios:** the spike's results are recorded. If any result breaks R17, return to the owner
before U7.

**Verification:** the results note exists and U7's flow matches it.

### U7. Autopay checkout: new plan and mid-cycle changes (India)

**Goal:** new plan, packs, seats and upgrades on monthly India plans, priced by `periodBill`, with a
new setup only when the step rises (R15).

**Requirements:** R1, R2, R7a, R12, R13, R14, R15.

**Dependencies:** U4, U6, U15.

**Files:**

- move-only first commit: the private helpers both paths need (`billingCustomer`, `handoff`,
  `partyFor`, `assertMayChangeProfile`, `dropOpenCheckout`) out of `B/checkout.service.ts` into new
  `B/checkout-party.ts`, so `TokenCheckoutService` never injects `CheckoutService`;
- new `B/tokens/token-checkout.service.ts` (`TokenCheckoutService`: quote, start, change) and
  `B/tokens/token-confirm.ts`; DTOs in `B/tokens/dto.ts` (no amount fields; a spec asserts it);
- switch points 1, 2, 3, 9, 10, 13: `B/checkout.service.ts`, `B/checkout-confirm.service.ts`,
  `B/addons.service.ts`, `B/business-closing.ts`, `B/profile-switch.ts`,
  `B/billing-profiles-account.service.ts`, `B/addon-charges.ts`;
- `B/coupon-checkout.ts`;
- `apps/app.saroh.in/lib/saroh-billing/plan-checkout.ts`, `razorpay-window.ts`;
- tests: `B/tokens/token-checkout.db.spec.ts`, `B/checkout.db.spec.ts` (flag-on cases),
  `B/billing-safety.db.spec.ts`, `plan-limits-hardening.db.spec.ts` cases ported to the flag-on
  path, `B/tokens/seams.spec.ts` entries.

**Approach:**

- `freezeBillInTx` (U4) freezes the bill and holds the offer under the lock order, then the order is
  made between transactions (`createSetup` or `createBillOrder`).
- On confirm (read without waiting for the webhook): verify the Razorpay signature; fetch the
  payment from Razorpay; check that the order id is the bill's charge's, the organization is the
  caller's, the payment is captured, and the amount and currency equal the frozen total. Then call
  `applyBillCaptureInTx`. A mismatch raises `saroh_bill_amount_mismatch` there.
- A zero-total bill (credit and an admin credit covering it all) is applied without an order.
- Refuse a change while a renewal charge is in flight; void an open renewal bill that has no charge.
- In PaymentDue, offer the change only after the open bill is paid.
- With autopay off or paused, hand over to U16 (one-time).
- A change that takes the bill above the top step (R37): one-time payment now, told first that
  later months come by pay link; the existing token is cancelled (`ABOVE_TOP_STEP`), and "Set up
  autopay" shows again when a later bill falls under the top step.
- Removals and downgrades write pending changes (`pendingQuantity`, `pendingPlanId`) and charge
  nothing. Asked while an open renewal bill has no charge, they re-freeze it; after a charge exists
  they land on the cycle after, and the words say so.
- Cancel (R30): pending Free, the current token cancelled at once (`cancelReason` `CUSTOMER`).
  Choosing Free while in PaymentDue voids the open bill (`PLAN_ENDED`) and moves to Free now.
- A billing-profile switch (another Razorpay customer) marks the current token for cancel
  (`PROFILE_SWITCHED`) and autopay is off until set up again. A state or GSTIN edit re-freezes open
  bills that have no charge.
- Business details are required first (DEC-068); a card needs a phone before the order.
- No trials on the token path; the launch offer replaces them. A first checkout may choose "Pay each
  month by link".

**Test scenarios:**

- Free → Grow on UPI: setup at the plan's step with the first bill. On capture: plan active, cycle
  from today, invoice equal to the frozen bill.
- AE2: a pack within the current step: a one-time payment, no new setup, the cycle restarts, and
  the current token renews from the new date.
- AE4: an upgrade to a higher-step plan: a new setup at the higher step; the old token stays
  current until the new one is confirmed.
- A profile switch on a `TOKENS` business: the token is marked for cancel and autopay is off.
- Cancel: the token is cancelled at once; the plan runs to the cycle's end; packs end with it.
- A pack taking the bill above the top step: paid once now; the next renewal is a bill to pay.
- A second business of the same owner gets no offer. The same GSTIN under another owner gets no
  offer. Two checkouts side by side give only one stamp.
- Confirm with another bill's payment id is refused. Confirm for another organization's bill is
  refused.
- A catalogue publish between quote and payment still invoices the quoted, frozen bill.
- A change is refused while a renewal charge is in flight. An open renewal bill with no charge is
  voided by the checkout.
- In PaymentDue, a change is offered only after the open bill is paid.
- The payment is captured but the confirm transaction fails: it is matched later by webhook or
  reconcile, once.
- A downgrade mid-cycle: nothing charged, a pending change, the token kept.

**Verification:** with the flag on, against the fake provider, every autopay checkout kind completes
and invoices equal frozen bills.

### U16. One-time checkout and "Set up autopay"

**Goal:** yearly plans, bills above the top step, autopay off, Global, and setting up autopay with
nothing owed.

**Requirements:** R2a, R9, R13, R16, R18, R19, R21.

**Dependencies:** U4, U6, U7.

**Files:**

- `B/tokens/token-checkout.service.ts` (one-time kinds, `setUpAutopay`), behind switch points 1 and
  3 in `B/checkout.service.ts` and `B/addons.service.ts` (yearly packs on their own monthly add-on
  cycle; replaces `restOfYearLine` on the token path only);
- "Set up autopay" with DEC-064's small check: the check is a setup with no bill
  (`SarohMandate.setupBillId` null), refunded through `B/billing-refunds.ts` and the double-charge
  refund job, never `P/authorisation-check.ts` (merchant tables);
- tests: `B/checkout-global.db.spec.ts`, `B/tokens/token-checkout.db.spec.ts` (one-time cases).

**Approach:**

- Same freeze and confirm path as U7.
- Yearly mid-cycle changes follow R2a. A yearly PLAN bill carries no add-on lines; packs on a yearly
  plan are always an ADDONS-stream bill, so buying a yearly plan with packs is two bills, paid in
  one visit one after the other.
- Monthly → yearly: the yearly price now minus credit for the monthly cycle's unused days (whole
  basis), a new year from today, the monthly token cancelled `PLAN_ENDED`, held packs to their own
  add-on cycle from today.
- Year's end with packs on an add-on cycle: the add-on cycle keeps its own anchor; the move to
  monthly is one merged monthly RENEWAL with the packs and credit for the add-on cycle's unused
  days; the add-on token stays if its max covers the bill, else R18a's banner.
- The add-on token's step covers the add-on bill and is never below the plan's step.
- "Set up autopay" sets the step from the next bill. The open bill to pay that has no charge is
  re-frozen for autopay when the new token's `token.confirmed` arrives (U9), not at setup.
- Yearly checkout says what year two costs.
- Global checkout is refused with designed words while international cards are not active.
- A failed one-time, pay-link or setup payment never opens payment due.

**Test scenarios:**

- Yearly Grow at its offer: a one-time order of the frozen yearly bill, no token.
- AE7: a yearly plan plus a first pack: a monthly add-on cycle starts that day, with an autopay
  setup at the add-on step (or a pay link). The year's end is unchanged.
- A bill above the top step: a one-time order, marked "no autopay".
- Global Pro in its offer: a one-time USD order, card only.
- Autopay off plus a pack: a one-time payment, autopay stays off.
- "Set up autopay" with nothing owed: the check is refunded, and the token gets the step from the
  next bill.

**Verification:** every one-time kind completes against the fake provider.

### U8. Renewal job and the bill to pay

**Goal:** each cycle renews by autopay, or by bill and pay link with DEC-210's grace.

**Requirements:** R3, R16, R17, R18, R18a, R18b, R19, R29, R31, R38.

**Dependencies:** U4, U6, U7, U16.

**Files:**

- new `B/tokens/renewal.job.ts` (`billing.renewal.sweep`, hourly self-rescheduling chain: freeze,
  the cycle-start step, payment-due opening), `B/tokens/renewal-charge.job.ts`
  (`billing.renewal.charge`, PREPARE / DEBIT / LOOK; retry and wait constants from
  `S/charge-job.ts`, a leaf), `B/tokens/renewal-warnings.job.ts` (`billing.renewal.warnings`,
  daily); all registered in `BillingModule.onModuleInit` and the `chainCheck` interval in the
  commit that first enqueues them;
- switch points 4a, 4b and 5: `B/moves-apply.handler.ts`, `B/payment-due.ts`,
  `B/renewal-reminder.ts`;
- `B/payment-due.ts` (reuse `openMonthDueInTx`, `PAYMENT_DUE_DAYS`; never a second grace rule);
- emails in `B/billing-emails.ts`, `B/billing-email.job.ts`;
- the API side of Pay now: `B/tokens/next-bill.ts` (`nextBillOf`), `B/tokens/bills.controller.ts`
  (next bill, bills, Pay now, Turn off autopay; `PayBillDto { setUpAutopay?, method? }` pays a bill
  and sets up autopay in one step), `B/tokens/public-pay.controller.ts` (the single-bill pay link)
  and `B/tokens/dto.ts`;
- `apps/api.saroh.in/src/modules/feature-flags/flags.ts`: `SAROH_BILLING_TOKEN_CHARGES` (group
  `safety`, with its `FLAG_METADATA`);
- `B/billing-actions.ts` + `apps/admin.saroh.in/lib/billing-action-words.ts`:
  `saroh_charge_outcome_unknown`;
- `B/tokens/renewal.db.spec.ts`.

**Approach:**

- Every hour, take `TOKENS` subscriptions (each stream) whose renewal is within T-7 (T-30 for a
  yearly PLAN stream) and that have no live bill for that cycle. Under
  `billing-cycle:<organizationId>`, freeze the RENEWAL bill with pending changes as inputs. Read the
  current token from Razorpay first (it may have been resumed or its card refreshed in the UPI app)
  and choose `collectBy` from `autopayState`.
- AUTOPAY: a CREATED charge in the same transaction; PREPARE runs at T-2; DEBIT after
  `debitAfter`. Both re-check `SAROH_BILLING_TOKEN_CHARGES` (R38): off turns the bill into a bill to
  pay with `payLinkReason` `KILL_SWITCH`. Razorpay's own retries stay off until U15 settles them.
- PAY_LINK: the bill to pay opens at once (`payBy` = the renewal date, `dueAt` = the renewal date
  plus DEC-210's grace), with its email and single-bill link; the link is emailed again on the
  renewal date. Payment due (`PAST_DUE`, `paymentDueUntil`) opens only if it is still unpaid then.
- A final failure: payment due from the failure, `dueAt` = the failure plus DEC-210's grace.
- The cycle-start step (midnight IST on `cycleStart`): applies `pendingQuantity` and
  `pendingPlanId` to the live columns, as `moves-apply.handler.ts` does for `pendingFrom`.
- Lapse: an unpaid bill past `dueAt` → `LAPSED`, the plan to Free (or, on the ADDONS stream, only
  the packs lapse, through `addonPaymentDueUntil`), the token cancelled (`PLAN_ENDED`).
- Daily warnings: R18a when the frozen bill is above the token's max (at freeze); R18b ahead of
  renewal, reading the token's expiry from Razorpay, not the stored one; R29 offer ending shortly
  before the first full-price cycle; the payment-due reminder shortly before `dueAt`.
- An admin charge or custom price saved after the freeze that would push the bill above the token
  applies from the cycle after (admin is told before saving), so R18a's warning always comes from
  the freeze.
- Dispute lost (R31): the paid bill's cycle becomes a payment due with DEC-210's grace. A partly
  lost dispute goes to an operator.
- **Emails:** bill to pay in three variants (no autopay / autopay failed / add-ons only); the
  renewal reminder in two variants (autopay will pay "from ‹date›" / bill to pay); payment due
  reminder; approve a higher limit; card expiring; offer ending; autopay turned off (by the
  business); AUTOPAY_ENDED reworded for tokens ("the plan continues; you'll get a bill to pay").
  Recipients stay `billingRecipients` (members with `billing:manage`).
- Logs: `saroh_renewal_sweep picked=… billed=… charged=… payLink=… skipped=… ms=…` and the stuck
  lines (`saroh_charge_stuck`, `saroh_charge_notice_late`, `saroh_charge_debit_after_renewal`,
  `saroh_charge_claim_refused`), ids only.

**Test scenarios:**

- AE3: a renewal with a held pack. The order's notice follows `TOKEN_NOTICE_MODE` per method; the
  debit waits for `debitAfter`; the invoice on capture.
- Autopay off: the bill to pay opens at T-7 with no "failed" words; paid on time, no payment due
  ever opens. Unpaid on the renewal date: payment due, DEC-210's grace, then Free.
- A yearly renewal by link: the bill opens at T-30.
- A pending downgrade: limits unchanged until `cycleStart`, then lowered.
- The charges flag off: no order is created; a bill to pay instead.
- An UNKNOWN charge: no bill-to-pay email and no payment due until LOOK resolves it.
- A final `payment.failed`: the same as autopay off, from that moment.
- A paused token: no charge, bill and link instead.
- The offer ends mid-cycle (AE4 shape).
- A pending downgrade to Free: no bill, the plan ends, the token is cancelled.
- Unpaid to Free: the bill is LAPSED and the token is cancelled.
- The job runs twice: one bill, one charge.
- An admin charge pushes the bill above the token's max: the warning goes out at the freeze; at
  renewal, bill and link.
- A card expiring before renewal: the warning goes out ahead of renewal.
- Global: always bill and link.
- A yearly plan's add-on cycle renews monthly on its own date. Unpaid after DEC-210's grace, only
  the packs lapse; the yearly plan stays.
- Paid by link after a failed autopay: the anchor is unchanged, and the token stays current.
- A business on the `SUBSCRIPTIONS` collection is never picked.

**Verification:** the dev "run renewal now" tool (U13) walks each case locally.

### U9. Webhooks, reconcile and token lifecycle

**Goal:** Razorpay events move bills, tokens and invoices correctly and idempotently.

**Requirements:** R4, R15, R17, R18.

**Dependencies:** U6, U7, U8.

**Files:**

- `B/providers/billing-provider.port.ts` (`ParsedBillingEvent.providerOrderId` from
  `payment.entity.order_id`, `token?`, `notification?`), `B/providers/razorpay.provider.ts` (event
  mapping; every new event is IGNORED for the old `onSubscription`):
    - token: `token.confirmed`, `token.rejected`, `token.paused`, `token.cancelled`;
    - notice: `order.notification.delivered`, `order.notification.failed`;
    - payment: `payment.captured`, `payment.failed`, `order.paid`;
    - refunds and disputes, as today;
- switch point 6: `B/billing-webhook.service.ts` routes by charge order id or token first, before
  the subscription and checkout lookups; and logs `billing_webhook_signature_failed
provider=… reason=bad|missing_secret` (WARN; ERROR for a missing secret) before the 401, with a
  windowed counter as `messaging/whatsapp-signin-health.ts` does;
- new `B/tokens/token-events.ts` (`applyTokenEventInTx`, notice events),
  `B/tokens/token-cancel.job.ts` (`billing.token.cancel`, the `billing.provider.cancel` back-off
  shape) and the delayed `billing.token.expire` queued at setup (24 h);
- switch points 7 and 8: `B/billing-reconcile.job.ts` with new `B/tokens/bill-reconcile.ts` (recent
  bills' order ids), `ProviderCancelHandler`; `B/providers/razorpay-reconcile.ts`,
  `B/double-charge.ts`;
- `B/billing-actions.ts` + `billing-action-words.ts`: `saroh_bill_order_mismatch`,
  `saroh_token_cancel_stuck`, `saroh_token_cancel_given_up`;
- emails: DOUBLE_CHARGE_REFUNDED gets a variant for a refund of a voided bill ("this bill was
  replaced by your plan change"); disputes per R31;
- tests: `B/tokens/token-events.db.spec.ts`, `B/billing-webhook.service.spec.ts`,
  `B/billing-reconcile.db.spec.ts`, `B/billing-safety.db.spec.ts`, `B/saroh-invoices.db.spec.ts`.

**Approach:**

- Reuse the inbox: dedupe on the provider event id, plus entity id and event type, with raw-body
  HMAC. Idempotence of payment effects comes from `applyBillCaptureInTx`, not the inbox.
- Look up the charge by its stored Razorpay order id, then the bill. A setup order with no charge is
  DEC-064's check (`SarohMandate.setupOrderId`): refunded. Notes are a cross-check only; a
  disagreement raises `saroh_bill_order_mismatch` and applies nothing.
- Token events apply only when newer than the token's `providerEventAt`. Cancelled is terminal.
- `token.confirmed` for a new token: in one transaction the old token's `isCurrent` goes off
  (`cancelRequestedAt`, `REPLACED`), then the new one's on; the cancel job is enqueued.
- `token.rejected`, or the 24 h expiry job finding it still unconfirmed after reading it from
  Razorpay: the new token FAILED, the old one stays current.
- `token.paused` / `token.cancelled`: autopay off; the next renewal is a bill to pay.
- `order.notification.failed`: no debit; the bill becomes a bill to pay (`NOTICE_FAILED`).
- A capture on a VOID, EXPIRED or LAPSED bill, or a second capture, goes to the DEC-164 refund. Any
  other amount mismatch raises `saroh_bill_amount_mismatch`, with no invoice.
- Reconcile resolves a lost capture once, and runs before any bill-to-pay email or payment due would
  be declared for that charge.

**Test scenarios:**

- `payment.captured` for a renewal: the invoice is exactly the frozen bill, including any minus
  credit line, and the cycle advances.
- The same event twice: one invoice.
- A payment whose notes name another organization's bill is not applied there.
- A stale `token.confirmed` after `token.cancelled` is ignored.
- `token.paused` and `token.cancelled`: autopay off, and the next renewal is bill and link.
- `token.rejected` after the setup payment was captured: the change stands, the new token fails,
  the old token stays current (never cancelled), and the business sees "Approve a higher autopay
  limit" if its max is below the next bill.
- A replay of `token.confirmed` changes nothing.
- A capture on a bill voided by a mid-cycle change: refunded automatically (DEC-164), with the
  voided-bill email words.
- `order.notification.failed`: no debit; a bill to pay.
- A bad signature or a missing secret is refused, and the named WARN line and counter move.
- `payment.captured` and `order.paid` for one order: one invoice.
- Reconcile applies a captured payment whose webhook was lost, once.

**Verification:** every event kind applies once under replay.

### Phase D: screens, tests, rollout

### U10. Admin: billing per business, offer editor, custom prices

**Goal:** the U2 screens, working.

**Requirements:** R6, R11, R16, R22.

**Dependencies:** U2, U3, U5, U9.

**Files:**

- `apps/admin.saroh.in/components/billing/*`, `components/plans/offers/*` (remove the Razorpay Offer
  id field), `lib/billing-action-words.ts`;
- the API admin endpoints, extending `apps/api.saroh.in/src/modules/admin/admin-billing-controls.
{controller,service,dto}.ts` plus new `admin-bill-adjustments.ts`, each with a declared staff
  permission (`@RequireAdminPermission(SarohBillingAct)`, `apps/admin.saroh.in/AGENTS.md`,
  `backend-auth-and-access.md`). The existing `endAutopay` is branched by collection (switch point
  8), not duplicated;
- tests: `e2e/tests/admin-billing.spec.ts`, `admin-plans.spec.ts`, controller specs.

**Approach:**

- Money actions write their `AdminAuditEvent` in the same transaction (with its `idempotencyKey`):
  actor, target, before and after, reason, client address.
- They are refused when the actor is a member of the target organization: one helper,
  `assertNotOwnBusiness`, used by every money action.
- "Add credit or charge" writes a `SarohBillAdjustment`. If an open renewal bill has no charge it is
  re-frozen to include it; if a charge is in flight it waits for the following bill and the response
  says so. The business sees a fixed line label ("Credit from Saroh" / "Charge from Saroh"); the
  reason stays in admin.
- "Send pay link" re-sends the open bill's email and link: audited, rate-limited per bill, and it
  never moves the due date.
- "Cancel autopay" and "Send pay link" are refused while a charge is in flight.
- "Suggest yearly" is an admin-only hint for bills above the top step, except a plan not sold yearly.
- A custom price that raises the bill follows R28's notice; a lower one applies from the next cycle.
  Admin `setPrice` (reached from `setPriceOverride`) gets a `TOKENS` branch: it sets
  `EntitlementOverride.startsAt` (next cycle, or after the notice for a rise) and re-freezes an open
  renewal bill from that date that has no charge.

**Test scenarios:**

- A credit with a reason appears on the next bill and in the audit log.
- A credit above the next bill's pre-credit total is refused.
- Staff who are members of the business are refused.
- A non-admin is refused by the API.
- A custom price and limits affect only that business, from the next cycle.
- Cancel autopay turns autopay off; the next renewal is bill and link.
- The offer editor saves the India and Global offers, and the pricing page reads them.

**Verification:** the admin e2e specs pass on desk and phone.

### U11. App: Settings › Plan, checkout screens, pricing page (#1505)

**Goal:** what the business sees matches the designs, and the pricing page tells the truth.

**Requirements:** R7, R10, R18, R18a, R18b, R20, R21, R24, R27, R29, R33, R35, R36, R37.

**Dependencies:** U2, U7, U8, U16.

**Files:**

- `apps/app.saroh.in/lib/saroh-billing/*` (`plan-status.ts` `RANK` and `plan-view.ts` redone for the
  one-message order in U2; `billingRules()` / "How billing works" branches on collection); the
  Settings › Plan route; `components/billing/payment-due-banner.tsx` and
  `components/shared/shell/app-shell.tsx` (banner words branch on why: bill to pay vs payment
  failed; one banner at a time);
- the single-bill pay page without login (R35): a public route that takes the link token, shows only
  the amount and the business name, and pays only that bill;
- the pricing page from #1505 (rebased), updated for the offer line, struck pack prices, the Max
  column (development only) and Global's fixed offer prices;
- tests: `e2e/tests/plan-billing.spec.ts`, `plan-ending.spec.ts`, `global-plan-billing.spec.ts`,
  pricing specs, and unit tests beside each lib file.

**Approach:**

- The next bill comes from the API; the app never works money out.
- Every billing route is scoped to the session's organization and limited to billing roles.
- The emailed link opens the single-bill pay page, which works without signing in. It is
  unguessable (only its hash is stored, `SarohBill.payLinkHash`), shows the amount and the business
  name only, pays only that bill, and expires on the bill's `dueAt`. Signed-in members also get Pay
  now in Settings › Plan, with "Pay and set up autopay".
- The pay page re-checks the bill at order time: paid ("This bill is paid"), or a charge in flight
  ("Your autopay is collecting this bill").
- Copy: R27's setup line; the reminder and UPI words say "from ‹date›", not "on"; "Turn off autopay"
  says a bill to pay follows; the card "can't be used for autopay" words; R36's refusal line.
- Claims follow `saroh-product.md`, with no internal limits on marketing pages.

**Test scenarios:**

- Settings › Plan shows the next bill line by line, autopay (method, limit, Turn off), and invoices.
- A due bill shows Pay now with the bill's amount.
- Another organization's bill id gives 404. A Member gets 403 on Turn off and Set up.
- The mid-cycle checkout shows the credit line, the new cycle and the next autopay, as frozen.
- The banners show in the U2 order, one at a time; a business paying on time by link never sees
  "payment failed" words.
- The single-bill pay page: pays without a session; an expired or paid link says so; another bill's
  link token never pays this bill; it shows nothing but the amount and the business name.
- Production hides Max; development shows it.
- Global shows Pro struck down to the offer price, and Grow with no strike.
- No page shows a price that checkout would not charge.

**Verification:** the visual pass at phone, small phone and desk widths on development; the browser
specs pass on desk and phone.

### U13. Test-mode suite and dev tools

**Goal:** prove real Razorpay behaviour, end to end, before production.

**Requirements:** R25.

**Dependencies:** U6, U9.

**Files:**

- extend `B/providers/razorpay-tokens.testmode.spec.ts` (from U15);
- new `apps/api.saroh.in/src/modules/admin/dev-renewal.controller.ts` ("run this business's renewal
  now", with an optional "as of" time so a card wait or a lapse after DEC-210's grace needs no real
  waiting);
- `apps/api.saroh.in/src/env.ts`: `SAROH_BILLING_DEV_TOOLS` (`on` | `off`, optional);
- `docs/architecture/LOCAL_DEV.md`, `docs/architecture/ENVIRONMENT.md`,
  `apps/api.saroh.in/.env.example`.

**Approach:**

- The suite uses separate env names (`SAROH_RAZORPAY_TEST_KEY_ID`, `SAROH_RAZORPAY_TEST_KEY_SECRET`,
  `SAROH_RAZORPAY_TEST_WEBHOOK_SECRET`), local only, resolved at runtime per `devops-secrets.md`;
  never in CI or on a host. It asserts the key id starts with `rzp_test_` before any call. Error
  output is redacted. No captured payloads are committed; fixtures are hand-written with
  example.com data.
- The dev API runs with `NODE_ENV=production`, so the dev tool can't key on it. It is put in the
  module's `controllers` only when `SAROH_BILLING_DEV_TOOLS === "on"` (an allowlist: unset hides
  it), read through `env.ts`, and it also refuses unless the key is `rzp_test_`. It needs a staff
  permission and writes an audit row. Production leaves the variable unset.
- The suite also sends one webhook with a wrong secret and one "send test webhook".

**Test scenarios:**

- Card: setup, confirmed, renewal captured, and webhooks match U9.
- UPI (once enabled): setup with a full first payment, a renewal in the notice mode U15 recorded,
  and the notice and retries as recorded.
- A debit above the max is refused with the documented error.
- Cancel produces `token.cancelled`.
- With `SAROH_BILLING_DEV_TOOLS` unset the dev route returns 404; `on` with a live key it is
  refused.
- A wrong-secret webhook is a 401 and moves the signature counter.

**Verification:** the suite passes in test mode, then the owner walks development.

### U14. Rollout, health and claims

**Goal:** switch production safely and make every public word true.

**Requirements:** R24, R25, R32, R34, R38, R39.

**Dependencies:** U10, U11, U13.

**Files:**

- flags: none new here (`SAROH_BILLING_TOKENS` came in U3, `SAROH_BILLING_TOKEN_CHARGES` in U8);
- `apps/api.saroh.in/src/modules/admin/admin-health.service.ts` and its spec: Health rows
  `saroh-renewals`, `saroh-autopay`, `saroh-payment-due`, `saroh-money`, `saroh-billing-keys` (the
  key's **mode** from its prefix, never the value; `failed` on test keys where
  `POSTHOG_ENVIRONMENT` is `production` or live keys elsewhere, or a missing key with the flag on),
  `billing-webhook-signatures`, `billing-webhooks-quiet`;
- alert emails: a `billing` alert kind after `ai/ops/owner-alert.ts`'s shape (counts only, at most
  once per window behind a claim row), sent to `SAROH_BILLING_ALERT_EMAILS` (R34), never to a
  hard-coded list;
- `B/billing-actions.ts` + `billing-action-words.ts`: `saroh_captured_without_invoice`,
  `saroh_invoice_without_capture`;
- `B/billing-reconcile.job.ts`: the daily money step after `sweep()` (the `saroh_money_daily` counts
  line and its invariants, each breach a Needs-action row);
- admin `components/billing/status-cards.tsx`: "Renewals due at T-2" and "Payment due now" counts;
- `docs/patterns/devops-observability.md` (a "Saroh billing by tokens" section: every line and what
  its volume means), `docs/patterns/backend-jobs.md` (the renewal, cancel and money chains),
  `docs/architecture/ENVIRONMENT.md` and `.env.example` (`SAROH_BILLING_ALERT_EMAILS`),
  `docs/architecture/runbooks/DEPLOY_ROLLBACK_INCIDENT.md` (the watch-list rows; never roll the API
  image back past the token release once a `TOKENS` business exists),
  `docs/architecture/PRICING_ROLLOUT.md` (a "Token billing" section, no prices),
  `docs/patterns/backend-billing-and-classes.md` (behaviour, and the support runbook "charged
  twice", "autopay failed", "can't see my invoice"), `docs/architecture/runbooks/FEATURE_RELEASE.md`;
- the host rollout script's **floor list**: the U5 migration is added once any `TOKENS` business
  exists;
- the accepted terms, put into the site;
- the marketing claims (R32), fixed in `pricing-faq.ts` on the #1505 branch;
- `e2e` smoke for both flag states.

**Approach:** see Rollout and rollback below.

**Test scenarios:**

- Flag off: new checkouts use the Subscriptions path.
- Flag on: new checkouts use tokens.
- The flag turned off after token businesses exist: they keep renewing on tokens (the `collection`
  column).
- The charges flag off: the renewal writes a bill to pay and no order is created.
- The keys Health row fails on test keys with `POSTHOG_ENVIRONMENT=production`.
- The daily money check raises each invariant breach once across two runs; a captured payment with
  no invoice is raised only after a grace window.
- An alert email goes to every address in `SAROH_BILLING_ALERT_EMAILS` and nowhere else; unset, no
  email and a WARN line.

**Verification:** both walkthroughs pass, and the first two Live renewals pass the watch list. Fresh
marketing screenshots are taken after the release.

### U12. Remove the Subscriptions path for Saroh billing (two releases)

**Goal:** one billing path (R26).

**Requirements:** R26.

**Dependencies:** U14, with production switched and stable.

**Files, release N (code only):**

- delete the old branch and the `if` at each switch point, guided by `B/tokens/seams.spec.ts`;
- remove from `B/providers/razorpay.provider.ts` the plans, subscriptions, add-ons and invoices
  reads;
- remove `B/provider-plan-sync.service.ts`, the sync parts of `B/addon-charges.ts`,
  `B/billing-term.ts` and `B/term-ending.ts`, and the old callers' line building in
  `B/checkout-quote.ts`, `B/offers.ts`, `B/extras-launch.ts`;
- remove the subscription parts of the webhook mapping and the old `invoiceRenewalInTx`;
- also every reader of what release N+1 drops: `packages/database/src/pricing-catalogue.ts`,
  `apps/api.saroh.in/src/cli/catalogue-import.cli.ts`, `scripts/shared-data.json`,
  `B/invoice-amount.ts`, `B/renewal-reminder.ts`, `pricing/catalogue.service.ts`,
  `pricing/admin-pricing.controller.ts`, `pricing/dto.ts`, `apps/admin.saroh.in/lib/pricing-types.ts`,
  `components/plans/offers/coupons.ts`, `coupons-panel.tsx`, and the admin plans tests;
- remove the admin `sub_` links, the `SAROH_BILLING_TOKENS` flag, and the specs that only test the
  old path. `schema.prisma` keeps the models, so the client still builds against the live tables.

**Before release N+1:** a drain script lists `collection = 'SUBSCRIPTIONS'` with a live provider
subscription. On dev: cancel each at Razorpay and move the business to Free with a `BillingAction`
note. On prod: expected none; the owner decides any. `pg_dump --table` the three tables to private
storage.

**Files, release N+1 (the migration alone):** drops `PricingProviderPlan`,
`PricingCoupon.razorpayOfferId` (and its `offer_` CHECK) and `SubscriptionAddonCharge`. It starts
with a guard that raises when any `SUBSCRIPTIONS` subscription is not cancelled, any add-on charge
is queued or sent, or any `BillingCheckout` is open or scheduled. It keeps
`SarohInvoice.providerSubscriptionId`, `BillingCheckout` and the `Subscription.provider*` columns
(they describe issued invoices and history), and keeps `collection`. Rollback of N+1 is
restore-from-backup, so it carries nothing else.

**Approach:** merchant `P/` and `S/` code is not touched. N+1 ships only after N has served cleanly
and the daily check has shown `collection_subscriptions=0` for a sustained week.

**Test scenarios:** the remaining suite passes. No new behaviour. A migration-level spec on a seeded
throwaway database proves the guard raises when the path is not drained.

**Verification:** a grep for `/subscriptions`, `offer_id` and `addons` in `B/` finds nothing, and
the merchant autopay specs pass.

---

## Rollout and rollback

1. Merge to development with both flags on there. Razorpay Test dashboard: UPI Autopay on; edit the
   existing Saroh billing webhook (never a second one) to add the token, notice and payment events,
   keeping every `subscription.*` event until U12; Health rows show no `failed`.
2. The owner walks development (`api.saroh.io`) in test mode: a new plan by card and by UPI, a
   second business refused the offer, a pack, an upgrade, a renewal via the dev tool on each method,
   a failure, autopay off to lapse, a yearly plan plus a pack, Global (with the fake provider, since
   international cards are off in Test; checked once in Live), the admin actions, a wrong-secret
   webhook, and the next day's money line.
3. The production release (`api.saroh.in`) with `SAROH_BILLING_TOKENS` **off**; the API deploys,
   migrates and is watched first. Cloudflare: no WAF, bot or rate rule challenges
   `POST /public/billing/webhooks/*` (confirmed with a Live "Send test webhook"). Then the owner
   turns both flags on and, the same day, the #1505 switch. Max stays hidden.
4. The owner's Live walk uses DEC-064's small autopay check (R39); everything else was walked in
   test mode. Dates go in the calendar: the first Live renewal, the first card renewal's notice, the
   first offer-end cycle.
5. U12.

**Rollback:** flag off stops new token checkouts; existing ones keep renewing (`collection`).
`SAROH_BILLING_TOKEN_CHARGES` off turns every renewal into a bill to pay. Once a `TOKENS` business
exists, fix forward; the #1505 page moves with the flag. Captured money, invoice numbers, tokens at
the bank, notices already sent, offer stamps and anchors are not undone by any rollback.

Figures and acceptance amounts live outside this repo.
