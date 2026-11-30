# Observability

> **Read when:** adding logging, a fallback or degraded path, a health check, or
> error tracking.
> Adapted from claude-patterns `devops/04-observability.md`.

## In place — **Current** (`apps/api.saroh.in/src/common/logging`)

- **Correlation ids.** `correlationIdMiddleware` reads `x-request-id` or
  `x-correlation-id`, keeps it in `AsyncLocalStorage`, and returns
  `X-Request-Id`; error responses carry `correlationId`.
- **One structured line per request** from `LoggingInterceptor`, and
  `structuredLogger` for JSON events such as `api_started`.
- **Redaction** by denylist in `redact.ts`: `authorization`, `cookie`,
  `set-cookie`, API keys and sensitive fields never reach the sink.
- **5xx errors** are logged server-side with the stack and redacted headers; the
  client gets a generic message.
- **Better Auth's 5xx too.** It answers `/api/auth/*` itself, outside Nest's
  filter, so `createAuth({ onServerError })` hands its server errors to
  `reportAuthServerError` (`common/auth/report-auth-error.ts`). Never a 4xx.
- **Health:** `GET /health`, `/health/live` and `/health/ready`. Readiness fails
  on an unreachable database, an unfinished migration and an unreadable job
  queue.
- **Activation metrics** go through the versioned analytics event contract only —
  never free-form logs, never customer identifiers (18 §3).
- **A business's way out is one grep** (#921): every provider call made
  while it is closing or after it is deleted — a refund's send, Saroh's
  billing cancel, a custom hostname or stored file removed, the autopay
  mandates read, keys removed — logs
  `deletion_provider_call org=… provider=… call=… result=… ref=…`
  (`organizations/deletion-provider-log.ts`): INFO when it worked, WARN
  when not, every value squeezed to an id's characters, so no personal
  data, card data or key can ride along. The steps and their results are on
  the admin ledger and the console's deletion trail.
- **What a legal hold stopped is in the log too** (DEC-122), ids only,
  WARN: `organization_deletion_cleanup_held org=… reason=legal-hold`
  (a clean-up stood aside), `organization_deletion_cleanup_step_held
org=… step=…` (a hold landed mid-run),
  `organization_retention_erase_held org=…` (the eraser stopped), and the
  deletion sweep's and the eraser's summary lines carry `held=<count>`. A
  steady `held` count is expected while a hold lasts; a `…_step_failed`
  line is the one to act on.
- **The retention jobs log counts only**: `organization_retention_erase
erased=… more=… failed=… waiting=… held=…` with business ids, one
  `organization_retention_erase_one org=… <step counts>` per business, and
  `security_logs_retention deleted=… <Table>=…`. Never a name, an address
  or an email.

## Rules

- **Current** — Log with the class `Logger` or `structuredLogger`, with
  identifiers (request, organization, job, external id) — never payloads, never
  `console.log` (none in `modules/`).
- **Adopted** — **Every degraded path logs at a level someone watches and says
  what volume means,** beside the code. Current for the job queue (lease lost:
  WARN; no handler: ERROR); not audited elsewhere.
- **Adopted** — Levels: ERROR when a user-visible operation failed or an invariant
  broke; WARN when a degraded path was taken; INFO for state transitions worth
  reconstructing.
- **Adopted** — Frontend boundaries show `error.digest` and log the error. Gap:
  `app.saroh.in/app/error.tsx` does not show the digest.

## How long logs are kept — **Current** (DEC-122)

The Privacy Policy: security logs (IP address, browser, sign-in times,
errors) are kept one year.

- **In the database, the API enforces it**: `SECURITY_LOG_RETENTION_DAYS`
  (365) in `apps/api.saroh.in/src/modules/organizations/retention.ts`, and
  the daily `security-logs.retention` job (`backend-jobs.md` → Retention)
  for sign-in sessions, customers' site sessions and sign-in codes, and the
  older store logs. The audit trails are records and are not pruned.
- **Outside the database, nothing in this repository sets it.** The API's
  own log is the container's stdout on its host: how long it is kept is the
  host's (Coolify's and Docker's log rotation). Requests and errors at the
  edge are Cloudflare's logs: their retention is the Cloudflare account's
  (Workers Logs, and Logpush if it is ever turned on). Whoever changes
  either sets it to match the policy and writes it down in the host's own
  runbook, which is not in this public repository.

