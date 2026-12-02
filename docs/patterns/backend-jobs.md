# Background jobs

> **Read when:** enqueueing a background job, writing or registering a handler,
> or changing `apps/api.saroh.in/src/modules/jobs`.
> Adapted from claude-patterns `backend/05-jobs-and-locks.md`. Architecture:
> DEC-008.

## The model — **Current**

- **Transactional outbox.** A producer writes a `Job` row with
  `tx.job.create(...)` inside the same transaction as the business change, so a
  committed booking or enquiry always has its job.
- **Poll worker.** `JobWorkerService` claims due jobs with
  `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)`, runs the handler,
  then completes or fails the job. Defaults: `JOB_WORKER_POLL_MS=2000`,
  `JOB_WORKER_BATCH=10`, `JOB_VISIBILITY_MS=300000`.
- **At-least-once.** Retries back off exponentially (1 s base, 5 min cap) up to
  `maxAttempts` (5), and the job is then FAILED. Staff may cancel a job that
  is still `PENDING` (`CANCELLED`, below).
- **Lanes** (18 Nov 2026, GC-04). The worker runs one poll loop per lane
  (`JOB_LANES` in `job-queue.port.ts`), each claiming only its own types:
  `calendar` takes `calendar.*`, `main` everything else. A job that waits
  on an outside service many times per business (Google Calendar's busy
  reads, every ten minutes per person) gets its own lane, so a slow
  provider delays only itself, never a payment webhook or a customer's
  message. A new lane is a prefix, a value in `JOB_LANES` and its arm in
  `PrismaJobQueue.claimDue`; `runOnce()` with no lane claims any type
  (tests).
- **Long schedules.** A type whose failures are an outside service's
  outage retries on `RETRY_SCHEDULES` (minutes to hours) with its own
  `maxAttempts`, not the 5-minute backoff: `webhook.process`,
  `webhooks.deliver`, and `calendar.sync` (1, 5, 15, 60, 240 minutes, six
  tries, each wait spread by up to a fifth either way so a bulk change
  that met a rate limit doesn't return at once). The handler tells a
  person once when the last try fails, where someone is waiting on it.

## Rules

- **Current** — **Every enqueued type has a handler, registered in the same
  change.** Export the type as a constant beside its handler
  (`ENQUIRY_NOTIFY_TYPE`) and register it in the module's `onModuleInit` through
  `JobHandlerRegistry`. `modules/jobs/job-consumers.spec.ts` fails when a
  produced type has no handler or a handler has no producer, except for the
  known gaps below.
- **Current** — **A job with no handler is dead-lettered, never "done".** The
  worker marks it FAILED at once, attempts untouched, the reason in `lastError`,
  with an ERROR log. It used to complete as a no-op, which is how every
  `booking.notify` was recorded as delivered while nothing was sent.
- **Current** — **Handlers are idempotent.** Guard the effect with a unique
  constraint (a `Notification` unique on `(leadId, type)`), write absolute values
  (analytics rollups), or keep a ledger (`AutomationRun`, once per rule and
  lead). Write the durable record before the best-effort side effect.
- **Current** — **Terminal writes are fenced on the lease.** `complete`, `fail`
  and `deadLetter` update
  `WHERE id = … AND status = 'PROCESSING' AND lockedBy = <worker>` and report
  whether they won; a new write to a claimed `Job` carries the same condition.
  Reclaim is anchored on `lockedAt` (the claim), never `createdAt`. One claim
  covers a batch of up to `JOB_WORKER_BATCH`, so the worker renews each
  job's lease (`renew`, the same fence) just before running it, and skips
  a job another worker reclaimed while an earlier one ran (22 Oct 2026).
- **Current** (10 Oct 2026) — **Every inbox notice names what it opens.**
  A `Notification` is written with `noticeOf(type, target)`
  (`notifications/notice-target.ts`), which makes the target required for
  the type: an order's notice sets `orderId`, a booking's `bookingId`, a
  failed payment's `invoiceId`, the website's `siteId`, and a notice about
  a place (the team, the plan, the providers) sets none. `tellTeam` writes
  what a worded alert carries through `noticeHeadOf`, which throws for a
  type that isn't listed or a record that is missing, so the job fails
  loudly instead of writing a row that opens nothing. A new notice type
  adds its line to `NOTICE_KINDS`, and the app's `lib/notifications/href.ts`
  its address when the kind is new. `notice-target.spec.ts` reads the
  source and fails a `notification.create` that goes round it.
- **Current** — **A job that does two independent things is two jobs.** An
  enquiry enqueues `enquiry.notify` and `automation.run` separately.
- **Adopted** — **Never enqueue a job the handler will no-op on.** A
  pay-now hold is not told until it is paid, and a course's sessions are
  not told one by one. Gap: an order step (`customer.notify`) and a booking
  are queued whether or not the customer can be reached; the handler
  decides (`site-accounts/notice-reach.ts`).
- **Current** — **Recurring work is a self-rescheduling job** — there is no
  scheduler (`subscription.renew`, ADR-007). Each run ends by enqueueing the
  next; a partial unique index allows one PENDING run of the type, and
  `schedule()` inserts expecting to lose — P2002 means "already scheduled".
  The handler logs and continues past a failing item (it must not dead-letter
  the chain), but throws when it cannot enqueue the next run so the worker
  retries it. A timer (`ensureScheduled`) restarts a chain found with nothing
  PENDING or PROCESSING, and boot does the same. A run works through batches
  and never re-fetches an id it has tried, so a batch that always fails cannot
  starve the rest. Compare `runAt` in UTC: the columns are
  timestamp-without-timezone (`DEV_LEARNINGS.md`).
  `account-managers.link-sweep` (U25) keeps its one waiting run with an
  advisory lock around the count and the insert
  (`job-chain:account-managers.link-sweep`) instead of the partial unique
  index, so it needed no migration; the index stays the default for a new
  chain.
- **Current** — **Payloads carry ids, not data;** the handler re-reads current
  state and handles "it was deleted" (`enquiry-notify.handler.ts`).
- **Current** — **Advisory locks have a registry** (below). A new
  `pg_advisory_xact_lock` adds its row in the same change.
- **Current** (20 Nov 2026) — **A lock a request can queue on has a bounded
  wait, and nothing inside a transaction takes a second connection.** A
  request-path lock goes through `holdXactLock` (`billing/metering.service.ts`:
  `lock_timeout`, then 429); inside the transaction use `tx`, or wrap a helper
  that reads through `prisma` in `onTransaction(tx, …)` (`@saroh/database`). Waiters that each hold one connection and want
  another drain the pool for every business (DEV_LEARNINGS, A-01).
- **Current** (18 Oct 2026) — **A job written inside a business's transaction
  carries that business's `organizationId`,** even when its work spans
  businesses: the `Job` RLS policy refuses one with none there.
  `billing.profile.sync` reads it from the transaction
  (`scopedOrganizationId`, `billing/billing-profile-sync.ts`), and queues with
  none only outside one.
- **Current** (DEC-122) — **A job that deletes asks about the legal hold.**
  A business on legal hold (`organizations/legal-hold.ts`) keeps every row
  and file. A sweep reads the held ids once a run (`heldOrganizationIds`)
  and leaves them out of the read and of the delete; a job that erases one
  business checks under the business's row lock (`onLegalHoldLocked`,
  `inEraseTx`). `organizations/legal-hold.deletes.spec.ts` scans for jobs
  that delete and fails a new one until it is listed as hold-aware or as
  deleting nothing of a business's, with why.

### Advisory lock registry — **Current**

Each is a transaction lock on `hashtext(<key>)`, held until the
transaction ends. Take it before the transaction's row locks, so it never
waits while holding one.

