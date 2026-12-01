# admin.saroh.in — the operator console

The console an operator runs one Saroh instance from: its businesses, the
people in them, the operator's own team, releases, the waitlist and the
machinery behind it all. It talks to `api.saroh.in`'s `/admin/*` routes over
HTTP like every other frontend and decides nothing for itself — the API
authorizes, validates and records every read and write. The root `AGENTS.md`
still applies. Plan: `docs/plans/2026-09-23-001-feat-admin-console-plan.md`;
decision: DEC-021.

```bash
pnpm --filter admin dev        # under portless: https://admin.saroh.localhost
```

Signing in needs a staff grant or an address on the API's `ADMIN_ALLOWLIST`
(break-glass). A break-glass operator sees one line at the top of every
screen with **Make me Platform owner** (`components/break-glass-banner.tsx`,
`POST /admin/staff/me/platform-owner`, `staff:grant`): an `OperatorDialog`
that records the grant on the audit trail, offered only while they have no
recorded grant (the API refuses it otherwise). Break-glass works only while
no active Platform owner grant exists, and each session using it is on the
ledger (`staff.break-glass.used`).

The API refuses `/admin` for a session signed in more than
`ADMIN_SESSION_MAX_AGE_MINUTES` ago, and a dangerous write (grants, people,
sign-in help, flags, overrides, pricing, coupons, modules, waitlist
invites, replays and retries, opening a support session, deploys) one older than
`ADMIN_STEP_UP_MAX_AGE_MINUTES` (401 `reauth_required`, `NotAuthorized`
`signInAgain`). Writes need an Origin (`adminFetch` sends it). Role changes
and removals need an open support session for the business: the API checks
it, and `people-actions.ts` sends the business's access cookie. Making an
Owner, or moving or removing one, only records a request (review F3): a
second, different staff member confirms it from the Team tab, and the
business's Owners are emailed (`OwnerChangeRequest`).

## Rules that bite here

- **Each console serves one edition** (DEC-204 item 6). `NEXT_PUBLIC_EDITION`
  (`lib/edition.ts`; unset is India) is what the shell's quiet "India" or
  "Global" label by the wordmark says, what Add a teammate ticks first and
  which addresses `lib/saroh-apps.ts`, `lib/control-plane.ts` and
  `lib/admin-access.ts` fall back to, through `@saroh/edition`. The API takes
  the edition from the address it was called on. A grant says which consoles
  someone may open (`PlatformAdmin.editions`): Add a teammate and Change set
  it (`staff:grant`, with a reason, on the ledger; no new permission). A
  Platform owner opens all, shown as "All". A grant without this console's
  edition gets 403 `edition_not_granted`, and `requireStaff` shows "Your
  access doesn't include this console" instead of "Not authorized". Saroh's
  own money stays India-only until Global's billing exists.
- **Money is said in the currency it was charged in, from the data**
  (1 Dec 2026): the row's own `currency`, else the business's `money` the
  API sends with it, else the catalogue's (`lib/plan-money.ts`, Plans
  screens only). Never this console's edition for a business's money, never
  a default: `formatPaise` takes a currency. "before GST", "+ GST" and
  GSTIN words only where that money carries GST (`beforeTax`).
  `pnpm run check:admin-money` refuses a "₹" written into a screen.