## Error tracking and product events: PostHog — **Current** (DEC-125, DEC-160)

What is sent from where, the scrubber's rules, the limits and how to switch
it on: `docs/architecture/ERROR_TRACKING_AND_UPTIME.md`. The rules a change
must keep:

- **Off without a key.** No SDK loaded, no client made, nothing sent. A new
  call site never needs its own "is it on" check: it calls the seam.
- **Errors go through the seam, never straight to an SDK.** The API:
  `reportError()` and `reportJobError()`
  (`src/common/observability/report-error.ts`); only `posthog.ts` beside it
  imports `posthog-node`. A handler mounted outside Nest (Better Auth's)
  never reaches `AllExceptionsFilter`: give it its own way to the seam, for
  5xx only, with a route's shape and no headers. The frontends: `reportError()` from
  `@saroh/ui/lib/report-error` in a boundary, and nothing else; each app's
  `instrumentation-client.ts`, `instrumentation.ts` and `worker.ts` do the
  rest.
- **Merchant sites report from the server only.** Nothing of PostHog's in
  `apps/saroh.app` or `packages/site-blocks` beyond the server reporter:
  `pnpm run check:merchant-site-tracking` fails the gate.
- **One scrubber**, `@saroh/error-tracking`. Send ids and route templates,
  never a body, a header, a query string, a name, an email, a phone number
  or an amount. A new fact beside an error goes through `scrubContext`.
- **A product milestone is sent by the API, once, from the activation
  ledger** (`modules/analytics/product-milestones.ts`). The list is closed
  (DEC-187: the nine milestones and the two upgrade-prompt events; DEC-209:
  the thirteen workspace events, sent every time through `workspaceAction`):
  one more is the owner's decision, not a call site's. A milestone's properties are
  the plan, the kind and where the business came from (`src`, utm,
  `referral_channel`, `referrer_code`, `manager_code`); codes go only to
  these server-side events, never to a browser tag (DEC-127). Never capture
  a product event from a browser.
- **Session replay is the signed-in workspace and saroh.in only**
  (DEC-125, amended 10 Oct), on in production only. The workspace masks
  everything but Saroh's own words and starts after its one-time notice;
  saroh.in starts after the cookie notice is accepted, through
  `startRecording` (`apps/saroh.in/lib/tags.ts`) alone, which cuts the
  page's address back first. Never accounts, the
  admin console or a merchant site (`check:merchant-site-tracking`). What a
  screen marks, and how: `frontend-design-system.md` → Session recordings.
- **Page visits are the same two apps, under the same rules** (DEC-160):
  `$pageview` and `$pageleave` only (and `$web_vitals` with them, no
  attribution, no network timing, owner 6 Nov 2026), switched by
  `NEXT_PUBLIC_POSTHOG_ANALYTICS`, sent by the instance that records. A
  page is named by the app (`browserTracking.pageview(route)`), never read
  from the address bar: the workspace gives the route's shape
  (`routeShape`), saroh.in the address its allow-list leaves
  (`pageRoute`). A new screen needs nothing; a new place that calls
  `pageview` is refused by `replay-scope.test.ts` and
  `check:merchant-site-tracking`.
- **A setting handed to the SDK is checked against what the SDK sends.**
  `replay-playback.*.test.ts` run the real posthog-js and its recorder
  against a fake PostHog; a change to `replayConfig`, `siteReplayConfig` or
  the SDK's version runs them. To look by hand: a real browser, and a
  click (ERROR_TRACKING_AND_UPTIME.md → Checking it by hand).
- **Degraded paths it adds, and what volume means:**
  `posthog_send_failed` (WARN): PostHog refused a batch or couldn't be
  reached; a steady stream means the key or host is wrong, or PostHog is
  down. `error_sink_failed` (WARN): the forwarder itself threw; any at all
  is a bug in it. `auth_error_report_failed` (WARN): the same, for an
  error inside Better Auth. `posthog_environment_missing` (ERROR, once at boot): the
  host has a key and no `POSTHOG_ENVIRONMENT`, and nothing is being sent.
  `product_milestone_not_sent` (WARN): the ledger has the milestone and
  PostHog's copy is missing. `job_failed_final` (ERROR): a job failed its
  last attempt; any at all is worth a look.

## Ad tags: saroh.in only — **Current** (DEC-127)

Saroh's own advertising tags (Google Ads, the Meta Pixel) and Google
Analytics. What is sent and how to switch it on:
`docs/architecture/ADS_TRACKING.md`. The rules a change must keep:

- **One loader.** Only `apps/saroh.in/lib/tags.ts` adds a third party's
  script or calls `gtag`/`fbq`. A new conversion is a name in its
  `Conversion` type and one `fireConversion()` call; a Google Analytics
  event is `track()` (`lib/analytics.ts`). Neither needs its own "is it
  allowed" check.
- **Nothing before consent, and advertising is its own answer**
  (`lib/consent.ts`). The notice asks about two things: understanding the
  site (Google Analytics' visit counts and the recorder, one answer) and
  advertising. What an accept covered is kept with it, so one from before
  the notice said it records is asked once about recording and is never
  stretched. Every sentence the notice can show is in `question()`
  (`app/site-tags.tsx`), with a test for each. The team's browser and one sending Do Not Track or
  Global Privacy Control are never tagged. Off without an id, and off
  everywhere but production.
- **Only the fact.** Never an email, a phone number, a name or anything a
  visitor typed, hashed or not: no enhanced conversions, no advanced
  matching.
- **A page reads its query through `readAddress()`**
  (`lib/page-address.ts`), never `location.search`: before a tag loads the
  address is cut back to one allow-list, so no tag reads a referral id, an
  invitation, an email or a token from it. A new parameter is cut unless it
  is added to that list, and only campaign data or the page's own choice
  belongs there.
- **Nowhere else.** No ad tag, ad id or ad host in the workspace, the
  console, accounts, `apps/saroh.app` or `packages/site-blocks`:
  `pnpm run check:merchant-site-tracking` fails the gate. A merchant's own
  trackers on their own site (#889) are the files that check allows by name.
  A conversion that happens on another host is counted the way sign-up is:
  by passing through a page on saroh.in (`lib/welcome.ts`).

## State in one process, and a second replica — **Current** (U17, 11 Nov)

Audited before the public API opens (plan 2026-11-10-001, U17): what each
API process keeps to itself, and what happens with two replicas. Add a row
here when you add a `Map`, a cache or a timer that outlives a request.

- **Jobs are replica-safe.** The worker claims with `FOR UPDATE SKIP LOCKED`
  and a lease (`jobs/prisma-job-queue.ts`), so two workers never run one job.
  Every recurring chain (`setInterval` → `ensureScheduled` in each module's
  `onModuleInit`) is held to one pending job by a partial unique index
  (`Job_one_pending_*`) or a `pg_advisory_xact_lock` on `job-chain:<type>`,
  so two replicas starting both chains still leave one.
- **Start-up checks run once per replica**, and may: `HeldStockWatch` only
  reads and logs; `AdminOperationsService` resumes an interrupted bulk
  operation, claiming each item with a conditional update. A replica that
  starts while another runs the same operation puts its RUNNING items back
  to PENDING, so one item can run twice; every executor skips work already
  done, which keeps that safe. Keep it so for any new operation kind.
- **Durable across replicas:** the public API's limits (`rate-limits/`, Redis;
  without it each replica limits at the cap ÷ `API_REPLICAS`, so set
  `API_REPLICAS` when you scale), sessions, jobs, idempotency and everything
  else in Postgres. MCP is stateless (no session to pin).
- **Per process, and fine to differ for a few seconds:** the key-context cache
  (`api-keys/key-context.cache.ts`; a membership, role or pause change clears
  it on the replica that made it, the others within its TTL), the per-business
  caps (`rate-limits/caps.ts`, a minute), `LiveReadCache` reads, the plan and
  over-limit caches in `billing/`, link previews, analytics labels and facts,
  parsed catalogue versions (immutable), auth instances per host, and the
  last-used throttles (`touched`) on keys and AI connections.
- **Per process, and one replica assumed:** Ask AI's running turns
  (`ai/turn/turn-registry.ts`), which Stop aborts by turn id. With two
  replicas a Stop that lands on the other one finds nothing and the turn
  runs to its end; move it to Redis pub/sub before scaling. The stuck-turn
  sweep (`ai/usage/stuck-turns.ts`) runs on a timer in every replica, which
  is safe: one conditional update fails each row once.
- **Shared in Redis** (`SharedRateLimiter`, 18 Nov 2026): the limits that
  guard money, sends or outbound work (site codes, enquiries, contact,
  reports, the waitlist, booking requests and holds, coupon tries, share
  cards, public pay, shop checkout, the link preview, the WhatsApp code
  ceiling, the per-person request ceiling). With `REDIS_URL` unset or Redis
  failing they limit in process and say `rate_limit_open` at WARN.
- **Per process, and N times looser with N replicas** (each also starts empty
  on every deploy): the remaining `FixedWindowRateLimiter`s (shop and site
  page reads, reviews, tools, …), Better Auth's own sign-in and code limits
  (its default memory store; the durable per-address code cap covers
  sign-up and code mails), the site-account email-change cap
  (`site-accounts/email-change.service.ts`) and the sign-in code failure
  alert (`code-delivery.ts`). Move one to `SharedRateLimiter` the day it's
  abused.

## Ask AI's alarms — **Current** (DEC-220, plan 2026-11-13-001 U8)

- **Spend alarm** (`ai/ops/spend-alarm.job.ts`, chain `ai.spend-alarm`,
  every 15 minutes): this UTC month's recorded AI cost (every `AiUsage`
  row, counted or not) against `ai.spendForecastMicroUsdPerMonth`. At
  `ai.spendAlarmWarnRatio` of it, every active Platform owner is emailed
  once a month; at `ai.spendAlarmHaltRatio` the Saroh-wide halt (`ai.halt`)
  is set with the reason "spend alarm: …" by `system:ai-spend-alarm` and
  they are emailed, also once a month, so a halt lifted after looking stays
  lifted. It never touches the `ASK_AI` flag. Each email is sent behind an
  `AiAlert` row (kind and window, unique), written first.
- **Failure watch** (`ai/ops/failure-alarm.job.ts`, chain
  `ai.failure-alarm`, every 10 minutes): the share of the last hour's
  finished turns that FAILED or were CUT_OFF, above `ai.failureAlarmRatio`
  with at least `ai.failureAlarmMinTurns` finished, emails once a UTC hour.
- **Alerts carry numbers only** (`ai/ops/owner-alert.ts`,
  `sendAiOwnerAlertEmail`), never a question or an answer. Unset alarm
  settings log `ai_spend_alarm not configured` / `ai_failure_alarm not
configured` (WARN) each run and do nothing else: set them in the
  console's Ask AI page. Lines: `ai_spend_alarm warned|halted month=…`,
  `ai_failure_alarm finished=… failed=…`, `ai_owner_alert email … for
platformAdmin=…`, `ai_grant_end removed|failed request=…`.

## Account phone codes on WhatsApp — **Current** (owner, 19 Nov 2026)

Phone sign-in answers every number alike and sends the WhatsApp code after
the answer (no number enumeration), so a send that fails tells nobody. The
back end watches instead (`messaging/whatsapp-signin-health.ts`), counted in
Redis per 15 minutes (per process without it), with numbers never logged:

- `account_phone_whatsapp_failing failures=… sends=… window=15m top=…`
  (ERROR): at least `WHATSAPP_FAILURES_MIN` (5) failures and
  `WHATSAPP_FAILURES_PERCENT` (30) of sends in the window. A failure is a
  provider refusal at send time or Meta's `failed` status on the webhook for
  a sign-in message id (remembered a day, counted once). Platform owners are
  emailed, at most once an hour.
- `account_phone_whatsapp_account_error reason=…` (ERROR): any one failure
  that stops every send (Meta's token, permission, account, payment,
  registration or template codes, `ACCOUNT_LEVEL_CODES`, cited to Meta's
  error code reference). Emailed once an hour per code.
- `account_phone_whatsapp_template template=… status=…|quality=…`: Meta's
  template webhooks for the configured sign-in template
  (`MSG91_WHATSAPP_TEMPLATE`) only. PAUSED, DISABLED, REJECTED or quality
  RED is ERROR and emailed once per change; other states are INFO, a
  components change WARN. Every other template is ignored.
- `account_phone_whatsapp_ceiling` (ERROR, `account-phone/whatsapp-ceiling.ts`):
  the platform-wide cap on codes was crossed.
- The admin console's Health board shows "WhatsApp sign-in codes": the last
  hour's sends and failures and the last error code, failed past the
  threshold.

## Saroh billing by tokens — **Current** (billing map U14)

Health has seven rows for Saroh's own bills (`billing/billing-health.ts`):
`saroh-renewals`, `saroh-autopay`, `saroh-payment-due`, `saroh-money`,
`saroh-billing-keys` (the key's mode from its prefix, never its value),
`billing-webhook-signatures` and `billing-webhooks-quiet`. Every hour a
failed row emails `SAROH_BILLING_ALERT_EMAILS` (`billing/billing-alert.ts`,
once an hour per row, claimed in Redis or memory), so a missing webhook
secret is told hourly; bad webhook signatures only warn, however many, since
anyone can post to the public webhook URL; the money check's breaches are emailed once a day,
and a capture whose follow-up step failed (`saroh_after_capture_failed`)
once an hour. Unset, nothing is emailed and `billing_alert_no_recipients`
is logged. The log lines, all ids and counts, never an amount, VPA, phone
or full token id:

| Line                                                                                 | Level    | What its volume means                                                                                                                             |
| ------------------------------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `saroh_renewal_sweep picked=… billed=… charged=… payLink=… skipped=… ms=…`           | log      | One an hour once a business is on tokens. Missing for over an hour: the chain stopped (`saroh-renewals` fails).                                   |
| `saroh_renewal_step_failed step=… id=…`                                              | error    | One business's step failed and was passed; repeated for one id, look at that business.                                                            |
| `saroh_charge_stuck`, `saroh_charge_notice_late`, `saroh_charge_debit_after_renewal` | warn     | A charge waiting on Razorpay. A few on a renewal day is normal; many means Razorpay is slow or refusing.                                          |
| `saroh_charge_claim_refused`                                                         | warn     | The DEBIT claim found the bill or token changed. Rare; a burst means a race worth reading.                                                        |
| `saroh_payment_due_opened` / `paid` / `lapsed`                                       | log      | Bills to pay moving. Lapses rising day on day: look at `saroh-payment-due`.                                                                       |
| `saroh_token_event`, `saroh_token_event_stale`                                       | log      | Token webhooks applied or ignored as old. Stale ones in bursts mean redeliveries.                                                                 |
| `saroh_token_unconfirmed_off`                                                        | warn     | A setup nobody finished was turned off. Many in a day: `saroh-autopay` warns.                                                                     |
| `billing_webhook_signature_failed provider=… reason=bad\|missing_secret`             | error    | Any `missing_secret` means the secret isn't set on this API; `bad` in bursts means the secret differs from the dashboard's or someone is probing. |
| `saroh_bill_refreeze_failed`                                                         | error    | A bill couldn't be re-frozen after a change; it keeps its old total.                                                                              |
| `saroh_after_capture_failed bill=…`                                                  | error    | Paid, but the autopay rules after it failed and won't re-run; emailed.                                                                            |
| `saroh_reconcile charges=… applied=… refunded=… mismatched=… tokens=… changed=…`     | log      | Once a day. `applied` above zero means webhooks were lost.                                                                                        |
| `saroh_money_daily day=… due=… billed=… …`                                           | log      | Once a day, yesterday's counts. Missing: `saroh-money` fails after 26 h.                                                                          |
| `saroh_money_check_failed invariant=…`                                               | error    | One of the seven checks couldn't run.                                                                                                             |
| `billing_tokens_<op>`                                                                | log/warn | Each call to Razorpay's token API.                                                                                                                |
| `billing_dev_renewal`                                                                | log      | The dev renewal tool ran (saroh.io only).                                                                                                         |
| `billing_alert_no_recipients code=…`                                                 | warn     | An alert had nowhere to go: set `SAROH_BILLING_ALERT_EMAILS`.                                                                                     |

## After a deploy — **Current** (#1192)

The post-deploy watch list (sign-in pages, a merchant site, a booking, a
checkout, API readiness, PostHog errors, the job backlog and the job
signals above) and what to do when a check fails:
`docs/architecture/runbooks/DEPLOY_ROLLBACK_INCIDENT.md`.

## Not in place yet

- **No source maps at the tracker**, so a browser stack names built files.
  `ERROR_TRACKING_AND_UPTIME.md` → Later.
- **No uptime monitor** on `/health/ready`, and no log-based alerting. Same
  document.