| Key                                       | Serialises                                                                                                                                                                                                                                                                                                                               | Where                                                                                              |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `data-export:<organizationId>`            | Asking for a business's data download: one QUEUED or RUNNING at a time (DEC-120), with the partial unique index behind it                                                                                                                                                                                                                | `data-export/data-export.service.ts` (`request`)                                                   |
| `first-pack:<organizationId>:<contactId>` | Selling a "first pack only" pack to one person                                                                                                                                                                                                                                                                                           | `class-packs/first-pack.ts`                                                                        |
| `subscription-plan-name:<organizationId>` | Saving a subscription plan's name in one business                                                                                                                                                                                                                                                                                        | `subscriptions/plans.ts` (`lockPlanNames`)                                                         |
| `domain-alert:<domainId>`                 | Telling one custom domain's down or back (#917), so a "Check now" and a run that both saw the change tell it once                                                                                                                                                                                                                        | `notifications/domain-alerts.ts` (`wordDomain`)                                                    |
| `provider-alert:<providerId>`             | Telling the team one payment or email connection stopped or works again (#555)                                                                                                                                                                                                                                                           | `notifications/provider-alerts.ts` (`wordProvider`)                                                |
| `billing-profile:<billingProfileId>`      | Making (or adopting) a billing profile's one customer at Saroh's billing provider (DEC-167), so the profile's job and a checkout make one. Held across up to three provider calls: `SET LOCAL lock_timeout = '30s'` first, and each id answered is stored at once on its own connection, so a transaction that ends badly never loses it | `billing/billing-customer.ts` (`create`)                                                           |
| `admin-sign-in-code:<userId>`             | Staff sending one person a sign-in code (admin console U9): the per-person and per-staff hourly counts and the send's ledger row, so two staff pressing at once can't both pass the limit                                                                                                                                                | `admin/admin-sign-in-help.service.ts` (`sendCode`)                                                 |
| `account-manager:<organizationId>`        | Staff changing who looks after one business (DEC-169, admin console U25): assign, move, end, and each business a share-out gives, so two at once can't both start a link                                                                                                                                                                 | `admin/admin-account-managers.service.ts` (`lockBusiness`)                                         |
| `account-managers:share-out`              | One Share out evenly at a time, so two can't plan from the same loads; taken before the per-business keys                                                                                                                                                                                                                                | `admin/admin-account-managers.service.ts` (`shareOut`)                                             |
| `job-chain:account-managers.link-sweep`   | Leaving one waiting run of the manager link sweep: "is one waiting? if not, add one" under the lock, in place of a `Job_one_pending_…` index                                                                                                                                                                                             | `admin/manager-link-sweep.job.ts` (`schedule`)                                                     |
| `commission-invoice:<sarohInvoiceId>`     | Writing and moving one payment's commission lines (DEC-169, admin console U21): the line job, the refund job, the sweep and a rate set all settle through it                                                                                                                                                                             | `commission/commission-settle.ts` (`settleInvoiceInTx`)                                            |
| `commission-payout:<platformAdminId>`     | Putting a line in a teammate's statement month against Mark paid locking that month, so a line never lands in a month already paid; taken after the invoice's key                                                                                                                                                                        | `commission/commission-settle.ts`; `admin/admin-commission.service.ts` (`markPaid`)                |
| `job-chain:membership.ending-notice`      | Leaving one waiting run of the membership-ending sweep (DEC-174 U19), as the manager link sweep does                                                                                                                                                                                                                                     | `subscriptions/membership-ending.handler.ts` (`schedule`)                                          |
| `job-chain:commission.sweep`              | Leaving one waiting run of the commission sweep, as the manager link sweep does                                                                                                                                                                                                                                                          | `commission/commission-sweep.job.ts` (`schedule`)                                                  |
| `job-chain:admin.inactivity-sweep`        | Leaving one waiting run of the daily inactivity sweep and managers' email (#1199), as the manager link sweep does                                                                                                                                                                                                                        | `admin/inactivity-sweep.job.ts` (`schedule`)                                                       |
| `job-chain:class-packs.expiring`          | Leaving one waiting run of the pack expiry sweep (DEC-174 U22), as the manager link sweep does                                                                                                                                                                                                                                           | `class-packs/pack-expiring.handler.ts` (`schedule`)                                                |
| `job-chain:invoice.overdue-remind`        | Leaving one waiting run of the overdue reminder sweep (automatic notices U20), as the manager link sweep does                                                                                                                                                                                                                            | `invoices/overdue-remind.handler.ts` (`schedule`)                                                  |
| `job-chain:messaging.wallet-sweep`        | Leaving one waiting run of the messaging wallet sweep (#1240): stale WhatsApp holds given back, expired balances zeroed, as the manager link sweep does                                                                                                                                                                                  | `messaging/wallet-sweep.handler.ts` (`schedule`)                                                   |
| `job-chain:ai.retention`                  | Leaving one waiting run of Ask AI's daily history sweep (DEC-220), as the manager link sweep does                                                                                                                                                                                                                                        | `ai/history/retention.job.ts` (`schedule`)                                                         |
| `plan-meter:<organizationId>:<limitKey>`  | Writes that add to one plan limit (a product, a booking…)                                                                                                                                                                                                                                                                                | `billing/metering.service.ts` (`lockMeter`, U13)                                                   |
| `ask-ai-turn-start`                       | Every Ask AI turn start, while it checks the allowance, the business's and Saroh's day, and running turns, then writes its RUNNING row (one lock for all businesses, so Saroh's day can't be over-reserved)                                                                                                                              | `ai/access/ask-ai-access.ts` (`admit`, plan 2026-11-13-001 U7)                                     |
| `job-chain:ai.spend-alarm`                | Leaving one waiting run of Ask AI's spend alarm (U8), as the manager link sweep does                                                                                                                                                                                                                                                     | `ai/ops/alarm-chain.ts` (`schedule`)                                                               |
| `job-chain:ai.failure-alarm`              | Leaving one waiting run of Ask AI's failure watch (U8), as the manager link sweep does                                                                                                                                                                                                                                                   | `ai/ops/alarm-chain.ts` (`schedule`)                                                               |
| `ai-request:<organizationId>`             | Request more: one open request a business                                                                                                                                                                                                                                                                                                | `ai/requests/ai-requests.service.ts` (U7)                                                          |
| `search-pages:publish`                    | One search-page action at a time (DEC-193), so two can't both read a path as unpublished and write it                                                                                                                                                                                                                                    | `search-pages/search-pages.service.ts` (`act`)                                                     |
| `webhooks:<organizationId>`               | Making a business's webhook endpoints (U13): the count under `webhooks.max` and the insert, so two at once can't both fit the last place                                                                                                                                                                                                 | `outbound-webhooks/endpoints.service.ts` (`create`)                                                |
| `calendar-busy:<connectionId>`            | Leaving one waiting `calendar.busy` run per Google Calendar connection (#1047): "is one waiting? if not, add one", so a reconnect, a status read and the run's own next run can't make two; one waiting for later is brought forward (GC-13)                                                                                             | `calendar-sync/calendar-jobs.ts` (`scheduleBusy`)                                                  |
| `job-chain:calendar.sweep`                | Leaving one waiting run of the hourly calendar sweep (GC-14), as the manager link sweep does                                                                                                                                                                                                                                             | `calendar-sync/calendar-sweep.job.ts` (`schedule`)                                                 |
| `job-chain:media.pending-sweep`           | Leaving one waiting run of the hourly sweep of uploads never confirmed (DEC-227, M-5), as the manager link sweep does                                                                                                                                                                                                                    | `media/pending-upload-sweep.job.ts` (`schedule`)                                                   |
| `free-business:<userId>`                  | One person's set-ups, moves to Free and new ownerships, so two at once can't both pass "one business on Free" or both go unpaused (DEC-227); bounded wait (`holdXactLock`)                                                                                                                                                               | `organizations/free-business.ts` (`assertMayOwnAnotherFreeInTx`, `settleFreeLimitInTx`)            |
| `offer-payer:<organizationId>`            | Every business of one payer group (`same-payer.ts`), in id order, while a checkout with a trial or coupon is recorded, so two businesses of one person can't both take a once-per-person offer (DEC-227, N3); bounded wait                                                                                                               | `billing/offers.ts` (`holdPayerOffersInTx`)                                                        |
| `billing-cycle:<organizationId>`          | Every write of one business's Saroh bills on the token path (billing map U4): a freeze, a capture, a void, expiry, lapse or re-freeze. Taken after `offer-payer:*` and the coupon's lock, before the Subscription and bill rows; bounded wait                                                                                            | `billing/tokens/bills.ts` (`billingCycleLock`, `freezeBillInTx`), `billing/tokens/bill-capture.ts` |
| `job-chain:billing.renewal.sweep`         | Leaving one waiting run of the token renewal sweep (billing map U8), as the manager link sweep does                                                                                                                                                                                                                                      | `billing/tokens/renewal.job.ts`                                                                    |
| `job-chain:billing.renewal.warnings`      | Leaving one waiting run of the daily renewal warnings (billing map U8), as the manager link sweep does                                                                                                                                                                                                                                   | `billing/tokens/renewal-warnings.job.ts`                                                           |
| `job-chain:billing.token.catch-up`        | The boot catch-up of the token chains (billing map U9), so two instances booting at once queue one job per token; bounded wait                                                                                                                                                                                                           | `billing/tokens/token-cancel.job.ts` (`catchUpTokenJobs`)                                          |

Race tests wait on an advisory lock with `waitUntilAdvisoryBlockedBy`
(`test/lock-wait.ts`).

Two row locks do the same work without an advisory key (DEC-122), both on
the business's own `Organization` row, `FOR SHARE`, held to the end of the
transaction:

| Lock                            | Serialises                                                                                                                                                | Where                                                                                                                 |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `Organization` row, `FOR SHARE` | A destructive write against placing a legal hold (which updates that row): the hold waits for the write under way, and every write after it sees the hold | `organizations/legal-hold.ts` (`onLegalHoldLocked`: the clean-up's keys, a privacy removal's last transaction)        |
| `Organization` row, `FOR SHARE` | The same, for every write of the retention eraser, which also checks the business is still `DELETED_RETAINED`                                             | `admin/retention-erase-writes.ts` (`inEraseTx`); a contact is then locked `FOR UPDATE`, as a privacy removal locks it |

### Know what the warnings mean — **Current**

- `… after its lease was reclaimed; outcome not recorded` (WARN): occasional is
  fine; a steady stream means some handler outlives `JOB_VISIBILITY_MS`.
- `No handler registered for job type …; dead-lettered` (ERROR): a producer
  shipped without its consumer.

### Testing — **Current**

`FakeJobQueue` mirrors the claim, the backoff and the lease fence. Drive the
worker with `runOnce()`; the poll loop does not start under `NODE_ENV=test`.

## Known gaps

A new one is listed here and in `job-consumers.spec.ts`; close a gap
and delete its entry in the same commit.

`analytics.aggregate` was one: its handler was registered (S7-002) and
nothing queued it, so rollups came only from the seed. DEC-075 closed it
with the hourly `analytics.rollup` chain (below).

`booking.notify` was the other gap: enqueued on every booking and
reschedule from S4-002 with no handler, so its jobs dead-lettered and
nobody was told. Round-2 A14 closed it (`bookings/booking-notify.handler.ts`).

## Cancelling a job — **Current** (#907)

- **Staff cancel only a job that hasn't started or is waiting to retry**
  (`PENDING`), from the console's Jobs screen, as a `jobs.cancel` durable
  operation: dry run first, a reason, `jobs:retry` (the people who retry
  jobs cancel them), audited as `operation.jobs.cancel.started`
  (`admin/job-cancel.ts`). The write is fenced on `PENDING`, so a worker
  that claims the job first wins and the cancel says so. A cancelled job is
  `CANCELLED`, terminal like `DONE`; nothing claims it again.
- **Refused on purpose** (`CANCEL_REFUSED`): the self-rescheduling sweeps
  (`ensureScheduled` would start the chain again; `organization.retention.erase`
  and `security-logs.retention` among them), `subscription.charge`
  (its steps hand on to each other) and `site.go_live` (the release keeps
  its schedule; the business cancels it from its Website). A new chain or a
  job whose state lives elsewhere adds its type there.
- **A durable operation can be cancelled while it runs**
  (`POST /admin/operations/:id/cancel`, `admin/admin-operation-cancel.ts`):
  rows not started are `SKIPPED` ("Cancelled before it ran"), the one
  running finishes, and the operation is `CANCELLED`. It needs the
  permission the operation was started under, checked in the service, and
  is audited as `operation.<kind>.cancelled`.

## Business deletion — **Current** (#907)

- **`organization.deletion`** is a daily self-rescheduling sweep
  (`admin/organization-deletion.handler.ts`), one PENDING run at a time
  (`Job_one_pending_organization_deletion`). It takes a business whose
  `PENDING_DELETION` window has ended (`deletionScheduledAt` passed) to
  `DELETED_RETAINED`, stamping `deletedRetainedAt` — the lifecycle's own
  last step (`admin-access.service.ts`) — and queues its clean-up on the
  same transaction. **Never a business on legal hold** (DEC-122): it isn't
  listed, the write is fenced on `legalHoldAt`, and it stays
  `PENDING_DELETION` until a Platform Owner lifts the hold. **Not while its customers are owed a refund** (owner,
  9 Oct): `payments/refunds-outstanding.ts`, read inside that transaction,
  finds every refund owed, refused, being sent or unconfirmed by its
  provider (Home's and Order Detail's own definitions, and queued
  `payments.send-refund` jobs); with any, the business stays
  `PENDING_DELETION` past its window, the ledger gets one
  `organization.deletion.waiting_on_refunds` row a day, the console flags
  it "Deletion waiting on refunds" (`admin/deletion-trail.ts`) and the
  workspace banner lists them (`GET /organizations/:id/closing`). Each run
  asks again. Its rows are never deleted (`Store`, `Order`,
  `Customer`, `Cart` and `Inventory` hold the business without a cascade;
  orders, invoices, credit notes, customers and the audit trails are
  records, ADR-008).
- **`organization.deletion.cleanup`** (#921, one per business,
  `admin/organization-deletion-cleanup.handler.ts`) shuts a deleted
  business's access off, and **keeps its data and its files** (DEC-122:
  until then it deleted the files on day one). Each step is idempotent and
  tried whatever the others did: its pending jobs cancelled (but the clean-up itself,
  `billing.provider.cancel`, `subscription.charge`, which stands aside on
  its own, and `payments.send-refund` — a customer's money is never called
  off), Saroh's subscription cancelled at the provider and then recorded
  CANCELLED (provider first: no answer writes nothing), custom hostnames
  deleted at Cloudflare and the claims released, the customers' active
  autopay mandates read and
  logged per provider (deletion cancels none there), then the payment and
  messaging keys deleted (`CommunicationProvider` too) at once — they are
  secrets, not records — never while a
  refund is still owed, which fails the step so it is retried. **On legal
  hold it removes nothing**: a run that finds the business held stands
  aside whole, notes it on the ledger and ends without failing (so it is
  neither retried nor flagged), a hold placed mid-run stops every
  destructive step after it (`CLEANUP_DESTRUCTIVE_STEPS`, the keys under
  the business's row lock), and lifting the hold queues the clean-up
  again. Every
  provider call logs one `deletion_provider_call` line
  (`devops-observability.md`), and each run writes an
  `organization.deletion.cleanup` ledger row with every step's result: the
  console's deletion trail. A failing step is
  logged by name and the run throws, so the queue retries it (24 attempts,
  about an hour and a half); from its first failure the business is flagged
  "Deletion clean-up unfinished" (`DELETION_CLEANUP`) in the console's
  directory, and once FAILED an operator retries it from Jobs. It can't be
  cancelled (`CANCEL_REFUSED`). The daily sweep queues one for any deleted
  business without one.
- **Re-read inside the transaction, fenced on `lifecycleVersion`**: a
  business reinstated, suspended or given a new window between the list
  and the write is left alone, and one inside its window is never touched
  (`organization-deletion.db.spec.ts`). Each deletion writes the admin
  ledger (`system:organization-deletion`, `organization.deleted`) and the
  business's own history in that transaction; the log line carries counts
  and ids only.

## Unconfirmed uploads — **Current** (DEC-227)

- **`media.pending-sweep`** runs every 15 minutes and reschedules itself (one
  waiting run under `job-chain:media.pending-sweep`, restarted by
  `MediaModule` every six hours). An upload holds its space against the
  plan's storage from its start, for every file it signed (the photo and its
  smaller copies, DEC-246); one still PENDING 15 minutes on
  (`PENDING_UPLOAD_STALE_MS`, past the signed URLs' ten minutes) loses all
  its objects and its row, each in its own transaction that takes the row
  only while it is still PENDING. READY and
  FAILED rows are never touched; a business on legal hold is left out.

## Retention — **Current** (DEC-122)

How long things are kept is one file, `organizations/retention.ts`
(`RETENTION_AFTER_DELETION_DAYS` 180, `SECURITY_LOG_RETENTION_DAYS` 365);
the Privacy Policy states both.

- **`organization.retention.erase`** is a daily self-rescheduling job
  (`admin/organization-retention-erase.handler.ts`), one PENDING run at a
  time (`Job_one_pending_organization_retention_erase`), restarted by the
  admin module's six-hour check and at boot. It erases a business that has
  been `DELETED_RETAINED` for 180 days (`deletedRetainedAt`; the
  `RETENTION_AFTER_DELETION_DAYS` variable can lengthen that, never shorten
  it) and isn't erased yet (`retentionErasedAt`), in the steps of
  `admin/retention-erase-plan.ts`: its files (`MediaService
.removeAllForDeletedBusiness`), class waitlists, every contact by the
  privacy removal's own writes (`removeDetailsInTx`, each in its own
  transaction), the store customers no contact reached, a business-wide
  pass (orders' recipients and walk-ins, bookers, messages, reviews, the
  CRM, the team's notices, invitations and diary names) and the detailed
  analytics events. Then it stamps `retentionErasedAt` with the admin
  ledger and the business's history in one transaction. **Never invoices,
  credit notes or an order's tax facts** (ADR-008); `RETENTION_KEPT` lists
  what stays. A new field a privacy removal keeps (`personal-data.ts`) or a
  relation it keeps (`REMOVAL_RULES`) needs a decision in
  `KEPT_FIELD_DECISIONS` / `KEPT_RELATION_DECISIONS`:
  `retention-erase-plan.spec.ts` fails without one.
- **Refused under legal hold, and while a refund is owed.** A held business
  is never listed and is checked again before it starts; every write runs
  in `inEraseTx`, under the business's row lock, and the files ask before
  every batch, so a hold placed mid-run stops it within one small
  transaction. A business that still owes a customer a refund waits, as
  the clean-up's keys do.
- **Resumable.** A failing step is logged by name, the business isn't
  stamped, and the next run starts again; what is already gone isn't
  found. At most 1,000 contacts a business a run, then back in a minute
  rather than a day. Each unfinished run is one
  `organization.retention.erase` ledger row a day per outcome; the
  finished one names every step and count. It keeps its lease
  (`keepJobLease`) and can't be cancelled (`CANCEL_REFUSED`). Counts and
  ids only in the log.
- **`security-logs.retention`** is the daily self-rescheduling sweep
  (`admin/security-log-retention.handler.ts`), one PENDING run at a time
  (`Job_one_pending_security_logs_retention`). It deletes `Session` and
  `CustomerSession` rows a year after they ended (`expiresAt`; a live
  session is never touched), and `CustomerSignInCode`, `AuditLog` and
  `SecretAccessLog` rows a year after they were made: 1,000 ids a
  statement, at most 20 batches a table a run, back in a minute when a
  table stops at its cap. Nothing pruned these before. **Never
  `AuditEvent`, `AdminAuditEvent` or `AdminAccessSession`**: the audit
  trails are records. A business on legal hold keeps its rows, and its
  members their sign-in sessions. It logs counts per table.
- **`analytics.retention`** (below) leaves a held business's events too.
- **`ai.retention`** (`ai/history/retention.job.ts`, DEC-220) is the daily
  sweep of Ask AI's history: a conversation 90 days after its last message
  goes with its messages; its usage rows stay as numbers with no link. One
  waiting run under `job-chain:ai.retention`; a held business keeps all of it.
- **`waitlist.retention`** (`waitlist/waitlist-retention.handler.ts`) is
  the one daily chain for what saroh.in's visitors leave with Saroh: a
  waitlist entry 12 months after its invite, a link-preview report and a QR
  code maker email 12 months after last use, and a message from
  saroh.in/contact 12 months after it arrived (DEC-137,
  `contact-messages/contact-retention.ts`). A new kind of visitor data
  joins this sweep as a function it calls, counted and caught on its own,
  rather than starting a chain (and a partial unique index) of its own.

## Account manager links — **Current** (DEC-169, admin console U25)

- **`account-managers.link-sweep`** (`admin/manager-link-sweep.job.ts`) is
  an hourly self-rescheduling job, restarted by the admin module's six-hour
  check and at boot. It ends every open `AccountManagerLink` whose manager
  doesn't hold the Account manager role now (an assignment that ran out, or
  a revoke or amend that bypassed `AdminStaffService`, which ends them
  itself), at the moment the role ended (`roleEnded`), with one ledger row
  per business as `system:manager-link-sweep`. At most 200 managers a run;
  a manager whose links fail to end is logged and the rest go on.
- **`admin.inactivity-sweep`** (`admin/inactivity-sweep.job.ts`, R13,
  #1199) is daily and self-rescheduling (one waiting run under
  `job-chain:admin.inactivity-sweep`, restarted by the module's six-hour
  check and at boot). It opens and clears every business's inactivity
  signals (`admin/inactivity-signals.ts`), then sends each account manager
  one email listing their businesses' signals not yet emailed, and sets
  `emailedAt` only on the signals whose email left, so a failed send is
  tried the next day. A business with no open manager link isn't emailed:
  its signals stay in the admin attention list. A failed step is logged and
  the chain goes on.

## Commission — **Current** (DEC-169, admin console U21)

- **`commission.line`** writes one payment's commission lines; queued by
  the billing webhook **after** its transaction commits
  (`CommissionQueue`, a failure only logged), only for an invoice whose
  business had a manager when it was issued. **`commission.refund`**
  re-settles a refunded or disputed payment's lines, only when its invoice
  has some. Both are idempotent (one line per invoice and installment,
  every move conditional on the status it leaves), retried 8 times; the
  last try raises `commission_line_failed` in Needs action, once per
  invoice, and ends.
- **`commission.sweep`** is hourly and self-rescheduling (one waiting run
  under `job-chain:commission.sweep`, restarted by the module's six-hour
  check and at boot): payments of the last 60 days with no line whose
  manager was on commission, open lines whose period ended or that are
  HELD, NO_RATE or PAYABLE, and payments whose refund or dispute changed
  in the last 3 days. Pages of 200 by id, never re-reading one it tried;
  an invoice that fails is logged and the rest go on.

## Data export — **Current** (DEC-120)

- **`data-export.build`** (one per ask, `data-export/data-export.handler.ts`)
  builds a business's zip: each table's CSV read 500 rows at a time by id
  (`data-export-tables.ts`), each media file streamed from storage, all
  written to a temp file as it goes (`zip-file.ts`) and uploaded from it
  through `ObjectStorage.putObject`; the file is removed whatever happens.
  It marks the `DataExport` READY with its 7-day end, queues
  `data-export.expire` for that moment on the same transaction, and emails
  the owner a signed link (best-effort; the workspace shows it either way).
  Three tries; the last failure marks the export FAILED in words.
  Idempotent: an export no longer being made is left alone, and a retry
  writes the same key.
- **A handler that can outlive `JOB_VISIBILITY_MS` keeps its lease**:
  `keepJobLease(job)` (`jobs/job-lease.ts`) moves `lockedAt` on every
  minute, fenced on the lease, until the returned stop is called. The
  export is the first; the worker still runs one job at a time, so a long
  one delays the rest on that worker.
- **`data-export.expire`** deletes the zip from storage, then marks the
  export EXPIRED (storage first: a failed delete is retried with the key
  still on the row). The deletion clean-up never cancels it
  (`CLEANUP_KEEPS_JOB_TYPES`), so a deleted business's zip still goes.
- **On legal hold no export is made** (DEC-122): asking and linking are
  refused in the service, and a build queued before the hold marks its
  export FAILED with the hold's sentence. `data-export.expire` still runs
  for a held business: the zip is a copy, and the records stay.

## Insights rollups — **Current** (DEC-075)

- **`analytics.rollup`** is a self-rescheduling chain, hourly
  (`analytics/analytics-rollup.handler.ts`), one PENDING run at a time
  (`Job_one_pending_analytics_rollup`). Each run finds every business and
  UTC day with an `AnalyticsEvent` _received_ since its payload's `since`
  (indexed on `receivedAt`) and queues one `analytics.aggregate` per pair;
  the aggregate rebuilds that day with absolute upserts, so a duplicate is
  harmless. The next run looks back five minutes past where this one
  stopped, for an insert that committed late; a run whose sweep failed
  hands its own `since` on. A fresh chain (boot, or `ensureScheduled` every
  six hours finding none) starts 90 days back, the page's longest range.
- **`analytics.retention`** is the daily self-rescheduling sweep (#799,
  `analytics/analytics-retention.handler.ts`), one PENDING run at a time
  (`Job_one_pending_analytics_retention`), restarted by the same six-hour
  check and boot. It deletes `AnalyticsEvent` rows whose `expiresAt` (intake
  stamps received + `ANALYTICS_RETENTION_DAYS`, 400) has passed, 1,000 ids a
  statement in `expiresAt` order, at most 50 batches a run; a run that stops
  at that cap with more due comes back in a minute, not a day. A row with
  no stamp is kept. It **never deletes an aggregate**: the daily rollups
  outlive their events, and `analytics.aggregate` refuses to rebuild a day
  that starts before the 400-day cutoff (`pastRetention`), since what is
  left of it would shrink its rollup. It logs counts only. A business
  on legal hold keeps its events until the hold is lifted (DEC-122).
  The same run prunes blog posts' revisions
  (`content/post-revision-retention.ts`, 21 Nov 2026): each post keeps its
  newest 200 autosave, Ask AI and restore revisions and every `sent`,
  `approved` and `published` one, at most 500 posts a run, counted and
  caught on its own; a held business keeps them all.
- **`analytics.aggregate`** reads a day in pages of 5,000 events, and keeps
  a `path` breakdown only for a path that is one of the event's site's
  pages (21 Nov 2026), so the rows a day writes are bounded by the pages,
  not by what visitors send.

## Custom-domain re-check — **Current** (#860)

- **`domains.recheck`** is a self-rescheduling chain, every five minutes
  (`domains/domain-recheck.handler.ts`), one PENDING run at a time
  (`Job_one_pending_domains_recheck`). Each run checks the domains due by
  the ladder in `domains/domain-recheck.ts` through
  `DomainsService.check`, the same check as "Check now": a verified
  domain not live yet every 5 minutes for its first hour, hourly to a day,
  then every 6 hours; a live one daily, so one that stops pointing here is
  noticed; an unverified claim on the same ladder for its TXT record,
  never past 7 days. "Check now" stamps the same columns, so it resets the
  turn.
- **Kind to Cloudflare.** At most 50 domains a run, oldest-checked first,
  one or two calls each; three host failures in a row (a 429, an outage)
  end the run and the rest wait for the next. A failure is written on the
  row as "Check now" writes it and never undoes the verification.
- **Off where hosting is off.** No Cloudflare token or zone (dev, local),
  or the test-only domain fakes on: the chain is never started, a stray
  run logs `domains_recheck_off` and ends, and domains move only on
  "Check now".
- **A `www` domain's bare domain is looked at in the same check**
  (DEC-140, `domains/bare-domain-sync.ts`): whether `example.com` forwards
  to `www.example.com`, over https too, or points straight here. It is
  written on the row (`bareStatus`) as a notice. It is never a host
  failure, never counts toward the back-off, and never tells the team:
  the `www` site is not affected by it. A look waits on a stranger's
  host (three seconds at most for each of `http://` and `https://`), so
  the background's looks share 60 seconds in any five minutes
  (`BareLookBudget`): past that they are skipped, the row keeps its last
  standing, and the run stays inside its job lease. "Check now" always
  looks.
- **A live domain that goes down tells the team, once per incident**
  (#917, `notifications/domain-alerts.ts`). The check's write that moves a
  domain out of live (ACTIVE), or back into it, queues `team.alert`
  `{ event: "domain", change: "down" | "back" }` on its own transaction
  (`syncHosting`'s `onLiveChange`), whether the run or "Check now" ran it;
  the one who pressed Check now isn't emailed. Told on the Your website
  row (`domain.down`, `domain.back`): the bell names the domain and what
  is wrong, Saroh's email names the site and links to its settings (a
  domain is what `cleanName` takes out). Claimed as
  `team:domain:<id>:<down|back>:<at>`; the last claim decides what may be
  told next, under the `domain-alert` lock, so "down" is told only after
  no "down" or a "back", and "back" only after a "down": nothing while a
  problem lasts, nothing when a domain first goes live. The run still
  logs `domain_hosting_went_down` at WARN.
- A domain removed while a run checks it: the run deletes the hostname at
  the host when no row holds it any more, so a re-registration it raced
  isn't left serving.

## Customer notices — **Current** (A14)

- **`booking.notify`** (booked, moved, cancelled, a hold paid) tells the
  team when the customer moved or cancelled it themselves (a
  `Notification`), and delegates the customer's side to
  `CustomerNotifyService`. **`customer.notify`** carries an order step
  (Ready, handed over), queued 10 seconds ahead so an Undo deletes it
  unsent (`cancelOrderStepNotice`); A12 adds the waitlist offer. UX-042
  adds **a website order placed** (`ORDER_PLACED`, `order-placed:<orderId>`):
  queued with the order when it is to be paid on handover, and with the
  payment's hold when it is paid online (`enqueueOrderPlacedNotice`). It
  goes through the same `emailRoute` as every notice: the thread, and the
  business's own provider.
- **Delivery updates** (DEC-174 U16, #1147) share the `ORDER_DELIVERY`
  switch (`notices/order-delivery.ts`): Delivered (a local delivery or a
  shipment) and a digital order's Sent go through `enqueueOrderStepNotice`,
  held 10 seconds like Ready so the step's Undo takes them back; Collected
  and a treatment's Delivered (its visits, a STATUS event) tell nobody.
  Tracking added or changed after the handover (`saveCourier`) queues
  `ORDER_TRACKING` once per change (`order-tracking:<EDIT OrderEvent id>`),
  not held, and not at all while the handover's own notice is still held
  (that one reads the order when it goes). A switched kind is checked when
  it is queued and again when it runs. "Order placed" promises only what
  will reach them (`placedNext`: "We'll email you" only when an email goes).
- **Membership emails** (DEC-174 U11, #1142, `notices/membership.ts`):
  joined, paused, resumed, plan change booked / called off / taken effect,
  cancelled (today or at the period end) and kept. Queued by
  `recordSubscriptionEvent` itself (`subscriptions/membership-notices.ts`),
  keyed `membership:<SubscriptionEvent id>`, so every path that writes the
  event (desk, member's account, online join, a pause's end date, the
  renewal applying a booked change) tells the member, and no caller adds
  its own. Gated by `noticeOn(MEMBERSHIP)` when queued and when run. A
  team member's change with an Undo is held 10 s; the Undo is the inverse
  action (resume, Keep, cancel the plan change), which withdraws the
  untold notice and queues none of its own. The run re-reads the
  membership: a change undone since tells nobody.
- **Membership ending in 7 days** (DEC-174 U19, #1150,
  `notices/membership-ending.ts`): **`membership.ending-notice`** is a daily
  self-rescheduling sweep (`subscriptions/membership-ending.handler.ts`,
  one waiting run under `job-chain:membership.ending-notice`) over
  memberships set to end with their period. Due when the end is 1 to 7
  days away by the membership's own calendar and it was set to end before
  that week began (a later cancel was just emailed the day). Queues
  `MEMBERSHIP_ENDING` keyed `membership-ending:<subscriptionId>:<periodEnd>`
  under `noticeOn(MEMBERSHIP)`, skipping one told or waiting; the
  `customer.notify` claim makes it once whatever runs twice. The run
  re-reads: kept since, ended, or a different end tells nobody. The email
  links to the member's Messages (a member can't keep it themselves).
- **Back in stock** (DEC-174 U23, #1154, `notices/back-in-stock.ts`): a
  "Tell me" on a sold-out product (`stock/stock-watch.service.ts`, public,
  rate-limited per visitor and per address) makes a `StockWatch`, never a
  contact. Every stock writer that can make a product sellable calls
  `onSellableAgain` (`stock/on-sellable-again.ts`; a source scan,
  `on-sellable-again.guard.spec.ts`, fails a writer that doesn't), which
  queues one `stock.back-in-stock` run held 10 minutes while anyone waits.
  The run re-reads the stock as the site's shop does (`watchable.ts`),
  marks up to 500 watches told and queues a `customer.notify`
  BACK_IN_STOCK per watch (`back-in-stock:<watchId>`), re-queuing for the
  rest. Email only, to the watch's own address (`STOCK_WATCH` recipient),
  through the business's own provider, behind the BACK_IN_STOCK switch.
  A "Tell me" that makes a watch also queues BACK_IN_STOCK_WAITING
  (`back-in-stock-waiting:<watchId>`, DEC-178 #1170): "We'll email you
  when ‹product› is back", unless that address already waits for something
  at the business. The sign-up email carries "Stop waiting" as a secret link
  (`secretLink`): the stored body holds the slot, the signed stop token is
  sealed into the send job. A site with no web address: no stop link, and
  no sign-up email. The back-in-stock email has no stop link: the watch is told by then, so nothing is left to stop (owner, 21 Oct).
  The site side (U24, #1155): the product page asks whether "Tell me" is
  offered for the option on screen in the browser, through a server
  action (`backInStockOffer`), never on the server, so the cached page
  holds nothing of it and a switch or count change needs no purge. A
  refusal's reason travels as `details.reason`. Stopping is the private
  page `/shop/stop-waiting/<token>` with a button (never a GET that
  stops), or "Stop waiting" right after "Tell me". The workspace shows
  the count only ("3 people waiting for it") on the product's Stock tab
  and the quick look.
- **Every cancel says what happened to the money** (DEC-174 U13, #1144,
  `notices/cancel-money.ts`): one `CancelMoney` and one set of words for a
  booking's BOOKING_CANCELLED (either side), a class the business
  cancelled, and an order's cancel note. A booking's is read when the
  notice runs (`bookingCancelMoney`: the cancel's refund row as the
  provider stands now, else money kept, the pack's class back or used, or
  no payment taken), never carried on the job. An order's comes from the
  cancel's own outcome (`orderCancelMoney`), the one the sheet shows, and
  names only the refunds not refused. Money nobody is handing back is
  never said as refunded; desk money and a treatment visit's say nothing.
- **Pack credits** (DEC-174 U22, #1153, `notices/pack.ts`), one
  PACK_CREDITS switch, checked when queued and when run. **One credit
  left** (`PACK_LOW`) is queued by `redeemPackInTx` on the booking's
  transaction, under the purchase's row lock, when a spend leaves exactly
  one; keyed `pack-low:<purchaseId>:<redemption rows>`, so a class given
  back and the same booking paid again (its row reused) says nothing twice,
  while a new booking that brings it to one again does. **Expiring in 7
  days** (`PACK_EXPIRING`) is queued by the `class-packs.expiring` chain
  (below), keyed `pack-expiring:<purchaseId>:<expiresAt>`, so an extension
  is told again a week before the new date. Both re-read the purchase
  when they run: back above one, nothing left, the date moved or already
  past tells nobody. What a pack payment bought is a line on the payment's
  receipt (DEC-173, `packReceiptLine` in `invoice-receipt.handler.ts`), not
  a second email.
- **`class-packs.expiring`** is self-rescheduling every 6 hours (one
  waiting run under `job-chain:class-packs.expiring`, restarted by the
  module's six-hour check and at boot). It reads purchases whose date is
  within 8 days, in pages of 500 by id, and per business (its own
  transaction and org context, after `noticeOn`) queues PACK_EXPIRING for
  each whose use-by day is 7 days away in the business's zone (6 when a
  day was missed), with classes left, and that was bought more than 7 days
  before its date. A key already told or waiting is skipped. A business
  that fails is logged and the rest go on.
- **`customer-message.notify`** (UX-014) tells the team a customer wrote
  from their site account: one inbox notice (`message.new`, opening the
  customer's thread, unique on `(messageId, type)`) and an email to the
  owners and admins, as an enquiry's. Only the first message of a turn is
  queued — one after the team last answered or opened the thread
  (`notifications/customer-message-notify.ts`); follow-ups land in the
  thread the team is already pointed at.
- **`customer.data-request.email`** (DEC-172, #1106) is Saroh's email to a
  customer about their "Ask to remove my data" request, from the sign-in
  code sender in the business's name (`site-accounts/data-request-email.handler.ts`,
  words in `data-request-emails.ts`): "received", queued with the request;
  "done", queued inside the privacy removal's last transaction
  (`markRequestsDoneInTx`); "closed", queued with a close without removal
  (never the business's reason). The run re-reads the request (its kept
  email outlives the deleted account), sends, then records
  `data-request:<id>:<step>` as a `CustomerNotice`; a run that finds the
  record says nothing, and a failed send throws to be retried (at least
  once). The request itself raises `team.alert` `{ event: "request" }`
  (`notifications/data-request-alerts.ts`) on the "Data removal requests"
  row, offered to `customer:remove`.
- **Once per event.** Both claim a `CustomerNotice` row keyed to the event
  (`booking:<BookingEvent id>`, `order:<OrderEvent id>`) with
  `createMany({ skipDuplicates })` before writing anything: a Postgres
  transaction cannot carry on after a caught P2002, so never insert-and-catch
  inside one.
- **A bulk move queues each order's notice as a single move does** (B6).
  `orders.stage-batch.commit` commits a held batch ten seconds after it
  is written; each line goes through `order-stage-write.ts`, so every
  moved order gets its own `customer.notify`, and Undo all takes each one
  back or reports `told`.
- **One file per notice** (DEC-174, U2 #1133). Each kind `customer.notify`
  carries is a `defineNotice` file under `site-accounts/notices/` (what it
  is about, read fresh; its sentence, subject line and links; the U1
  switch that stops it, or null) and one line in `notices/index.ts`, with
  its kind in `NOTICE_TEMPLATES`. The handler and the email's layout are
  the same for every kind; never add a `case` to the handler.
  `notices/index.spec.ts` fails for a template with no entry. A kind with
  a switch is asked `noticeOn` on the job's transaction before anything is
  claimed. A notice naming a switch flips that kind's `NOTICE_SENDS` line
  (`notice-settings.ts`) in the same commit, so the switches screen offers
  it; `notices/index.spec.ts` fails otherwise.
- **A notice that asks to be paid** (U10's AUTOPAY_FAILED) declares a
  `secretLink` (`lead`, `make`): the handler passes `make` to
  `queueTransactional`, so the link is minted only when the email really
  goes and the stored body keeps `SECRET_LINK_SLOT`, never the token.
- **Held for an Undo.** A notice whose change has an Undo is queued with
  `enqueueHeldCustomerNotice` (ten seconds unless the Undo lasts longer)
  and taken back with `cancelHeldCustomerNotice(eventKey)`, which says
  whether the customer was already `told`. The order-step helpers call
  them.
- **To the contact's email** (DEC-174 D1). The email goes to the contact's
  own address (`TransactionalRecipient` `CONTACT`, `contactNoticeAddress`):
  a desk, phone or guest customer as much as a site account holder, whose
  verified address wins when it differs (A2). A reserved placeholder is no
  address. Consent is read as for every transactional send.
- **A link back is never a sign-in.** An email's way back to what it is
  about is built from the contact's site (`notice-link.ts`
  `contactSiteOrigin`). A link that must open something without a session
  is a signed token, never a stored secret: the waitlist offer's claim link
  (#1149, `site-accounts/waitlist-claim.ts`) names the entry and its
  `offeredUntil` under an HMAC with its own purpose line, opens only while
  the entry is OFFERED (so it is spent once booked), is read for the site
  it is opened on (another business's site is a 404), and is limited per
  visitor and redacted from logs like the other token paths.
- **Re-read, then decide.** A booking cancelled since isn't confirmed, an
  undone step isn't announced, and the contact goes through
  `resolveContact` (a merge lands on the survivor; a removed contact hears
  nothing).
- **Only the business's own provider emails a customer notice.** With no
  connected EMAIL provider (`emailRoute` in `communications/email-route.ts`,
  read once by the handler and handed to `queueTransactional`), the notice
  goes to the account thread alone, or nowhere. Saroh never sends one from its own
  address: DEC-086's route was reversed on 7 Oct 2026 and its code removed
  (#1134), and `no-saroh-customer-mail.spec.ts` fails if a customer-notice
  module imports one of Saroh's own senders. The `Message` statuses it
  wrote (`ALLOWANCE_USED`, `NO_ALLOWANCE`, `BOOKING_LIMIT`, `STOPPED`,
  `UNKNOWN`) stay readable for any old row.
- **The enquiry auto-reply** (DEC-174 U15, #1146, `ENQUIRY_RECEIVED`,
  `enquiry-received:<submissionId>`). The public submit queues it on its own
  transaction beside the team's `enquiry.notify`, never inside it
  (`enquiry/enquiry-reply.ts`), and only when the submission isn't obvious
  spam (`enquiry/enquiry-words.ts`: markup, three links, a link in a name,
  a wall of text), the business's own email is connected and
  `ENQUIRY_REPLY` is on. A notice marked `emailOnly` never writes to the
  account thread, and with no provider claims nothing. The job sends at
  most one per address per business in 24 hours, counted from the
  `ENQUIRY_RECEIVED` messages to that address (any case) under a
  transaction lock on the address, so runs at once wait for each other;
  none to an address with a `BOUNCED` delivery. Their message is quoted
  back, cut to 500 characters, and never when it carries a link: the
  business's email never carries a link a stranger chose.

- **A team reply in Messages** (DEC-174 U14, #1145, `THREAD_REPLY`,
  `thread-reply:<message id>`, `notices/thread-reply.ts`). The team's reply
  (`ThreadsService.reply`) queues it on its own transaction, held 60 s,
  only while the business's own email is connected and `TEAM_REPLY` is on
  (`site-accounts/team-reply.ts`). Coalesced: every reply queues its own
  job, and only the run for the thread's newest reply sends; its one email
  quotes every reply not yet emailed (back to the last reply whose notice
  has a message, at most 20 and a day before the newest), so replies a few
  seconds apart are one email a minute after the last. Email only, with
  the way back to `/account/messages` while the account area is on. A
  message the customer wrote in between doesn't stop it. Messages has no
  Undo on a reply; Home's Reply holds it before it is sent, so an undone
  one is never written. The Messages tab and Home's Reply say where it is
  emailed (`teamReplyEmailedTo`, the same reads as the send), or that
  nothing is.

- **Overdue reminders** (DEC-174 D3, U20 #1151, `OVERDUE_REMINDERS`, the
  one switch off by default). `invoice.overdue-remind` is an hourly
  self-rescheduling sweep (one waiting run under
  `job-chain:invoice.overdue-remind`, restarted by the invoices module's
  15-minute check and at boot; in `CANCEL_REFUSED`). For each business
  with the switch on (and a lifecycle that bills), between 9 am and 8 pm
  in its time zone, it reads the overdue bills (`overdueBillsWhere`, the
  one definition: never an order's invoice, a credit note or a live
  subscription's latest period invoice, so never one autopay will charge)
  with something left to pay, and sends at most two automatic reminders:
  the first in days 3 to 9 after the due date, the second in days 10 to
  16, counted in whole days in the business's zone (`overdue-remind.ts`).
  Each goes through `InvoiceSendService.remindAutomatic`, the one remind
  path (its lock, one a day counting email, thread and WhatsApp shares,
  the business's own provider only, what is left to pay, AUTO_REMINDED
  with actor JOB), which writes the claim `invoice-overdue:<id>:<1|2>`
  (`CustomerNotice` kind `INVOICE_OVERDUE`) and asks `noticeOn` on the
  send's own transaction after every other check: a run that runs twice
  sends once, and a 429 claims nothing, so a later run sends it. A
  reminder that can't go (no provider, no address) is left quietly, never
  written as SEND_FAILED every hour; the business still has Send reminder.

## Autopay charges — **Current** (D13)

- **`subscription.charge`** runs a renewal's autopay charge in steps, each
  its own run (`subscriptions/charge-job.ts`): `PREPARE` (the order and its
  pre-debit notice), `DEBIT` (at `debitAfter`, asked again hourly while the
  notice is out), `LOOK` (the debit looked up when its webhook is late).
  The renewal writes the first step with the charge's intent on its own
  transaction; each step writes the next with `enqueueChargeStepInTx`,
  which skips a step already waiting for that charge, so a redelivered run
  never forks the chain. The debit is claimed on the intent before it is
  asked, so a run delivered twice debits once. A redelivery that finds the
  debit already claimed (`ALREADY`, PROCESSING) writes the `LOOK` step: the
  run before it may have died between the claim and its next step.
- **An eMandate's debit waits on Saroh's own notice** (DEC-180). `PREPARE`
  queues `AUTOPAY_PRE_DEBIT` with the `DEBIT` step, on one transaction
  (`enqueuePreDebitNoticeInTx` skips a notice already queued or handled),
  26 h before the debit; `DEBIT` reads `preDebitNoticeState` first and,
  with no email gone, lets the charge go (`notTold`: CANCELLED, the
  waiting notice deleted, NOT_CHARGED_NO_NOTICE, the renewal invoice's
  auto-send) instead of asking for it. Rules in `backend-integrations.md`
  → "eMandate: Saroh's notice, or no debit".
- **A charge that stands aside comes back on its own** (review 3). When a
  step refuses for a pay-link checkout the customer has open
  (CHECKOUT_OPEN), `stoodAside` writes, on the same transaction as its
  RENEWAL_FAILED, a `PREPARE` with `resume: true` and the next charge key,
  due when the checkout stops counting as open (`checkoutOpenUntil`). Its
  run finds no intent under that key and queues the charge again through
  `queueInTx` under the subscription's row lock (Retry's lock), unless a
  charge is already under way or a new checkout opened (then it writes
  itself again for that one's end).

## Team alerts — **Current** (F14)

- **`team.alert`** tells the business's own team, as each person chose in
  Settings › Your profile (`notifications/alert-preferences.ts`). A
  producer calls `enqueueTeamAlert(tx, …)` on its own transaction
  (`notifications/team-alerts.ts`): a new order (the create, and an online
  checkout's payment), an invoice's pay link failing (the webhook), an
  invitation accepted, a live custom domain going down or coming back
  (the domain's check, #917, above). `booking.notify` writes its team notice itself (A14)
  and queues `team.alert` with that notice's id for the email only.
- **One notice, filtered per person.** The bell is one org-wide
  `Notification`; `NotificationsService` leaves out, per viewer, the types
  of rows they turned the bell off for or can't read. Email goes from
  **Saroh** (`sendTeamAlertEmail`, `common/email.ts`), provider or not —
  Saroh telling a business about its own business (DEC-011, amended
  2026-10-07) — to each member whose role reads it and who has email on.
  `tellTeam` returns the emails and the handler sends them after the
  transaction commits (at most once). Saroh's email carries fixed words and
  the business's names cleaned (`cleanName`), never a customer's name or a
  run's free text; the bell keeps the full words.
- **Once per event**, claimed as a `CustomerNotice` (`TEAM_TOLD`,
  `team:<event>:<id>`), and re-read first: an unpaid checkout, a payment
  that went through after all, or someone who left again is not announced.
- **Two alerts widen who is emailed**, on the same path and the same
  helper (there is no second team-mail helper): a new website order
  (`ownersAdminsByDefault`) emails the owners and admins as an enquiry's
  notice does, unless they turned the New order email off (UX-042); a
  review asked of a site's reviewers, and a new test release
  (`emailReviewersOf`), email its reviewers, who have no bell (UX-043). A
  provider that refused its keys (UX-012) is emailed too, email providers
  included: Saroh sends it, not the refused key.
- **A provider that stops and starts again** (#555,
  `notifications/provider-alerts.ts`) is told once per incident: "down"
  when a live call's 401/403 flags the connection, "back" when keys entered
  again or a live call accepted on the flagged connection clear it. Each
  is claimed as `team:provider:<id>:<down|back>:<at>`, and the last one
  told decides what may follow ("down" only after none or "back", "back"
  only after "down"), under the `provider-alert:<id>` lock. A claim made
  before #555 (`team:provider:<id>:<at>`) reads as "down".
- **Review alerts** (`team.alert` `{ event: "review" }`,
  `notifications/review-alerts.ts`, UX-043), queued on the review write's
  transaction (`sites/review-alert-queue.ts`): a request or a new test
  release goes to the reviewers (only queued when the site has one); a
  verdict, or a reviewer's first note of a round
  (`team:review-note:<site>:<release|draft>:<author>:<request id>`), goes
  to the bell and the Website row (`site.review.*`), and the person who
  asked is emailed whatever they chose. A note by someone who can publish
  queues nothing.
- **Permission requests and their answers** (`team.alert`
  `{ event: "ask" }`, `notifications/ask-alerts.ts`, DEC-170): the request's
  write puts its notice in the inbox — the business's for whoever may
  answer it, the asker's own (`userId`) for the answer — and queues the
  email on the same transaction with that notice's id. The run re-reads
  the request (withdrawn, replaced or decided since says nothing), claims
  `team:ask:<about>:<id>:<asked|answered>`, and emails exactly the people
  the wording names (`emailUserIds`: everyone with `service:write` but the
  asker; or the asker), whatever their alert choices, with the alert's own
  footer. A booking rules request (#1038) is the only kind today.
- **Order alerts live on the New order row** (`event: "order"` in
  `alert-preferences.ts`, notice types `order.new` and `order.uncollected`).
  A new order type of alert adds its notice type there, so the bell switch
  and the role check cover it. An order someone on the team took (not
  placed online, with an `actorUserId`) writes no bell notice (#874): the
  bell is one notice for everyone, so it rang for the person who had just
  made the sale. Whoever chose email for New order is still emailed. **Not collected** (R34, DEC-032): a site
  order to pay on handover queues `team.alert` `{ event: "uncollected" }`
  with the order, `runAt` the start of the third day after it was placed in
  the business's zone (`queueUncollectedAlert`). The run re-reads it: paid,
  handed over or cancelled since says nothing; not due yet (the zone moved)
  queues itself again for its day (`putOffUntilDue`); else it is told once
  (`team:uncollected:<orderId>`). It never cancels the order. Home's row is
  read live (`home/home-uncollected.ts`), not from the alert. Known gap: a
  pay-on-handover order placed before this shipped has no alert queued;
  Home still shows it.
- **Money alerts** (#1139, DEC-174, `notifications/money-alerts.ts`):
  an order's online payment that didn't go through (`order-failed`, queued
  by the webhook's `applyFailure` once per attempt that failed, never for a
  site checkout not yet paid; `order.payment_failed`), and money captured at
  an amount Saroh didn't ask for (`mismatch`, queued by
  `recordCaptureMismatchInTx` with the owed-back record, so the webhook, a
  look-up and an autopay charge all tell it once; both figures;
  `payment.mismatch` on an order, `payment.mismatch.invoice` on an invoice)
  are on the Payment failed row. A team-made order paid online by the
  customer (`paid-by-link`, queued by `applySuccess` when it moves to PAID;
  `order.paid_by_link`) is on the New order row. Each re-reads first: paid,
  cancelled, credited or refunded since says nothing, and a payment taken at
  the wrong amount says only the mismatch, never "didn't go through" as
  well. Keyed `team:<event>:<paymentIntentId>` (a mismatch adds the
  captured payment's attempt). A failed pay-link payment never says "the
  same link": a link is shown once (DEC-110), so the words say a new one is
  needed and where to share it.
- **Members alerts** (DEC-174 U19, #1150, `notifications/member-alerts.ts`),
  on the Members row (bell on, email off; `subscription:read`, Payments
  on): a member's own cancel or pause from their account (`member`,
  `cancelled` / `paused`, queued by `recordSubscriptionEvent` only for a
  `CUSTOMER` actor, keyed `team:member:<SubscriptionEvent id>`) and autopay
  cancelled at their bank (`autopay_off`, queued by `applyMandateChangeInTx`
  on the `PROVIDER` cancel, keyed `team:member:autopay_off:<mandateId>`).
  Nothing the team did is told. Each re-reads: a pause started again, a
  cancel kept, autopay set up again or a membership ended says nothing.
  The bell opens the person's Memberships (`member.*`, `contactId`).
- **Refunds told** (#1143, DEC-174, `payments/refund-notices.ts`): an
  online refund the provider took tells the customer "₹X for your order …
  is on its way back to how you paid" (`customer.notify` `REFUND_SENT`,
  behind the REFUND switch), keyed `refund:<PaymentRefund id>` and queued
  by whichever write records the provider took it: the refund call
  attaching the provider's id (`settleFromProvider`), or the refund
  webhook settling Saroh's row. A refund by hand (cash at the counter) is no
  `PaymentRefund` and tells nobody; one made in the provider's dashboard, or
  the ₹1 autopay check's, isn't sent from here. No money back tells the team
  on the Payment failed row (`team.alert` `refund`): "refused" from the
  write that moved the row to FAILED on the provider's no (`failRefund`,
  which skips whoever asked and saw it on screen; a booking's automatic
  refund tells everyone), "failed" from the webhook's `failProviderRefund`.
  Only the write that moved the row to FAILED queues it, so a redelivered
  webhook tells nobody twice; keyed `team:refund:<change>:<id>`. The alert
  re-reads first: a refund the provider says went back after all, or money
  handed back since by another refund, says nothing; it says when the
  customer had already been told it was on its way. Types
  `refund.refused|failed` open the order, `.booking` the booking, `.invoice`
  the invoice.

## Scheduled go-live — **Current** (DEC-071, T10)

- **`site.go_live`** puts a test release live at the time the merchant
  chose, in the business's zone (`businessTimezone`; a time the clocks
  skip is refused, not moved). Scheduling writes the release's schedule
  columns and the job, `runAt` = the instant, in one transaction
  (`sites/test-release-schedule.ts`). The payload is
  `{ testReleaseId, goLiveAt }`.
- **The release row is the lock.** Scheduling, cancelling and the run each
  take it `FOR UPDATE`. Cancel (and moving a schedule) deletes the job
  fenced on `status = 'PENDING'`; a PROCESSING job answers 409 "going
  live now". A partial unique index allows one live schedule per site.
- **Re-read, then decide** (`sites/go-live.handler.ts`). A run whose
  release was cancelled, moved (`goLiveAt` differs), went live or was
  discarded does nothing. Then it doesn't go live, and says why, when the
  site was published after it was scheduled (`scheduledOverPublicationId`,
  KTD-14), when the person who scheduled it left or can no longer publish,
  or when "Publishing needs approval" is on and the release isn't approved
  and no owner override was recorded. Otherwise it goes live through
  `goLiveWithRelease` (so `putLive`) as the person who scheduled it, passing
  the stored override (while they are still an owner), so it is recorded
  as OVERRIDDEN exactly as going live by hand with one is (T9).
- **A clear no-go never retries.** It records `NOT_LIVE` with the reason and
  clears the schedule, so the merchant can go live now or schedule again. A
  transient failure throws and the worker retries; the last attempt records
  `NOT_LIVE` before giving up, so a schedule never hangs as "scheduled".
- **Told either way** through `team.alert`, event `site`, claimed once per
  release and instant (`team:site:<releaseId>:<goLiveAt>`). The Website row
  is offered to whoever holds `site:publish`, bell and email on by default,
  and only while `SITE_TEST_RELEASES` is on. Whoever scheduled it is emailed
  whatever they chose.
- A queued job still runs with `SITE_TEST_RELEASES` off (KTD-16): it is a
  go-live the merchant was told would happen.

## Scheduled post — **Current** (editor redesign U17a)

- **`post.go_live`** is Publish post › Later (`content/post-go-live.handler.ts`).
  Scheduling writes `Post.scheduledAt`, `scheduledByUserId` and one PENDING
  job (`runAt` = the instant, payload `{ postId, at }`) on one transaction
  (`content/post-schedule.ts`); moving it drops the waiting job first.
- **The post's row is the lock** (`FOR UPDATE` in `publishPostInTx`, taken
  after the plan meter's advisory lock). A run whose `scheduledAt` no longer
  equals its `at` (moved, cancelled, published or taken off by hand) does
  nothing, so two runs for one instant publish once.
- It publishes the draft as it is then, as the person who scheduled it.
  A clear no-go (they left, can't write sections, the plan paused the post
  or has no room) clears the schedule and writes a `not_published`
  revision with the reason, and never retries; the last failed attempt
  records the same. Nobody is alerted yet (History shows it).

## Site page cache — **Current** (#863)

- **`site.pages.revalidate`** tells the merchant sites' Worker which kept
  pages to stop serving (`sites/page-cache.job.ts`). The payload names
  sites (`siteIds`), products (`productIds`) or stock rows
  (`stockLevelIds`), plus the business when the products may be gone (a
  delete); the handler resolves them, as they stand, into the tags the
  renderer keeps pages under (`site:<id>`, `site:<id>:products`,
  `site:<id>:product:<id>`) and POSTs them, signed with
  `SITE_RELAY_SECRET`. A 2xx or nothing to name ends it; anything else
  throws and is retried. Queued only while `SITE_PAGE_CACHE` is `on`.
- **Who queues it** (`sites/page-cache-revalidate.ts`): `putLive` (every
  publish, restore and go-live), a web-address change, a post published,
  unpublished or deleted, trackers saved or switched by Saroh, the business
  logo set or removed (it is the icon of a site with none of its own,
  DEC-124), how the business is reached (its phone, contact email, social
  links, the registered address, its choice or its map link, and a
  location's name, address, map link, hours or kind: the footer reads them live, DEC-128; cause
  `contact`, `enqueueBusinessSitesRevalidation`), the business's own domain
  pausing or coming back with its plan (every page then names another
  address as its own, DEC-139; cause `domain`), how the business's prices carry GST (its
  choice, its registration, its GSTIN or state: every price's GST words are
  read live; cause `prices`), and the catalogue. **Stock is heard at its locks:** every flow that changes a
  stock row or how a product counts takes `lockStockLevels`, `lockProduct`
  or `lockProducts` (`products/stock-levels.ts`, the lock order), and those
  queue on the same transaction, once per row or product per transaction.
  A new stock writer that keeps the lock order is covered; one that skips
  it isn't. `page-cache-triggers.spec.ts` pins the rest. A price or detail
  saved outside a transaction queues after its write.
- **A business with no live site still queues** on a stock change: knowing
  would cost a read in the hottest stock paths, so the handler finds no
  site and ends. The one place the "never enqueue a no-op" rule bends.
- **A write to a draft queues nothing.** A kept page is a published page,
  and a site's draft (its sections, its style, its footer) reaches one only
  through `putLive`. So bringing a site up to its template
  (`sites/template-sync.ts`: a module switched on, and the template upgrade,
  DEC-141) writes drafts and queues no revalidation. The upgrade is a
  command run by hand, not a job
  (`docs/architecture/runbooks/TEMPLATE_UPGRADE.md`): each site is one
  transaction and a site already upgraded is skipped, which is what makes it
  safe to run again.

## Plan limit notices — **Current** (plans catalogue U13)

- **`plan.limit.notice`** tells a business it has used 80% of a plan
  limit, reached it, or (the site's checkout, a soft cap) gone past it.
  A metered write queues it on its own transaction only when it crosses
  one of those lines (`MeteringService.roomInTx`, `crossesNotice`), so a
  write under 80% queues nothing. Payload: `{ organizationId, moduleId }`.
- **Re-read, then decide** (`billing/plan-limit-notice.handler.ts`): with
  `PLAN_ENFORCEMENT` off since, the row uncapped or off, or the count back
  under 80%, it says nothing. Otherwise it counts again and words the
  notice with `limitNotice` (`@saroh/pricing-catalog`).
- **Once per row, level, limit and window**, claimed as a `CustomerNotice`
  (`PLAN_LIMIT`, `plan-limit:<row>:<warn|full|over>:<limit>:<month|all>`)
  before the inbox row (`plan.limit`, owners and admins) is written; a
  monthly limit's window is the month in the business's zone, so next
  month warns again.
- **A total cap of one says nothing until it is passed** (`quietAtOne`,
  UX-041): the business's one website or owner is filled by setting it up.
  A monthly cap of one still warns.
- **A notice that no longer stands is cleared** when the inbox is read
  (`billing/limit-notice-clear.ts`): the count back under its line, a new
  month, a changed limit or an uncapped row deletes the notice and its
  claim, so crossing the line again tells again. It never throws.

## Plan change notices — **Current** (UX-041)

- **`plan.change.notice`** tells a business its plan changed when it
  didn't change it itself: staff set a plan until a date (told now, and
  again just past the date), or ended one early
  (`admin/admin-overrides.service.ts`). Payload `{ eventKey, fromPlanId,
overrideId, reason }`. Re-read, then decide
  (`billing/plan-change-notice.handler.ts`): still on `fromPlanId` says
  nothing; an override ended before its date says nothing at its date.
  Once per event (`PLAN_CHANGED`), inbox type `plan.changed`. Gap: a move
  the hourly sweep applies (`plan-moves.ts`) and the provider halting a
  subscription queue none yet; `pricing.move.notice` tells the first a week
  ahead.

## Pricing catalogue — **Current** (plans catalogue U4)

- **`pricing.site.revalidate`** tells saroh.in that the published pricing
  changed (KTD-10). A publish or roll back that is live at once queues it on
  its own transaction; a scheduled version queues it for its `goLiveAt`.
  Queued only when `PRICING_SITE_URL` and `PRICING_REVALIDATE_SECRET` are set; a failed
  call throws and retries, and never touches the publish. A version held for
  its billing-provider plans is refreshed by the sync (U15), not here.
- **`pricing.move.notice`** tells a business, seven days ahead, that "move
  them" moves its plan (KTD-4). One per moved subscription whose plan reads
  differently on the new version. Re-read, then decide: a move cancelled,
  replaced or applied says nothing; once per move, claimed as a
  `CustomerNotice` (`plan-move:<subscriptionId>:<pendingFrom>`). Cancelling
  the version, or a newer move, deletes the notices still PENDING.

## Saroh billing — **Current** (plans catalogue U15)

- **`billing.provider-plans.sync`** makes a published version's paid plans at
  Saroh's billing provider (RECOMMENDATIONS 5). Queued on the publish's own
  transaction, one waiting per version; while rows are PENDING it re-queues
  itself with a growing pause, so the queue's own retries aren't spent.
  Asking for a plan made under the row's id first keeps a repeat from making
  a second. The last row SYNCED puts a version past its go-live live and
  queues `pricing.site.revalidate` on the same transaction.
- **`billing.provider.cancel`** cancels a provider subscription (now, or at
  the cycle's end) after a plan change commits: the change never waits on the
  provider. A refusal is not settled (17 Oct 2026): the job asks where the
  subscription stands — ended (or in its last cycle, told to end with it) is
  done, authorised with no cycle running is cancelled now — and otherwise
  queues itself again with a growing pause (15 minutes to a day, its count
  in the payload), telling an operator after 8 tries and stopping after 14.
  A provider that can't answer (5xx, 429, the network) gets the queue's
  quick retries, then joins the same chain from the queue's last try,
  never dead-lettered. `withdrawProviderCancelsInTx` takes back the ones
  still waiting when a payment is honoured; one already running checks
  before it asks the provider and before it queues itself again, and
  stands down when the business is billed through that subscription again
  (live, not ending, the business not closing).
- **`billing.profile.sync`** (DEC-167) makes a billing profile's one
  customer at Saroh's billing provider, or sends its details as they are
  now: queued in the transaction that made or saved the profile (sign-up,
  a profile's edit, a checkout's details step) and by an operator's Sync
  again, at most one waiting per profile (`enqueueBillingProfileSync`).
  Skips with no provider keys (a warning in production); retried by the
  queue (10 tries); a refusal is logged, left as an admin note once, and
  dropped (`billing-customer.ts`). Profiles from before are queued by
  `backfill/billing-profiles.cli.ts`. DEC-165's **`billing.customer.sync`**
  stays registered for jobs already queued: it syncs the business's
  profile, and does nothing for a business without one.
- **`billing.payment.notes`** (17 Oct 2026) puts Saroh's invoice number,
  business and checkout on the provider's payment once Saroh's invoice
  has its payment id: queued on the invoice's transaction, retried by the
  queue (10 tries), a refusal or the last try logged
  (`billing_payment_notes_failed`) and left as an admin note
  (`payment-notes.job.ts`).
- **`billing.refund.double-charge`** (DEC-164) refunds a double charge in
  full through the provider: claimed once per payment by a platform audit
  row on the webhook's transaction, which queues it. A refusal (4xx) is
  never retried: an admin note asks the owner to refund it by hand, in
  the provider's words, with an ERROR log. No answer (5xx, network) is
  retried by the queue (20 attempts, about an hour, each failure logged at ERROR), the
  same note on the last. Once refunded it writes a second audit row,
  queues `billing.email` `DOUBLE_CHARGE_REFUNDED` and leaves an admin note
  that it was refunded (`double-charge-refund.job.ts`). The refund is kept
  as a `BillingRefund` (DEC-166), and an operator's "Check the refund
  again" queues the job anew with its claim's payload: after a hand
  refund the provider answers with that refund, so it completes without
  refunding twice.
- **`billing.reconcile`** (DEC-166) is the daily self-rescheduling sweep
  (`billing-reconcile.job.ts`, one PENDING run,
  `Job_one_pending_billing_reconcile`, restarted with the plan-move sweep's
  six-hourly check and at boot; `CANCEL_REFUSED`). It reads back what the
  provider took on every live provider subscription and every one ended or
  begun in the last 40 days (`reconcile.paidCharges`, at most 400 a run): an
  invoiced payment keeps the provider's amount and one that differs from
  the invoice's total is raised; a payment with no invoice and no
  double-charge claim is raised once (`dedupeKey`). It invoices nothing
  itself. A reference the provider can't answer is logged and skipped.
- **Every billing ops notice is also a Needs-action row** (DEC-166,
  `BillingAction`, `billing-actions.ts`), so a job that gives up on a
  money problem leaves something Admin › Billing lists across businesses,
  not only a note on one business. Admin › Jobs may retry a failed
  `billing.provider.cancel`, `billing.refund.double-charge` or
  `billing.payment.notes` of a suspended or closing business
  (`PROTECTIVE_JOB_TYPES` in `admin-operations.service.ts`): they stop or
  give back money and never act for it.
- **`billing.email`** (U17) is Saroh's own mail to a business: an
  invoice with its PDF (queued with the invoice), a failed charge (queued by
  the webhook on `pending` or `halted`), a first month or a free trial
  ending (U16 queues it, `enqueueBillingEmail`), a plan about to renew
  (#804: `RENEWAL`, queued by the hourly sweep 3 days before each autopay
  charge, below), a plan that ends (#805)
  and a 12-month term that ends (DEC-100: `TERM_ENDING`, queued by the
  hourly sweep with an inbox notice, claimed once per subscription, end and
  stage, and silent once a renewal is authorised). To everyone whose role has `billing:manage`, in
  one message. Re-read, then decide: an invoice already emailed
  (`emailedAt`), a failed charge paid since, a subscription no longer
  trialing say nothing; a notice is claimed as a `CustomerNotice`
  (`SAROH_BILLING_EMAIL`) once it has left. A send that fails throws and is
  retried; no recipient or no mail set up ends the job with a log line.
- **Saroh's renewals on tokens** (billing map U8, `billing/tokens/`), three
  types, each touching only a business whose `collection` is `TOKENS`:
    - **`billing.renewal.sweep`** (`renewal.job.ts`) is hourly and
      self-rescheduling, one waiting run under the advisory lock
      `job-chain:billing.renewal.sweep` (no partial index, so no migration).
      Its steps, in order: checkouts past `expiresAt` EXPIRED (a yearly plan's
      packs no add-on bill paid for end with them); cycle start (a pending
      plan or removal frozen into the bill of a cycle that has begun goes
      live, the year-end merge too; Free chosen ends the plan); stuck charges
      (lines and `saroh_charge_outcome_unknown` only); lapse; payment due;
      the T-2 charge (a CREATED `RENEWAL_DEBIT` and its PREPARE); the freeze
      (7 days ahead, a yearly plan's 30; the token read from Razorpay first,
      outside the transaction); the 3-day reminder (a yearly bill by link: 7
      and 1 days). Batches of 200, a transaction per business, one that fails
      logged (`saroh_renewal_step_failed`) and passed. One line a run:
      `saroh_renewal_sweep picked=… billed=… charged=… payLink=… skipped=… ms=…`.
      `sweepOne(organizationId, now)` runs it for one business (U13's dev tool).
    - **`billing.renewal.charge`** (`renewal-charge.job.ts`, `{ chargeId,
step, tries }`): PREPARE (the order and its notice; the flag and the
      token re-checked; past `PREPARE_CUTOFF_MS` a bill to pay), DEBIT (one
      guarded `UPDATE … SET status = 'DEBITING'` with EXISTS on the bill and
      the token; `NOT_YET` asks again hourly) and LOOK (`lookChargeOnce`,
      which U9's webhook and reconcile call too). Claim, call, outcome: no
      provider call inside a transaction. Waits and tries are
      `subscriptions/charge-job.ts`'s.
    - **`billing.renewal.warnings`** (`renewal-warnings.job.ts`) is daily at
      09:00 IST, one waiting run under `job-chain:billing.renewal.warnings`:
      a card token expiring before a renewal within 14 days (read from
      Razorpay), an offer price ending within 7 days per stream, and a bill
      in payment due with 2 days left.
      Both chains start at boot and from the six-hourly check only once a
      business is on tokens, so nothing runs before the switch is turned on.
      Their emails are `billing.email` kinds `BILL_TO_PAY`,
      `PAYMENT_DUE_REMINDER`, `CARD_EXPIRING`, `OFFER_ENDING`, `AUTOPAY_OFF`
      and `ADDONS_LAPSED`, each claimed once as a `CustomerNotice` when queued
      and re-read when sent; a bill-to-pay email mints the bill's public pay
      link as it is sent. `SAROH_BILLING_TOKEN_CHARGES` off makes every
      renewal a bill to pay (`KILL_SWITCH`) and stops PREPARE and DEBIT.
      **`billing.token.cancel`** and **`billing.token.expire`**
      (`token-cancel.job.ts`, U9) cancel a token Saroh stopped using, with
      back-off like `billing.provider.cancel`, and read an unconfirmed setup
      once a day after it was made. **The daily money step** (U14,
      `tokens/money-check.ts`) runs at the end of `billing.reconcile`, after
      its sweep: yesterday's counts as `saroh_money_daily` and seven
      invariants, each breach a deduped Needs-action row; its report rides on
      the next reconcile run's payload, which the `saroh-money` Health row
      reads.
      Before it lapses a bill or opens its payment due, the sweep asks
      Razorpay about a one-time or pay-link order still ORDERED
      (`reconcileBillOnce`, U9).
- **Saroh's token chains** (billing map U9, `billing/tokens/token-cancel.job.ts`,
  `{ mandateId }`, the business's `organizationId` on the job):
    - **`billing.token.cancel`**, queued by `markTokenForCancelInTx` in the
      same transaction: cancels the token at Razorpay (read first, so
      "already cancelled" is success), then CANCELLED on its row. A refusal
      or no answer is asked again on `billing.provider.cancel`'s delays;
      `saroh_token_cancel_stuck` at try 8, `saroh_token_cancel_given_up` at
      14, when it stops.
    - **`billing.token.expire`**, queued at each setup write for its
      `setupExpiresAt` and a minute after a setup's token is linked: reads
      the token and settles it (confirmed, rejected), or fails it
      `setup_expired` once unconfirmed past its day
      (`saroh_token_unconfirmed_off`). The old token stays current.
    - Once on boot, under `job-chain:billing.token.catch-up`, every PENDING
      setup and every marked token with no job of its kind gets one. The
      daily `billing.reconcile` then runs `reconcileBills` (lost captures,
      lost token changes) after its own references.
- **`billing.addons.sync`** (U16) puts a subscription's QUEUED add-on
  charges (`SubscriptionAddonCharge`) on its provider subscription's next
  charge, queued with the rows (a purchase, a renewal, a change of
  provider subscription). Each row goes under its own id as the reference
  and only a QUEUED row becomes SENT; a refusal is logged and the row
  waits for the next charge; anything unanswered is retried. Razorpay
  keeps no reference, so its adapter first looks for an add-on on the
  subscription whose description is `saroh_ref:<row id>` and posts only
  when there is none: a retry after a lost answer or a failed SENT mark
  never adds the item twice (22 Oct 2026).
- **`billing.moves.apply`** is the hourly self-rescheduling sweep (one
  PENDING run, a partial unique index): due pending moves that are ready
  (`plan-moves.ts`) and OPEN checkouts past `expiresAt`. A paid
  subscription's move is applied by its renewal webhook first. Its last
  step is the renewal reminder (#804, `renewal-reminder.ts`,
  `renewal-reminder-notice.ts`): an ACTIVE paid autopay subscription whose
  period ends within 3 days is claimed once per subscription and period
  end (`CustomerNotice` `RENEWAL_REMINDER`,
  `renewal-reminder:<subscriptionId>:<periodEnd>`) and queues a `RENEWAL`
  email on the same transaction: the charge with GST (coupon and add-ons
  owed on it included), the date in the business's zone, and Plan and
  billing. Silent, in the sweep and again when the email runs
  (`renewalReminderOf`), for Free, TRIALING (the trial-ending email names
  that charge), PAST_DUE, a period that ends the plan
  (`cancelAtPeriodEnd`), a move due by then, a SCHEDULED checkout starting
  by then, a year paid once, and a monthly term's end (DEC-100's notices).
  Email only: no inbox notice for a routine charge. Before it, the domain
  step (DEC-139, `domain-plan-notice.ts` `sweepDomains`): for every
  business with a connected domain it tells an end the plan's own notices
  didn't, starts the 3-day clock when the plan stops including a domain,
  says once when the domain is paused, and clears its claims once the plan
  includes one again. Its claims are `DOMAIN_ENDING`
  (`domain-ending:<end>:<stage>`), `DOMAIN_PLAN_ENDED`
  (`domain-plan-ended`) and `DOMAIN_PAUSED` (`domain-paused:<clock>`); its
  email is `billing.email` kind `DOMAIN`, re-read before it is sent.