- **Every screen opens with `requireStaff(permission)`** (`lib/console.ts`)
  and hides what the operator cannot do with `can(...)`. That is a courtesy:
  the API refuses regardless. Staff refused a screen see "Not authorized"
  inside the shell, with the menu of what they can open; only someone who is
  not staff at all gets the bare page (`components/not-authorized.tsx`, #840).
- **Every write is an `OperatorDialog`** (`components/operator-dialog.tsx`):
  it says what will change, asks for a reason, asks for the business's name for
  anything that takes one down, and mints one idempotency key per attempt.
  Bulk retries and replays use `BulkAction`, which always shows the dry run
  first.
- **Deployments (`/deployments`, #886, DEC-107) are Platform Owners' only**,
  through `deployments:run`, which no other role carries. **Each console
  deploys only its own environment** (owner, 9 Oct): admin.saroh.io (dev
  API) deploys dev, admin.saroh.in (prod API) deploys production. The API
  decides, from its `SITE_DEPLOY_ENVIRONMENT`: it lists only that
  environment's rows and refuses a start for the other one (403, audited
  as DENIED); with none set it refuses every start (fail closed) and the
  page says why. The page shows one panel, a row per Cloudflare app, with
  the last successful deploy and the latest run, read from GitHub Actions
  (the API holds no Cloudflare read token, so the Worker's own
  `BUILD_FINGERPRINT` is not shown). Deploy is the one write without an
  `OperatorDialog` for dev: it starts at once (owner, 8 Oct). Production
  opens one that names the app and asks for its Worker's name
  (`saroh-web`), which the API checks too. The API starts
  `deploy-frontends.yml` with `SITE_DEPLOY_GITHUB_TOKEN`, rate-limits it per
  app and environment and per operator, and writes `deployment.start` to the
  audit trail for every start, and for every one refused for its
  environment, by the rate limit or by GitHub. A console deploy always
  builds; merges still deploy only what changed.
- **A legal hold shows wherever a business does** (DEC-122): a "Legal
  hold" badge on the directory (filter "On legal hold") and the summary
  strip, and a notice at the top of the business page with who placed it,
  when and why. Suspend carries the checkbox "Suspended for activity the
  law prohibits — keep its data"; Place legal hold is offered on a business
  already suspended, closing or deleted (`organization:lifecycle:write`),
  and Lift legal hold only to `organization:legal-hold:lift`, which
  Platform Owners alone hold. A held business is offered no Lift
  suspension, Cancel deletion or Schedule deletion: the API refuses them. A
  deleted business's deletion trail opens with "Data kept until ‹date›"
  (180 days after it was deleted, `lib/deletion-words.ts`).
- **Demos are never counted as real businesses** (DEC-284). Businesses lists
  real ones unless the Businesses filter says Demo or All (`kind`); a demo
  is a showcase business (`isShowcase`, the seed's businesses the team signs
  in to) or a public demo (`isDemo`, DEC-188), badged "Demo" on its row and
  header, the header's line saying which. Home's and the dashboard's counts
  are real businesses only (the API's `kindWhere`, `viaRealBusiness`).
  ⋯ More actions offers Mark as showcase… / Clear showcase mark… to
  `organization:lifecycle:write` (`OperatorDialog`, on the ledger), never on
  a public demo or a held business.
- **Loading and 404 are one piece each** (audits, 1 Nov). A `loading.tsx`
  above a layout or page that draws `AdminShell` re-exports
  `components/states/console-loading.tsx` (the frame plus a list, board or
  record shape picked from the address, `skeletonFor`); one under a layout
  that already drew the header takes `PanelSkeleton`. A section's
  `not-found.tsx` passes its words and its list to `ConsoleNotFound`.
- **Server-only modules stay server-only.** `lib/control-plane.ts` and the
  modules that read through it (`businesses`, `staff`, `people`, `machinery`,
  `waitlist`, `deployments`, `usage`, `business-reports`, `contact-messages`,
  `billing`, `commission`, `team-member`, `ask-ai`) import `next/headers`; a client component takes types from them,
  never values. Client-safe words live in `lib/roles.ts`, `lib/modules.ts`,
  `lib/format.ts`, `lib/deployment-words.ts`, `lib/usage-words.ts`,
  `lib/deletion-words.ts`, `lib/billing-words.ts`,
  `lib/billing-action-words.ts`, `lib/billing-event-words.ts`, `lib/user-filters.ts`,
  `lib/sign-in-words.ts`, `lib/user-tabs.ts`, `lib/user-agent.ts`,
  `lib/overview-words.ts`, `lib/module-fix.ts`, `lib/subscription-sheet.ts`,
  `lib/business-words.ts`, `lib/offer-words.ts`, `lib/saroh-lead-words.ts`,
  `lib/home-words.ts`, `lib/search-words.ts`, `lib/team-words.ts`,
  `lib/roles-matrix.ts`, `lib/commission-words.ts`,
  `lib/own-rate-words.ts`, `lib/team-member-words.ts`,
  `lib/search-page-words.ts`, `lib/waitlist-words.ts`, `lib/ask-ai-words.ts`.
- **Ask AI (`/ask-ai`, DEC-220 U8)** reads with `platform:read`: today's
  and this month's spend and failures (numbers only), the halt, and every
  AI setting with its history (`?history=<key>`). `ai-settings:write`
  (Platform owners only) sets a setting (the API checks the value against
  its key), halts or lifts the halt, and grants or declines Request more
  (one pack for this period only). Request more's list needs
  `organization:read`; reports need `ai-reports:read` (Platform owners and
  Support), and opening one (`/ask-ai/reports/<id>`) is on the ledger.
  A business's override is API-only for now.
- **Messages (`/messages`, DEC-137)** lists what people wrote from
  saroh.in/contact, newest first, by topic, Open / Handled and address on
  asking. The reply goes from the team's mailbox; Mark handled / Open again
  (`POST /admin/contact-messages/:id/handled`, `organization:pii:read` and
  `reports:resolve`, on the admin ledger; a toggle, no dialog: it goes
  straight back) records that someone did (DEC-137 amended 1 Nov). Each row
  links to the same person's lead, waitlist entry and account when there
  is one, read-only. Every row is personal data, so the screen and its
  `GET /admin/contact-messages` need `organization:pii:read`.
- **Waitlist (`/waitlist`)**: free-tool email gates (`link-preview`,
  `qr-maker`, `tool:*`) are not people waiting for Saroh. Waiting, its
  counts, breakdowns and Invite leave them out (the API's
  `admin-waitlist.service.ts`; a batch invite skips them in its dry run);
  Showing › Came from a free tool lists them. Invite stays in the header,
  disabled with the API's reason, while invites can't go. The rows are a
  `DataView` (stacked on a phone, Remove beside each), with the breakdowns
  after the list.
- **`FilterBar`** (Businesses, Waitlist, Messages, Jobs, Webhooks,
  Reports) applies a dropdown as it is picked and the search on Enter,
  drops empty fields from the address, and keeps Apply (the no-script
  path). On a phone the `search` slot stays and the rest folds behind
  "Filters (n)". Server-paged lists that use `DataView` pass a `paging`
  whose total is 0, so the view's own footer never contradicts the
  server's pager.
- **Usage (`/usage`, #798)** lists every business by the storage its
  photos and videos use (READY media, as the plan's `storageGb` counts
  it, shown in KB, MB or GB), beside its plan's storage limit and the
  share used (`limitGb`, `usedPercent`, from `CatalogueAccessService`; a
  dash when the plan has no cap or can't be read). The API sorts across
  all businesses (Most / Least / Closest to limit; Closest resolves every
  business's limit, then pages) and it is paged by number. It reads with
  `organization:read`, the directory's permission, so it adds none
  (DEC-039).
- **Billing (`/billing/invoices`, `/billing/subscriptions`, DEC-179)** shows
  every invoice Saroh issued (with the filtered set's totals, each PDF and a
  month's CSV for GST) and every business's Saroh subscription (a row opens
  its side sheet, admin plan U15: one problem banner, then Summary, History
  and Invoices as addresses, `?sheet=`, `?history=`, `?hpage=`; History is
  `GET …/subscriptions/:id/history`, merged by the API from provider
  events (never their payload), invoices, billing emails and staff
  actions; after a write the list's row lights through
  `SubscriptionChangesProvider`). Read-only. It
  needs `saroh-billing:read`, which only Platform Owners and Billing hold
  (owner, 17 Oct: never Support, Operations, Release manager or Auditor);
  the API checks it on the route and again in the service, and records
  every read. The PDF and CSV are proxied by route handlers under
  `app/billing/invoices/`. Amounts arrive in paise from the API; no price
  is ever written in the console. **Billing is one page** (admin plan U14):
  `app/billing/layout.tsx` draws the header, the four tabs as routes with
  their counts (`GET /admin/billing/counts`) and one search (`q`) for every
  tab; `/billing` lands on Subscriptions. Every filter is an address built
  by `lib/billing-filters.ts` and applies as it is picked (no Apply
  button); `FilterBar` stays for the other screens.
- **Billing's queue and controls (DEC-166)**: `/billing/actions` (Needs
  action: every billing problem an operator must act on, across
  businesses, oldest open first, with the failed `billing.*` jobs beside
  it) and `/billing/events` (what the billing provider sent; "Not
  applied", "No business") read with `saroh-billing:read`. Every write
  (Mark resolved, End autopay, Check the refund again, Sync again, Record a
  refund) is an `OperatorDialog` behind `saroh-billing:act`, which only
  Platform Owners and Billing hold, posted through `lib/billing-actions.ts`.
  They sit on the subscription sheet, so Billing never needs a support
  session; "Open the business" shows only with `organization:view-as`.
  Razorpay ids link to its dashboard (`razorpayDashboardUrl`,
  `rel="noopener noreferrer"`), one test-mode hint per screen. End autopay
  asks for the business's name: it is the business's own Cancel plan.
  **Needs action in words (admin plan U16, R28)**: each row is its code's
  title, one sentence and one fix (`actionWords`, from
  `BILLING_ACTION_CODES`, which mirrors the API's list in
  `billing/billing-actions.ts`; `billing-event-words.test.ts` reads the
  API's list and fails on a code without words, and the API's raise
  functions take only listed codes). The API's note stays under "What
  Saroh recorded". A failed billing job's Retry goes through the one job
  retry (`POST /admin/jobs/retry`, `jobs:retry`, so Billing alone doesn't
  see it) and the row stays in place, lit, saying it was queued; Open in
  Jobs needs `jobs:read`. Provider events read in words
  (`eventWords`, an unknown type falls back to its code) with Handled /
  Not applied / No business. Invoices have Paid · Unpaid · Refunded chips
  (`status`; Unpaid is Razorpay taking less than the total, Refunded a
  processed refund or a lost dispute, the API's `invoiceStatusWhere`), each
  with its count, and Export for the CA keeps every filter. Export
  referrals and managers (#1189) is the month's paid invoices with the
  account manager at each one's date, the signup `src` and the referrer.
- **Users (`/users`, admin console U9, R13; People until then, and
  `/people` redirects)** lists everyone with an account: a search and the
  chips No business yet · Email not verified · Owners · Joined this week
  (toggles, `aria-pressed`, any number at once, in the address through
  `lib/user-filters.ts`). A user's page has the tabs Overview · Businesses ·
  Sign-in · History (`app/users/[userId]/…`, the person read once per
  request by the cached `getPerson`). The header's sign-in help (Send a
  sign-in code, Mark verified…, Change sign-in email…, Sign out
  everywhere…, Copy id) shows only with `people:sign-in-help`; Sign out
  everywhere also needs `organization:people:write`. The Overview's banner
  says why someone can't sign in (`lib/sign-in-words.ts`): an unverified
  email, or a changed sign-in email still held for its 24 hours, which a
  second staff member confirms from the Sign-in tab.
- **Leads (`/leads`, DEC-169, admin plan U20)** is Saroh's own sales
  leads as a board by stage (New · Talked · Demo given · In trial · Won ·
  Lost; on a phone one stage at a time), read with `saroh-leads:read`
  (`GET /admin/saroh-leads`, scoped: an Account manager's board is their
  own). A card opens the lead's sheet (`components/team/lead-sheet.tsx`),
  read when it opens: the Stage control (a radio group, then Move to …;
  Won asks the business, Lost why; no dragging), Edit details, the calls
  and visits with Log a call (`log-call-sheet.tsx`), and, for Support and
  Platform owner on an unowned lead, Give to a manager… (an
  `OperatorDialog`). Add a lead is a sheet; an email already a lead is
  refused under the field, saying whose. Writes go through
  `lib/saroh-lead-actions.ts` and light the card (`useChangeFeedback`).
  Not the merchant's own Leads.
- **Team (`/team`, DEC-169, admin plan U17, R30–R32)** opens with
  `team:read` (Support, Billing, Auditor and Platform owner; no
  `team:read` is the no-access panel) and is three tabs, each an address
  under `app/team/(tabs)/` (a route group, so U22's member page at
  `/team/[platformAdminId]` doesn't inherit the strip): **Teammates**
  (`GET /admin/team`: summary cards, the people with their job, roles
  and each role's end date, since, access end and businesses against
  capacity on a load bar that fills and says "full" at capacity; a search,
  the job filter and Table · Cards, the table stacking into a list on a
  phone; invites waiting, with Resend… and Withdraw…, for `staff:read`;
  Change and Revoke per person for `staff:grant`; revoked people listed
  apart; then Businesses without a manager, `GET /admin/team/unassigned`,
  `accounts:read`, paying first, with each row's Assign…, the U25 picker,
  `accounts:assign`, one at a time: no share-them-all-out button (owner,
  19 Oct; the API route stays unused); a row just assigned stays
  lit saying who has it), **Console roles** (`GET /admin/team/roles`: each
  role with its purpose and how many hold it, then a Change / See / — table
  in plain words from `lib/roles-matrix.ts`, which `roles-matrix.test.ts`
  holds to every permission in the API's registry; Show permission codes
  adds the codes as small text; on a phone one role at a time), and
  **Payouts** (only with `team:pay`). **Add a teammate** (header,
  `staff:grant`) replaces Grant access and keeps all of it (email, roles
  with their purposes, access ends, reason) plus name, works as (which
  ticks a suggested role: Account manager for both sales jobs, Support
  otherwise) and paid by commission: someone with an account is granted at
  once, with the job kept on their profile; anyone else gets the U24
  invite, which carries no end date. The break-glass note and Make me
  Platform owner live in the shell's banner on every screen. Payouts mounts
  U21's `PayoutsTab` and the summary's commission card reads its
  statement totals (below). No rate or amount is ever
  written in the console.
- **Commission (DEC-169, admin plan U21)** is three parts the Team pages
  mount, each taking its data as props: `PayoutsTab`
  (`components/team/payouts-tab.tsx`, with `readPayouts(month)` and, for
  `commission:rates`, `readRates()` from `lib/commission.ts`): the month's
  statement per teammate (Due / Paid with the reference, what isn't
  payable yet, the businesses they brought in that month and how each was
  proved), ‹ › months as `?month=` links, Export CSV, and Mark paid… (an
  `OperatorDialog` asking the payment's reference; disabled, saying why,
  on one's own row). `RatesSheet` (`rates-sheet.tsx`, opened from the
  tab): the rate in force per kind, those to come, every one set, and Set
  a rate… (an `OperatorDialog`; a percentage, read into basis points).
  `EarningsCard` (`earnings.tsx`, with `readEarnings(id)`) for a member's
  Earnings tab. All need `team:pay` (rates `commission:rates`); writes
  go through `lib/commission-actions.ts`. No rate or default is ever
  written in the console. **A business's own rate** (#1035,
  `GET|POST /admin/organizations/:id/commission-rate`, `…/preview`,
  `…/end`): `OwnRateDialog` (`components/team/own-rate-dialog.tsx`,
  Set commission…, `commission:rates`) on the business's Team card
  (`own-rate-block.tsx`, which shows "Own rate … from ‹day›" only to
  `team:pay` and `commission:rates`, with End own rate…) and on each row
  of a teammate's Businesses tab: a percentage, Earns from with one-tap
  days, and an optional last day, and the API's dry run ("3 payments
  since 10 Sep get commission") before Set rate. The earliest Earns from
  is the later of the first paid plan and the 1st of the month the
  manager took it on (owner, 19 Oct): "businesses joined without any
  manager, the commission won't be paid to any manager until they are
  added to the business, and it will only be paid for the month they are
  added", and the month counts: a payment earlier in that month (India
  time) is theirs too. A business that joins on 1 Nov on Pro and gets a
  manager on 1 Jan, after its 00:05 renewal, or on 20 Jan, earns them
  January, paid on 31 Jan, and nothing for November or December. So the
  chips are "From 1 Jan, the month Arjun took it on" and "First paid
  plan" only when a rate may start then, and "Joined" off, saying why; an
  earlier typed day is refused ("Arjun took it on in Jan. A rate can start
  from 1 Jan, the start of that month.",
  `earliestDay`). Commission is only on what the business paid, before
  GST and after any offer; free months and refunded payments earn
  nothing. Saving back-pays that manager's NO_RATE payments in its window,
  once; the Rates sheet lists the own rates running. A line it priced
  reads "own rate for ‹business›" (`lineRateWords`). Words in
  `lib/own-rate-words.ts`.
- **A teammate's page (`/team/[platformAdminId]`, DEC-169, admin plan
  U22, R33)** opens from a name on the Team list (table or card; an invite
  has no page) and, for anyone with a team record, from **Your page**
  (`/team/me`, in the menu with `saroh-leads:read`, which redirects to
  one's own; break-glass access has none). It reads
  `GET /admin/team/members/:id` once per request (`getTeamMember`,
  cached): the route admits `accounts:read` and the API opens anyone's
  page to `team:read` and only one's own to everyone else, so an Account
  manager on another's page gets the no-access panel and nothing else
  (`MemberBody`). The layout draws the header (job, roles, city, joined,
  reports to), the counts (businesses and how many brought in, open leads
  and overdue follow-ups, won this month, and earnings due for
  `team:pay`), the **Manager link** card (the `?am=` link to
  `MARKETING_SITE_URL`, else the instance's website, and the code, each
  with Copy, which says Copied on the button and in a toast) and the tabs,
  each an address: **Profile** (every detail, each missing one marked and
  counted; the tax id row only for `team:pay`, never whole; Edit details…
  for `team:write`, an `OperatorDialog` that saves every field with a
  reason, an empty field clearing it and the tax id only when typed; then
  their console roles), **Businesses** (each open manager link with how it
  came in, their link, their code, their lead's email or assigned, and
  since when; linked to the business only for `organization:read`; and
  its open inactivity signals in words, #1199: no team activity, no
  bookings or orders, payments disconnected, each with since when; the
  same signals are attention reasons on the directory),
  **Leads** (their open leads, soonest follow-up first; only for the
  teammate themself and Support and Platform owner, the API sends none to
  Billing or Auditor), **Earnings** (U21's `EarningsCard`, only with
  `team:pay`) and **Activity** (their calls and visits, roles given and
  ended, businesses started and stopped, newest first; Billing and
  Auditor see when and with whom, never a lead's name or a call's words).
  **Log a call is on one's own page only** (a call is logged under the
  logger's name, so on someone else's page it would never reach their
  Activity): on a business row, a lead row, and on Activity with "Who it
  was with", where the call is at the top as soon as it is saved. A
  business's call goes to `POST /admin/organizations/:id/contact-log`
  (`saroh-leads:write`, scoped: an Account manager only with a business
  whose open link names them) through `lib/team-member-actions.ts`; the
  sheet is U20's `LogCallSheet` with a `business` target, which keeps no
  follow-up. No price, rate or amount is written on the page.
- **A business's Overview needs no support session** (admin plan U3):
  `GET /admin/organizations/:id/overview` (`organization:read`, scoped by
  `scopeForStaff`) returns the cards and the tab badges with no personal
  data: team names and roles (never emails), activity as action and time
  (never who or why), notes as a count and date, offers without reasons,
  and who it is billed to only for `saroh-billing:read`. The layout reads
  it once for the badges (`readOverview`); each card's action opens over
  Overview and highlights the card after a write (`useChangeFeedback`).
  The Team card opens with the business's **account manager** (DEC-169,
  U25): their name, how they came (brought in through their link, their
  code or their lead, or given to them by Saroh's team) and since when, or
  "No account manager". Staff with `accounts:assign` get Assign… / Change…
  / End… (`manager-actions.tsx`, each an `OperatorDialog`; the picker reads
  `GET …/manager/candidates` when it opens, fewest businesses first with
  their load against capacity, and leaves out who has it now). Writes go
  through `lib/account-manager-actions.ts`. No Undo: ending a brought-in
  link can't be given back, and the dialog says so. The manager and the
  business's people are read separately, so one failing leaves the other.
- **A business's Modules tab (admin plan U4) needs no support session.**
  Its rows are each module's true state (`GET …/modules/state`), and each
  row's one fix opens a sheet listing the gates: Turn on for this business
  (a release override, `flags:publish`, with Undo), Switch on for them
  (`organization:modules:write`), or Only they can do this (Copy steps). A
  fix the operator lacks the permission for shows disabled, saying why.
  Writes go through `moduleReleaseAction` / `switchOnModuleAction`, which
  read the module's state back so the row flips to the truth.
- **A custom offer is a gift, with a dry run** (admin plan U5, R5): Give a
  custom offer… (the header, the Billing tab, a Modules row's Give this
  module…) opens `OfferSheet`: a plan until a date, a custom price, one
  module, a higher limit, or a longer trial (shown only while they are in
  one). It reads `GET …/offers` (each kind with why not, in the API's
  words) and, as the operator types, `POST …/overrides/preview`, the API's
  dry run, which writes nothing; "What they'll see" is its answer, and the
  confirm names the action. The sheet keeps the `OperatorDialog` contract
  (a reason of four characters, one idempotency key per attempt) and
  confirms through the existing write for its kind. **Take away a
  module…** is not an offer: under ⋯ for a Platform owner only, refused
  by the API for a module their paid plan includes (`TakeAwaySheet`).
- **A business's Billing tab needs no support session** (U5, R6): its
  plan, offers running, who it is billed to (this business's billing
  profile only, DEC-167, with Sync with Razorpay… for `saroh-billing:act`),
  limits and extras, and the last invoice with links to the subscription
  sheet. Who pays and the invoices need `saroh-billing:read`; the plan's
  detail and its older controls follow inside a support session.
- **A business's details need a support session.** The session id lives in an
  httpOnly cookie per business (`accessCookieName`) and is sent as
  `x-admin-access-session`; without one the page shows the directory row and
  asks for a reason. When it lapses is kept beside it
  (`accessUntilCookieName`), so the header reads "Open until hh:mm" (India's
  time) by Close support access.
- **Website and payments and Team (admin plan U6) stand without a session**
  on the Overview's read: each site and whether it is published, the
  payments connection (only the business can publish or connect, so those
  rows offer Copy steps), and each person's name, role and what it can do
  (`lib/business-words.ts`). Trackers, emails, invitations and Change role…
  / Remove… need the session; Notes and History do too. History is one
  list, the business's own activity and Saroh's team's actions merged
  newest first (`mergeHistory`).
- **Dark by default, not following the system**, on the shared tokens. No
  accent is overridden — the console's Saffron is the base dark one.
- **`Badge` renders a `<div>`.** Never put one inside `<p>` or `<span>`; the
  hydration error it causes blanks nothing but costs a re-render.
- **Nav rows appear only for screens that exist** (`components/console-nav.tsx`),
  filtered by permission. The rail and drawer build it themselves from the
  permissions: a nav item carries its icon, which cannot cross to a client
  component. The menu is Home, then grouped by job (admin plan U10, R15):
  Help customers · Money · Product · Keep it running. A page's breadcrumb
  starts with its group's name, never "Instance" or "Saroh".
  `console-nav.test.ts` pins every address the menu reached before the
  redesign: a redesign never drops one.
- **Search pages (`/search-pages`, DEC-193, #1251)** lists every page in
  `@saroh/search-pages` (drafts too: /for/ pages and tools from
  `@saroh/search-pages/embedded`, the rest from `./docs-embedded`; the
  preview draws a tool with `EveryToolSlot` from `./tools`) merged with `GET /admin/search-pages` (no record
  is a draft), read with `platform:read`; Publish, Unpublish, Archive and
  Restore (one page or ticked ones) are `search-pages:publish` (Platform
  owner), one `POST …/actions` per confirm, all or none (a 409 names the
  pages). The confirm asks no reason (the API takes none) and Publish needs
  "I've read … on saroh.io" ticked. Those actions only stage a change
  (R13, owner 31 Oct): the list's deploy bar ("N changes waiting to
  deploy", `components/search-pages/deploy-bar.tsx`) lists them and its
  Deploy changes (`POST …/deploy`, same permission) rebuilds the site once
  for all of them; a row shows "Waiting to deploy" (and a chip filters
  them) until then, and the bar says "Goes live" or "Comes off". Cancel
  this change (row ⋯, page ⋯, each bar row; `cancel` on `POST …/actions`,
  DEC-201 amendment 1 Nov) puts a staged page back to its released status. While the API says a rebuild runs,
  the bar says so, Deploy changes waits, and the screen re-reads every 20s.
  The list (owner's Mock 1, 1 Nov): kinds are page tabs (count, "N live",
  a dot when changes wait), then status chips, a Section select, Group
  (Section · Status · None) and Sort (Name A–Z · Recently changed), all in
  the address (`readListQuery`/`listHref`, replaceState) so Back and a
  reload keep them. Rows group by section, A–Z by name (the code's order
  is by address), each group folding and ticking as one; a row shows Read ↗
  and its one next step (`nextAction`) on hover or focus, always on a
  phone; the line under a status is left out when it would only say
  "Never published", and a blocked page says why (`rowNote`).
  For GST pages, guides and downloads, Publish is disabled (one page or a
  selection) while an error-level check fails, naming it, and a live page
  that fails them shows "Held by checks": the site build leaves it out
  ("Page held by checks" warning, `held` in `/_build/state.json`,
  DEC-201). /for/ and tools keep the confirm that only counts failing
  checks. Publish also needs every search page a page's words link to
  (`docLinks`, `PageRow.links`) to be live or in the same publish: the
  confirm names each one and "Publish these too" adds them (their links
  too); an archived or failing one, or a link to no page in the code,
  holds Publish with how to fix it. Unpublish and Archive name the live
  pages that link there, and don't block (DEC-201 item 9). The dialog
  gets every kind's rows (`rows`/`allRows`), since a guide links to tools.
  The list and each page live under `app/search-pages/(console)/`, whose
  layout draws the console once (owner, 1 Nov): ‹ Previous / Next › and
  opening a row swap only the page, under its grey shape
  (`(console)/loading.tsx` picks the page's or the list's shape by
  address), never the whole screen. A page's tabs are
  `(console)/[slug]/(tabs)/`; `app/search-pages/[slug]/preview` (the shared
  template, light, no console chrome, no links) stays outside, with no
  shell; the Content tab frames it. While a page isn't live its link reads
  "Read the draft ↗": the review site draws every page, marked Draft
  (locally that is saroh.in's own `pnpm dev`, which `dev:apps` doesn't run). `searchPageChecks` comes from
  `@saroh/search-pages/checks` and runs only in a client component: it
  uses react-dom/server, which Next refuses in Server Components and route
  handlers. The site and its environment come from `marketingSiteUrl()` and
  `NEXT_PUBLIC_VERCEL_ENV` (`lib/search-pages.ts`).
- **Saroh's apps (`/apps`, DEC-199)** is the launcher of Saroh's own
  hosts that was accounts.saroh.in's staff-only `/apps`; accounts' old
  address redirects here. Any staff member may open it (`requireStaff()`,
  no permission: it only holds links); its menu row shows for
  `platform:read`. Local hosts on a `.localhost` console, production ones
  otherwise (`lib/saroh-apps.ts`).
- **Home (`/`, admin plan U10, R14)** is "Needs you" and a few counts,
  from `GET /admin/home` (`platform:read`; counts and dates only, each kind
  only for staff whose permissions reach its fix, `lib/home-words.ts` says
  each one and links to it). Nothing waiting is one all-clear line. Health,
  which was the front door, is `/health`.
- **The header search** (`components/console-search.tsx`,
  `GET /admin/search`, identity only: the API gates each part, businesses
  through `scopeForStaff`, users by `organization:pii:read`, Razorpay ids by
  `saroh-billing:read`) is a combobox: arrows, Enter, Esc, "Searching…",
  ⌘K. Never a "/" shortcut: that is each page's own list search.

## Read first

| When you are about to…                         | Read                                                            |
| ---------------------------------------------- | --------------------------------------------------------------- |
| Add a screen or an `/admin` endpoint behind it | `docs/patterns/backend-auth-and-access.md` (cross-tenant reads) |
| Add a staff permission or change a role        | `apps/api.saroh.in/src/modules/admin/admin-permissions.ts`      |
| Style anything                                 | `docs/patterns/frontend-design-system.md`                       |
| Call a change done                             | `docs/patterns/frontend-verification.md`                        |

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
