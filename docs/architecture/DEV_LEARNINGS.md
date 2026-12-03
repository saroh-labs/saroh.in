# Dev learnings

Problems that cost real time, written down once so nobody pays for them twice.
**Search this file before debugging anything non-obvious**, and add an entry
after fixing one.

One entry per incident: the symptom as you would have described it before you
understood it, then the cause, the fix, and where the rule now lives. If a rule
can be enforced by a lint rule, a check script or a test, that is where it
belongs — an entry here is the story behind it, so the enforcement is not
mistaken for bureaucracy and removed.

---

## Merchant app — React Query screens saved into the wrong business, showed the last person's answers, and didn't update on return

**Symptom**: 26 Nov 2026, a pre-release review of the move to React Query
(DEC-259) found three gaps. A tab still showing business A saved A's GSTIN
or web address into B after B was opened in another tab or from the
accounts chooser. On a shared device, a teammate who signed in after
someone signed out on accounts could be drawn the first person's Settings
answers in a tab left open. Calendar, Invoices, Customers, Stock, Leads and
other screens didn't show an online payment or a new booking when the
person came back to the tab.
**Cause**:

- The business-wide saves (business profile and logo, their Undos, web
  address, a new storefront, where Bookings opens, uploads, Ask AI's
  switch and language) took no `orgId`, so the API wrote to whichever
  business the cookie named. `/open/:id` switches without telling other
  tabs.
- The browser cache was cleared only by the app's own sign-out. Nothing
  noticed a different person, and `settings` reads (`staleTime: Infinity`)
  never ask again on their own.
- Live refresh invalidated queries only on `LIVE_QUERY_ROUTES` (9 of 78
  React Query routes). Every other route fell to `router.refresh()`, which
  reads no rows there. `check:rq-refresh` doesn't walk the live-refresh
  folder, so it couldn't see this.

**Fix**: those saves take the tab's business last through
`writeAsOrgIfSent`, and their callers pass `useOrgIdOrNull()` (via
`asOrg`). `QueryProvider` is told the session's user id and clears the
cache and the search recents when the person isn't the one the cache was
filled for (`keepForUser`, `query-provider.test.tsx`). A switch of business
still keeps the cache. On a React Query route not in `LIVE_QUERY_ROUTES`,
coming back to the tab invalidates the open business's shown `records` and
`live` queries (`meta.tier`), and `use-live-refresh-query.test.tsx` walks
every route in `RQ_ROUTES`.
**Rule**: a Server Action that writes a business-wide record (one with no
id that the API could refuse) takes the tab's `orgId` last
(`frontend-data-and-state.md`). The cache belongs to one person, not one
tab. A new React Query route reads again on return to the tab without
being listed anywhere.

---

## Website — Approve didn't show the post as live, and post specs skipped themselves at random

**Symptom**: 25 Nov 2026, two local `pnpm prepush --e2e` runs: after the
owner pressed Approve on a teammate's post, the chip stayed "Not live yet"
(`post-approval.spec`); Locations' tabs stayed on Payments after Back
(`storefront-settings.spec`); `post-editor.spec` found two "Publish post"
buttons. CI on development was green.
**Cause**: three bugs, none of them new that day.

- The post editor kept `live` in state seeded from the first read
  (`use-post-draft.ts`). Approve published the post in the API and
  `router.refresh()` brought the new read, but only `approval` (read from
  props) moved, so the chip went from "Waiting for approval" to "Not live
  yet". There since post approval (O7, #1442).
- `useTabParam` follows `useSearchParams`, but Next can fold a tab's
  `pushState` and the Back after it into one render, so the hook never saw
  the address move. Seen since Locations went to React Query (#1501), on
  desk and phone, not every run.
- The post specs skipped when `goto(/posts/…)` hadn't landed on `/write/…`
  yet. With a `loading.tsx` above it the redirect is streamed and can land
  after `load`, so a spec could skip itself on a stack where the area is on.
  That hid both the Approve bug and the status chip's aria-label ("Not
  live yet. Open Publish post", since U15), which a `name: "Publish post"`
  locator also matches.

Development's CI picks only the specs a PR's changes reach, and #1442's
CI ran 40 browser tests; no full run has happened since the last release
on 17 Nov. So none of these specs had run with the area on.
**Fix**: the draft follows a change in the server's `live`/`liveAt` (unit
test in `post-shell.test.tsx`); `useTabParam` also listens for `popstate`
(`use-tab-param.test.tsx`); the post specs ask the API whether the area is
on (`fixtures/website-area.ts`), then wait for the redirect, and press
"Publish post" with `exact: true`.
**Rule**: a spec decides whether to skip from a fact it reads (the API),
never from where a redirect has got to so far. A skipped spec is a pass
nobody checked (see "the data-removal specs passed by skipping themselves").

---

## Accounts — a neutral answer hides failures: alert on the back end

**Symptom**: 19 Nov 2026, the owner: phone sign-in now says "If this number
is on a Saroh account, a code is on its way" to every number, so if Meta is
down, the template is paused or the token has expired, nobody finds out: not
the person waiting, not Saroh.
**Cause**: to stop number enumeration (2d0c074b2) the WhatsApp code is sent
after the answer and a failed send is only a WARN. A neutral answer is right
for the person, but it took away the only place a failure was ever seen.
**Fix**: the code step offers "No code yet? Get it by SMS instead" to every
number once Resend is ready, so nothing leaks. The back end counts sends and
failures (send-time refusals and Meta's `failed` statuses) in Redis and
emails Platform owners past a threshold, on any account-level Meta code, and
when Meta's template webhooks say the sign-in template is paused, disabled,
rejected or RED. The admin Health board shows the last hour.
**Rule**: whenever a screen gives one answer to hide what happened, the back
end must count and alert on what happened, and the screen must offer a way
on that doesn't depend on it.
**Where it lives**: `messaging/whatsapp-signin-health.ts` and its spec,
`meta-webhook.db.spec.ts`, `account-phone.db.spec.ts`,
`phone-sign-in.test.tsx`; `devops-observability.md` → Account phone codes.

---

## Tests — restoring an unset `env` key in CI stored the string "undefined"

**Symptom**: 20 Nov 2026, PR #1438: a new `meta-webhook.db.spec.ts` test
passed locally and failed in both CI integration shards: Meta's `failed`
status never reached the counter.
**Cause**: CI sets `SKIP_ENV_VALIDATION`, so `env` is `process.env` itself.
An earlier test restored `env.META_WA_PHONE_NUMBER_ID = was` with `was`
undefined, and `process.env` stores that as the string `"undefined"`. Every
later webhook in the file then read as "another number" and was dropped.
**Fix**: restore with `delete` when the saved value was undefined.
**Rule**: a spec that changes an `env` key puts it back with `delete` when
it was unset. Reproduce a CI-only integration failure with
`SKIP_ENV_VALIDATION=1`.
**Where it lives**: `meta-webhook.db.spec.ts`.

---

## Database — one business's burst of creates stalled the API for everyone

**Symptom**: 20 Nov 2026, abuse test A-01: about 16 parallel `POST
/stores/<id>/products` from one Free business at its product cap made other
businesses' reads take seconds instead of milliseconds, `/health/ready`
answered 503, and the burst itself got 500s (Prisma `P2028`, transaction
timeout). Site creation at the site cap did the same.
**Cause**: a pool deadlock, not a slow query. With `RLS_ENFORCEMENT` off, a
service's `prisma.$transaction(...)` ran on the base client without publishing
its transaction, so every ambient `prisma.*` call inside the callback (the plan
meter reads the plan through services that use `prisma`) took a second pool
connection while the first was held. Ten such transactions filled the pool and
each waited for an eleventh connection until Prisma's 5 s timeout. The meter's
`pg_advisory_xact_lock` waited without bound too, and the pool had no connect,
statement or idle-in-transaction timeout (19 Nov M-2).
**Fix**: the meter reads the plan on the write's own connection
(`onTransaction` in `rls-proxy.ts`, which makes `tx` ambient for one call).
Publishing every base transaction instead broke race specs that start a second
request inside a transaction's callback, so it stays scoped. The plan
meter lock (and Ask AI's start lock, H-10) waits at most
`PLAN_METER_LOCK_WAIT_MS` (Postgres `lock_timeout`) and answers 429. The pool
bounds the connect wait, each statement and an idle transaction
(`pool-options.ts`, `DB_*_MS`).
**Rule**: inside a transaction, never take another connection: use `tx`, or
wrap a helper that reads through `prisma` in `onTransaction(tx, …)`; `outsideOrgContext` inside a transaction
costs a second connection. Every lock wait has a bound. Enforced by
`metering.db.spec.ts` "a burst at the cap", which fails at 5 s without the fix.

## Sites — signing in during a booking lost the date and time

**Symptom**: 4 Nov 2026, the owner: "we do all the steps, then we click the
sign in, and finish sign in... I was on the same page, but all the items
selected like the date and time were reset, and had to select again." Worst on
a day from "Show later dates". With a person chosen, the booking could go to
someone else.
**Cause**: the Server Action that sets the session cookie makes Next draw the
page again, and the new props carry what the address now says. `use-times`
loaded "the service the page was opened on" in an effect keyed on that prop, so
`?service=` arriving read the first two weeks again with no person: the later
day was gone, the time fell away (`chosen` is found again only among the days
on show) and the step dropped from details to when. A chosen person was dropped
from the read, and `chosen` matches by `startAt` alone. Separately `customer`
read its prop once, so a draw that was first to say who it was went unseen.
**Fix**: the opened service is held in a ref and loads once; another service is
`pickService`. `use-flow-state` adopts a customer when the server names someone
new (keyed on `customerHandle`, so "Not you?" and a refused session aren't
undone by a draw still carrying the old prop), and fills an empty phone.
**Rule**: on a page that takes Server Actions, `initial*` props describe the
address at the last draw, not a request to start again. Read them once.
**Where it lives**: `booking-flow.test.tsx`, `booking-flow-customer.test.tsx`
and `look-sign-in.test.tsx` draw the page again mid-booking under Classic and
each look; `site-booking-steps.spec.ts` signs in on a later day and reads what
was booked.
**The header's Sign in, same day (owner)**: it left for `/account` after signing
in (A5), and coming back lost the phone and note, which are kept out of storage.
With `[data-booking-step]` on the page it now stays: Classic's sheet on any step
(opened from the header it books nothing, unlike Continue to sign in), a look's
code on Your details, and the header's own sheet on a look's earlier steps
(`booking-flow/header-sign-in.ts`). A look's phone menu and footer links still
go through `/account` and come back by `sign-in-return.ts`, without the phone or
note. Still open: a reload on a look's `?step=pay` opens on when (`openedStep`),
a different cause from this one.

---

## Site — a merchant's Book page came up empty while booking one service worked

**Symptom**: 4 Nov 2026, the owner showing a live site: `/book` was a title and
"Pick a service, then a time that suits you." over nothing, or listed only some
services. `/book?service=<id>` opened and booked. The API answered fine, with
the right CORS, so nothing looked wrong in the network tab.

**Cause**: two reads of one question. A published Book page draws `servicesList`,
whose ids are frozen in the snapshot; the flow reads what is offered now. A
list is written once, when the page is made (`defaultModuleSections`, the
starter's context), and nothing adds to it later, not even a republish:

- a site made by a business's first service (DEC-175) lists that one service,
  so its second never shows ("not all services");
- when every listed service is gone, deleted or archived, `/public/services`
  returns `[]` and the block returns `null` ("empty");
- a Book page made before there were real services has no list at all (the
  contract asks for at least one id), so services added later never show.

The same read lied elsewhere: `[]` on a failure drew as "none", and the layout's
failed booking read took Book off the header of a page kept for five minutes. A
failed site read told visitors there was no website at that address, and `/shop`
drew at most a Shop page's grid (12 products) with no way to the rest.

**Fix**: `/book` draws its list from `getBookingPage`, the flow's own read
(`lib/book-page-offer.ts`), so existing snapshots are right with no republish
and no data change. Nothing to offer or a failed read draws the flow's own words
with how to reach the business. Failed reads refuse the page cache in the
reader, and say so in the block (`FeedFailed`). `/shop` got the same rule.

**A first cut guessed and was overruled**: it read a merchant's choice from a gap
in the stored ids, and a merchant who narrowed `[A]` of `[A,B,C]` looks like a list
written when only A existed, so the guess was wrong either way. The owner settled
it the same day: `/book` lists everything offered, stored order first, and the
stored ids choose only elsewhere (Home, Prices). Don't infer intent from data that
can't hold it.

**Where the rule lives**: `frontend-data-and-state.md` → "a read that failed, and
what a page offers"; `lib/read-failures.test.ts` fails a new silent reader, and
`book/page.test.ts` holds what `/book` draws. A snapshot holds choices, never the
list of what is on offer: anything that must follow the business reads it live.

---

## Seed — a seed's must-show item left to chance broke on 21 Oct

**Symptom**: 21 Oct 2026, the gate's `db:seed:showcase` stopped with
`[seed] Aarohan Academy is missing what its demo shows: an upcoming demo
class` and exit 1. Nothing in the seed had changed since it last passed.
**Cause**: the diary is drawn at random (`planBookings`, a fixed rng,
`fromDay: -90` to `toDay: 14` relative to `now`), and the demo class runs
only Saturday 16:00 and Sunday 11:00 — four slots in the fortnight ahead.
Whether one of them drew a booking that `bookingRows` then wrote as
confirmed depended on the date: with the rng fixed and `now` moving, 18 of
120 runs over 60 days had none. Desk 42's "day passes / the room / the booth
booked ahead" were drawn the same way, just with better odds.
**Fix**: `planBookings` takes `showAhead`, the services the demo must show
booked ahead. After the draws, a service with nothing confirmed after `now`
gets one booking chosen without chance (`guaranteeAhead`): its first slot
from tomorrow, in the business's zone and hours, with room left after the
courses' places, for a free prospect (or regular), rolled to be confirmed.
The status thresholds `bookingRows` uses are named once (`confirmsAhead`).
Aarohan (`SA_DIARY`) and Desk 42 (`DK_DIARY`) pass theirs.
`showcase/show-ahead.test.ts` plans both diaries at two hours of every day
for 60 days and proves each must-show booking is there, confirmed, on a
real slot, within its room, with nobody double-booked.
**Rule**: anything a seed's check requires (`requireStates`, a minimum) is
placed on purpose, never left to the draws; a seed planned relative to
`now` gets a test that plans it for many `now`s (`bakery-any-day.test.ts`,
`clinic.test.ts`, `show-ahead.test.ts`).

## Sites — closing a look's booking left the hold standing, and the panel and the save disagreed on paid styles

**Symptom**: 20 Oct 2026, review of the looks release (#20, #22). On a
look's pay step, Escape or Close left for the page the booking came from
and the time stayed held for 15 minutes, free to nobody; pressed mid-Book,
the answer landed on a page that had gone, and a reload booked again under
a new idempotency key. Separately, Website › Style could mark a typeface or
colourway "Paid plans" and refuse it while the save would have taken it, or
the other way round.
**Cause**: the frames' Close called the router directly, with no idea of a
hold; the attempt's key lived in a ref, gone with the component. The
free/paid rule was written twice: the app took a saved style's default
pair from the options list's first and matched a colourway by colours and
type, the API used `DEFAULT_FONT_PAIR` and the exact palette.
**Fix**: Close and Escape run `letGoToLeave` first (paid meanwhile, the
ticket shows; a hold that won't let go stays and says so) and do nothing
mid-Book; the key is kept in `sessionStorage` (`saroh.booking-attempt`,
nothing about the person) until its answer comes. The style rule lives once
in `@saroh/block-contract` (`style-access.ts`), and `STYLE_ACCESS_CASES`
run through the API's and the app's tests alike.
**Rule**: a rule both the app and the API apply is one function in a shared
package, with one set of fixtures both sides' tests run; leaving a flow
lets go of what the flow holds.

## E2E — the data-removal specs passed by skipping themselves

**Symptom**: 20 Oct 2026, review of the looks release (#25).
`customers-data-requests.spec.ts` and `site-account-data-request.spec.ts`
were green in CI and in the gate, and had never run: each skips unless
`SITE_ACCOUNT_AREA === "on"` in the runner's env, which neither CI's e2e
job nor `scripts/prepush.sh` set. So did `site-account.spec.ts`'s signed-in
half, `site-account-looks`, `customer-detail`'s account test and the
account half of `site-looks-chrome`.
**Cause**: the account area ships dark behind an environment switch, and
the specs were written for a stack started with it on. Production and
development have had it on since 14 Oct; the e2e stacks were never moved.
**Fix**: `SITE_ACCOUNT_AREA=on` in CI's e2e env and in prepush's e2e
exports, which the API, saroh.app and the runner all read, as
`NEXT_PUBLIC_TEMPLATES` and `E2E_DOMAIN_HOSTING` are. `site-account.spec`'s
"area off" test now skips instead; the off path stays covered by the API's
db specs (every account route a 404).
**Rule**: a spec that skips on a switch names a switch the e2e stack sets,
in `ci.yml` and `prepush.sh` both; turn the stack's switch on when
production's is.

## Database — a new migration dated before development's would not apply

**Symptom**: 20 Oct 2026, the looks release. The data-removal requests
migration was written as `20261029…`, while development already held
migrations stamped in December. Caught by eye at the merge and renamed by
hand to `20261220100000` (review #39).
**Cause**: Prisma replays migration folders in name order. A database that
has run development's later migrations sees an older-dated new one as out
of order, and `migrate deploy` refuses it or applies it after schema it was
written before. `check:migration-ids` only checked that each stamp was
unique.
**Fix**: `scripts/check-migration-ids.mjs` now also fails a migration
folder that is new on the branch and sorts before the latest one on the
base branch (`MIGRATION_BASE`, else `origin/development`; CI passes the
PR's base). Without that ref it says the order wasn't checked.
**Rule**: `.agents/skills/saroh-migrations/SKILL.md`: a new migration's
stamp is later than every one already on development; take it when the
unit is merged into the batch, not when the unit started.

## Docs — DECISIONS.md had three decisions twice after a merge

**Symptom**: 20 Oct 2026, review of the looks release (#23). DEC-171,
DEC-173 and DEC-174 were each written twice, the second copies after
DEC-172, DEC-173 ended in eleven stacked "Rules:" lines, DEC-174 carried one
of DEC-173's, and DEC-172 had a copy of DEC-170's owner answers (the
commission paragraph). Nobody could tell which copy was the decision.
**Cause**: each unit appended its own Rules line to the same decision, and
the batch merges resolved the conflicts by keeping both sides. Nothing
checked that a decision number appears once.
**Fix**: one copy of each, in number order; DEC-173 keeps its fullest
Rules line (U17's "as built"), plus U15's and U16's own; DEC-176 is
marked reserved for the GST branch (PR #1164). `pnpm run
check:decision-ids` fails on a DEC heading written twice, in prepush and CI.
DEC-163 was allowed twice until 21 Oct, when the owner had Admin Billing
renumbered DEC-179 (its citations moved with it); no number is exempt now.
**Rule**: a unit that adds rules to a decision rewrites the one Rules line,
never appends another; resolve a DECISIONS.md conflict by hand, never by
keeping both sides. `scripts/check-decision-ids.mjs`.

## Bookings — a free time called fully booked when bookings landed together

**Symptom**: 20 Oct 2026, the looks release gate. `public-booking.spec.ts`
failed now and then, desk or phone: after signing in, "That time is fully
booked." for a time the page still showed free, and no payment intent. The
API answered 409 in 352ms beside four other Northwind bookings.
**Cause**: the reservation is a serializable transaction, and Postgres
aborts the loser of any overlap it sees, a booking of another time too
(P2034). A site booking without a credit or a treatment did not retry, so
the lost race was told to the visitor as "fully booked". The parallel
specs book Northwind at once, which a busy business does too.
**Fix**: a site booking always tries once more after a lost race
(`retryOnce: true` in `public-bookings.service.ts`); the second attempt's
capacity check gives the true answer. Its unit spec books on one P2034 and
answers 409 on two.
**Also**: `page.waitForURL` throws `net::ERR_ABORTED` when a navigation on
the way is replaced by the next (accounts' sign-in redirects), though the
page lands where it should: `auth.spec.ts` polls the URL instead.
**Rule**: `backend-billing-and-classes.md` → Race safety already said a
lost race is retried once; a plain site booking now follows it. In a spec,
assert where the page ends up, not each navigation on the way.

## Sites — the looks' first browser run: 45 serial failures, five app bugs

**Symptom**: 20 Oct 2026, the Saroh looks release (batch-2026-10-20-3). The
look specs had been written by agents that could not run Playwright, so the
local gate was their first run: 45 serial failures and a parallel one on
every try (`site-booking-steps` "a pay-now hold survives a step back": Back
from paying landed on When, not Your details).
**Cause**, the app (five):

- `StickyActions` counted every `[data-site-primary]` on the page as the
  page's own button, and the root itself carries `data-site-primary` to say
  whether one is shown. Once a rescan watched `<html>`, it was always in
  view and the phone's Book bar never came.
- The hero's next free slot reserved 64px; the fresh line's mixed faces
  made its line box 21px, not its 20px line-height, so the slot grew to 67.
- Closing the booking put focus back on the link that opened it by `href`,
  but the hero's way in is a live fact: "See times" while the read is out,
  then "Book this time" with another `href`. Focus landed nowhere.
- Quiet's step button sits under the column on a desk, so a fortnight of
  times pushed the step's one filled button out of the first view.
- The step-in-the-address hook writes with `history.pushState`, which
  Next's router follows. Signing in with the code is a Server Action that
  sets a cookie, so Next refreshes at the address its router last knew,
  and its history sync pushed an earlier step's address over the one on
  screen. Next also copies its `__NA` mark into every write that passes its
  patch, so the mark alone can't tell its writes from the page's.
  **Cause**, the specs: one read of a colour right after a click, while the
  button eased into the accent (150ms); two `boundingBox` reads of a banner
  mid-rise; `getByLabel("Code")` also matching "Country code"; a selector
  that matched both the desk's and the phone's copy (CSS shows one); `if
(count > 0)` skipping a choice that hadn't drawn yet; `main a[...]` on a site
  page, which has no `<main>`; and assumptions about the seed (Northwind has
  no public phone or place, so no "Visit us"; its site's storefront is
  unanswered; its storefronts are online, so no Pick-up; its home is too short
  for the Book bar to show).
  **Fix**: `[data-site-primary]:not(html)`; the slot's line held to `h-5` and
  66px reserved; return focus follows the live slot's link for 8 s unless the
  visitor moves it (`book-return.ts`); Quiet's desk bar is sticky at the foot;
  `useStepHistory` wraps the History API while the page is up and keeps a
  router write of an address it has left on the current one, in place,
  passing its own writes through (`writingOwn`). Each has a unit test. The
  specs poll, read both boxes in one frame, match labels exactly, filter to
  the visible copy, wait for the choice, and give Northwind what each test
  needs and put it back (a phone, the site's storefront, a pick-up place,
  three more text sections).
  **Rule**: the saroh-browser-tests skill's Traps. A spec is not done until
  it has run once against the stack; an agent that cannot run Playwright says
  so in its hand-off and the spec is marked unrun.

## E2E — the product editor's Sections strip and a long field value failed a new phone check

**Symptom**: 21 Oct 2026. The new `gst-rate-picker.spec.ts` failed on
phone-serial only, in `expectNothingHiddenSideways`: at 320px on the product
editor `nav.flex.flex-wrap.gap-1 730>320` and `input.flex.w-full.rounded-md
241>226`, and at 412px on a new invoice `input.flex.w-full.rounded-md
341>294`. Desk passed, and so did every other phone spec.
**Root cause**: Two things. (1) The editor's Sections links turn into one
row below the desk with a bare `overflow-x-auto`: a strip that means to
scroll, but with no fade and no `data-scroll-x`, so nothing on a phone said
there was more, and the check took it as hidden content. No spec had run the
check on the product editor before, so it had been there on development all
along. (2) A text field whose value is longer than the field scrolls the
value inside itself (`scrollWidth > clientWidth`); the test's names ("E2E GST
1.5 phone-serial", "Cut diamond <stamp>") were longer than a phone's field.
The fields themselves fitted their columns.
**Fix**: The Sections `nav` takes `useEdgeFade` and `data-scroll-x`, as
`SectionList`'s phone row does (UX-079): it still scrolls, now fading the
side with more. The spec passes `{ allow: ["input"] }`, as
`qr-code-maker.spec.ts` does: a field scrolling its own value is the
field's job; anything laid out wider than its column is still caught on its
parent.
**Rule**: A row that scrolls itself on a phone uses `useEdgeFade` +
`data-scroll-x` (or `ScrollX`), never a bare `overflow-x-auto`. A phone spec
that types long values into fields allows `input` and says why
(`docs/patterns/frontend-verification.md`, `e2e/fixtures/hidden-sideways.ts`).
**Category**: e2e · layout · `apps/app.saroh.in/components/commerce/product-editor-v2/editor-shell.tsx`

## Home — Turn down's Undo was drawn and pulled away in the same moment

**Symptom**: 20 Oct 2026. `home-needs-groups.spec.ts` "Turn down is held
with Undo" (desk) failed on both tries in two local gates in a row, and
passed on CI and alone. The row said "Turning down in 10 seconds", then the
Undo click timed out: "element is not stable", then "element was detached
from the DOM". Looped alone it failed in 33 of 36 runs.
**Cause**: a Needs you group whose every row is done here folds to "All
done", and `need-groups.tsx` folded it in a `useEffect`. An effect runs
after paint, so the screen first drew the open group with the held row and
its Undo, then closed it and unmounted the row. The spec read that one
frame ("Turning down…" was there, so the group needed no re-opening),
pressed Undo, and the row was gone, closed for good. It only folds when
the test's booking is the group's only row. On CI and in short runs, the
spec's two sibling tests ran on other workers at the same moment, and
their bookings kept the group from folding. In the full gate they rarely
overlapped. Nothing refreshed Home.
**Fix**: the fold is decided while rendering, in the same render that
marks the last row done (React's "adjust state while rendering":
`foldedKey` state, compared with `emptiedKey`, then `setOpen`). React
re-renders before committing, so no frame shows the row it is folding
away. `need-groups.test.tsx` watches the DOM with a MutationObserver and
fails if the held row is ever inserted into the group that folds. It also
checks that a re-opened group stays open with its Undo when Home is read
again.
**Rule**: state that follows from props or other state on the same screen
(open, folded, selected) is set during render or derived, never in a
`useEffect` after paint. An effect leaves a frame where a control is drawn
and then taken away.

## New order — the sheet scrolled sideways on a phone, only in the full gate

**Symptom**: 20 Oct 2026. `phone-reflow.spec.ts` "the New order sheet keeps
its create button on the screen" failed at 320px in 4 of 5 local gates and
on every retry ("Northwind Supply Store [-5–169 of 320]": the Taken at chip
moved ~30px left), but passed alone, on CI on development, and by hand.
**Cause**: the customer picker shows the 8 most recently seen customers
before anything is typed, as `Chip`s, which are `whitespace-nowrap
shrink-0`. The release's invoice specs record payments for customers like
"Vivek Pay phone0-mvgpdxmd70h1-bounce", whose paid invoice made them
recent; that one chip, wider than the sheet, set the sheet body's grid
column to its width (317px in a 279px body). The body is `overflow-y-auto`,
so it scrolled sideways, and a tap's scroll-into-view moved the whole form
27px left. Which customers are recent depended on what else had run, so
the spec alone never saw it.
**Fix**: the picker's chips for a person or what was typed wrap, and break
an address with nowhere to break (`PERSON_CHIP` in
`components/customers/customer-picker.tsx`). The spec now finds a long-named
customer of its own in the sheet before measuring, so the chip is always
there. `overflow-x-hidden` on the sheet body was not added: an
`overflow: hidden` box still scrolls for focus and scroll-into-view, so it
would only hide the next overflow from this spec.
**Rule**: a chip whose words come from a merchant or a customer (a name, an
email, a product) wraps; `Chip`'s nowrap is for Saroh's own short words.

## Invoices gate — 30 browser failures, two of them the app

**Symptom**: 20 Oct 2026, the invoices release gate again. Bulk remind and
Share failed in ~90ms with 401 "Invalid or expired session"; once signed
in, with 400 "The due date has passed". Cancel and write a correct one
left the page on the cancelled invoice. A phone's Style sheet on the paper
closed by itself. The journey's "Owed to you" dropped by ₹1,00,000 for a
₹1,000 payment.
**Cause and fix**, each:

- **A helper used `page.request` before the page was signed in**
  (`ownThree`, `ownInvoice`); a test passed the signed-out `request`
  fixture although the last entry below already said so. Helpers that make
  data call `useSession(page)` first. `pnpm run check:e2e-signed-in-request`
  (prepush and CI) now fails a test that signs its page in and passes the
  `request` fixture on, and `northwind()`'s 401 says to sign in.
- **An invoice is never born overdue**: the API refuses to issue one past
  its due date, and nothing moves a due date after issue, so a spec can't
  make one "13 days late". `issueOverdue` (`fixtures/own-data.ts`) issues
  with the due time a few seconds ahead and waits for Overdue.
- **`pressUntil` answered by the wrong thing.** Its answer was any
  `listbox`; the one for "Who it's for" was still closing, so the product
  pick was never pressed. An answer names what this press opens.
- **`innerText` runs inline spans together**: "Owed to you₹1,18,50019
  invoices", so `₹([\d,]+)` read the count into the amount. Read the
  amount's own element.
- **The app (1): any revalidation re-reads the page the router is on.**
  After the draft's address became `/<id>/edit`, the next save's
  `revalidatePath` drew the edit page in place of `/new`, throwing the
  editor away. The editor's later saves revalidate nothing
  (`lib/invoices/actions.ts`).
- **The app (2): an `onDone={() => onDone()}` dropped the sheet's
  outcome**, so the corrected draft never opened from the details
  (`details/flows.tsx`). Pass the outcome through.

---

## Next router — an address written in place went back to the old one

**Symptom**: 20 Oct 2026, the invoices release gate. New invoice saved its
draft as it was typed ("Draft · saved" on screen), but the address stayed
`/billing/invoices/new?…` instead of becoming the draft's `/edit`, so a
reload opened an empty form and a second draft (`invoices-journey.spec`).
**Cause**: the draft hook wrote the address with
`history.replaceState(window.history.state, "", url)`. Next 16 patches
`replaceState` so its router follows a write, unless the state passed
carries its own marker (`__NA`), which `window.history.state` always does.
The router never heard of the new address; on its next commit (the Server
Action's answer) it wrote its own `canonicalUrl`, `/new`, back. Five other
places wrote the address the same way (the invoice list's `?invoice=`, a
post's address, an order's `?panel=`, a post category, the console's plans
nav).
**Fix**: pass `null` (Next copies its own state across itself), and keep
only `?mode=` on the draft's address. `pnpm run check:history-state`
(`scripts/check-history-state.mjs`, in prepush and CI) fails on
`history.replaceState(window.history.state` or `pushState` the same way.

Two more misses from the same gate, both in specs:

- **Playwright's `request` fixture is not signed in.** `useSession(page)`
  adds the saved cookies to the page's context; the test's `request`
  fixture is a context of its own with none, so the API answers 401
  "Invalid or expired session". Call the API as the person through
  `page.request` (`northwind(page.request)`).
- **A modal editor takes the page out of `getByRole`.** A Radix popover
  with `modal` or a sheet sets `aria-hidden` on everything else, so
  `getByRole("article")` finds nothing behind it although it is on screen.
  Check the name once with nothing open, then read it with
  `includeHidden: true` (`invoices-paper-editor.spec.ts`). And a helper
  that counts buttons waits for the screen first: right after `goto` the
  route's loading state is showing (`pressInvoiceAction`).

---

## Session replay — every recording played back as a blank black screen

**Symptom**: 14 Oct 2026, four days after session replay went on in
production. PostHog held three recordings and every one played as an empty
black screen. Watching the production workspace for ten seconds showed one
request to PostHog (the project's settings) and no recording being sent at
all, with nothing in the console.
**Cause**: one line, and two things that only looked like faults.

- _The blank screen._ `session_recording.maskCapturedNetworkRequestFn` was
  `() => null`, written to mean "never record a request the page makes".
  posthog-js asks the same function about the page's **own address**
  (`{ name: url }`) before it keeps rrweb's "meta" event, and drops the
  event when the answer is empty. The meta event is where a player learns
  the page's width and height: without it the player builds the whole page
  and never shows it. The full snapshot, its styles (inlined, 370 KB of
  them) and the theme's class were all in the recording.
- _"Sends nothing."_ The SDK holds a new recording until the person first
  touches the page (a click or a key: "no interaction since
  recording started"), so a tab nobody uses is never billed. And it sends
  nothing at all, errors included, from a browser driven by automation
  (`navigator.webdriver`). A ten-second look without a click, or any look
  through a test browser, sees no request.

**Fix**: `replayAddressOnly` (`packages/error-tracking/src/browser.ts`)
answers the page's address without its query string or fragment, and null
for anything that carries more than a `name` (a request). Nothing else
changed: no request, header or body is recorded.
**Check**: `replay-playback.workspace.test.ts` and
`replay-playback.site.test.ts` run the **real** SDK and recorder in a page
against a fake PostHog, and fail when what is sent has no meta event or no
full snapshot, when a business's words are readable, or when anything but
a recording leaves. The older replay tests hand in a fake SDK: they prove
what Saroh asks for, and nothing about what the SDK does with it.
**Rule**: a setting handed to a third party's SDK is checked against what
the SDK then sends, not against the setting. And to look at replay by hand:
a real browser, a click, and then two seconds.
`docs/architecture/ERROR_TRACKING_AND_UPTIME.md` → Checking it by hand.

## Deletion — a deleted business lost its files on day one, while the law needs 180 days and the policy said 30

**Symptom**: none reported. Found 10 Oct 2026 when the Terms and Privacy
Policy were aligned with the DPDP Act and the intermediary rules: the day a
business's deletion window ended, its clean-up deleted every uploaded file
and its payment and messaging keys, and kept every row for ever. The
Privacy Policy said data was "removed from live systems within 30 days".
Neither was what the law asks: an account's data is to be kept 180 days
after it closes, and then removed. And a business suspended for something
the law prohibits could have its deletion scheduled the same afternoon,
which would have destroyed its files while they were needed.
**Cause**: #921 decided what "deleted" does to billing, the site and the
members' door, and treated what was left as tidying up, one list of things
to clear. Files and keys sat in that list together, though one is a record
to keep for a period and the other a secret to drop at once; and personal
data was in no list at all, because the rows had to stay for the tax
records. Nobody had written down how long anything is kept, so the code,
the policy and the law each had a different number. Security logs were the
same: the policy said 90 days and nothing pruned them.
**Fix** (DEC-122): the clean-up now only shuts access off and deletes
secrets; `organization.retention.erase` erases the files and the personal
data 180 days after `deletedRetainedAt`, never the tax records; a legal
hold (`Organization.legalHoldAt`) stops scheduling, the sweep, the
clean-up, the eraser, privacy removals, the data download and the
retention sweeps; `security-logs.retention` prunes at one year. The
retention periods are two constants in one file,
`apps/api.saroh.in/src/modules/organizations/retention.ts`.
**Check**: `organizations/legal-hold.deletes.spec.ts` scans the source for
jobs that delete and fails a new one until it is hold-aware or declared
not a business's data. `admin/retention-erase-plan.spec.ts` fails when a
field or relation a privacy removal keeps has no decision for a deleted
business. `organizations/retention.spec.ts` pins 180 and 365, and that the
environment can't shorten the first.
**Rule**: a period the policy states is a constant in `retention.ts`,
never a number in a handler; and a thing a deletion removes is first asked
"a secret, or a record with a period?". `docs/patterns/backend-jobs.md` →
Retention.

## Accounts — signing in opened a list of Saroh's own hosts, and four more dead ends

**Symptom**: a UX audit (10 Oct 2026) signed in as a shop owner and landed
on "Your apps": Application, "Admin: Platform control plane", "UI: The
design system". Signing up with an address that already had an account
said "Check your email" and no code ever came. A failed sign-in showed
"Invalid email or password" or the browser's "Failed to fetch". An
invitation opened while the API was restarting said "This invitation is no
longer valid".
**Cause**: four separate ones. `DEFAULT_DESTINATION = "/apps"` was every
caller's fallback. Better Auth answers a duplicate sign-up with a fake
success on purpose and sends nothing. The forms passed
`ctx.error.message` to the screen. And `getInvitation` returned `null` for
a network failure and for a 404 alike, so the page could only say one thing.
**Fix**: the default is the app (`lib/return-to.ts`) and `/apps` is staff
only. `onExistingUserSignUp` emails the address's owner, and the verify page
offers Sign in. One `authErrorCopy` map. Reads and accepts keep their
status, so "couldn't check" is its own state with a retry.
**Check**: `apps/accounts.saroh.in` has a vitest suite now (it had no
runner): `lib/return-to.test.ts`, `lib/auth-error-copy.test.ts`,
`lib/invitations.test.ts` and `lib/copy.test.ts`, which reads the app's
source for "Log in", banned words, em dashes and semicolons. The rules are
in `backend-auth-and-access.md` and `frontend-error-feedback.md`.

## Seed — the dev environment's businesses claimed providers they couldn't use

**Symptom**: on the dev environment (9 Oct 2026), Northwind's Settings ›
Providers showed Cashfree and Resend connected and its site offered to take
money online, but checkout answered 500 and every customer email (a booking
confirmation, say) failed five times with "Invalid authentication tag
length: 6".
**Cause**: the seed writes provider rows with placeholder sealed keys
(`seed-not-a-real-credential`, rightly: it never fabricates a usable
credential) and marked them CONNECTED. Nothing tells a row whose keys can't
be opened from a real one until the API opens them — at checkout, or in the
send job, which then retries. The browser specs need those rows connected
(Pay now offered, a pay link made, Send naming email) and stub the provider
in the browser, so it never showed locally or on CI.
**Fix**: `packages/database/src/seed/stand-in-providers.ts`. The CONNECTED
stand-ins (Northwind's Cashfree and Resend, the showcase's Razorpay and
Cashfree) are written only on this machine's database, as the fixture
password is; on any other the seed writes none and removes a placeholder
row an earlier seed left, never touching one with real keys. The DISABLED
Razorpay row stays: it is honest anywhere.
**Check**: `stand-in-providers.test.ts`. Re-seed the dev environment to
clear its old rows.

## API — a site checkout answered 500 with only its request line in the log

**Symptom**: 9 Oct 2026, on dev: `POST /public/sites/:siteId/checkout`
answered 500, the shopper read "Something went wrong on our side", and the
API log showed only the `http_request` line at error level, with no cause.
**Cause**: the business's stored payment keys didn't open under the
server's key (seeded placeholder credentials), so `decryptSecret` threw
inside `createIntentFor`, outside the try that turns a failed provider call
into the handled 503 (UX-012). The checkout order was already written,
PENDING and unpaid. On logging: `AllExceptionsFilter` does call
`reportError`, which writes `unhandled_exception`; a reproduction with a
real crypto error wrote it, but with `errorName: "object"` and no stack,
because `reportError` read the error with `instanceof Error`, which is false
for an error from another realm (Node's crypto binding under Jest's VM).
Why the dev log stream showed no cause line at all was not confirmed from
the code.
**Fix**: keys that won't open are now the same handled 503 as a failed
provider (`credentialsUnreadable` in `payments/provider-keys.ts`, reason
`provider-unavailable`), logged at ERROR with the provider and business,
never the secret; a credential blob that isn't JSON no longer quotes itself
in a parse error. The PENDING order is left as an abandoned checkout:
nothing was charged, a retry with the same key pays it, and its close job
ends it after a day. The site says "The business can't take payment online
right now…" (`payments-down`) instead of our trouble. `reportError` reads
errors by shape (`errorFacts`), keeps name, message, code and stack with
emails, numbers and tokens masked, and the visitor's address headers are
redacted; `structuredLogger` can no longer throw on a field JSON can't hold.
**Check**: `all-exceptions.filter.spec.ts` → "an unexpected error";
`payments.service.spec.ts` → "keys that won't open"; `public-checkout.db.spec.ts`
→ "says online payment is down when the stored keys won't open".
**Category**: observability · payments ·
`apps/api.saroh.in/src/common/observability/report-error.ts`

---

## Deploy — the merchant sites' production Worker didn't know it was production

**Symptom**: none reported. Found 9 Oct 2026 in a review after Vercel was
retired (DEC-107): saroh.app's production build had never run its
required-variables check, and the template renders' "not in production" lock
read as open.
**Cause**: the apps keep Vercel's names for the environment (`VERCEL_ENV`,
`NEXT_PUBLIC_VERCEL_ENV`, `VERCEL_GIT_COMMIT_REF`). On Vercel the platform
set them; on Cloudflare each app's `wrangler.jsonc` vars must, and the deploy
workflow builds with them (`scripts/cf-env.mjs`). saroh.in, app, accounts and
admin had them; `apps/saroh.app/wrangler.jsonc` set none, in either
environment. So next.config skipped its `REQUIRED_IN_PRODUCTION` check,
`templateRendersAllowed` saw no production (only `TEMPLATE_RENDERS` staying
off kept the page shut), and the relay's `visitorAddress` thought it was off
the platform and would have stood in the loopback address for a request
without `cf-connecting-ip`. Nothing failed, because a missing marker turns
checks off rather than on.
**Fix**: saroh.app sets `VERCEL_ENV`, `NEXT_PUBLIC_VERCEL_ENV` and
`VERCEL_GIT_COMMIT_REF` (`production`/`main` in `env.production.vars`,
`preview`/`development` at the top), as the other apps do; app.saroh.in got
`NEXT_PUBLIC_VERCEL_ENV` too, since its env.ts declares it. A production
build with exactly the workflow's settings passed next.config's check
(`API_URL`, `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_ROOT_DOMAIN` from wrangler
vars, `SITE_RELAY_SECRET` from the workflow's Secrets step).
**Check**: `pnpm run check:deploy-env` (prepush and CI). For every app and
both environments it requires the markers in wrangler vars, loads the app's
next.config with only what the deploy build gets (those vars plus the
workflow's secrets, as placeholders) and fails if it refuses, and fails if a
config with only the marker set loads (its check is gone).
**Rule**: a guard keyed on an environment variable is off wherever that
variable is missing, and nothing says so. When a platform moves, list every
variable the old one set for you and set each one on the new one.
**Category**: deploy · `apps/*/wrangler.jsonc`, `scripts/check-deploy-env.mjs`

## Security — the visitor's address and country fell back to headers a visitor can write

**Symptom**: none reported. Found 9 Oct 2026 in the same review.
**Cause**: the 7 and 8 Oct fixes (below) put Cloudflare's headers first but
kept the old platform's as fallbacks: saroh.in's waitlist read `x-real-ip`
and `x-vercel-ip-country`, and saroh.app's relay `x-real-ip` and
`x-forwarded-for`. On a Worker those arrive as the visitor sent them, so had
Cloudflare's header ever been missing, a visitor could have chosen the key
the API's per-visitor limits count them by, or their country.
**Fix**: only `cf-connecting-ip` and `cf-ipcountry` are read; without them
the address or country is unknown. The browser tests stand in for Cloudflare
by sending `cf-connecting-ip` (`e2e/tests/site-codes.ts`, `link-preview.spec.ts`).
**Check**: `pnpm run check:edge-headers` now fails on any `x-real-ip`,
`x-forwarded-for` or `x-vercel-ip-*` string in app or package code (tests
and the API's `common/trust-proxy.ts` aside).
**Category**: security · `apps/saroh.in/lib/waitlist-forward.ts`, `apps/saroh.app/lib/site-relay.ts`

## Secrets scan — a fake key in a test fails the gate, and fixing the file isn't enough

**Symptom** (8 Oct, batch-2026-10-08-6): `pnpm prepush`'s `secrets` step failed twice on test data: a fake `sk_live_…` in a validator test (stripe-access-token), then a test idempotency key and a fake `phx_…` (generic-api-key).
**Cause**: gitleaks scans every commit of the batch, not the working tree. A fake key that looks real trips a rule, and a later commit that changes the line doesn't clear the commit that added it.
**Fix**: rebuilt the local, unpushed commits with the line changed: built at run time (joined from parts), or kept as one constant carrying `// gitleaks:allow (why)` on the same line. Never `--no-verify` past it.
**Rule**: A test that needs a key-shaped value (to prove it's refused, say) builds it at run time or marks its one line `// gitleaks:allow (reason)` in the commit that adds it. Run `pnpm prepush` before stacking more commits on a unit, so a flag is fixed in its own commit.
**Category**: security · `scripts/prepush.sh` (gitleaks), test data

## Local dev — sign-in from an app refused, nothing in the API log

**Problem**: An app started with `next dev -p <port>` could not sign in, and the
API logged no request at all.
**Root cause**: `api.saroh.in` builds its CORS allowlist from the portless
`.localhost` hostnames (`main.ts`), so the browser refused the call before it
left the page. Separately, Better Auth scopes its cookie to the shared parent
domain, which apps on different ports of bare `localhost` do not share — so
even a successful sign-in bounces back to the login screen.
**Fix**: Run apps through portless at their `.localhost` names (`pnpm dev`).
**Category**: local dev · rule in `docs/architecture/LOCAL_DEV.md`

## API — `PORT` default never applies, app binds a random port

**Problem**: The API listened on a random port in CI and containers, while
working locally.
**Root cause**: With `SKIP_ENV_VALIDATION` set, the typed env module returns
`process.env` untouched — skipping the schema's defaults along with its
validation. `app.listen(undefined)` picks a random port. Locally
`apps/api.saroh.in/.env` sets `PORT`, which hides it.
**Fix**: Anywhere without a `.env`, pass every value the app needs, including
the ones that "have a default". This cost a red CI run.
**Category**: env · rule in `docs/patterns/devops-environments-and-flags.md` and `apps/api.saroh.in/AGENTS.md`

## Auth — sign-in lands on the app launcher, not the page asked for (#222)

**Problem**: Signing in from a deep link on a `.localhost` app ended on the app
launcher.
**Root cause**: With `BETTER_AUTH_TRUSTED_ORIGINS` unset, trusted origins fall
back to the `*.saroh.in` production list, so a return-to on a `.localhost`
origin is — correctly — refused.
**Fix**: Set `BETTER_AUTH_TRUSTED_ORIGINS` when running the stack yourself;
`.env.example` has the value. An ad-hoc `turbo run dev` does not inherit it.
**Category**: auth · rule in `docs/architecture/LOCAL_DEV.md`

## Auth — every signed-in user sent to sign-in during an api restart

**Problem**: A deploy, a timeout or a 502 from `api.saroh.in` redirected
signed-in users to the accounts login page on their next server render.
**Root cause**: `getServerSession` returned `null` for three different answers:
no cookie, a session the api rejected, and an api that never answered.
`requireSession()` redirected on all three.
**Fix**: `resolveServerSession()` returns `authenticated | anonymous |
unavailable`, and only a 401/403 is `anonymous`. Gates throw
`SessionUnavailableError` so the nearest `error.tsx` offers a retry
(`7867fa8`).
**Category**: auth · rule in `.agents/skills/saroh-product-states`

## Renderer — `text-site-muted` renders in the inherited colour

**Problem**: Muted text on the tenant 404 and checkout looked like body text,
and `border-site-border` borders were invisible.
**Root cause**: `siteColors` maps `muted` and `border` to `--site-muted` and
`--site-border`, and `SiteTheme`'s defaults declared neither. `hsl()` of an
unset variable is an invalid declaration, which the browser drops without a
word. Published sites were fine because the publisher derives both per
publication; only the fallback was broken — which is what renders when
something has already gone wrong.
**Fix**: Defaults added to `SiteTheme`, using the values `siteStyleVariables()`
derives for the default style (`00cd219`). Every key in `siteColors` needs a
default in `SiteTheme`.
**Category**: CSS

## Renderer — `rounded-[--site-radius]` produces no CSS

**Problem**: An arbitrary-value radius class had no effect.
**Root cause**: The apps run Tailwind 3.4. The bare custom-property shorthand is
Tailwind 4 syntax.
**Fix**: `rounded-[var(--site-radius)]`, or `ctaClasses()`, which already
carries the radius.
**Category**: CSS

## Blocks gate — a new renderer surface fails `check:blocks` (G6)

**Problem**: Adding `error.tsx` and `loading.tsx` under `apps/saroh.app` failed
`pnpm run check:blocks`.
**Root cause**: G6 bans the `--site-*` layer outside `packages/site-blocks`,
except for an allowlist of Saroh surfaces that sit on a merchant's page.
**Fix**: A surface that draws no block — a 404, an error boundary, checkout —
goes into `SITE_LAYER_ALLOWED` in `scripts/check-blocks.mjs`, with its reason. A
file that draws a block does not: move the block into the package.
**Category**: blocks

## Git — a TypeScript file shows as "Bin" and grep cannot see inside it

**Problem**: `git diff` rendered `analytics-aggregate.handler.ts` as binary,
and a search for a constant defined in it found only its import.
**Root cause**: A raw 0x00 byte typed directly inside a string literal, as a
join separator. One NUL byte makes git, `git grep` and `grep` treat the whole
file as binary.
**Fix**: Write control characters as escape sequences, never as the raw byte
(`73465a4`). To find files grep considers binary:
`grep -rIL . --include='*.ts' apps packages` — `-I` stops binary files matching,
so `-L` lists exactly those.
**Category**: tooling

## Jobs — a stale worker re-sends a notification that was already delivered

**Problem**: Possible duplicate sends after a handler ran past the visibility
timeout.
**Root cause**: `claimDue` reclaims PROCESSING rows past `JOB_VISIBILITY_MS`,
but `complete()` and `fail()` wrote by `id` alone. A stale worker failing after
the reclaiming worker finished rescheduled a DONE job to PENDING.
**Fix**: Every terminal write on `Job` is `updateMany` fenced on
`(id, status: PROCESSING, lockedBy: workerId)` and reports whether it won
(`76f7a47`). A new terminal write must carry the same WHERE.
**Category**: jobs

## Jobs — booking notifications recorded as delivered, never sent

**Problem**: Every `booking.notify` job in the table was DONE, and no booker or
merchant had ever received one.
**Root cause**: No handler for `booking.notify` was ever registered — S4-002 left
it to a later ticket — and the registry's fallback for an unknown type was a
no-op that resolved, so the worker completed each job.
**Fix**: Unhandled types dead-letter as FAILED with the reason in `lastError`.
`apps/api.saroh.in/src/modules/jobs/job-consumers.spec.ts` pins every enqueued
type to a registered handler and lists the gaps still open. The handler itself
is still unwritten.
**Category**: jobs

## Jobs — scheduled jobs run at once on a Postgres not set to UTC

**Problem**: A job queued to run an hour later ran two seconds later, over and
over — a self-rescheduling job ran some 11,000 times in an hour on a dev
database, and a failed job's retry backoff was never waited out.
**Root cause**: Prisma stores `DateTime` as `timestamp without time zone`
holding UTC. The claim query compared `"runAt" <= now()`, and `now()` carries
a zone, so Postgres read `runAt` in the SESSION's zone. A developer's Postgres
in India runs in `Asia/Kolkata`, where every UTC time looks 5½ hours older than
it is — anything due within 5½ hours was due already. A database running in
UTC hides it, which is why it was never seen.
**Fix**: Compare with `now() AT TIME ZONE 'UTC'` (and write `lockedAt` the same
way) in `prisma-job-queue.ts`. `prisma-job-queue.db.spec.ts` claims against a
connection set to Asia/Kolkata. Any raw SQL that compares a Prisma `DateTime`
column with `now()` has the same bug — use the UTC form.
**Category**: jobs

## App — a role denial reads "turned off" in the gate, and "try again" in production (#274)

**Problem**: A MEMBER opening a website page was told "Website is not switched
on for this organization", which was false. Where a 403 did reach an error
boundary, `next dev` showed "You do not have access to this" while a
production build showed "Couldn't load this — try again".
**Root cause**: Two separate causes.

- `ModuleGate` rendered `CapabilityOffState` for every `DISABLED` readiness, and
  a failed authorization gate also makes a module `DISABLED`. WEBSITE's
  `requiredAction` was `site:update`, so every read-only role failed it; under
  `MODULE_ENFORCEMENT` the same gate 404s every sites route for them.
- `SectionError` found the status by parsing the thrown `ApiError`'s message,
  which Next replaces with a digest for server errors in production. The parse
  returned null, and the denial rendered as a failure.

**Fix**:

- WEBSITE gates on `site:read`.
- `ModuleGate` renders `AccessDenied` for an `UNAUTHORIZED` blocker.
- `getJson` calls `forbidden()` on a 403 (`experimental.authInterrupts`), caught
  by `forbidden.tsx` in `(shell)`, `(editor)` and the app root.
- Required Settings reads propagate permission interrupts and server failures.
- Site detail reports `canEdit` from server policy. Read-only roles get a site
  overview and review notes without requesting a draft, which requires write access.
- `module-enforcement.roles.spec.ts` runs the guard per role with the real
  availability service, which the stubbed guard spec never could.

Check a denial in `next build && next start`, not only in dev.
**Category**: auth · rules in `docs/patterns/frontend-error-feedback.md` and
`.agents/skills/saroh-module-capability`

## Local dev — an OWNER sees the read-only site view after a test run

**Problem**: With `pnpm dev` running, the site editor showed an OWNER "You can
view this site. Editing and publishing are limited to owners and admins."
`tsc` was clean, and the service returned `canEdit: true` in its spec.
**Root cause**: `pnpm --filter @saroh/e2e test:permissions` runs
`turbo run build`, which rebuilds `@saroh/database`'s `dist`. The API's dev
watcher recompiled mid-rebuild, reported missing exports from
`@saroh/database`, and kept serving its previous build, from before `canEdit`
existed. The field came back `undefined`, which the editor page treats as
read-only. Touching a source file did not trigger a recompile.
**Fix**: Restart `pnpm dev` after anything that rebuilds a workspace package's
`dist`. If the watcher's last line is "Found N errors" while `tsc --noEmit`
passes, the API is running an old build.
**Category**: local dev · note in `docs/patterns/frontend-error-feedback.md`

## Sites — draft HTML ran in the editor, and highlights vanished at publish (#280)

**Problem**: Two symptoms at the same boundary.

- Rich text saved through `PUT …/draft/sections` rendered raw in the editor
  preview on app.saroh.in, event handlers included.
- A merchant's highlighted words showed in the editor and were gone on the
  live site.

**Root cause**: The sanitizer ran only at publish. The public renderer reads
only snapshots, so it was safe, but the editor preview renders the DRAFT
through the same `RichTextSection`, whose own comment said never to feed it
unsnapshotted HTML. Separately, the allowlist had no `<mark>`, which is what
Tiptap's Highlight renders, and it kept `style` with any CSS property. So
highlights were stripped, and `position: fixed` was not.

**Fix**:

- `sanitize.ts` runs on save (`replaceDraftSections`, `updateFooter`), on the
  editor's load (`getPageDraft`) and at publish.
- The allowlist keeps `<mark>`, table cell spans, and only the CSS properties
  the editor writes. It forces `rel="noopener noreferrer"` on targeted links.
- Button links are refused unless they are `http`, `https`, `mailto`, `tel` or
  a path, checked with control characters stripped first; `ctaHref` repeats
  the check for stored content.

An editor extension that writes a new CSS property needs it added to
`allowedStyles`, or its formatting disappears on save.
**Category**: security · rules in `sanitize.ts`, `sanitize.spec.ts` and
`packages/block-contract/src/links.test.ts`

## Enquiry — the live form refuses visitors after a draft edit (#281)

**Problem**: After a merchant added a required field to an enquiry section and
kept editing, visitors submitting the form on the live site got
`Field "budget" is required`, for a field their form did not have. Nothing was
published, and the merchant saw no error.
**Root cause**: The live site draws the form from its publication snapshot and
posts to the section's `formId`. The public submit validated against
`Form.fields`, and the site editor PATCHes those fields on every autosave to
keep the Form in step with the draft. The one draft edit that reached the
public was validation.
**Fix**: `EnquiryService` validates against the fields in the current
publication's enquiry section for that `formId`, falling back to `Form.fields`
only when no live publication carries the form (`live-form-fields.ts`).
Publishing switches the fields, and restoring switches them back. The editor
now stamps only new formIds onto current state, instead of overwriting typing
done during the sync.
**Category**: enquiry · rule in `docs/patterns/backend-data-and-money.md`

## Sites — restoring a version went live past a change request unrecorded (#279)

**Problem**: A reviewer asked for changes. The merchant restored last week's
version from version history instead of publishing, and nothing, neither
version history nor the approval record, said the site had gone live past the
request.
**Root cause**: #199 added the bypass record to `publishSite` only.
`restorePublication` also appends a Publication and repoints the site, which is
a publish by effect, but it never called `reviewOutstanding`.
**Fix**: `restorePublication` reads `reviewOutstanding` and appends a
`BYPASSED` approval linked to the restored publication, inside the same
transaction. Version history already marks bypass rows by `publicationId`, and
the restore confirm now says a change request is outstanding before it
happens. Any new path that repoints `Site.currentPublicationId` must do the
same.
**Since DEC-071 (T7)** that rule is structural, not remembered: publish,
restore and a test release's Go live all call `putLive`
(`apps/api.saroh.in/src/modules/sites/live-pointer.ts`), which asks the
review standing, appends the LIVE row with its route, repoints the site and
writes the BYPASSED record in one place. `live-pointer.source.spec.ts` fails
if `currentPublicationId` is written anywhere else in `modules/sites`, so a
new path that puts something live has to go through it.
**Category**: sites · tests in `sites-editing.service.spec.ts`,
`live-pointer.source.spec.ts`, `test-release-go-live.db.spec.ts`

## Sites — a changed search title reads "the live site matches your draft" (#282)

**Problem**: After changing only the site's search title, share image, style,
menu, footer or a page name, the settings screen said "Nothing — the live site
matches your draft". The editor bar showed no pending work, the sites list read
"Live", and publishing was the only way the change would reach Google.
**Root cause**: `countPendingSectionChanges` diffed sections only, and every
surface trusted it. The snapshot carries far more than sections.
Separately, the unpublished-changes flag compared timestamps, and saving a
section never bumps `PageVersion.updatedAt`. Style autosave was not part of the
check that disables Publish, and it had no in-flight guard.
**Fix**: The pending count loads the site with `draftSiteSelect`, builds the
site block with `buildSnapshot` (lenient, so it can never throw) and diffs it
against the live snapshot into `SITE_CHANGE_KINDS`. It is returned as
`pendingSiteChanges` beside the section count and described through
`lib/sites/pending.ts`. The flag reads the same diff. Publish waits on an
unsaved style, and style saves run one at a time. A new snapshot field a
merchant can change needs a kind, or it goes uncounted.
**Category**: sites · tests in `pending-site-changes.spec.ts`

## Sites — anyone who could list share links could open the draft (#284)

**Problem**: A MEMBER cannot load a site's draft, but opening Review, listing
the share links and following one showed it to them anyway. A revoked link that
a reviewer already had open went blank on their next click.
**Root cause**: `SitePreviewLinksService.list` returned the raw `token` to any
`site:read` role, and tokens were stored in plaintext, so every row was a
working link. Separately, the three preview pages returned `null` when the link
was gone. Only the layout explained why, and Next keeps a layout mounted
across navigation inside it.
**Fix**: Only `tokenHash` (SHA-256 hex) is stored; migration
`20260911120000_preview_link_token_hash` hashes existing rows in place with the
same function. The raw token is returned once, from `create`, and lookups hash
what the visitor presents. `PreviewGone` is shared and rendered by every
preview page. The share-link UI keeps this session's addresses and says older
ones were shown once.
**Category**: security · tests in `site-preview-links.service.spec.ts`

## API — "false" settles a note: implicit conversion and inline body types (#286)

**Problem**: `PATCH …/comments/:id` with `{"resolved": "true"}` reopened a note
instead of being refused. The obvious fix, a DTO with `@IsBoolean()`, would
have made `{"resolved": "false"}` settle it.
**Root cause**: Two layers.

- The handler took `@Body() dto: { resolved?: boolean }`. An inline type
  reflects as `Object`, and `ValidationPipe` skips validation for `Object`.
- The pipe's `enableImplicitConversion` converts a value to the declared
  property type BEFORE validators run, and a boolean conversion is truthiness.
  Any string, `"false"` included, becomes `true` and then passes
  `@IsBoolean()`.

**Fix**: `SetCommentResolvedDto` read the raw value with
`@Transform(({ obj }) => obj.resolved)` ahead of `@IsBoolean()`. The pipe's
options moved to `common/validation.ts` so `dto.validation.spec.ts` validates
through exactly what `main.ts` applies.

**Then (#314)**: the workaround was the wrong shape. It had to be remembered on
every new boolean, and seven fields elsewhere in the API never got it — among
them whether an automation rule RUNS and whether a billing change applies
immediately. `enableImplicitConversion` is off now: a body is JSON and carries
real types already, and the one field that genuinely arrives as text converts
explicitly with `@Type(() => Number)`. The per-field transforms are gone, and
the plain decorator is the whole rule again. The lesson generalises — a trap you
step around in code review is a trap you will fall into; the fix is to remove it.
**Category**: api · rule in `docs/patterns/backend-nestjs.md`

## Sites — adding one section stopped the whole page from saving (#328, #275)

**Problem**: After adding a section, nothing else on the page saved: other
edits, a reorder, a hide. The bar said "Not saved", a toast repeated every
1.5s, and publish stayed blocked.
**Root cause**: The editor autosaves the page's WHOLE section list, and
`replaceDraftSections` refuses the list on the first section that fails its
contract. New sections start empty, so they fail. Three routes hit it: a new
section; an enquiry section with an empty field, whose Form sync ran before
anything was held back; and a section stored before its contract tightened,
which fails for ever.
**Fix**: The editor holds back sections that fail their contract
(`saveable-sections.ts`), sending a held-back section's saved version so the
save does not delete it. The held-back list is derived from the sections on
screen, never stored, because a stored list went stale on every revert,
removal or failed save. The enquiry sync skips unfinished sections
(`sync-enquiry-forms.ts`). The API carries through, unvalidated, a section
equal to the stored one under the same key, since nothing new is being
stored. A failed sync sets `failedJson` like any failed save, so it does not
loop.
**Category**: sites editor · tests in `saveable-sections.test.ts`,
`sync-enquiry-forms.test.ts`, `draft-revision.service.spec.ts`

## Blocks — a ¥1,500 service showed as ¥150,000 on the site (#325)

**Problem**: A price read right in the workspace but was 100× too high on a
merchant's site, for yen only. Rupees and pounds were fine, so nothing caught
it.
**Root cause**: `Service.priceCents` is the amount × 100 for EVERY currency:
that is how the service form writes it and how `formatMoney` reads it. The
site block divided by the currency's own minor unit (10⁰ for JPY), which is
the textbook reading of "cents", but not this codebase's.
**Fix**: The block divides by 100 and lets `Intl` choose only the displayed
decimals. Check how a money field is WRITTEN before formatting it anywhere
new.
**Category**: money · `packages/site-blocks/src/blocks/services-list.tsx`,
test in `services-list.test.tsx`

## Public pages — API error text is not visitor copy (#327, #322)

**Problem**: Booking visitors saw "Validation failed" or "startAt is not a
valid instant". Checkout was one field-name fix away from showing buyers
"Stored provider credentials are malformed".
**Root cause**: The API's 4xx messages are written for developers or for the
MERCHANT, and describe their setup. A block that showed `error.message`
(#327), and checkout's `readError`, which only failed because it read
`body.message` instead of `body.error.message`, both treated them as copy for
the public.
**Fix**: Merchant-site blocks and the checkout page show their own sentences,
chosen by status: 404/410 is "closed", 400 is "check your details", 429 is
"slow down". API text never reaches a visitor. Checkout has a comment where
`readError` was, so nobody "fixes" it back.
**Category**: public pages · `booking.tsx`, `apps/saroh.app/lib/checkout.ts`

## Catalog — a preview hydrated with different times than the server drew (#326)

**Problem**: The ui.saroh.in catalog's booking preview could hydrate with a
mismatch.
**Root cause**: The preview drew sample open times formatted in the viewer's
time zone, and prices in their locale, during server rendering, so they came
out in the SERVER's zone and locale, then differed in the browser. The live
blocks never hit this, because they load in an effect after mount.
**Fix**: `BlockFixturePreview` renders live-data previews only after mount
(`useSyncExternalStore` with a false server snapshot), from one list,
`LIVE_DATA_PREVIEWS`. Anything formatted for the viewer's zone or locale
waits for the browser.
**Category**: site blocks · `packages/site-blocks/src/block-fixture-preview.tsx`

## Database — row-level security quietly dropped Serializable (ADR-007 review)

**Problem**: A booking's last-seat check and a class pack's last-class check
were only safe because they run as Serializable transactions. Under
`RLS_ENFORCEMENT`, they would have run at Read Committed, and two races each
taking the last one could both have committed.
**Root cause**: The RLS proxy turns a service's `prisma.$transaction(fn,
options)` into its own transaction that sets the organization first, and
dropped `options`, so `isolationLevel` never reached Postgres. Enforcement is
off by default, so no test or environment ever showed it.
**Fix**: `withGuc` passes the caller's options through (`rls-proxy.ts`), and
`rls-proxy.test.ts` checks that the isolation level arrives. When wrapping a
Prisma call, carry every argument through, not just the one you are adding
to. The course and pack writes also take a
row lock on the course, the purchase or the booking before counting, so they
stay correct even if the isolation level is ever lost again.
**Category**: database · `packages/database/src/rls-proxy.ts`

## Database — deleting a contact on a course was refused (ADR-007, U7)

**Problem**: Deleting a contact enrolled on a course failed with a foreign key
error on `Booking_courseEnrollmentId_fkey`, though that key is
`ON DELETE SET NULL`.
**Root cause**: A booking points at both the contact (SET NULL) and the
enrolment (SET NULL), and the enrolment cascades from the contact. In one
delete, Postgres cleared the booking's `contactId` while the enrolment was
already gone but the booking's own `courseEnrollmentId` had not been cleared
yet. That update re-checked the enrolment key and failed the whole delete.
**Fix**: `ContactsService.remove` deletes the person's enrolments on their
own first, which clears the bookings' link, then deletes the contact. When
a row references two parents that cascade from each other, clear the inner
one first.
**Category**: database · `apps/api.saroh.in/src/modules/contacts/contacts.service.ts`

## Frontend — a colour class written in `lib/` never reached the CSS (U17)

**Problem**: The Business Calendar's layer chips rendered with no fill, though
`bg-layer-1` was a real colour in the shared Tailwind config and its
`--layer-1` variable was in the page's CSS.
**Root cause**: Tailwind only generates the classes it finds in its `content`
globs. `app.saroh.in` scans `app/`, `components/`, `pages/`, `src/` and
`packages/ui/src` — not `lib/`. The tone → class map lived in
`lib/calendar/layers.ts`, so every class in it was dropped from the build.
**Fix**: The class strings moved to `components/calendar/tones.ts`; `lib/`
keeps the tone numbers. Any whole class string a component picks from a map
has to live in a scanned folder.
**Category**: frontend · `apps/app.saroh.in/components/calendar/tones.ts`

## Frontend — a worktree's app under another portless name refused every Server Action (U14)

**Problem**: Running a worktree's `app.saroh.in` as
`https://orders-app.saroh.localhost` rendered pages fine, but every button that
called a Server Action failed with "An unexpected response was received from
the server", and nothing reached the API.
**Root cause**: The auth middleware (`packages/auth/src/middleware.ts`) refuses
a POST whose `Origin` is not in `BETTER_AUTH_TRUSTED_ORIGINS` with a 403
"Untrusted request origin". The app's `.env` lists only
`https://app.saroh.localhost`.
**Fix**: Start the second app with its own origin added —
`BETTER_AUTH_TRUSTED_ORIGINS=…,https://orders-app.saroh.localhost` (and
`API_URL` for its own API). No code change; reads work either way, which is
why it looks like a bug in the screen.
**Category**: local dev · `packages/auth/src/middleware.ts`

## Site — a merchant's home and booking page answered 500 in production only

**Problem**: After a deploy, a merchant's home page and booking page on
`saroh.app` answered 500, while `next dev` showed them fine.
**Root cause**: `apps/saroh.app/app/[domain]/layout.tsx` exported a
`generateStaticParams` returning `[]` as a placeholder. An empty list is not
harmless: it makes every tenant route an on-demand static page, and the
renderer reads the publication with `no-store` so a publish shows at once.
In a production build that pair is a hard error ("Page changed from static
to dynamic at runtime"); `next dev` renders everything dynamically, so it
never showed.
**Fix**: No `generateStaticParams` in the tenant layout, not even an empty
one (`d6d3672a`); tenant pages render per request. Pre-rendering, if it
comes, needs a list of hosts and a cached read together. Check a routing
change with `next build && next start`, not only `next dev`.
**Category**: frontend · `apps/saroh.app/app/[domain]/layout.tsx`

## CI — browser specs set in the showcase failed with a 404 or a sign-in that never landed

**Problem**: The bookings, subscriptions, order, customer and product-editor
e2e specs passed locally and failed in CI on a 404, or on signing in as
Rye's Member.
**Root cause**: They are set in the showcase businesses (Pulse Fitness,
Rye & Co., Leela & Loom — `seed_sc_*`), and the CI job ran only the base
seed, which has Northwind alone.
**Fix**: CI runs `db:seed:showcase` (`8603c9d9`), which runs the base seed
first so Northwind is unchanged; it is a turbo task with `^build`, like
`db:seed`, so the block contract is built before it runs. A spec that needs
a showcase business needs that seed wherever it runs.
**Category**: CI · `.github/workflows/ci.yml` · `turbo.json`

## E2E — a spec found the wrong order, or a customer with nothing upcoming

**Problem**: e2e specs that opened a showcase order or customer by a seeded
id passed one day and failed the next — `seed_sc_rc_order_62` was Sana's
order, not Priya's; Meera's bookings opened on Past.
**Root cause**: The showcase lays its diary, orders and memberships out
relative to today, so which id holds which scene moves with the date the
seed ran.
**Fix**: Specs find showcase records by what they are, through the API —
Priya's latest order from the org's orders list; a Pulse member with an
active membership, a late cancel and a class to come (`5cfe427a`). Never
hard-code a showcase id or date in a spec; Northwind's fixed ids are fine.
**Category**: e2e · `e2e/tests/order-detail.spec.ts` · `e2e/tests/customer-detail.spec.ts`

## Forms — Save stayed off after every field was filled in

**Problem**: On Business → Tax and invoices, turning GST on with a GSTIN
that was fixed, then the registered address filled in, left the earlier
refusal showing and Save off, though nothing was wrong any more.
**Root cause**: React Hook Form re-validates only the field that changed. A
rule that spans fields (a registration needs a GSTIN and an address) put
its error on another field, which nothing re-checked when the field it
depends on changed.
**Fix**: While any refusal shows, each change re-checks the whole form with
`form.trigger()` (`e890237c`); a cross-field rule needs `trigger()` on the
dependent field (or the lot) when the field it reads changes. The invoice
number fields do the same with `form.trigger(NUMBER_FIELDS)`.
**Category**: frontend · `apps/app.saroh.in/components/organizations/organization-settings-form.tsx` · `frontend-forms.md`

## Forms — the description read Unsaved the moment the editor opened (#525)

**Problem**: Every product with a description opened with Description marked
Unsaved, so Save all saved it too, though nobody had typed.
**Root cause**: Tiptap's `editor.setEditable(editable)` emits an `update`
event by default (its second argument, `emitUpdate`, is `true`). The editor
called it in an effect on mount, `onUpdate` handed `editor.getHTML()` to the
form, and Tiptap's spelling of the saved HTML (a list item wrapped in a
`<p>`, say) differs from what the API stored — a change, as far as the form
could tell.
**Fix**: `setEditable(!disabled, false)`, and `onUpdate` passes on only a
transaction with `docChanged`. Anything that feeds a Tiptap editor's HTML
into a dirty check should ignore updates that didn't change the document.
**Category**: frontend · `apps/app.saroh.in/components/commerce/product-sections/description-editor.tsx` · `frontend-forms.md`

## Forms — the description editor never loaded after the Unsaved fix

**Problem**: After the fix above (`bae5e936`), the product editor's
Description stayed an empty box: no toolbar, no text, no contenteditable.
The console showed only Tiptap's "Next.js detected. `immediatelyRender`
defaults to false" warning.
**Root cause**: Two things together. Tiptap 3.31 sees `window.next` and,
unless told otherwise, returns null from `useEditor` on the first render
and makes the editor in an effect. `useEditorState`, called beside it, builds
its store around the editor it is first given — null — and its snapshot
moves on to the real editor only at that editor's next `transaction` or
`update` event. The component drew the toolbar and `EditorContent` only once
the state was non-null, so nothing mounted that could make a transaction.
The stray `update` from `setEditable(editable)` had been the only thing
waking it; passing `false` there removed it.
**Fix**: `immediatelyRender: true` (the editor is loaded with
`next/dynamic`, `ssr: false`, so there is no server pass to mismatch), and
the toolbar and its `useEditorState` moved into a child that mounts only
once there is an editor — the shape `components/sites/rich-text-editor.tsx`
already had. Never call `useEditorState` beside a `useEditor` that can
return null. In the product page's Edit description sheet, which React
hides while a lazy part loads, the effects disconnect long enough for
`useEditor` to destroy its editor and make another on reconnect; the
surface's effects reconnect first, holding the destroyed one, and
`getHTML` threw on its missing schema. They skip a destroyed editor, and
the surface is keyed by editor instance so a new one gets a fresh store.
**Category**: frontend · Tiptap · `apps/app.saroh.in/components/commerce/product-sections/description-editor.tsx`

## Database — Load more skipped a product in the Needs you view (#534)

**Problem**: On the Products list's Needs you view, restocking the last row
with its own "+N · Add" and then pressing Load more never showed the next
product.
**Root cause**: The page read used Prisma's `cursor: { id }, skip: 1`.
Prisma finds the cursor row's place from the row itself, whether or not the
`where` still keeps it, and `skip: 1` then throws away the first row after
it — a real one, once the cursor row has left the filter (restocked out of
Needs you, archived out of a collection, renamed out of a search).
**Fix**: An explicit keyset: read the cursor product's `createdAt` (scoped
to the organization) and add `createdAt < c OR (createdAt = c AND id > c.id)`
to the where, matching the order `[createdAt desc, id asc]`; no `cursor`,
no `skip` (`afterInList` in `products/catalogue-page.ts`). Any paged read
whose filter can drop the cursor row needs the same.
**Category**: database · Prisma · `apps/api.saroh.in/src/modules/products/catalogue-page.ts`

## Security — a CodeQL ReDoS alert: fixed without knowing whether it mattered

**Problem**: CodeQL raised `js/polynomial-redos` (and, alongside it,
`js/type-confusion-through-parameter-tampering` and `js/double-escaping`)
on regexes that look harmless — `/<[^>]*>/`, `/\s*\n\s*/`, `/\/+$/`. The
first round of fixes in `dcd778ab` rewrote them, but said nothing about
whether any of them could actually be abused, so a reviewer could not tell
a real hole from a quiet cleanup.
**Root cause**: A regex with an unbounded repeat that can restart at every
position (`<[^>]*>` on a run of "<" with no ">") is quadratic: 8 KB takes
~25 ms, 32 KB ~350 ms. Whether that matters depends on who writes the input
and how long it can be — a 500-character merchant field never hurts; a
public, uncapped enquiry field does.
**Fix**: The method `3c20713d` set down, now for every such alert:

1. Find who reaches the input (a visitor, a signed-in merchant, a developer's
   config) and what caps its length (a contract `max()`, the 100 KB JSON
   body).
2. Benchmark the old form at growing sizes (8/16/32/64 KB) to see the curve.
3. Prefer a linear form — a character class that excludes its own opener
   (`<[^<>]*>`), a split and trim, an index scan — that accepts exactly what
   the old one did.
4. Say in the comment and the commit whether it was exploitable and by whom,
   or that it was a false positive and why; never imply a hole that wasn't.
5. Add a regression test on the pathological input (a run of "<", of
   spaces) with a time bound the old form fails.
   In #532 (`dcd778ab` and its follow-up): the block-contract `piecesOf` was
   reachable by a signed-in merchant on the API (a hero subheading has no cap
   below the body limit, ~3 s at 100 KB); the contact block's address (500
   characters) and the product editor's `stripHtml` (the merchant's own
   browser) were not.
   **Category**: security · CodeQL · `packages/block-contract/src/examples.ts` · `packages/site-blocks/src/blocks/contact.tsx`

## Database — a booking that lost the race for a seat answered 500 (#106)

**Problem**: Under concurrent public bookings, most losers got "fully booked"
(409), but about 1 in 150 got a 500. No test had ever shown it, because one test
process rarely loses the race that way.
**Root cause**: Through the pg driver adapter, a Postgres serialization failure
(40001) inside an interactive transaction can surface as a bare
`DriverAdapterError` whose `cause.kind` is `TransactionWriteConflict`, with no
`code`. Every `code === "P2034"` check missed it.
**Fix**: `prismaErrorCode()` / `isSerializationFailure()` in
`apps/api.saroh.in/src/common/prisma-errors.ts` read both shapes, and every
serializable path uses them. Found by `scripts/load-smoke.mjs`.
**Category**: database · rule in `docs/patterns/backend-data-and-money.md`

## RLS — `$transaction([...])` failed only with enforcement on (#53)

**Problem**: With `RLS_ENFORCEMENT=on`, the category merge and deleting a post
category failed with "All elements of the array need to be Prisma Client
promises". With enforcement off, they worked.
**Root cause**: The RLS proxy ran each org-scoped operation eagerly in its own
GUC-setting transaction and returned a plain promise. The array form needs
Prisma's lazy promises, and would not have been atomic anyway.
**Fix**: An org-scoped operation is now lazy and recognisable (`DeferredOp` in
`packages/database/src/rls-proxy.ts`), and the array form runs them in order
in one GUC'd transaction. `TEST_RLS=on` runs the whole integration suite under
enforcement, so the next one shows up in CI.
**Category**: RLS · rule in `docs/patterns/backend-data-and-money.md`

## Database — the Customers list took four seconds on 5,000 test customers (C3)

**Problem**: The first page of the Customers list, seeded with 5,000
customers and 10,000 orders by `createMany`, took over four seconds in its
integration spec; the same query with real data was expected in tens of
milliseconds.
**Root cause**: Postgres had no statistics for tables filled a moment
before, so it guessed about ten rows per table and nested loops: the
per-contact order aggregate was joined 5,000 × 5,000 times (12.5 million
join-filter checks). Autovacuum's analyse would have fixed it minutes later
in a real database, but a spec reads straight after its bulk load.
**Fix**: The scale spec runs `ANALYZE` after seeding, as autovacuum would,
and then answers in about 90ms (`customers-list.db.spec.ts`). Any timing
spec over bulk-inserted rows needs the same, or it measures the planner's
guess rather than the query.
**Category**: database · tests · `apps/api.saroh.in/src/modules/customer-workspace/customers-list.db.spec.ts`

## Database — Force on for one business answered 500 on a fresh database

**Problem**: In the admin console, Force on for one business answered
"Internal server error" on production's first day, for every flag.
**Root cause**: `FeatureFlagOverride.flagKey` is a foreign key to
`FeatureFlag.key`, and a flag nobody has set globally has no row: the seed
makes those rows in dev, and a fresh production database never ran the seed.
The unit spec mocks Prisma, so no foreign key was ever checked.
**Fix**: `setOverride` registers a missing flag off for everyone first, with
its own audit row, and answers 404 for an unknown business
(`feature-flags.service.db.spec.ts`). A path that only works on a seeded
database needs a real-database spec that starts without the seed.
**Category**: database · tests · `apps/api.saroh.in/src/modules/feature-flags/feature-flags.service.ts`

## Database — making a relation optional quietly changes its foreign key (B13)

**Problem**: Making `Order.customerId` nullable for walk-ins, the migration
is only `DROP NOT NULL`, but `Customer` → `Customer?` alone would not have
matched it: the replay check compares the datamodel with the migrations.
**Root cause**: Prisma's default `onDelete` is `Restrict` for a required
relation and `SetNull` for an optional one. Turning `Customer` into
`Customer?` with no `onDelete` asked for `ON DELETE SET NULL`, so the next
`migrate dev` would have rewritten the foreign key, and deleting a customer
would have silently turned their orders into walk-ins.
**Fix**: The relation names `onDelete: Restrict`, as the foreign key has
always been (`schema.prisma`), and `db:verify:replay` passes. When a
required relation becomes optional, say its `onDelete` explicitly.
**Category**: database · migrations · `packages/database/prisma/schema.prisma`

## API — Subscription Detail "could not be loaded" in CI, fine locally (D14)

**Problem**: Every showcase subscription's page failed in the CI browser
suite with "This subscription could not be loaded"; locally it opened.
**Root cause**: The detail read builds D14's autopay card, which opened the
business's Razorpay connection and decrypted its keys _before_ checking the
`RAZORPAY_AUTOPAY` flag. CI has a connected Razorpay but no
`PAYMENTS_ENC_KEY`, so decryption threw and took the whole read down with
it. Locally the key is set, so nothing failed.
**Fix**: The flag is checked before any credential is opened, and a
connection that can't be opened means "no autopay offered", logged — never a
failed read (`mandate-setup.service.ts`, `e43cd94b`). Rule: an optional
panel on a read — anything a flag, a provider or a module decides — degrades
to "not offered"; it never fails the page it sits on. Check the flag first,
open credentials last. When a test passes locally and fails in CI, diff the
environments before the code.
**Category**: API · providers · `docs/patterns/backend-integrations.md`

## E2E — the phone project timed out on a button the desk found at once (D7)

**Problem**: The Plan Editor spec passed on `desk` and timed out on `phone`
waiting to click "Publish changes"; the button was in the page snapshot.
**Root cause**: Two things, found one CI round apart. The editor draws its
actions twice — in the header (hidden below 760px) and in a sticky phone bar
— and `.first()` picked the hidden one. Then the "…is open for sign-ups."
toast, which rises from the foot of the screen, sat on the phone bar and
swallowed the tap: a real bug a merchant would have hit.
**Fix**: Locators for controls drawn once per layout use
`.filter({ visible: true })` (`1ef40ec2`). A sticky bottom bar reports its
height through `useBottomBarInset` and the Toaster's offsets add it
(`f98043a1`). Run a changed screen's spec on **both** projects before
pushing — `pnpm prepush --e2e` does.
**Category**: e2e · frontend · `apps/app.saroh.in/lib/hooks/use-bottom-bar-inset.ts`

## CI — gitleaks failed the batch on test webhook secrets (D12, D13, G20)

**Problem**: The secret scan failed a batch PR on six "generic-api-key" hits.
**Root cause**: Specs signed their fake Razorpay webhooks with made-up
secrets like `whsec_d13…`, random-looking enough for gitleaks' entropy rule.
Nobody ran gitleaks before pushing.
**Fix**: Reviewed fingerprints in `.gitleaksignore` (`66bc5e66`). Better: a
fixture secret that reads as one (`test-webhook-secret-d13`) is never
flagged. `pnpm prepush` runs gitleaks over the branch's commits.
**Category**: CI · secrets · `.gitleaksignore`

## Tests — a new public controller failed the module-enforcement spec (P1)

**Problem**: One integration spec failed after P1 landed:
`module-annotations.spec.ts` › "names every controller under src/modules".
**Root cause**: The spec requires every controller to be module-gated or
listed as exempt with a reason. P1 added `checkout-return.controller.ts`
and ran only its own module's tests.
**Fix**: Listed with its reason (`48ea390e`). A new controller means a row
in that spec's lists; the full integration run (`pnpm prepush --int`) is
what catches it, not the unit's own folder.
**Category**: tests · `apps/api.saroh.in/src/modules/capabilities/module-annotations.spec.ts`

## Tests — 28 subscription specs failed at random, then passed alone

**Problem**: A grouped integration run failed 28 subscription tests; the same
group passed when run again.
**Root cause**: A second run was started on the same test database while the
first was still going. Each resets the database, so they wiped each other's
rows.
**Fix**: One database per concurrent run — each unit agent has its own
`saroh-test-r2-<unit>`. Never start a test run against a database another
run is using.
**Category**: tests · local dev

## Repo — an internal pricing plan was pushed to the public repo

**Problem**: A plan with prices, plan limits and the pricing designs went up
on a batch branch of `saroh-labs/saroh`, which is **public**.
**Root cause**: `docs/plans` and `docs/prototypes` are where plans live, and
nothing said this one was internal.
**Fix**: Removed before it reached development (`f6f806d7`); it stays in the
branch history. Internal material — prices, plan limits, anything the user
calls internal — lives outside the repo (the user names where). Before a
push, read the file list of what is going up.
**Category**: repo · `AGENTS.md` → Rules that bite

## E2E — 23 local browser failures, none of them a bug (prepush --e2e)

**Problem**: `pnpm prepush --e2e` on batch 2026-09-29-2 failed 23 specs on
`desk` and `phone`; CI would have passed 21 of them.
**Root cause**: The stack ran against the long-lived local `saroh-dev`,
not a fresh seed: Kavi Dental (E29) was never seeded there, a Northwind
fixture variant was sold out after days of spec runs, the E12
`MODULE_CLASS_PACKS` row and the C1 Needs attention backfill had never run.
Two were real test problems (one assumed Z2a's removed allergen picker; a
walk-in helper read the radios before they drew — `9a372faa`).
**Fix**: Browser specs run against a database seeded the way CI seeds it —
`pnpm prepush --e2e` must point the stack at a fresh `saroh-test-e2e`
(`db:push --force-reset`, `db:seed:showcase`) before it runs. A failure
against `saroh-dev` is a data question before it is a code question.
**Category**: e2e · local dev · `scripts/prepush.sh`

## API — rules the round-2 audit found only one side kept (DEC-042, B11, B9, C7)

**Problem**: The audit found four gaps: a contact with orders or invoices
could still be hard-deleted through the API (only the ⋯ menu stopped it);
an invoice's pay link was minted for a Razorpay connection that couldn't
open checkout, so its page refused; a site checkout's order made dearer
after payment could never take the difference; and Customer Detail's
Classes left card vanished for a member when Class packs was off.
**Root cause**: Each rule lived in one place and a sibling path copied an
older, looser check — the UI instead of the service, `count(CONNECTED)`
instead of `pay-link-provider.ts`, a `placedOnline` exception that guarded
the stock hold in the wrong layer, and a stat built only inside its
module's branch.
**Fix**: `contacts/contact-records.ts` refuses the delete (409) before
autopay and again under the lock; `businessPayLinkProvider` is the one
provider rule for an invoice's link and its page; the webhook skips the
hold when another payment already held the units (`heldByAnotherPayment`),
so `payLinkStanding` compares received with the total for every order; a
membership fills Classes left on its own.
**Category**: api · a rule the UI shows is enforced by the API too; a
payment path reuses the rule its sibling uses, never a copy

## Plans — a unit's named work shipped as a "Not done here" note (D13, D14)

**Problem**: The round-2 audit found three things the payments plan named
missing from production-bound code: D13's Plan Editor warning ("Autopay
covers up to ₹X; N members will need to authorise again", its exact copy in
the unit's Files list), Home's "Send a set-up link" on an "Autopay limit too
low" row, and a notice to the customer when staff cancel their autopay. A
price rise quietly produced MANDATE_LIMIT_LOW renewals.
**Root cause**: The units shipped without them and said so only in prose —
D14's rollout section ("Not done here: …"). Nothing tracked prose, so the
gap surfaced only when someone read the plan against the code.
**Fix**: Built on `r2/fix-pay` (the Plan Editor's `autopayLimits`, Home's
row `link`, `AUTOPAY_CANCELLED`). Rule: anything a unit's plan names that
the unit doesn't build goes in the waves plan's follow-up table with an ID
(as DEC-063's checkout block went in as Z8), never only in a rollout note.
Before calling a unit done, search the code for each copy string its plan
quotes.
**Category**: plans · `docs/plans/2026-09-28-001-round-2-phase-2-waves-plan.md` → Deferred to follow-up work

## CI — `@saroh/database#lint` failed on types "that could not be resolved"

**Problem**: CI's lint job failed on dozens of `no-unsafe-*` errors in
`packages/database` ("Unsafe call of a type that could not be resolved",
`.businessProfile`, `.$transaction`); the same command passed locally.
**Root cause**: `lint` and `typecheck` depend on `^build` — the builds of a
package's _dependencies_, not its own. `@saroh/database`'s own `build`
starts with `prisma generate`, so in CI's fresh checkout it regenerated
the client while the package's lint was reading it. Locally the client
already sat on disk, so the race never showed.
**Fix**: `turbo.json` makes `@saroh/database#lint` and `#typecheck` wait for
the package's own `build`. A task that reads generated code depends on the
task that generates it, in the same package too.
**Category**: CI · turbo · `turbo.json`

## E2E — a spec passed only when the one above it had run first (D18)

**Problem**: "narrow the list by what each invoice was for" failed now and
then: the source chips never appeared.
**Root cause**: The chips show only for two sources or more, and the spec
relied on the test above having written an invoice by hand. Sharding,
retries and a fresh database break that order.
**Fix**: The spec makes its own invoice by hand through the API. A spec
never depends on another spec's leftovers.
**Category**: e2e · `e2e/tests/invoices.spec.ts`

## CI — every job re-downloaded the pnpm store and Chromium ("cache is not found")

**Problem**: CI runs were slow for no visible reason. A push to development
logged "pnpm cache is not found", installed 1,868 packages from the registry
(22s instead of 11s) and downloaded 300 MB of Chromium (29s) in each browser
shard. The Next build caches missed too.
**Root cause**: The repository's Actions cache was at 12.2 GB against a 10 GB
limit, so GitHub evicted the least recently used entries. Every run saved
about 1.3 GB of Turbo and Next caches, keyed per job and per commit, on every
PR push as well as on development. The Turbo cache also only grew, because
each run restored the last one and added to it. The pnpm store and the
Playwright browser were the entries evicted first, and every job needs them.
The browser's key was the lockfile hash, so any dependency bump discarded it
anyway.
**Fix**: `.github/actions/setup` saves the Turbo and Next caches only on
runs outside a pull request (pushes to main or development, the weekly run
and manual runs). A PR restores its base branch's newest caches and writes
none. A saving run drops Turbo entries older than a week. The Playwright
browser is keyed on the installed Playwright version.
Check `gh api repos/saroh-labs/saroh/actions/cache/usage` when CI slows
down: close to 10 GB means entries are being evicted.
**Category**: CI · caching · `.github/actions/setup/action.yml`,
`docs/patterns/devops-tooling-and-deploy.md` → CI

## CI — `pg_isready` over the socket can pass before Postgres is ready

**Problem**: None yet. The risk appeared while shortening the Postgres
service's health interval from 10s to 2s.
**Root cause**: The `postgres` image initialises the database with a
temporary server that listens only on the Unix socket, then restarts.
`pg_isready` without `-h` checks the socket, so a quick poll can report
ready during initialisation, before the real server restarts. The 10s
interval had hidden this.
**Fix**: The health check is `pg_isready -h 127.0.0.1`. It checks over TCP,
which only the real server listens on.
**Category**: CI · services · `.github/workflows/ci.yml`

## Tooling — the pre-push gate took 75s, and `--all` over 20 minutes

**Problem**: `git push` sat for about 75s on the quick gate, even straight
after `pnpm prepush --all` had passed on the same commit. `--int` took about
7 min and `--e2e` about 17, one after the other, so a batch spent close to
half an hour on its gate, and each push ran it again.
**Root cause**: Nothing remembered a pass. lint, typecheck, every unit suite
and vitest ran whole on every run, whatever changed. The integration suite
ran its eleven module groups one after another on one database, and the
browser run waited for all of it. A first attempt to test only what changed
(`turbo run test -- --changed=<sha>`) was slower still: turbo hashes a run's
pass-through arguments into every task in it, the `^build`s included, so
each new sha rebuilt every package the tests import.
**Fix**: `scripts/prepush.sh` records each passed step against
`HEAD^{tree}` and skips it on that tree (or one that differs only in docs).
lint, typecheck and tests go through turbo for the affected packages only.
The builds they import run once, then the checks run with `--only`. The
hook's tests run only what changed since the last passing commit. The
integration suite runs in 16 jest shards on three databases at once, with
the browser run building beside it. Measured on the same
batch: the hook takes 3s on a tree that already passed, and 19–32s after a
code change. `--int` takes 95s, and `--all` 10.7 min, most of it the
browser specs.
**Category**: tooling · `scripts/prepush.sh`,
`docs/patterns/devops-tooling-and-deploy.md` → How the gate stays fast

## Tooling — `--e2e` picked 25 spec files for a batch, and `--int` ran all 381

**Problem**: After the gate got fast, a batch's browser step still took about
11 min. The integration step still ran every spec, whatever the batch touched.
Batch 2's `--e2e` chose 25 of the 34 spec files.
**Root cause**: The browser step chose specs by grepping them for a changed
folder's name. Short names such as `orders`, `home` and `shared` match nearly
every spec, and the grep did not look at api or package changes. The
integration step had no selection at all.
**Fix**: Every spec's first line names what it exercises
(`// @covers app:/commerce/orders api:orders site:/shop pkg:site-blocks`).
`scripts/e2e-affected.mjs` maps the changed files onto those keys through an
import scan and prints why it chose each spec. `--int` runs
`jest --findRelatedTests` plus the permission, RLS and module-annotation
specs. Global changes, and `--full`, still run everything, and CI always
does. `check:e2e-covers` keeps the keys honest. On a commit that touches one
screen and one api module, `--e2e` picked 2 spec files (24 tests) and took
105s instead of 657s. The integration run picked 10 of 381 specs and took 9s
instead of 84s. Batch 2 would still have run every spec, because it changed
the schema and CI.
**Merging with a branch that edits the same specs**: the `@covers` line sits
above the imports. A branch that rewrites a spec's first import line (the
storageState sign-in change drops `demoUser` and `Page`) makes git report a
conflict between two edits that do not touch each other. Resolve it with a
one-off union merge, never a committed one: add
`e2e/tests/*.spec.ts merge=union` to `.git/info/attributes`, merge, then
remove the line. A union merge keeps both sides of the hunk, so the import
line the other branch deleted comes back (tried on a scratch repo: the
merged spec had the `@covers` line and the stale `import type { Page }`).
Delete those lines by hand, then run `pnpm run check:e2e-covers` and the e2e
lint. Or take the other branch's spec whole and put the one `@covers` line
back on top (`git show r2/e2e-b:<spec> | head -1`).
**Category**: tooling · `scripts/e2e-affected.mjs`, `scripts/prepush.sh`,
`docs/patterns/devops-tooling-and-deploy.md` → How the gate stays fast

## E2E — every browser spec typed a password, and every run seeded from nothing

**Problem**: The browser step spent minutes on work that never changed. About
150 tests signed in through the accounts form, one by one (three specs had
already grown their own saved-session helpers to dodge the sign-in
throttle). Every `prepush --e2e` run and every CI shard migrated and seeded
a fresh database (~40s). Three specs slept a fixed time: 9s to outlast a
booking's Undo hold, 2s a poll, 300ms a scroll.
**Root cause**: Nothing was shared between tests or between runs. A
sign-in's cookies, and a seeded database, are the same every time until the
seed or the session code changes.
**Fix**: A Playwright `setup` project (`e2e/tests/auth.setup.ts`) signs the
four seeded people in once per run and checks the workspace sees each
session; specs call `useSession` (`e2e/fixtures/sessions.ts`). The specs
about signing in (`auth.spec.ts`, `site-sign-in.spec.ts`) still use the form,
and nothing signs out on a saved session — sign-out revokes it on the server
for every later spec. `prepush --e2e` keeps `<E2E db>-template`, keyed on the
seed's inputs and the Indian day, and copies it per run (1s against 38s);
CI shards restore a `pg_dump` cached on the same inputs. The sleeps became
`page.clock.runFor` past the hold and `expect.poll`. Measured: all 34 spec
files on desk and phone, 334 passed, in 553s end to end on a template hit,
against 657s for 25 files before.
**Gotcha**: The showcase seed lays its data out relative to the moment it
runs, so a seeded copy has a shelf life: the template is reused for 4 hours
of one Indian day (`PREPUSH_E2E_TEMPLATE_HOURS`), CI's dump for one 4-hour
window. Don't key either on the files alone.
**Category**: e2e · tooling · `.agents/skills/saroh-browser-tests/SKILL.md`,
`docs/patterns/devops-tooling-and-deploy.md` → CI and How the gate stays fast

## E2E — the browser suite could only run one test at a time

**Problem**: 34 spec files on desk and phone took 553s on one worker, and CI's
shards split them by file (135s against 195s). Turning on parallel workers
failed on data, not code: the deposit test switched the walkthrough to
deposits and every other booking lost Pay at the desk; desk and phone
changed the same invoice prefix at once; two tests archived Rye's one
Sourdough plan; booking tests took "the third free time" from a list that
shrank as the others booked ("That time has just gone"); earlier, the
trolley's stock ran out and D18 leaned on another test's invoice. Four
tests had been skipped on every fresh seed and so never ran at all (Mark
ready from the quick view, the bulk Undo, both extra-hours journeys).
**Root cause**: Specs wrote to shared seeded records — Northwind's settings,
a named customer, "the first Preparing order", Rye's and Pulse's own data —
and read counts and first rows other specs were changing. One worker hid it.
**Fix**: Every test makes what it changes, through the API, with a stamp
unique to the test, project and worker (`e2e/fixtures/own-data.ts`); orders
are of one untracked product the setup project makes once. Lists and counts
are read on Rye, which nothing writes to; writes moved off Rye and Pulse to
Northwind. Business-wide changes are tagged `@serial` and run alone after
the rest (`e2e/run.mjs`: setup, parallel, serial). Each booking test takes a
day of its own. `fullyParallel` on 4 workers: ~220s end to end, four
back-to-back runs with no retry. `prepush --e2e` takes a lock so a second run
waits, and its teardown stops only its own servers.
**Gotcha**: A test that was skipped "because the seed has none" is not
coverage — make the record. And a long email pushed the phone's Link button
off-screen in "Link a commerce customer" (the test keeps emails short; the
dialog did not wrap — fixed in P2, next entry).
**Category**: e2e · tooling · `.agents/skills/saroh-browser-tests/SKILL.md`,
`docs/patterns/devops-tooling-and-deploy.md`, `scripts/prepush.sh`

## E2E — the phone tab-bar check found "no tab bar" on CI only (#718)

**Problem**: `four-scenes` "/commerce leaves nothing under the bar" failed on
CI's shard 3 (and its retry) with `["no tab bar"]`; it passed four times in
a row locally, and the failure screenshot shows the bar.
**Root cause**: `/commerce` redirects to `/commerce/storefronts`. The spec
waited for the page height to settle, then measured once — and on CI's
2-vCPU runner, with 2 workers, that one look landed between the two pages:
the old bar gone, the new one not drawn. A fast local machine never lands
in that gap.
**Fix**: The measurement itself is polled until it holds (`expect.poll`,
10s); a control really under the bar still fails. Rule: after a navigation
or redirect, never read the page once and assert — assert through a
web-first expectation or a poll, so a slow runner waits instead of failing.
**Category**: e2e · `e2e/tests/four-scenes.spec.ts` · `.agents/skills/saroh-browser-tests/SKILL.md`

## Modules — production showed `ROLLOUT_DISABLED` in Settings › Modules

**Problem**: On a fresh production database every module's rollout flag was
unset, and Settings › Modules listed each module with a raw
`ROLLOUT_DISABLED` line under it. Other surfaces had the same hole in
other shapes: onboarding and Home's first run offered modules Saroh hadn't
rolled out, a hidden module's page said "turned off" with a button to a
switch Settings no longer showed, and API refusals named `CLASS_PACKS`.
**Root cause**: `GET /modules` lists every module, a dark one with a gate
blocker that has no sentence; each screen filtered (or didn't) on its own,
and a step with no message fell back to its code.
**Fix**: DEC-057 is one function, `rolledOut` (`lib/modules/rollout.ts`),
which every list goes through; a hidden module's route is a 404. Words for a
blocker come only from `blockerSentence` (`lib/modules/blocker-copy.ts`):
the API's sentence, else ours, else a plain line.
**Guard**: `lib/modules/blocker-copy.test.ts` reads the API's capabilities
module and fails when a code it can send has no merchant words, and scans
the app for a blocker's `.code` rendered directly.
**Category**: modules · copy · DEC-057

## E2E — a phone test said a dialog fit at 320px while its buttons were off the screen

**Problem**: On a phone, "Link a commerce customer" put a long email on one
line and pushed Link off the screen; the invoice send confirm, the
duplicate notice on Customer Detail, its email in the header, the invoice
paper and Order Detail's header actions did the same with long values. The
first draft of the guard (`scrollWidth <= innerWidth`) passed on most of
them.
**Root cause**: Two. In the app, a dialog is a CSS grid, and a grid item's
`min-width: auto` let one unbreakable value (an email has no break point)
set the dialog's width; a text line's `truncate` or a `flex-none` button row
did the same outside dialogs. In the test, the Pixel 7 project is a mobile
viewport: content wider than the screen makes Chrome zoom the page out and
widen its layout viewport, so `innerWidth` grows with the overflow (320 → 426) and the check compares the bug with itself. A fixed dialog's `w-full`
then follows the widened viewport too. And a paragraph whose text spills
keeps its own box, so a "what sticks out" search by `getBoundingClientRect`
finds nothing but the tab bar.
**Fix**: `DialogContent` and `AlertDialogContent` have one
`minmax(0,1fr)` column, `break-words`, and a height capped at the screen's
with the rest scrolling inside; rows that hold an address wrap it
(`[overflow-wrap:anywhere]`) and keep their buttons `shrink-0`.
`e2e/tests/phone-reflow.spec.ts` opens the dialogs and sheets of Customer
Detail, Order Detail, New order, the invoice send confirm, Change plan and
Settings › Team with a 60-character email (no hyphen) and long names, at
320px and 390px, and measures against the width it SET
(`page.viewportSize()`), failing when `innerWidth` has grown; on failure it
names the innermost boxes past the edge or spilling their text.
**Category**: e2e · design system · `.agents/skills/saroh-browser-tests/SKILL.md`
(Traps), `docs/patterns/frontend-design-system.md` (reflow)

## Invoices — a new precondition on connecting a provider failed 46 integration specs (DEC-068)

**Problem**: Refusing an invoice, a pay link or a provider connection until
the business has its registered address (M3) turned 46 `*.db.spec.ts` files
red, most of them about bookings, subscriptions and webhooks, not invoices.
**Root cause**: Nearly every money spec connects a provider in its setup
through `PaymentsService.connectProvider`, and its test business was made
with no `BusinessProfile` address. The browser suite had the same shape:
Northwind, Pulse, Prana, CarePoint, Lumen and Leela & Loom were seeded with
no address, and every Northwind invoice spec would have been refused.
**Fix**: `test/business-details.ts` (`giveBusinessDetails`) gives a test
business an address without touching its GST standing; the specs call it
after they make the business (and after any `businessProfile.create` of
their own). Unit specs that mock Prisma stub `assertBusinessDetails`; the
refusal and the flag after money have their own specs. Every seeded business
has an address; the GST-registration browser spec clears Northwind's first
and puts the seeded one back.
**Rule**: a new check on a path every setup walks (connecting a provider,
making a storefront) ships with its fixture, and the seed says what the
check needs. `docs/patterns/backend-billing-and-classes.md` → Business
details before money.
**Category**: tests · seed · DEC-068

## Orders — a row's status ran over its Placed column at the desk

**Problem**: On the Orders list at 1440, a treatment's "Next 2 Oct, 10:45"
and a local delivery's "Handed to courier" pill were drawn on top of the
Placed date (Kavi Dental, Rye & Co.; found in the round-2 verify).
**Root cause**: Each row is its own grid, so the columns are fixed widths
(`ORDER_GRID`); the Status column kept the design's 122px, and its bar and
age sat on one `nowrap` line. The design's own words fit; the longer step
and visit words added later did not, and a grid track doesn't clip.
**Fix**: Status is `minmax(86px,140px)` (the longest pill fits) and the bar
and its age wrap onto a second line rather than overflow.
`orders-list.spec.ts` ("a row's status never runs into its Placed column")
measures every desk row's status text against the Placed cell on Kavi and
Rye.
**Category**: layout · `docs/patterns/frontend-design-system.md` (reflow)

## Invoices — a renewal line with no GST rate printed "Nil-rated" (DEC-072)

**Problem**: Rye's plan renewal invoices, issued with `gstRate` null on a
GST-registered business, read "Nil-rated" on every line in Invoice Detail's
paper and in the PDF.
**Root cause**: both papers tested the rate for truthiness
(`l.gst?.rate ? … : "Nil-rated"`), so null and "not set" fell into the 0%
branch. The title logic (D15, `isExemptRate`) already told null from 0; the
line label did not.
**Fix**: one rule, `lineGstNote`, in `invoices/invoice-paper-view.ts` (PDF)
and the app's `lib/invoices/paper-title.ts` (paper): nothing when the paper
charges no GST, nothing for a null rate, "Nil-rated" only for a rate of
exactly 0. Tests pin null, 0 and above 0, registered and not, and a Rye
renewal PDF against a real database.
**Rule**: null is "not set", never 0 — test a rate with `== null` before
reading it as a number. `docs/patterns/backend-billing-and-classes.md` → GST
shows only when it applies.
**Category**: invoices · GST · DEC-072

## E2E — "book into the new gap" failed on phone every Wednesday

**Problem**: `bookings.spec.ts` "open extra hours on a closed stretch, then
book into the new gap" failed on `phone-serial` on 2026-09-30, twice the
same way: the gap's New booking dialog showed no Service it could pick.
**Root cause**: the test, not the product. It booked "two days ahead" on
desk and "three days ahead" on phone. A one-to-one start is the person's
hours intersected with the service's own weekly rules (ADR-008), and the
seeded Northwind services run Mon–Fri 09:00–17:00 — so on a Wednesday the
phone opened hours on a Saturday, where the service has no time, and the
dialog greyed it out exactly as designed ("outside the service's own
hours"). On a Thursday or Friday the desk copy would have failed too.
**Fix**: the test reads the service's rules (`GET
/services/:id/rules`) and takes the first two days, two or more ahead, on
which the service runs — the desk the first, the phone the second — and
checks the booking over that one day rather than "the next four days".
**Rule**: a spec never books "N days from today": N days on is a different
weekday every day of the week. Take a day the service is known to run
(its rules), or a day the test makes open. `.agents/skills/saroh-browser-tests/SKILL.md`
→ Times and slots are claimed, not assumed.
**Category**: tests · e2e · dates

## RLS — "is this address free" would miss another business under enforcement (L1)

**Problem**: `addressTaken` and `freeAddress` (`sites/site-address.ts`) are
asked during one business's request too: site creation, the Turn on sheet
and, from L2, a change of address. With `RLS_ENFORCEMENT` on, `Site` and the
new `AddressReservation` are scoped to that business there, so another
business's site or held address read as free. A held address has no unique
index to catch the claim afterwards.
**Root cause**: the check is cross-business by nature, but it read through
the caller's (GUC'd) client.
**Fix**: `outsideOrgContext(fn)` (`@saroh/database`, rls-proxy) leaves the
ambient org context and its transaction. `site-address.ts` uses it for its
reads (and `releaseExpired`) only when enforcement is on and a context is
active. `site-address.db.spec.ts` checks it under `TEST_RLS=on`: business A
can't list B's holds, yet sees B's address as taken.
**Rule**: a read that must see every business (uniqueness across tenants)
goes through `outsideOrgContext`, never the request's client; such a read is
outside the caller's transaction.
**Category**: RLS · `docs/patterns/backend-data-and-money.md`

## Gate — batch 4 passed `prepush --all` and failed CI on RLS and the permission suite (#765)

**Problem**: PR #765 (batch 2026-09-29-4) passed `pnpm prepush --all` and
then failed two CI jobs the gate never ran. "Integration (rls, shard 4/4)":
`module-setup.db.spec.ts` › "an address in use fails the whole transaction"
fails with `RLS_ENFORCEMENT` on. "Permission states (production build)": F17
and F19 on Team (`permissions.spec.ts`, desk and phone) no longer found the
controls they check after DEC-073 changed the permission lists.
**Root cause**: two CI jobs had no local mirror. The gate ran the
integration suite plain only (its own doc said so, under "Not mirrored"),
and never ran `e2e/permissions/` at all: that suite is not the seeded
stack, it builds the app against a fake api, and the browser step only
knew `e2e/tests/`.
**Fix**: `--int` runs the same selection again under `TEST_RLS=on`, after
plain, on the same databases (`int-rls:affected` / `int-rls` in the pass
cache). `--e2e` runs the permission suite after the browser specs, in the
same worktree of HEAD, with CI's env only; its specs carry `@covers` lines
and `node scripts/e2e-affected.mjs --suite permissions` chooses them. Proved
on batch 4's tip (7cb03b67) plus the gate: a scratch commit touching
`team-screen.tsx` and `site-address.ts` made `int-rls:affected` fail on
exactly CI's spec (plain passed) and `e2e-permissions:affected` fail on
exactly CI's four tests (F17, F19 × desk, phone).
**Also**: RLS shards on parallel databases share one cluster role, and two
globalSetups granting it at once failed one with "tuple concurrently
updated". `test/global-setup.ts` re-runs the (idempotent) grants.
**Rule**: every CI job has a mirror in `scripts/prepush.sh`, or a line in
the pattern doc saying why not. A new CI job lands with its prepush step.
**Category**: tooling · `scripts/prepush.sh`, `scripts/e2e-affected.mjs`,
`docs/patterns/devops-tooling-and-deploy.md` → How the gate stays fast

## Integration — a probe role failed DROP ROLE beside another test database (K1)

**Problem**: `prepush --int` failed `public-catalogue.db.spec.ts` in teardown
with `role "saroh_g11_rls_probe" cannot be dropped because some objects
depend on it` (2BP01), after several units ran their suites at once and a
machine restart killed runs mid-way.
**Root cause**: a Postgres role belongs to the whole cluster, not one
database. Every `saroh-test-*` database shares it, so a grant left in another
database (a parallel run, or one that died before its `afterAll`) blocks the
drop.
**Fix**: the teardown drops the role in a `DO` block that ignores
`dependent_objects_still_exist`; the role is NOLOGIN and holds nothing in the
database being torn down.
**Rule**: a spec that creates a role must not fail when another database still
uses it — drop it tolerantly, or give it a per-database name.
**Category**: tests · integration · parallel databases

## Copy — the service editor matched an API refusal by its words (DEC-069 L11)

**Problem**: Rewording the API's "Treatments are sold as orders — add a
storefront first." to say location would have silently moved the app's
inline note under Time into a generic error toast.
**Root cause**: `components/services/service-editor/service-editor.tsx`
decides where to show the refusal with `error === TREATMENT_NEEDS_STOREFRONT`,
a copy of the API's sentence kept in `lib/services/editor.ts`. The
API already sends `details.reason: "no-storefront"`, but the app's save path
passes only the message on.
**Fix**: the app's constant changed in the same commit as the API's words.
`src/common/merchant-copy.spec.ts` now fails on any API prose that says
storefront, so a copy change there is visible in review.
**Rule**: branch on a code or `details.reason`, never on a message's words;
when an old app still compares words, change both sides together and expect
an old app to fall back to the toast until it is redeployed.
**Category**: copy · API contract · DEC-069

## Sites — every new site opened with broken images (DEC-070 K10)

**Problem**: A site made from the starter template (Turn on Website, or
`/sites/new`) drafted a hero and a three-image gallery, and all four images
were broken in the editor and on the published page. With no contact email,
its "Get in touch" went to `/contact`, a page it never made, which the
pre-publish check then flagged.
**Root cause**: `starter@1` named `/templates/starter/*.jpg`, relative
paths that no app's `public/` has. The template's tests only parsed the
content against the block contract, which checks that `src` is a string,
not that anything serves it. Nothing ever rendered a template.
**Fix**: `starter@2` carries no image and links only to its email or its
own About page. `packages/site-blocks/src/starter-template.test.tsx` renders
every page through `SectionRenderer` and fails on any `<img>` or
`/templates/` path; `starter@1` is its control. `starter-site.db.spec.ts`
checks a real Turn on Website draft. `listTemplates()` now lists only the
latest version of each id: registering v2 beside v1 would otherwise have
shown "Starter" twice in the picker, which keys options by id.
**Rule**: a template may name an image only by an absolute address the
media library served, never a path an app is assumed to have. Render a new
template in a test, not only parse it (K12–K14 follow the same test).
**Category**: sites · templates · DEC-070

## E2E stack — the API's renderer links pointed at production (DEC-069 L6)

**Problem**: a pay page opened on a tenant host in the CI and prepush e2e
stacks would have redirected the browser to `https://saroh.app/pay/…`, the
live service, instead of the stack's own renderer.
**Root cause**: the stacks set `E2E_RENDERER_URL` for the specs but never
the API's `RENDERER_URL`, so every link the API built for the renderer
(pay links, review links) fell back to production's `saroh.app`. Specs had
worked around it by keeping only the path of a link (`invoices.spec.ts`).
**Fix**: both stacks set `RENDERER_URL=http://localhost:3005`
(`scripts/prepush.sh`, `.github/workflows/ci.yml`), and
`pay-on-site.spec.ts` fails when `payUrl` names any host outside the
stack's renderer.
**Rule**: an origin the API hands to customers is set in every stack that
runs the API; a spec that follows a link asserts it stays on the stack.
**Category**: e2e · environment · `docs/patterns/devops-environments-and-flags.md`

## Sites — a Shop page can't be shown in the browser suite (DEC-069, L13)

**Problem**: L13's plan asked for a browser spec: turn on Sell with Delivery
on a business the test makes, then see Website › Pages show Shop (draft).
It can't pass on the seeded e2e stack.
**Root cause**: the Shop page and the Sells from row sit behind `SITE_SHOP`,
which is off by default and on for no seeded business (`site-shop.spec.ts`
runs only with `E2E_SITE_SHOP=1`, which neither CI nor `prepush --e2e`
sets). A business a test makes also has no `MODULE_*` overrides, so Sell
isn't even offered to it (DEC-057). The brief's "write to Northwind only"
rules out the other route: Northwind already has its site and pages.
**Fix**: the scenarios run against a real Postgres instead
(`module-setup.db.spec.ts` "selling online leaves the shop ready to
publish", `module-page-create.db.spec.ts`), with the flag turned on per
business by an override.
**Rule**: before planning a browser spec for a flag-gated surface, check the
flag is on in the e2e seed; if it isn't, plan the proof as a db spec, or
seed the flag for Northwind first.
**Category**: testing · feature flags · DEC-069

## Tooling — a killed `eslint --fix` left three source files empty (L9)

**Symptom**: after a machine restart, a unit worktree's uncommitted
`storefronts-screen.tsx` and two new files were 0 bytes, though `git status`
listed them only as modified or untracked.
**Cause**: `eslint --fix` over a directory was still writing when the
machine went down; a fix rewrites the file in place, so a kill mid-write
truncates it.
**Fix**: restored the tracked file from HEAD and re-applied the edits; the
new files were rewritten.
**Rule**: after any interruption, look for empty files before committing
(`find apps -path '*/node_modules' -prune -o -type f -empty -print`), and
commit work in progress before a long `--fix` run.
**Category**: tooling · worktrees

## CI — four reds on batch 4 (#765) that the local gate passed

**Problem**: `pnpm prepush --all` passed; CI failed four jobs. (1) Unit:
`interaction-states.test.tsx` › Checkbox timed out at 5s (33s on the
runner). (2) Integration, `rls` shard: the Turn on sheet's Website setup
with a taken address threw Prisma's unique error, not a 409. (3) Browser,
phone: a11y reported Orders' row name as a focus stop with no ring.
(4) Permission states: F17/F19 found no "See orders" or "Manage payments".
**Root cause**: (1) nwsapi answers `:modal` and `:popover-open` by calling
`Element.matches`, which is nwsapi again, down to a stack overflow, and
floating-ui asks both of every open menu after its test returns; the next
test paid for it: 3s on a Mac, 33s on a runner. (2) `writeSiteFromTemplate`
checked the address with its own `tx.site`/`tx.organization` reads, which
RLS scopes to the caller; L1 had moved only `site-address.ts` outside the
org context. (3) Not the page: the reduced-motion clamp makes every element
transition `all` for 0.01ms, so a box-shadow read in the frame of a blur
still has its old value. The walk's last stop was blurred just before the
resting read, and a batch change put a ring-on-`::after` row name there.
(4) `shownCatalogue` (DEC-073) kept a module's permissions only when the
modules list named it; the suite's fake API names only what its scenarios
need. The local gate runs integration without RLS and has no permission
suite, and the unit and browser failures needed a slower runner or a
different 20th stop.
**Fix**: (1) `packages/ui/vitest.setup.ts` answers the two top-layer
selectors false (jsdom has no top layer); the file went from 6s to 0.1s.
(2) `addressUse` in `site-address.ts`, read across businesses, is what
site creation checks; a held address is refused there too. (3) The a11y
walk waits for running transitions before each read. (4) A permission hides
only when the list names its module hidden (DEC-057) or it's Automations
(DEC-068).
**Rule**: a check on something other businesses own goes through
`site-address.ts`, never the request's `tx`. A computed-style read right
after a focus change waits a frame's transitions. A hide rule hides on
evidence, never on absence. Run `TEST_RLS=on` for any spec touching a
cross-business read, and the permission suite for anything on Team, until
`scripts/prepush.sh` runs both.
**Category**: CI · tests · RLS · a11y

## Capabilities — the annotation spec counted a decorator named in a comment

**Problem**: after K6 (DEC-070) moved the Payments gate off `InvoicesController`
onto its pay-link handler, `module-annotations.spec.ts` said the file had two
`@RequireModule(` but only one `@IgnoreModuleReadiness()`.
**Root cause**: the spec is a source scan. The class doc comment spelled out
`@RequireModule("PAYMENTS")` to explain the handler gate, and the regex
counted it as a second gate.
**Fix**: the comment says "its own Payments gate on the handler". A new case
pins that the invoices controller has exactly one gate, on the pay link.
**Rule**: in a controller, never write a decorator's literal text in a
comment; the annotation spec reads comments as code. Also: a service that
starts reading `organizationModule` (`paymentsOn`) breaks every unit spec
whose mocked Prisma lacks it with a TypeError, not a clear failure — add
`organizationModule: { findFirst: jest.fn().mockResolvedValue(null) }` (no
row reads as on).
**Category**: tests · capabilities · mocks

## Gate — batch 5's units passed alone and failed together: a copy guard and RLS (DEC-069/070/071)

**Problem**: batch 2026-09-30-5 (batch 4, wave 1 of DEC-069/070/071, K6)
failed two gates once merged, though each unit had passed its own.
(1) api-unit: L11's `merchant-copy.spec.ts` flagged DEC-074's refusal in
`orders/order-location.ts`, "Your role moves only your storefront's
orders." (2) int-rls: in `module-setup.db.spec.ts`, L13's "selling online
leaves the shop ready to publish" cases died at `tx.store.create()` with
"Unique constraint failed".
**Root cause**: (1) DEC-074 and L11 were built side by side; the guard
didn't exist when DEC-074 wrote its copy. (2) `freeStoreSlug` (Sell's
turn-on) asked `tx.store.findUnique({ where: { slug } })`. `Store.slug` is
unique across every business, but under RLS `tx` sees only the caller's,
so the other business's "rye-counter" looked free. L13 added the spec
cases that make two businesses with the same shop name; the units that
built them ran before the gate ran `TEST_RLS=on` (FAST-PREPUSH).
`StoresService.isSlugAvailable` had the same read (backstopped by a 409).
**Fix**: (1) "Your role moves only your location's orders." (2)
`storeSlugInUse()` (`stores/store-slug.ts`) reads every business's
storefronts through `outsideOrgContext`, as `addressUse()` does for web
addresses; both slug checks use it. The spec failed 5 cases under
`TEST_RLS=on` before and passes in both modes after.
**Rule**: units built before the gate ran RLS (or before a guard spec
landed) are re-gated when they land together: run `pnpm prepush --int`
(plain and RLS) and the full api unit suite on the batch branch, not only
per unit. A uniqueness check across businesses reads outside the org
context (`docs/patterns/backend-data-and-money.md`).
**Category**: gate · RLS · copy

## Merges — a new guard and a new string landed in one batch, and the guard failed (L2)

**Symptom**: on `batch-2026-09-30-5`, `src/common/merchant-copy.spec.ts`
(L11) failed on `orders/order-location.ts`: "Your role moves only your
storefront's orders."
**Cause**: DEC-074's location-team refusal and L11's "API prose never says
storefront" guard were built in parallel; each passed alone, and the merge
put them together with nothing re-running the unit suite on the result.
**Fix**: the refusal says "your location's orders" (L2's first commit).
**Rule**: after merging a unit that adds a guard test (a source scan, a
catalogue check), run the API unit suite on the batch before starting the
next wave from it.
**Category**: merges · testing · DEC-069

## Batch — a DEC-074 refusal said "storefront" once L11's copy scan landed (K2)

**Symptom**: `api-unit` failed on `batch-2026-09-30-5` itself:
`common/merchant-copy.spec.ts` flagged `orders/order-location.ts`'s
"Your role moves only your storefront's orders."
**Cause**: DEC-074's unit wrote the refusal before DEC-069 L11's scan (merchant
copy says location) existed; each unit passed alone, and the batch merge put
them together without re-running `api-unit`.
**Fix**: the refusal says "your location's orders" (K2 made the one-word
change, since it blocked its gate).
**Rule**: after landing units into a batch, run `pnpm prepush` on the batch
before branching the next wave from it; a scan added by one unit judges every
other unit's strings.
**Category**: batches · copy · DEC-069

## Capabilities — Sell's store slug read as free under RLS (batch 2026-09-30-5)

**Problem**: on `batch-2026-09-30-5`, `pnpm prepush --int` failed only in
`int-rls`. `module-setup.db.spec.ts` (L13) failed with a unique constraint
error on `tx.store.create`. The base also failed `api-unit`, because
`merchant-copy.spec.ts` (L9) found "storefront" in `OTHER_LOCATION_REFUSAL`.
**Root cause**: `freeStoreSlug` checked a globally unique `Store.slug` through
the request's `tx`. Under RLS that client sees only this business's stores,
so a slug another business held read as free. The copy line was left behind
by a merge: two units, one merge.
**Fix**: under RLS with an org context, the slug is read in
`outsideOrgContext` (`module-setup.writers.ts`). The refusal now says
"location". Both fixes landed with T3 (#754).
**Rule**: every uniqueness check on a column unique across businesses is read
outside the org context, as `site-address.ts` does. Test releases' host
lookups (`site-host-mode.ts`, `test-release-lookup.ts`) follow the same rule.
**Category**: RLS · tests · merge

## Invoices — a rule moved, and the sentences that described it stayed

**Problem**: after K6 (DEC-070) made invoices work without Payments, three
places still said the old rule: turning Payments off promised "their pay
links still work" (`module-deactivation-impact.ts`), the Modules list said
Payments is where you "send invoices", and the workspace offered "Copy pay
link" and "Issue with pay link" from a connected provider alone — a link the
API now refuses with Payments off.
**Root cause**: the rule was changed where it is enforced, and the words and
the workspace's own guesses (`online.providerConnected`) were not searched
for. `navRowsForModule` also listed Invoices as a Payments row, so turning
Payments off would have said Invoices go with it.
**Fix**: K7 reads `send.payOnline` (`paysOnline` in `lib/invoices/send.ts`)
for every pay-link offer on an invoice, `payLinkPossible` for New and Edit,
rewords the impact line and the Modules note, and a rail row can stand in
for a module's page while it is off (`unlessModule`), which
`navRowsForModule` skips.
**Rule**: when a gate moves, grep the copy for the old promise ("pay link",
"with Payments") as well as the code, and let the workspace read the API's
flag rather than rebuild the rule from a provider list.
**Category**: copy · invoices · nav

## e2e — a @serial test on the phone is project "phone-serial", not "phone"

**Problem**: K7's @serial spec took the desk path on the phone and failed
looking for the desk rail ("Primary") at Pixel width.
**Root cause**: `e2e/run.mjs` runs @serial tests in their own projects,
`desk-serial` and `phone-serial`. `testInfo.project.name === "phone"` is
false there, so a phone branch in a @serial spec never runs — and where the
phone branch only adds checks (`module-turn-on.spec.ts`'s sheet and 44px
asserts), it passes without checking them.
**Fix**: `project.name.startsWith("phone")` in the spec.
**Rule**: in a spec that can be @serial, test the project with
`startsWith("phone")`. The other `=== "phone"` checks in @serial specs are
worth the same change. (Now a lint rule: see "the rule written down, not
enforced", below.)
**Category**: e2e · tests

## E2E — a business a test sets up has no modules and no rollout flags (L4)

**Problem**: L4's browser spec had to change a web address on a business of
its own (Northwind's address is read by every other spec), and to show that
the new host serves. A business set up through onboarding in the seeded
stack could neither change its address nor have a website.
**Root cause**: the seed registers every rollout flag dark
(`enabledByDefault: false`) and gives overrides only to the businesses it
makes. A business made at test time gets the production default for each,
so `MODULE_WEBSITE` and `WEB_ADDRESS_CHANGE` are off for it, and there is
no staff session in `e2e/` to give it an override.
**Fix**: the seed registers `WEB_ADDRESS_CHANGE` on by default (a release
order, not a surface a business chooses). `e2e/fixtures/own-business.ts`
(`makeBusiness`) sets one up as Asha. The spec covers the change on a
business with no site, where the old address is kept rather than
forwarded. The forwarding half (the new host serves, the old one answers 307) waits for a way to give a test-made business a site.
**Rule**: before planning a spec on a business the test makes, check which
flags it will have. Only a flag with a seeded global default reaches it.
**Category**: e2e · flags · DEC-069

## Gate — the shared browser worktree ran a spec this tree doesn't have (T4)

**Symptom**: T4's `pnpm prepush --e2e` failed on
`tests/web-address-change.spec.ts`, a spec that is not in T4's tree. It
failed on the address it expected, not on anything T4 touched. The same
run also had `public-booking` and `site-sign-in` fail on one project each.
A rerun passed all of them.
**Cause**: parallel units share one detached browser worktree
(`$TMPDIR/saroh-prepush-e2e`). `e2e_worktree` moved it to HEAD with
`checkout -f`, which leaves untracked files in place, so a spec another
unit's run left there ran against this tree.
**Fix**: `e2e_worktree` cleans untracked files after the checkout. Ignored
files (node_modules, .next) stay, so the build cache is kept.
**Rule**: a failing browser spec that isn't in `e2e/tests` of your tree is
the shared worktree's leftover, not your change.
**Category**: gate · parallel units

## e2e — a business a test sets up can't turn a module on

**Problem**: L8's first spec set up a business as `founder` and turned on
Contacts, Bookings, Sell and Website through `PUT modules/:key`; every call
came back 400 "CRM isn't available for your business yet".
**Root cause**: each module sits behind its `MODULE_*` rollout flag
(DEC-057). The seed creates those flags with `enabledByDefault: false` and
turns them on only through overrides for the seeded businesses
(`seed/run.ts`). A business made during a test has no override, and no e2e
session is staff, so nothing can roll a module out to it.
**Fix**: `share-links.spec.ts` reads Northwind instead (its Online location
has no orders, so the Orders first run is reachable), and the booking
page's first run stays in vitest.
**Rule**: a spec that needs a module on uses a seeded business. A business
the test makes (setup, the web-address change) is for what needs no module.
**Category**: e2e · tests · modules

## e2e — a booking test took "the first open day" and failed late in the day

**Problem**: `site-sign-in.spec.ts` A9 failed on the phone in CI (#767) and in
T7's local run, both in the afternoon: "element(s) not found" for the second
free time.
**Root cause**: the desk takes the first time on the first open day and the
phone the second. Late in the day, today is still open but has one time
left, so the phone's slot doesn't exist. The test assumed the day, and the
clock decided.
**Fix**: `chooseTime` reads each day's "N times free" and picks the first day
with two.
**Rule**: a booking test reads the day it books from the page or the API.
Never "today", "the first open day" or "N days from now" (see also the
Saturday failure above).
**Category**: e2e · tests · dates

## Sites — the scheduled go-live was refused by the go-live it runs (T10)

**Symptom**: the first draft of `site.go_live` called T7's
`goLiveWithRelease` and got "Cancel the scheduled go-live first" for every
release it ran: the release it was putting live was, by definition,
scheduled. In a db spec, `jest.spyOn(prisma, "$transaction")` to fake a
failed last attempt threw "mockRejectedValueOnce is not a function".
**Cause**: T7 refuses any release with a `goLiveAt`, which is right for a
person going live by hand and wrong for the job that owns that schedule.
`prisma` from `@saroh/database` is the RLS proxy (`createRlsProxy`), so a
spy on it doesn't replace what callers reach.
**Fix**: `goLiveWithRelease` takes `scheduledFor`; a release scheduled for
exactly that instant is let through, and any other schedule still refuses.
The last-attempt write is `recordGaveUp`, exported and asserted directly;
the order (retry, then record on the last try) is pinned with a mocked
`@saroh/database` in `go-live.handler.spec.ts`.
**Rule**: a guard that refuses "something is scheduled" needs a way for the
schedule itself through. Fake `prisma` with `jest.mock`, not `spyOn`.
**Category**: sites · jobs · tests

## Sites — a customer is signed out after the business changes its web address (L3)

**Problem**: after an owner changes the web address, the old one forwards
for 90 days (a 307 from the `[domain]` layout to the same path on the new
address). A customer who was signed in on the old address arrives signed
out, and an order in their bag on the old host is not carried over.
**Root cause**: the customer session is a `__Host-` cookie
(`apps/saroh.app/lib/customer-session.ts`), which is host-only by
definition: it can't carry a `Domain` attribute, so nothing set on
`rye.saroh.app` is ever sent to `rye-bakery.saroh.app`.
**Fix**: none needed, by design. The change dialog says "Customers signed
in on your site will need to sign in again" (L4), and the account area
already treats a visitor with no session as signed out. Don't try to hand
the session across hosts in the redirect: a token in a URL is a credential
in logs and referrers.
**Rule**: anything that moves a customer from one host to another (an
address change, a custom domain going live, a test host) signs them out.
Say so where the merchant makes the move.
**Category**: sites · sessions · DEC-069

## E2E — the forwarding half of an address change reads a seeded row (L3)

**Problem**: L3's browser check (the old host answers 307 to the same page
on the new one, which serves) needs a business with a live site whose
address changes. A business a test sets up can't have a site (its
`MODULE_WEBSITE` rollout flag is the production default, off; see L4's
entry above), and Northwind's address is read by every other spec.
**Root cause**: the seed deliberately registers module rollout flags dark
and overrides them only for its own businesses; flipping one globally
would seed away the kill switch.
**Fix**: the seed holds an old address for Northwind, as a change would
leave it (`packages/database/src/seed/previous-address.ts`,
`northwind-before`, forwarding for 90 days from the seed). The spec reads
it without writing anything, so it runs beside every other spec. The change
that writes such a row is covered against a real database
(`web-address.service.db.spec.ts`), and the renderer's decision in vitest
(`middleware.test.ts`, `lib/publication.test.ts`, `lib/request-path.test.ts`).
**Rule**: when a browser check needs a state only a business-wide write
can make, and a test-made business can't reach it, seed the resulting row
on Northwind and read it. Don't change Northwind's shared settings.
**Category**: e2e · seed · DEC-069

## Renderer — a page's metadata inherits the layout's share card (T5)

**Symptom** (found while building, not shipped): stripping the share card
in the tenant layout alone would leave each page's own `og:*` tags on a
test host, and stripping it in the pages alone would leave the layout's.
**Cause**: Next merges metadata down the tree. A key a page leaves out is
inherited from the layout, and a key a page sets replaces the layout's. So
the share card has to go at every level that writes one: the tenant layout
and each page with its own `generateMetadata` (`[slug]`, the post, `/shop`,
the product, `/book`).
**Fix**: every one of them returns through `shareable(resolved, meta)`
(`apps/saroh.app/lib/test-metadata.ts`), which on a test host keeps only the
title and adds `noindex` and `no-referrer`. `site-test-release.spec.ts`
asserts no `og:title`.
**Rule**: a new tenant route that writes `openGraph` or `twitter` returns
through `shareable`.
**Category**: renderer · metadata · DEC-071

## Renderer — a relative Location from the middleware throws (T5)

**Symptom**: every test release link failed in the browser specs; the
renderer's log said `TypeError: Invalid URL, input: '/'`. The middleware's
unit tests had passed.
**Cause**: the redirect that drops `?release=` was a `NextResponse` with a
relative `location` header. The unit test reads the header back as set; the
edge runtime turns a response's Location into a URL and throws on a
relative one.
**Fix**: the Location is absolute, built from the visitor's Host and
`x-forwarded-proto` (`visitorOrigin` in `apps/saroh.app/lib/test-host.ts`),
since the server behind portless or Vercel sees plain http. A unit test
pins both a proxied https host and a bare-port one.
**Rule**: a middleware redirect's Location is always absolute, and a new
redirect is proved by a browser spec, not only by `middleware.test.ts`.
**Category**: renderer · middleware · DEC-071

## Renderer — a constant from a "use client" file is not a value on the server (T5)

**Symptom**: on a test host the site's sticky header slid under the Test
release bar. The page's CSS read
`top:var(function(){throw Error("Attempted to call BAR_HEIGHT_VAR() …`.
**Cause**: the tenant layout (a server component) imported the string
`BAR_HEIGHT_VAR` from the "use client" bar. On the server every export of a
client module is a client reference, constants included.
`lib/server-imports.test.ts` guarded only functions from `@saroh/site-blocks`
and said constants were fine.
**Fix**: the shared values live in `apps/saroh.app/lib/test-release-chrome.ts`
(no directive). A second test in `server-imports.test.ts` fails a server
file that imports anything but a component (PascalCase) from one of the
app's own client modules.
**Rule**: a value both a server file and a client component need lives in a
module with no "use client".
**Category**: renderer · RSC · DEC-071

## e2e — a business made in a spec has every module dark

**Problem**: K3's first-run spec set up a business through the API and
found no first-run cards on Home: "Put up a website" never appeared, and
Just me showed only "Invoice a client".
**Root cause**: the seed writes every `MODULE_*` rollout flag with
`enabledByDefault: false` and rolls modules out one business at a time
(an override each, for Northwind, the showcase and the side businesses).
A business made by `POST /organizations` has no override, so every module
reads `ROLLOUT_DISABLED` and DEC-057 hides it everywhere.
**Fix**: the seed gives `founder` one business per kind with every module
rolled out and none on (`seed/founder.ts`, `FIRST_RUNS`), and the spec
reads them without saving.
**Rule**: a browser spec that needs modules on offer uses a seeded
business; one it makes itself can only check what needs no module (setup,
the kind, invoices).
**Category**: e2e · seed · modules

## e2e — a business a test sets up can still write contacts and invoices (K4)

**Problem**: K4 needed a "site for my work" with nothing that takes money
and then a first invoice, on a business of its own. The module wall above
suggested no contact or invoice could be made there.
**Root cause**: the wall is the rollout check on `PUT modules/:key`, not the
endpoints. `@RequireModule` is enforced only while `MODULE_ENFORCEMENT` is
set, and neither the dev nor the e2e stack sets it, so `POST /contacts` and
`POST /invoices` answer a test-made business like any other. The first run
did fail, on the contact itself: one needs an email or a phone.
**Fix**: `checklist-when-money.spec.ts` sets up a WORK business as
`founder`, makes a contact with a stamped email and drafts an invoice
through the API, then reads Settings and Home.
**Rule**: a module that is off isn't a module you can't write through in
e2e. Plan on turning one on only where the spec needs the module to read as
on (Home, the rail, the checklist's module steps).
**Category**: e2e · tests · modules

## Sites — a new approval outcome reaches maps that index by outcome (T9)

**Problem**: T9 adds OVERRIDDEN, the record of an owner going live past
"Publishing needs approval". `getReviewState` returns the newest approval
row of any kind as `latestApproval`, so after an override the draft's (or
the release's) review reads `outcome: "OVERRIDDEN"`.
**Root cause**: the app reads that outcome through lookup tables keyed by
the four outcomes it knew (`APPROVAL_BADGE` in
`components/sites/editor/status-readout.ts`, `APPROVAL_LINE` in
`pre-publish-check.tsx`) and calls `.text(…)` on the entry, so an unknown
outcome is a TypeError, not a missing label. The API's union and the app's
(`lib/sites/service.ts`) are typed separately, so no type check joins them.
**Fix**: none needed yet. The setting can't be turned on while
`SITE_TEST_RELEASES` is off (the API answers 409), and the flag goes on only
after the app units (T11, T12, T13) ship, which add OVERRIDDEN to those
tables and to `site-review-view.tsx`.
**Rule**: a new `SiteApproval.outcome` or `Publication.reviewRoute` value is
added to every app table that indexes by it in the same release, or kept
unreachable behind a flag until it is.
**Category**: sites · review · DEC-071

## Templates — a template's enquiry form has no Form until the editor saves (K13)

**Problem**: `writing@1` (and K12's portfolio) give Contact an enquiry
section, but a template can only lay down its content: the `formId` the
public submit endpoint needs is missing.
**Root cause**: `instantiateTemplate` is pure (no Prisma), and
`site-create.ts` writes the sections as they are. Only two paths make a
Form: the module pages (`module-page-sections.ts`, `contact`) and the
editor's `syncEnquiryForms` on save. The enquiry block draws nothing without
a `formId`, so a site published without an editor save has a blank form.
**Fix**: not yet. The template leaves `formId` out (the contract allows
it), and its Home link falls back to the email when there is one. K15,
which owns `site-create.ts`, should make the Form for any template enquiry
section as `module-page-sections.ts` does.
**Rule**: a template section that needs a record behind it (a Form, a
service, a storefront) is only half-made by the template. Name who makes
the record before the template ships.
**Category**: templates · sites · enquiry

## Tests — two reviews in the same millisecond read as either one (seen on K14)

**Problem**: `test-release-review.db.spec.ts` "unsettles on a later change
request" failed about one run in three (`approved: true` where `false` was
expected), on a branch that touched only `packages/templates`.
**Root cause**: the spec writes an approval and then a change request back
to back, and the standing reads the latest review by time. Both rows can
carry the same `createdAt`, so "latest" is whichever the database returns
first.
**Fix**: for the owner of the review standing (DEC-071 T8/T9): break the
tie on a second, monotonic key (the id, or a sequence), or have the spec
space the two writes. Not fixed in K14, which doesn't own those files.
**Rule**: "the latest row" is read on `createdAt` plus a tie-breaker, never
on `createdAt` alone, wherever two rows can be written in one request or
one test step.
**Category**: tests · flaky · ordering

## Sites — "the latest review" tied when two were written in one millisecond

**Problem**: `test-release-review.db.spec.ts` › "unsettles on a later change
request" failed about one run in three (found by K14).
**Root cause**: the verdicts and the latest-approval read ordered by
`createdAt` alone. An approval and a change request written back to back
share a millisecond, so either could come first — in the test, and for two
reviewers acting at the same moment.
**Fix**: both reads order by `[createdAt desc, id desc]` (`readVerdicts` in
`sites/live-pointer.ts`, the latest approval in `sites.service.ts`). A
`cuid()` grows within a process, so the id settles the tie.
**Rule**: "the newest row" is never ordered by a timestamp alone; add the id.
**Follow-up (T13's run)**: the order was right, but `reviewStanding` still
compared `settling.createdAt >= asked.createdAt`, so a request written in the
approval's millisecond was taken as settled. It now compares positions in the
newest-first list (`review-route.ts`), with a unit test for the tie. The same
rule: the list's order decides "before", never an equal-or-later timestamp.
**Category**: data · ordering · tests

## vitest — bookings-list.test.tsx throws "window is not defined" under load (K11)

**Problem**: `pnpm prepush --int` failed its vitest step once on
`@saroh/site-blocks`: "Vitest caught 1 unhandled error", a
`ReferenceError: window is not defined` from
`src/account/bookings-list.test.tsx`, with every test passing. The same
suite then passed three times out of three, and the prepush rerun passed.
**Root cause**: not found. It looks like something scheduled by the test
(a timer or a state update) running after the jsdom environment was torn
down, which only happens when several prepush runs share the machine.
**Fix**: none yet. It was rerun. K11 did not touch the file.
**Rule**: a lone unhandled "window is not defined" with all tests green is
this flake. Rerun before hunting, and fix the test (clear its timers in
`afterEach`) when it recurs.
**Category**: vitest · tests · flake

## vitest — merchant-copy.test.ts times out at 5s under load (K12)

**Problem**: `pnpm prepush --int` failed its vitest step on
`apps/app.saroh.in/lib/merchant-copy.test.ts` ("no workspace string a
merchant reads says storefront"): "Test timed out in 5000ms". Alone it
passes in about a second, and the prepush rerun passed. K12 did not touch
the app.
**Root cause**: the test walks and reads every source file under the app's
roots synchronously. With several unit worktrees running prepush on one
machine, disk and CPU contention push that walk past vitest's default 5s.
**Fix**: none yet. It was rerun.
**Rule**: a lone timeout in a source-scanning test is load, not a finding.
Rerun first; if it recurs, give the scan an explicit timeout (as a third
argument to `it`) rather than the default.
**Category**: vitest · tests · flake

## Turn on sheet — the API's prefill never reached the sheet (K15)

**Problem**: `GET …/modules/:key/setup-defaults` answers
`{ data: { setup, dependencies, hidden, existing } }`, but the app's
decoder (`lib/modules/turn-on-schema.ts`) read the prefill from a
`defaults` key the API never sends. Every sheet opened on the app's own
fallback: Website's name and address blank, and K8's "Consultation" for
Just me never shown. Nothing failed: the decode is lenient by design, and
the unit tests fed it the same wrong key.
**Root cause**: M1 wrote the app's contract and its tests against a shape
agreed in the plan, and the API named the field differently. No test
crossed the boundary with the API's real body.
**Fix**: the decoder reads `setup` (then `defaults`), and a vitest feeds
it the body the controller returns, envelope and all.
**Rule**: a lenient decoder's test uses the producer's real body (copy it
from the controller spec), never a shape written from the consumer's side.
**Category**: contract · app↔api · tests

## e2e — a new test release already reads Approved (T12)

**Problem**: `site-review.spec.ts`'s new test passed on desk-serial and
failed on phone-serial: the release it had just made already read "Priya
(reviewer) approved this test release."
**Root cause**: by design, not a bug. A verdict on a test release is bound
to its fingerprint, not its id (DEC-071, KTD-10), so two releases with the
same bytes share their verdicts. The desk run approved a release of the
seed's draft and put the draft back; the phone run froze the same bytes.
**Fix**: the spec freezes a draft with a stamped heading of its own, so its
release has bytes no other run has, and puts the draft back.
**Rule**: a spec that reviews a test release makes the release's content
its own (a stamped section), never a release of the seed's draft as it is.
**Category**: e2e · test releases · own data

## Sites — a scheduled go-live could replace a fix published while it ran (release review)

**Symptom**: found in the production release review, not in use (behind
`SITE_TEST_RELEASES`). A merchant publishes a price fix at the moment a
scheduled older test release goes live; the job's "published since?"
check passed, and the release then repointed the site over the fix.
**Cause**: check-then-act without a shared lock. The job locked only its
`SiteTestRelease` row and read `Site.currentPublicationId` unlocked; publish
and restore never touch that row, and `putLive` didn't lock the site. A
publish that committed between the job's read and its `putLive` was
overwritten, which KTD-14 says must never happen.
**Fix**: `lockSite` (`sites/live-pointer.ts`) takes the Site row FOR NO KEY
UPDATE; `putLive` takes it first, so every way of going live is serialised
per site, and the job takes it before it reads the pointer, so a publish in
flight is either committed and seen ("The site was published at …") or
waits. (It first took FOR NO KEY UPDATE, so inserts naming the site would
not wait on a publish; that deadlocked, and it is FOR UPDATE now: see
"a site lock that the publish's own UPDATE upgraded" below.)
**Rule**: a job that decides from a row whether to write must take the lock
the competing writers take, before it reads. Pinned by
`test-release-schedule.db.spec.ts` "doesn't go live over a publish that
commits while it runs".
**Category**: sites · jobs · concurrency

## Autopay — a debit could be asked for after the mandate was cancelled (release review)

**Symptom**: found in the production release review, behind
`RAZORPAY_AUTOPAY`. A customer cancels autopay while the charge job is
asking the provider whether the pre-debit notice was delivered; the job
then claims the charge and the bank is asked for the money anyway.
**Cause**: `MandateChargesService.charge` checked "mandate ACTIVE" and
"invoice ISSUED" on its first read, made a provider round trip
(`getPreDebit`), and then claimed REQUIRES_PAYMENT → PROCESSING on the
intent's status alone. The cancel paths moved the mandate to CANCELLED but
left its prepared charge REQUIRES_PAYMENT, so nothing stopped the claim.
**Fix**: the claim's `updateMany` WHERE carries both guards
(`viaMandate: { is: { status: "ACTIVE" } }`, `invoice: { is: { status:
"ISSUED" } }`); a refused claim is re-read and answered REFUSED with the
reason. Every in-transaction cancel (`cancelMandatesInTx`, which the cancel
job, `cancelFor` and the subscription paths use; REPLACED and a provider's
own cancel in `mandate-events.ts`) calls `cancelOpenCharges`, which moves
the mandate's REQUIRES_PAYMENT charges to CANCELLED, so the claim and the
cancel meet on the intent's row lock.
**Rule**: a guard read before a provider call is re-asked in the WHERE of
the conditional write that commits to money. Pinned by
`mandate-charges.db.spec.ts` "a mandate cancelled after the checks, before
the claim" and "an invoice voided after the checks".
**Category**: payments · autopay · concurrency

## Autopay — Retry by autopay while the customer's pay-link checkout was open (release review)

**Symptom**: found in the production release review, behind
`RAZORPAY_AUTOPAY`. After a failed renewal the customer opens the pay
link's checkout; staff then click Retry by autopay. A card mandate is
debited at once, the customer finishes the checkout too, and the second
capture is only recorded as owed back.
**Cause**: "one charge at a time" (`charge-under-way.ts`) ran one way:
an open autopay charge refused new pay-link intents, but nothing asked
whether a pay-link intent was already open before queueing, preparing or
debiting an autopay charge. `queueInTx` looked only for open mandate
intents.
**Fix**: the smallest safe version — refuse, don't retire. `checkoutOpenOn`
/ `OPEN_CHECKOUT_WHERE` (a non-mandate, non-`purpose` intent still CREATED,
REQUIRES_PAYMENT or PROCESSING) makes `queueInTx` answer `CHECKOUT_OPEN`
(Retry: 409 "The customer is paying this by link…"), `prepareCharge`
refuse before the provider order, and `charge()`'s PROCESSING claim carry
`invoice.paymentIntents: { none: OPEN_CHECKOUT_WHERE }` in its WHERE, so a
checkout opened in a race is caught at the claim. Retiring the pay link
was left out: a checkout already open holds its provider order, so a
retired token wouldn't stop it, and new pay-link intents are already
refused while a charge is under way. The cost: a checkout the customer
abandoned stays open and keeps autopay off that invoice; the pay link is
the way, as before autopay.
**Rule**: "one at a time" between two ways to pay is checked from both
sides, and on the side that moves money, in the claim's WHERE. Pinned by
`subscriptions.charge.db.spec.ts` "Retry by autopay is refused while the
customer's pay-link checkout is open" and `mandate-charges.db.spec.ts`
"a pay-link checkout …".
**Category**: payments · autopay · subscriptions

## Turn on — Bookings priced the first service in INR for every business (release review)

**Symptom**: found in the production release review. A business that sells
in pounds turns Bookings on with a price in the sheet; its first service is
stored in INR, and its booking page shows (and would charge) rupees.
**Cause**: `writeAppointments` (`capabilities/setup/module-setup.writers.ts`)
wrote the file's `DEFAULT_CURRENCY` constant. `writeCommerce`, a screen
above it in the same file, already read `businessCurrency` first; the
second writer copied the fallback, not the rule.
**Fix**: `(await businessCurrency(tx, organizationId)) ?? DEFAULT_CURRENCY`,
read only when the service is priced.
**Rule**: a default currency is the last fallback after the business's own
(`stores/currency.ts`), never the value. Pinned by `module-setup.db.spec.ts`
"prices the first service in the business's currency, not INR".
**Category**: capabilities · money

## Web address — moving back to an own expired address said "is taken" once, under RLS (release review)

**Symptom**: found in the production release review, behind
`WEB_ADDRESS_CHANGE`. With RLS enforced, a business moving back to an
address it held more than 90 days ago got "<address>.saroh.app is taken"
on the first try, and succeeded on the second.
**Cause**: `releaseExpired` reads and deletes across businesses, so under
RLS it runs on another connection (`acrossBusinesses`), outside the
change's serializable transaction. It committed the delete of the expired
hold after the transaction's snapshot; the transaction's own
`deleteMany({ organizationId, address })` then touched that row again, and
Postgres failed it as a concurrent delete (40001), which `isRaceLost`
turns into "is taken". A plain run shares one connection, so only the RLS
suite could see it.
**Fix**: `WebAddressService.change` calls `releaseExpired` before it opens
the transaction, and the own-row deletes (the change back, and `hold`)
match only live holds (`reservedUntil > now`), leaving expired ones to
`releaseExpired`.
**Rule**: inside a serializable transaction, never write a row another
connection may have just deleted: clear across businesses before the
transaction, and scope in-transaction writes away from what that clearing
owns. Pinned by `web-address.service.db.spec.ts` "moves back to its own
address whose hold has run out, first time" (fails only under
`TEST_RLS=on`).
**Category**: organizations · RLS · transactions

## Web address — one change could leave three old addresses held (release review)

**Symptom**: found in the production release review, behind
`WEB_ADDRESS_CHANGE`. A business whose site sits on a variant of its setup
address (`rye` and `rye-site`), already holding one old address, changes
again and ends up holding three: more than `MAX_HELD_ADDRESSES` (KTD-9)
keeps away from every other business.
**Cause**: the limit counted only the holds that already existed
(`held.length >= MAX_HELD_ADDRESSES`), assuming each change adds one. A
change holds the site's address and, when it differs, the setup address
too: two.
**Fix**: `WebAddressService.move` counts what this change adds (the site's
subdomain, and `org.slug` unless it is the new address; less any already
held) and refuses when `held.length + added > MAX_HELD_ADDRESSES`, naming
the day enough holds have run out.
**Rule**: a cap is checked against the state after the write, not before
it; count what the write adds. Pinned by `web-address.service.db.spec.ts`
"counts both holds a change would add".
**Category**: organizations · limits

## App — a test-release sheet stuck on "Going live…" when the API was down

**Problem**: the release review found that the go-live, schedule, cancel and
discard actions in the editor's test-release panel left their sheet busy,
with both buttons disabled, if the API couldn't be reached.
**Root cause**: `send()` in `lib/sites/test-releases-api.ts` awaited
`apiFetch` bare. A dropped connection rejects instead of answering, so the
server action threw and the sheet's `confirm()` never reset `busy`.
**Fix**: `send()` catches the rejection and returns `{ ok: false }` with
`SEND_UNREACHABLE`, like the read beside it already did
(`test-releases-api.test.ts`).
**Rule**: a server action's API call returns a result for every outcome,
the unreachable one included; a sheet never depends on a throw to leave its
busy state.
**Category**: frontend · error feedback

## Payments — the pending sweep asks the same failing intents every minute

**Problem**: (release review) an intent whose lookup threw — its business's
credentials no longer decrypted, or a reconcile refused — was counted as an
ERROR and asked again on the very next run, every 60 seconds. Enough of them
filled `SWEEP_BATCH`, so the sweep re-ran at once and never reached the
healthy intents behind them.
**Root cause**: `lookUpAll` caught the throw but never stamped
`lastLookupAt`. The sweep orders by `lastLookupAt` nulls first, so an
unstamped intent is always first in line. The provider's own failure
(ERROR from `lookUp`) was stamped; only the throw path wasn't.
**Fix**: the catch stamps `lastLookupAt` best-effort (its own error
swallowed), so a throwing intent waits for its tier's next turn.
**Rule**: every outcome of a scheduled per-row attempt, a throw included,
moves the row's "last tried" marker; a query that orders by it can
otherwise be monopolised. Test: `payment-lookup.db.spec.ts` ("an intent
whose ask throws takes its turn").
**Category**: jobs · payments · starvation

## Payments — a provider that never answers holds the sweep forever

**Problem**: (release review) the pending-payment sweep, a hold's release
and the autopay steps call Razorpay and Cashfree with a bare `fetch`. A
provider that accepted the connection and never answered would have held
the job for as long as the socket lived: the sweep's next run never came,
and a hold waited on an ask that never finished.
**Root cause**: Node's `fetch` has no timeout by default, and none of the
lookup or mandate calls passed a signal.
**Fix**: `findOrderPayments` (Razorpay and Cashfree) and the Razorpay
mandate `call()` pass `signal: providerCallSignal()` (15 s,
`payments/providers/provider-call.ts`). The abort rejects like a dropped
connection, so the existing network-error path handles it: a lookup's ERROR,
a mandate call's UNKNOWN. There is no Cashfree mandate adapter yet.
**Rule**: `backend-integrations.md` — "A provider call has a deadline".
Tests: `order-payments.spec.ts` and `razorpay-mandates.spec.ts`, with a
fetch that settles only when its signal aborts.
**Category**: integrations · payments · timeouts

## Autopay — a debit retried after a crash is never looked up

**Problem**: (release review) a renewal's autopay charge could sit in
PROCESSING for good. The DEBIT step claims the intent (REQUIRES_PAYMENT →
PROCESSING) before asking the provider; a worker that died after the claim
and before writing the LOOK step left the job to be delivered again, and
that delivery did nothing.
**Root cause**: on the retry `charge()` finds the intent already claimed
and answers ALREADY (`intentStatus: PROCESSING`); the handler's ALREADY
case returned without a next step. No LOOK, so nothing ever asked the
provider, and the pay link stayed shut behind "Autopay charge in progress".
**Fix**: `subscription-charge.handler.ts` — ALREADY with PROCESSING
enqueues the LOOK step, as UNKNOWN does (`enqueueChargeStepInTx` keeps a
LOOK already waiting). The look-up finds no debit, puts the intent back to
REQUIRES_PAYMENT and asks for it once.
**Rule**: a step that claims a row before a side effect must leave a way
back from every state its crash can leave behind; the redelivery's "already
claimed" answer schedules the recovery step. `backend-jobs.md` → Autopay
charges. Test: `subscriptions.charge.db.spec.ts` ("a debit retried after
a crash mid-claim").
**Category**: jobs · autopay · crash recovery

## Test releases — the API's write guard was tested everywhere but where it is wired

**Problem**: (release review) `TestHostWriteGuard` had unit specs and a
route inventory (`test-host.guard.spec.ts`, `test-host-routes.spec.ts`),
and the browser specs showed the renderer stopping every flow. Nothing
failed if `main.ts` stopped installing the guard: the renderer's own stops
never let a browser post from a test host, so the API's refusal was never
reached in any test.
**Root cause**: global guards are installed in `bootstrap()`, which only
the real stack runs; the unit specs construct the guard themselves.
**Fix**: `e2e/tests/site-test-release.spec.ts` ("the API refuses a test
host's public write") posts an enquiry straight to the API with
`Origin: test--northwind.<renderer>` and expects 409 `TEST_RELEASE`, and
from the live host expects the route's own 404. With the guard removed
from `main.ts` it fails (404 instead of 409).
**Rule**: a guard, pipe or filter installed in `main.ts` gets one check
through the real bootstrap (the e2e stack), besides its unit spec.
**Category**: e2e · test releases · bootstrap wiring

## e2e — the "phone-serial" rule was written down, and not enforced

**Problem**: (release review) `module-turn-on.spec.ts`, a @serial spec,
still tested `project.name === "phone"` at its two phone checks (the sheet
rising full height, the 44px Turn on button), so on `phone-serial` they
never ran. The entry above named this very file and rule; the prose did
not stop it.
**Root cause**: a rule that lives only in DEV_LEARNINGS is read after the
fact. Nothing failed on an exact project-name comparison.
**Fix**: every `=== "phone"`, `!== "phone"` and `=== "desk"` in
`e2e/tests` is now `startsWith(…)` (only module-turn-on was @serial; the
rest change nothing today but can't go wrong when a spec turns @serial),
and `e2e/eslint.config.mjs` has a `no-restricted-syntax` rule that fails an
equality comparison with the literal `"phone"` or `"desk"`. Lint runs on
`@saroh/e2e` whenever a spec changes (prepush's lint step, CI's static job).
Once they ran, the phone checks failed at once: the sheet's box was read
the moment it was visible, mid-way through its slide up (bottom at 1565 on
an 839px screen). They had never passed, only never run. The spec now
polls until the sheet's bottom meets the screen's.
**Rule**: compare a Playwright project by prefix; the lint rule says so. A
geometry check on an animated sheet polls until it settles.
**Later** (review of the release-review fixes): the rule matched only a
quoted literal, so `` === `phone` ``, `"phone" as string`,
`["phone"].includes(project.name)` and `switch (project.name)` got past it.
It now matches the expression ending in `project.name` in a comparison with
anything but a plain literal, in `includes`/`indexOf`, and as a switch's
subject, besides the desk/phone literal (bare or cast). A plain
`"phone-serial"` stays allowed.
**Category**: e2e · tests · lint

## Sites — a scheduled go-live that gave up could hide why

**Problem**: the release review found that on a scheduled go-live's last
attempt, `recordGaveUp` runs in a fresh transaction inside the catch. When
the same outage failed that write too, its error replaced the run's own, and
nothing logged which release was left reading "scheduled".
**Fix**: `go-live.handler.ts` wraps the record in its own try/catch, logs at
ERROR with the release id, and rethrows the run's original error
(`go-live.handler.spec.ts`).
**Still open**: a backstop that marks a past-due schedule with no live
`site.go_live` job as NOT_LIVE (a sweep or a read-time check). Behind
`SITE_TEST_RELEASES`; needed before that flag goes on for everyone.
**Rule**: a "record the failure" step in a catch never replaces the failure
it records.
**Category**: jobs · reliability

## Autopay — an abandoned pay-link checkout kept autopay off the invoice for good

**Problem**: the batch-10 code review found that once a customer opened an
invoice's pay-link checkout (or a "pay and authorise" one) and walked away,
autopay could never charge that invoice again. Retry by autopay answered
409 "The customer is paying this by link" forever, the screen kept offering
that Retry, and a renewal charge refused for it ended silently.
**Root cause**: `OPEN_CHECKOUT_WHERE` counted any CREATED, REQUIRES_PAYMENT
or PROCESSING pay-link intent as open, and nothing ever closes an abandoned
one: the pending sweep stops asking after `LOOKUP_WINDOW_MS` and never moves
it. `mandateRetryable` didn't ask about checkouts at all, and the charge
job's CHECKOUT_OPEN refusal fell into "nothing to say".
**Fix**: `charge-under-way.ts` now has `openCheckoutWhere()`: open only
within `CHECKOUT_LIFE_MS` of its creation, which is `LOOKUP_WINDOW_MS` (a
pay link's Razorpay order has no expiry of its own; the authorise order's
is a day). `mandateRetryable` answers no while one is open, so Retry offers
the pay link. The charge job writes RENEWAL_FAILED (`CHECKOUT_OPEN`) when it
stands aside, so Home and the history say autopay didn't charge
(`subscriptions.charge.db.spec.ts`).
**Rule**: a state that blocks money must have a way to end. Bound "open" by
the provider object's life, and make the screen's offer use the same rule
as the action it offers.
**Category**: payments · autopay

## Autopay — a pay-link checkout whose first try failed could still be paid

**Problem**: the batch-10 code review found that a card autopay Retry could
debit an invoice while the customer was still paying it in the pay link's
checkout: their first UPI try had failed, so the checkout counted as closed.
**Root cause**: `payment.failed` moves a pay-link intent to FAILED, but a
Razorpay checkout retries on the same order, and the customer can still pay
it. "Open" listed only CREATED, REQUIRES_PAYMENT and PROCESSING.
**Fix**: `openCheckoutWhere()` counts a FAILED pay-link intent within the
checkout's life as open too. Nothing looks a FAILED intent up, so the life
(`CHECKOUT_LIFE_MS`) is what ends it (`subscriptions.charge.db.spec.ts`).
**Rule**: an intent's status is Saroh's last word on one attempt, not on
the provider order. Ask whether the order can still take money.
**Category**: payments · autopay

## Autopay — a crashed debit was never looked up once autopay was cancelled

**Problem**: the batch-10 code review found that a debit claimed
(PROCESSING) by a run that died before it asked the provider or wrote its
look-up stayed "Autopay charge in progress" for good if the customer
cancelled autopay, or the subscription ended, before the job came again.
**Root cause**: the release-review fix looked such a charge up only when
`charge()` answered ALREADY. But `debit()` first asked `stillCharging`, which
lets the charge go when the mandate is no longer chargeable — and `letGo`
leaves a PROCESSING intent as it is. `charge()`'s claim fallback likewise
refused (a no-op on PROCESSING) instead of answering ALREADY.
**Fix**: `debit()` schedules the LOOK for a PROCESSING intent before the
gate, and the claim fallback answers ALREADY whenever the intent is
PROCESSING (`subscriptions.charge.db.spec.ts`, `mandate-charges.db.spec.ts`).
**Rule**: once money may have moved, finding out comes before every other
gate. A "may we still charge?" check never decides whether to look.
**Category**: payments · autopay · jobs

## Autopay — a declined pay-link try stopped autopay, and nothing started it again

**Problem**: review 3 found that one declined card on an invoice's pay link
stopped autopay for that renewal. The queued charge stood aside
(RENEWAL_FAILED, CHECKOUT_OPEN) because the FAILED pay-link intent counted
as an open checkout for three days from its `createdAt`; Retry by autopay
was refused for those days; and once they passed nothing queued the charge
again, so the renewal stayed unpaid until the merchant pressed Retry.
**Root cause**: two halves. `openCheckoutWhere()` gave a FAILED try the
same three-day life as a checkout still waiting, though Razorpay's retry
happens in the open window, minutes after. And a stand-aside was terminal:
the charge was CANCELLED with no step written to come back, so the rule that
let the checkout lapse had nobody to tell.
**Fix**: `charge-under-way.ts` measures every window from the checkout's
last activity — made, or its newest PaymentAttempt, and for a FAILED one
when it failed (`updatedAt`; an open intent's `updatedAt` is not used, the
pending sweep's `lastLookupAt` bumps it). A FAILED try keeps the checkout
open for `FAILED_CHECKOUT_MS` (an hour); an open one for `CHECKOUT_LIFE_MS`.
The query takes the caller's `now`, so the charge job's clock reaches it.
When a charge stands aside, `stoodAside` writes a `PREPARE` with `resume`
and a new key for `checkoutOpenUntil()`, the moment the checkout closes;
that run queues the charge again under the subscription's lock
(`queueInTx`, keeping a planned D13B debit), or puts it off again if a new
checkout opened. Every step and the debit's claim still re-ask for an open
checkout, so it can't charge twice (`subscriptions.charge.db.spec.ts`,
"a pay-link checkout's window").
**Rule**: a refusal that waits on something lapsing must schedule its own
retry for the moment it lapses — "the screen will offer Retry" is not a way
back. And a window on customer activity is measured from their last
activity, never from when the object was made.
**Category**: payments · autopay · jobs

## Invoices — number-format specs failed on 1 October

**Problem**: `numbering.spec.ts` and `invoice-number.test.ts` began failing
on 2026-10-01 with no code change: "RC/26-27/10/…" where "09" was expected.
**Root cause**: `numberFormatProblem` and `longestNumber` build their example
from today's month, and the specs pinned the month they were written in.
**Fix**: those assertions match any month (`\d{2}`).
**Rule**: a spec that reads the real clock asserts only what holds every
day, or passes a fixed date in.
**Follow-up (code review 3)**: `\d{2}` fixed the month but left the year:
"26-27" against the real clock would fail on 1 April 2027. Both files now
pin the clock (`jest.useFakeTimers`/`vi.useFakeTimers`, `Date` only) where
the code reads it, and assert the exact numbers again; checked with the
clock faked to 2 April 2027, 15 January 2027 and 31 December 2031.
**Category**: tests · invoices

## Sites — a site lock that the publish's own UPDATE upgraded could deadlock (release review)

**Symptom**: found in the review of the release-review fixes, before it
shipped. A publish (or restore, or go-live) at the moment the business
changes its web address could fail with `deadlock detected` (40P01), as a
500 on one side or the other.
**Cause**: `lockSite` took the Site row FOR NO KEY UPDATE, so inserts naming
the site (FOR KEY SHARE, for the foreign key) would not wait on a publish.
But `putLive` then sets `Site.currentPublicationId`, which is `@unique`, and
Postgres takes an UPDATE of a column in a unique index as a key update,
which needs FOR UPDATE. The lock was upgraded mid-transaction. A web-address
change inserts an `AddressReservation` naming the site (KEY SHARE) and then
sets `Site.subdomain`: the publish, holding NO KEY UPDATE, waited for the
change's KEY SHARE to upgrade, and the change waited for the publish's NO
KEY UPDATE to write the Site. Neither could go on.
**Fix**: `lockSite` takes FOR UPDATE from the start, so a publish waits for
the change before it holds anything the change needs, and the two queue.
Pinned by `live-pointer.db.spec.ts` "queues behind a web-address change
rather than deadlocking with it", which deadlocks every run on the old lock.
**Rule**: a lock that a later UPDATE in the same transaction will upgrade
must be taken at the strength of that UPDATE: FOR UPDATE when the
transaction sets a key column (the primary key or any unique column), FOR
NO KEY UPDATE only when none of its writes to the row does
(`backend-data-and-money.md`, "A row lock is taken at the strength of the
write that follows it").
**Category**: sites · locks · concurrency

## Tests — a race test that slept could pass with its lock removed (release review)

**Symptom**: the testing review of the release-review fixes ran the KTD-14
spec ("doesn't go live over a publish that commits while it runs") in its
head with the lock gone: it would still pass whenever the job was slow.
**Cause**: the spec held a publish open, started the scheduled go-live, and
slept 750ms "long enough for the job to read the site and reach its write"
before committing. If the job had not reached its lock by then (a loaded
machine, a cold ts-jest, claim latency) it ran after the commit, saw the fix
as "published since", and the spec passed without the race ever running.
**Fix**: the spec takes the publish's backend pid and waits until
`pg_locks` shows a connection waiting on it (`test/lock-wait.ts`,
`waitUntilBlockedBy`), then commits. It now fails every run with
`lockSite` removed from the handler. The new `live-pointer.db.spec.ts`
races are written the same way.
**Rule**: race tests wait on `pg_locks`, never sleep: hold one side at a
known point, wait until Postgres shows the other blocked on it, then let
go; run it five times, and five times with the fix removed
(`devops-tooling-and-deploy.md`, Tests). `src/common/db-spec-sleeps.spec.ts`
fails on a new `setTimeout` in a `*.db.spec.ts`; the specs that slept before
are listed there and come off as they move.
**Category**: tests · concurrency

## Deps — a critical Next.js advisory failed CI on a tree the local gate had passed

**Problem**: #771's CI failed "Dependency audit (critical only)": GHSA-vcvr-r3jv-pc5j, remote code
execution in `next/og` ImageResponse, Next.js `>=16.2.0 <16.3.6`; we were on 16.3.4. The local gate
had passed the same tree an hour earlier.
**Root cause**: the advisory was published after the tree passed, and `scripts/prepush.sh` had no
audit at all; only CI ran one.
**Fix**: Next 16 → 16.3.6 (the `next16` catalog, the three apps pinning `^16.3.4`, and
`eslint-config-next` / `@next/eslint-plugin-next`). `prepush` gains an `audit` step, the same rule as
CI's (critical fails, an unreachable registry warns), and never cached.
**Rule**: a check whose answer changes with the outside world (advisories, leaks) is never cached
by tree.
**Category**: deps · security · gate

## Security — CodeQL on the release PR (#772): trailing-slash and last-word regexes

**Problem**: the release PR's CodeQL check failed on 8 new alerts: `js/polynomial-redos` in
`site-chrome.tsx`, `account-header.tsx` and `option-summary.ts`, and incomplete sanitisation in five
test files. Every batch had passed CI into `development`, where CodeQL doesn't run.
**Root cause**: `s.replace(/\/+$/, "")` and `/^(.*?)([A-Za-z]+)$/` are quadratic on a long run that
isn't at the end (benchmarked: 26 ms at 8 KB, 1.4 s at 64 KB). Who reaches them, following the method
above: the renderer's request path (`saroh.app/lib/publication.ts`, not flagged but the most exposed,
and the account header) is a visitor's URL, capped near 16 KB, so about 100 ms of server CPU per
hostile request: a slowdown, not a hole. The nav href and option name are merchant fields under a
contract cap: cleanup. The test-file alerts can't be reached by anyone.
**Fix**: `trimTrailingSlashes` in `@saroh/site-blocks/url-path` (an index scan) replaces all seven
`/\/+$/` uses; `plural` walks back for its last word; both have a timed test on hostile input. The
tests escape whole strings for RegExp, use `replaceAll`, and strip tags until stable.
**Rule**: CodeQL runs only on PRs to `main`, so the release PR is the first to see it. Read the
code-scanning alerts on `refs/pull/<n>/merge` as soon as the release PR opens, and fix new ones in
the same release.
**Category**: security · CodeQL · ReDoS

## Security — the three older CodeQL alerts on main (#16–#18)

**Problem**: three alerts were open on `main` before the launch release:
`js/type-confusion-through-parameter-tampering` at `catalogue/sku-pattern.ts` (`pattern.includes`),
and `js/xss-through-dom` twice in `media-thumb.tsx` (an `<img>`/`<video>` `src`).
**Root cause / exploitable?** Neither was a live hole. The SKU preview routes already pass the
query through `single()`, which refuses an array with a 400; CodeQL can't follow that across the
helper. React sets `src` as an attribute, and browsers don't run `javascript:` from an image or
video source.
**Fix**: `clashProblem` checks `typeof pattern === "string"` where it uses it (both copies, API and
app). `MediaThumb` loads only from `mediaSrc()`: `https:`, `http:`, `blob:` or a same-site path,
otherwise nothing (`lib/products/media-src.ts`, with a test).
**Rule**: a URL from a merchant or the DOM goes through an allow-list before it reaches `src` or
`href`; a guard that protects a sink lives next to the sink, not only in a helper upstream.
**Follow-up (#774 → #772)**: CodeQL still flagged both lines, and a third (`media-picker.tsx`, a
picked file's `blob:` address). An allow-list that returns the value it checked is not a sanitiser to
CodeQL; a value rebuilt behind a constant scheme is. `mediaSrc` (now `lib/media/media-src.ts`) returns
`https://…`, `http://…`, `blob:…` or `/…` built from fixed prefixes, the photo field stores that
rebuilt address rather than the text typed, and the picker's probe reads through it. The SARIF code
flow (`gh api -H "Accept: application/sarif+json" …/code-scanning/analyses/<id>`) names the real
source, which the alert page doesn't.
**Second follow-up (#775 → #772)**: the remaining flow ran only through the bare-path branch
(`/${value.slice(1)}`). A leading `/` is not a safe prefix to CodeQL (`/\evil.com` reads as another
host in some browsers), and storage never returns a bare path (R2 and the memory adapter both give an
absolute `https://` address), so `mediaSrc` no longer accepts one.
**Category**: security · CodeQL

## Sites — a web-address change and a publish deadlocked in the other order (code review 3)

**Symptom**: found in review. A publish (or restore, or go-live) that had
taken the site's lock just before the owner changed the web address could
end the change with `deadlock detected` (40P01), which the change reports as
"<address>.saroh.app is taken".
**Cause**: the two took the same rows in opposite orders. `move` locks the
Organization FOR UPDATE, then inserts an `AddressReservation` naming the
site (FOR KEY SHARE on the Site). `putLive` locked the Site FOR UPDATE, then
inserted the Publication, whose foreign key needs FOR KEY SHARE on the
Organization. The earlier fix ("a site lock that the publish's own UPDATE
upgraded") was pinned by a spec that modelled the change without its
Organization lock and in READ COMMITTED, so it ran only the order that
already worked and could not see this one.
**Fix**: one order, Organization then Site. `lockSite` takes the business's
row FOR KEY SHARE before the Site FOR UPDATE (and test-release creation now
locks through `lockSite`). A change that waited behind a publish then fails
its serializable snapshot (40001) without anyone having taken the address,
so `change` runs again (three tries) and only then reports "taken".
`live-pointer.db.spec.ts` now models the change as it is (Serializable,
Organization FOR UPDATE first) and adds the publish-first order through the
real `WebAddressService.change`; `waitUntilBlockedBy` names the table the
waiter must be blocked on, so a test can't pass on the wrong wait.
**Rule**: a test that models a concurrent transaction takes the real one's
locks, in the real one's order and isolation level, or calls the real code;
and every pair of transactions that lock the same rows is run in both
orders (`backend-data-and-money.md`, lock order for a site).
**Category**: sites · locks · concurrency · tests

## Products — "Add photo" was on for an address its click then dropped (code review 3)

**Symptom**: found in review. In the photo field's "From an address" panel,
an address such as `https://[bad]/a.jpg` turned "Add photo" on, and the
click did nothing: no photo, no message. `HTTPS://…` did the opposite: the
button stayed off for an address the click would have added.
**Cause**: the button's state came from one rule (a `^https://\S+$` regex)
and the click from another (`mediaSrc`, which #774 made the only way an
address is stored). The two disagreed at the edges, and the click's refusal
was silent.
**Fix**: `AddressPanel` derives "Add photo" from `mediaSrc(url)` starting
with `https://`, the same value it stores, and `photoAddressProblem` says
what's wrong beside the field (`Use the https:// address`, `An address
starts with https://`, `That isn't an address a photo can load from`), with
`aria-invalid` and `aria-describedby`. `address-panel.test.tsx` pins it.
**Rule**: a control's enabled state is computed by the same function its
action uses, never a second rule that should agree with it; and an action
that refuses says so (`frontend-error-feedback.md`).
**Category**: products · forms · feedback

## saroh.in — `cn()` silently dropped the V2 type sizes and focus outlines

**Problem**: Building the Marketing Site V2 primitives, a nav menu line set
`text-mk-note text-muted-foreground` rendered at the body size, and every
`focus-visible:outline focus-visible:outline-2` ring drew nothing.
**Root cause**: tailwind-merge does not read the Tailwind config. It took the
app's own `text-mk-*` sizes for colours and kept only the last "colour"; and
tailwind-merge 3 follows Tailwind 4, where `outline` is a width, so `outline
outline-2` merged to `outline-2` and the outline lost its style under our
Tailwind 3.
**Fix**: `apps/saroh.in/lib/cn.ts` extends tailwind-merge with the app's
`mk-*` sizes, radii, shadows, widths and spacing; V2 focus rings write
`focus-visible:[outline-style:solid]`. `lib/cn.test.ts` pins both.
**Category**: frontend · rule in `apps/saroh.in/lib/cn.ts`

## Tests — the first sequence in the schema broke every suite under RLS

**Problem**: With the waitlist's `position` column in, the whole integration
suite passed plainly but every file failed under `TEST_RLS=on`: "must be owner
of sequence WaitlistSignup_position_seq".
**Root cause**: `test/truncate.ts` ran `TRUNCATE … RESTART IDENTITY`, which
needs ownership of each sequence. Until then no table had one, so the RLS test
role (granted USAGE/SELECT/UPDATE on sequences, not ownership) never hit it.
**Fix**: truncate without `RESTART IDENTITY`; specs compare positions to each
other, never to 1. The RLS gate (`int-rls` in `pnpm prepush --all`) is what
catches a recurrence.
**Category**: tests · rule in `apps/api.saroh.in/test/truncate.ts`

## Pricing — a publish nested a transaction the Postgres adapter can't open

**Problem**: Every catalogue publish and rollback failed with "Nested
transactions are not supported by adapter @prisma/adapter-pg: createSavepoint
is not implemented". The unit's own gate never ran its db specs, so it shipped
to the integration branch.
**Root cause**: `writeCatalogueVersion` picked "open my own transaction" by
checking `"$transaction" in db`, but a transaction client answers to it too;
called with the publish's `tx`, it opened a second, nested transaction.
**Fix**: two functions: `writeCatalogueVersion(prisma, …)` opens its own,
`writeCatalogueVersionInTx(tx, …)` joins the caller's. Never decide by probing
the client. The pricing db specs (`catalogue-writes.db.spec.ts`) pin it.
**Category**: database · rule in `packages/database/src/pricing-catalogue.ts`

## Seed — a catalogue version went live after the clock that read it

**Problem**: every fresh showcase seed threw `no "pro" plan`, so the e2e stack
never started on the marketing branch.
**Root cause**: the base seed installed catalogue version 1 live from the wall
clock, while the showcase reads the live plan at the clock rounded down to the
half hour — earlier, so version 1 wasn't live yet when the showcase looked.
**Fix**: the seed's version 1 is live from a fixed past date. A seed never
dates something "now" that a later step reads at a different "now".
`prepush --e2e` (fresh-seed path) is what caught it.
**Category**: seed · rule in `packages/database/src/seed/`

## E2E — a new account was sent to production's onboarding

**Problem**: the first browser test to follow a sign-up into onboarding
(`signup-from-marketing.spec.ts`) timed out on

## E2E — a new account was sent to production's onboarding

**Problem**: the first browser test to follow a sign-up into onboarding
(on the marketing branch's open sign-up work) timed out on
`https://accounts.saroh.in/login?redirect=https://app.saroh.in/onboarding`.
**Root cause**: the e2e stack (prepush and CI) never set
`NEXT_PUBLIC_APP_URL`, so the production build of accounts fell back to
`https://app.saroh.in`; turbo's strict env mode would have dropped it anyway,
as it wasn't in `globalEnv`.
**Fix**: set it in `scripts/prepush.sh` and CI's browser job, and list it in
`turbo.json`. A `NEXT_PUBLIC_*` a build reads must be in `globalEnv` and in
every stack that builds it.
**Category**: e2e · rule in `scripts/prepush.sh`, `turbo.json`

## Seed — the Customers list stood empty for every seeded business

**Problem**: Sell → Customers read "0 customers" on Northwind and Leela &
Loom, with "292 (84) paying customers aren't linked to a contact yet", and
Review said none of them had a contact to link to. Found while filming the
demo videos.
**Root cause**: The Customers list is keyed on the contact (C2, DEC-041). A
real business gets one per paying customer from the payment path
(`ensureContactForPaidOrder`) or, for older data, the one-off backfill. The
seed writes paid orders straight to the database, so neither ran; only the
bakery and the clinic, which link a few customers by hand, had any.
**Fix**: `linkSeededPayers` (`packages/database/src/seed/helpers.ts`) runs
the one rule, `linkPayingCustomer`, for every seeded customer with a paid
order, at the end of the base seed and the showcase. The rule takes optional
fixed ids and a time, so what it makes carries the seed prefix (exact
teardown) and dates to the first payment. A re-run relinks the seed's own
contacts, since re-seeding a business re-creates its customers and their
links go with them. Rye & Co. and Kavi Dental keep their hand-written links
and their one possible match.
**Rule**: Seed data that skips an API path (a payment, a booking) also skips
what that path makes on the side. Run the same rule from the seed, with
seed ids. `checkBoutique` now fails if a paying customer has no contact.
**Category**: seed · customers · `packages/database/src/seed/helpers.ts`

## Frontend — every new post fell into "Couldn't load your website"

**Problem**: Writing a new post, the editor turned into the route's error
page ("Couldn't load your website") about 2.5 seconds after typing stopped.
Opening New post from the posts list did the same. Reloading the page
brought the post back. Found while filming the demo videos.
**Root cause**: The first autosave of a new post `router.replace`s to the
post's own address (`components/sites/post-editor.tsx`), and the remount has
Tiptap's `useEditor` destroy its editor and create another. `EditorSurface`'s
sync effect in `components/sites/rich-text-editor.tsx` reconnected first,
still holding the destroyed editor, and called `editor.commands.setContent`.
Tiptap's `destroy()` sets `commandManager` to null, so the `commands` getter
threw `Cannot read properties of null (reading 'commands')`. The product
description editor had hit the same thing in its sheet and was fixed there
(entry above), but the fix never reached the shared rich-text editor.
**Fix**: The sync effect and the HTML toggle skip a destroyed editor, and the
surface is keyed by editor instance, so the new editor gets a fresh surface
and `useEditorState` store. `editorKey` moved to `lib/tiptap/editor-key.ts`
so both editors share it.
**Rule**: Any effect or handler that touches a Tiptap editor checks
`editor.isDestroyed` first, and a surface built around one editor is keyed
by `editorKey(editor)`. Pinned by `e2e/tests/post-editor.spec.ts`.
**Category**: frontend · Tiptap · `apps/app.saroh.in/components/sites/rich-text-editor.tsx`

## Frontend — a hero switched to Split never saved

**Problem**: In the site editor, choosing the "Split" look for a starter
site's hero and pasting a photo left the hero "Not finished yet, so not
saved" with every field filled, and Publish stayed disabled. Found while
filming the demo videos.
**Root cause**: Choosing a look lifts a section to the newest contract
(`withVariant`, `section-fields/variant-field.tsx`), but only the version
number moved. A starter hero is v1, its button `{ label, href }`; v2 wants
`cta.action`, so the lifted hero failed its contract on the button and the
editor held it back with the generic message. Split also needs an image,
which made it look like an image problem.
**Fix**: `liftToLatest` (`packages/block-contract/src/section-contract.ts`)
moves the content with the version: a hero's or cta block's `href` button
becomes a `url` action, a v1 gallery's `layout` becomes its variant.
`withVariant` uses it.
**Rule**: Never bump `contractVersion` without lifting the content to that
version — `liftToLatest` is the one place that does it. Pinned by
`lift-to-latest.test.ts` and `variant-field.test.ts`.
**Category**: frontend · site editor · `packages/block-contract/src/section-contract.ts`

## Frontend — blocks squeezed in the editor's phone and tablet preview

**Problem**: At phone width in the site editor, a testimonials card wrapped
one word to a line; features, galleries and contact grids were as cramped.
The live site on a phone was fine.
**Root cause**: The device preview was a narrower `div` in a desktop-wide
window, and the site blocks lay out with viewport breakpoints (`sm:`,
`lg:`), which read the window: three columns inside 375px.
**Fix**: At phone and tablet width the canvas renders the page into a
same-origin iframe through a portal (`components/sites/editor/device-frame.tsx`),
so the breakpoints read the frame. One renderer and React tree; the editor's
stylesheets and root classes are mirrored in, keys are re-sent to the
editor's window, and canvas lookups go through `queryCanvas`.
**Rule**: Code that searches the canvas for a block uses `queryCanvas`, and
code that looks up an element by id from a click uses the click target's
`ownerDocument` — at phone or tablet width the page is in another document.
**Category**: frontend · site editor · `apps/app.saroh.in/components/sites/editor/device-frame.tsx`

## Frontend — empty and off states unreadable in dark

**Problem**: In dark mode the line under "No invoices from Saroh yet" (and
every `EmptyState`, `CapabilityOffState` and `PermissionDeniedState`
description and note) read at about 2:1 — axe `color-contrast`, found
checking Plan and billing (U14) in dark.
**Root cause**: `StateCard` set its description and note in `text-neutral-600`,
Ink 600, a light-mode cut with no dark value. The `a11y.spec.ts` audit runs
light only, so nothing caught it.
**Fix**: `dark:text-muted-foreground` beside it, as the `neutral` Badge
already does (`packages/ui/src/components/ui/data-state.tsx`).
**Rule**: A raw ramp step (`text-neutral-600`) on text needs its dark pair;
prefer a semantic token. Check a screen's empty and failed states in dark,
not only its full one (`saroh-four-scenes`).
**Category**: frontend · design system · `packages/ui/src/components/ui/data-state.tsx`

## Frontend — the calendar's layout switch was 29px tall on a phone

**Symptom**: CI's phone `four-scenes` touch-target spec failed on Bookings with
"Day by person" and "Agenda" at 29px, on a batch that did not touch Bookings.
**Root cause**: The layout radios (`calendar-screen.tsx`) were sized only by
`py-[5px]`, with no `coarse:` height. The spec checks every control on the
page, so the miss sat in `development` until a run reached it.
**Fix**: `coarse:min-h-11` on each radio.
**Rule**: Every hand-rolled button carries a `coarse:` height of 44px
(`coarse:h-11`, `coarse:min-h-11` or `coarse:size-11`); the phone touch-target
spec is the check.
**Category**: frontend · touch targets · `e2e/tests/four-scenes.spec.ts`

## E2E — the touch-target spec passed locally on a page it never measured

**Symptom**: CI's phone `four-scenes` touch-target spec failed on the calendar's
29px layout switch (PR #783) while `pnpm prepush --all` had passed the same
spec on the same commit, in 0.3s against CI's 1.8s.
**Root cause**: The spec measured every button straight after `page.goto`,
before the calendar had arrived. Locally the page was measured with no
calendar on it, so nothing was undersized; on CI's slower runner the
calendar had already rendered. Proved by removing the fix: with a guard
waiting for the calendar, the local run fails exactly as CI did.
**Fix**: The spec waits for the calendar's "Layout" radiogroup before it
measures (`e2e/tests/four-scenes.spec.ts`).
**Rule**: A spec that measures or scans a page ("every button", "no
undersized control", axe) first asserts that the thing it is about is
visible. A scan of a page that hasn't arrived passes vacuously.
**Sweep (4 Oct)**: the same hole was in 11 more specs (a11y's sixteen
screens, four-scenes' viewport/overlap/tab-bar scenes, phone-reflow,
orders-list, business-settings, calendar-week, invoices-without-payments,
order-detail, site-account, site-review, marketing). Each now waits for its
own landmark. Waiting found one more real bug at once: the calendar's two
rule links overlapping on a phone.
**Category**: e2e · flaky-by-timing · `e2e/tests/four-scenes.spec.ts`

## Release — the waitlist dropped every join for two days, unseen

**Symptom**: Production's waitlist had 0 entries on 5 Oct, two days after
Gate W put the form live. The API log showed one join ever reaching it.
**Root cause**: The Vercel project for saroh.in had no environment
variables at all. Gate W's runbook step ("`API_URL` and `SITE_RELAY_SECRET`
on Vercel `web`") was never done, and `/api/waitlist` answers
`NOT_CONFIGURED` without `API_URL` — a 500 the visitor saw as an error,
logged only on Vercel. Nothing failed loudly: `API_URL` is optional in
`env.ts` so previews can build.
**Fix**: Both variables set on Vercel Production (the secret piped from the
API container, never printed), production redeployed, a join confirmed in
the database. `next.config.js` now refuses to build a Vercel production
deployment without `API_URL`.
**Rule**: A runbook step that sets a production variable is checked on
production before the release is called done — the variable's name in the
container or project, and the path it feeds (a request that writes
nothing). A variable that a production feature cannot work without fails
the production build when missing.
**Category**: release · env · `apps/saroh.in/next.config.js`

## Analytics — GA's "visitors" were our own browser tests

**Symptom**: GA showed ~1,000 users in 28 days, ~800 from the US, split
almost evenly Windows/Android and desktop/mobile, nearly all Chrome.
**Root cause**: The GA tag was hard-coded into saroh.in's root layout and
loaded everywhere: local dev, `prepush` and CI browser runs, Vercel
previews. The `desk` project emulates Desktop Chrome (a Windows user agent)
and `phone` a Pixel 7 (Android); CI runs on GitHub's US runners.
**Fix**: The measurement id is `NEXT_PUBLIC_GA_MEASUREMENT_ID`, set on
Vercel Production only, and `lib/ga.ts` loads GA only when `VERCEL_ENV` is
`production` as well — a local `.env` with the id still loads nothing. The
marketing spec fails if any page requests googletagmanager.
**Rule**: Third-party analytics load only on the production deployment,
never by default; a browser spec proves no page loads them under test.
**Category**: analytics · `apps/saroh.in/lib/ga.ts`, `e2e/tests/marketing.spec.ts`

## Bookings — short bookings too small to tap, double bookings on top of each other

**Symptom**: On a weekday the phone touch-target and overlap specs failed on
`/bookings`: a 45-minute booking 36px tall, drawn over another booking of the
same person at the same time. On a weekend the specs passed.
**Root cause**: The day view drew 0.8px a minute everywhere, so anything
under 55 minutes was under 44px on a phone, and every booking of a person
was placed full width, so overlapping ones covered each other. The seeded
day has no short or overlapping booking; on a weekday another spec's own
booking lands on the same day and person, which is what exposed both.
**Fix**: On a touch screen the day view draws 1.6px a minute (`--ppm`), a
booking is at least 44px tall, and overlapping bookings sit side by side
(`lib/services/diary-lanes.ts`, counting a short booking at its drawn
length so it never covers the next). The closed-hours click works out the
minute from the column's height, at any scale.
**Rule**: A timeline that draws time as height sets its scale for the
pointer it's on, and lays out overlaps; a spec that passes only on the
seed's own day isn't evidence.
**Category**: frontend · bookings · `apps/app.saroh.in/components/bookings/calendar/day-by-person.tsx`

## Config — production fallbacks across the repo, and Cashfree always live

**Symptom**: After the waitlist's missing `API_URL`, a scan of the repo
(5 Oct) found about twenty `?? "https://api.saroh.in"`-style fallbacks across
the Next apps, the API emailing `https://saroh.app` and `https://app.saroh.in`
links from any non-development host when `RENDERER_URL`/`APP_URL` were
unset, and Cashfree's host and browser drop-in fixed to production, so
nothing could run against its sandbox. No secrets were committed.
**Root cause**: Every address variable was optional with a production
default, and the "deployed" switch was `NODE_ENV`, which is `production` on
every Vercel build and every non-local API.
**Fix**: plan `docs/plans/2026-10-05-001-fix-env-config-plan.md`: the API
requires `RENDERER_URL`, `APP_URL` and `EMAIL_FROM` in production; every
Vercel app's production build names and refuses missing addresses; one
resolver per address; `CASHFREE_ENV` on the API, sent to the browser as the
checkout's `mode`.
**Rule**: `docs/patterns/devops-environments-and-flags.md` → "A missing
production variable fails loudly".
**Category**: config · env · `apps/*/next.config.*`, `apps/api.saroh.in/src/env.ts`

## Storage — a presigned upload accepted any content type

**Symptom**: Setting up R2 (5 Oct), a PUT to a presigned "image/png" upload
URL sent as `text/html` was stored, and `media.saroh.io` served it as
`text/html`: anyone signed in to a workspace could host a page on the media
domain. Production had no uploads yet.
**Root cause**: `getSignedUrl` signs `Content-Length` but leaves
`Content-Type` out of a presigned PUT's signature unless it is named in
`signableHeaders`; the adapter's comment said both were signed, and its test
used a fake presigner, so nothing checked what the real signature covered.
**Fix**: the R2 adapter signs `content-type`; R2 now refuses another type,
or none, with 403. A test signs for real and reads `X-Amz-SignedHeaders`.
**Rule**: `docs/patterns/backend-integrations.md` → "Media storage".
**Category**: security · storage · `packages/object-storage/src/r2-adapter.ts`

## Tooling — the local gate oversubscribed the laptop and timed out

**Symptom**: `pnpm prepush --all` failed vitest on a demo-seed test ("Test
timed out in 120000ms") that passed alone; the same morning `prisma
generate` hit a bus error and a Jest worker segfaulted, each passing on a
re-run. Under the gate vitest took 138s; alone, 20s.
**Root cause**: The static burst starts lint, typecheck, Jest and every
package's Vitest at once beside five production Next builds for the browser
run, and Jest and Vitest each start a worker per core: several times the
12 cores, near the 24 GB of memory. Integration then ran on one database
because the local gate set `PREPUSH_INT_DBS=1`, though this Postgres trusts
local connections.
**Fix**: the gate caps turbo concurrency, Jest and Vitest workers, and runs
the database package's seed tests as their own `seeds` step after the burst;
the local run uses three integration databases; local Postgres has
`max_locks_per_transaction = 256`.
**Rule**: `docs/patterns/devops-tooling-and-deploy.md` → "Capped workers in
the static burst".
**Category**: tooling · gate · `scripts/prepush.sh`

## Invoices — a treatment's balance printed today's seller, not its deposit's

**Symptom**: a treatment's balance invoice, raised when the rest was paid
after a deposit, printed the business's address, GSTIN and state as they
were that day. A business that moved or re-registered between the two got
a balance that disagreed with its deposit, and its place of supply and
CGST + SGST vs IGST split were worked out afresh against the new state.
**Root cause**: `ensureTreatmentBalanceInvoice` built the paper with
`buildManualInvoice` from `loadTaxProfile`, patching only `registered` and
(in DEC-082) the name, legal name and email from the deposit. ADR-008 says
a correction takes its original's seller; the desk's balance, credit notes
and supplementary invoices already did, through `buildCorrection`. Each
frozen field added since was patched in one at a time, and the rest missed.
**Fix**: the balance is built with `buildCorrection` from the deposit's
row, so every frozen seller field, the place of supply and the tax type
come from the deposit. Unit specs mock a settings change; `visits.db.spec`
changes the profile between deposit and balance.
**Rule**: `docs/patterns/backend-billing-and-classes.md` → "Issued paper
never changes"; ADR-008 → "A balance after a deposit".
**Category**: invoices · GST · `apps/api.saroh.in/src/modules/invoices/order-invoicing.ts`

## E2E — phone specs passed while tables hid 200–280px sideways

**Symptom**: The Phone Tables audit (5 Oct, T10) found Stock, the product
page's tabs and a customer's orders hiding 200–280px of columns — Can sell,
Status — on a 390px phone, while every phone spec's "no sideways scroll"
check passed on the same screens.
**Root cause**: The specs measured the PAGE (`documentElement.scrollWidth
<= innerWidth`). A 600px table inside an `overflow-x-auto` card keeps the
page exactly the screen's width, so the check passed on the very bug. Nor
did anything on screen say there was more: a phone draws no scrollbar.
**Fix**: `e2e/fixtures/hidden-sideways.ts` — `hiddenSideways(page, allow)`
lists every element inside `main` that clips or scrolls content wider than
itself, and `expectNothingHiddenSideways(page)` polls it to empty. Scrollers
that mean to scroll are allowed by default: `ScrollX` (`@saroh/ui/scroll-x`,
marked `data-scroll-x`, which fades the side with more and hints "Swipe for
more →" once), tab strips (`role=tablist`) and calendar grids
(`role=grid`). DataView also stopped flashing its table on a phone before
hydration (T8): the server draws the table and the list behind a 760px
media rule and the client keeps the one in use.
**Rule**: On a phone nothing hides sideways
(`docs/patterns/frontend-verification.md`). A phone spec that checks the
page fits also calls `expectNothingHiddenSideways`.
**Category**: e2e · layout · `e2e/fixtures/hidden-sideways.ts`

## Link preview — a public tool that emails stranger-supplied text is a relay

**Symptom**: A security review of the link preview tool (5 Oct, before
release) found its email gate could send any text to any inbox from
Saroh's address: the report quoted the checked page's title, description,
site name, picture address and tags, and named its domain in the subject.
Anyone could host a page saying what they liked, type a stranger's email,
and have Saroh deliver it — and tick "Also send me Saroh news" on their
behalf. The caps on it were in one process's memory, the API took calls
without saroh.in's relay, the checked address rode in a logged query
string, and DNS for a stranger's name ran on libuv's four-thread pool
(`dns.lookup`), where a never-answering nameserver could stall SMTP,
database connects, zlib and crypto for every user.
**Root cause**: The email was designed as "the report, mailed", without
asking who chooses its words; and the tool was built like an internal
endpoint (in-memory limits, GET, the system resolver) though anyone on the
internet drives it.
**Fix**: `report-email.ts` writes our words only: a fixed subject, the
score, fix titles from a fixed list, size advice and one link back to the
tool. No consent is asked or stored (`newsConsent` false). Both caps (3 a
UTC day per address, 300 a day in all) are counted in `WaitlistSignup`.
Both routes need the signed relay (`SiteRelayGuard`), the check is a POST,
`redactUrl` drops `/public/tools/` query strings, and the stored link is
origin and path. DNS goes over c-ares (`dns.promises.Resolver`, 1.5 s, one
try) and at most 8 checks run at once (`busy` past that).
**Rule**: `docs/patterns/backend-integrations.md` — "An email a stranger can
trigger carries only our words".
**Category**: security · email · `apps/api.saroh.in/src/modules/link-preview/`

## Layout — a phone zoomed out on text it never showed

**Symptom**: On the batch-2026-10-05-5 gate, a customer's Orders tab
measured `innerWidth` 557 at a 375px phone, and New invoice's "Issue with
pay link" could not be clicked on a Pixel 7: each try hit another element
(the quantity box, the h1). Neither failed alone on a fresh seed.
**Root cause**: Two widths no one could see. (1) An order card's
`sr-only` ", order #1042" sits inside the truncated title link, but it is
`position: absolute` and its containing block was the card's `li`
(`relative`), so the link's `overflow: hidden` never clipped it: placed
after a long title, it widened the page by 180px. (2) New invoice's left
column was a `grid` with an implicit `auto` track, whose least width is
its widest item's min-content — the contact picker's one-line
"name · email". A parallel spec's 60-character email, first in the list,
made it 1089px; the phone zoomed out and Playwright's clicks landed short.
**Fix**: `OrderCardFrame` wraps the title in a `relative` span, so the
truncated link clips its screen-reader words; the invoice form's column is
`grid-cols-[minmax(0,1fr)]`.
**Rule**: An `sr-only` inside truncated text needs a positioned ancestor
inside the clip; a `grid` that holds one-line, truncating content names
its track `minmax(0,1fr)` (`min-w-0` on the grid itself is not enough).
**Category**: layout · phone · `components/commerce/orders/order-row.tsx`,
`components/invoices/invoice-form.tsx`

## Shop checkout — the bag's name and phone were asked for twice, and lost

**Symptom**: a customer who typed their name and phone in the bag was asked
for the phone again in Razorpay's window, and their account's "My details"
said "Add your name" after the order. Found filming the checkout demo.
**Root cause**: `CheckoutPay` built the window's prefill from the signed-in
customer only (a first sign-in has no name, and never a phone), dropping the
bag's delivery address. On the API, `createCheckoutOrder` never named the
account's contact, though a first booking does (`accountContactInTx`).
**Fix**: the bag hands its delivery to `CheckoutPay`, whose prefill falls
back to its name and phone (digits only). The checkout names an unnamed
contact from the delivery name, through `resolveContact`, and keeps a name
it has. `shop.test.tsx` and `public-checkout.db.spec.ts` cover both.
**Rule**: what a customer typed once is never asked for again in the same
flow; a signed-in flow fills the contact's empty name, as bookings do.
**Category**: shop · checkout · `packages/site-blocks/src/shop/checkout-sheet.tsx`,
`apps/api.saroh.in/src/modules/orders/checkout-order.ts`

## Discounts — an empty percentage said only "Validation failed"

**Symptom**: saving a discount code with the percentage (or amount) empty
showed a toast reading "Validation failed", with nothing under the field.
**Root cause**: the form's schema took any string for `percent` and
`amount`; the API's DTO refused it with class-validator, whose array of
messages the exceptions filter sends as the bare "Validation failed" with no
`field`, so the form could only toast it.
**Fix**: `lib/discounts/value.ts` checks the chosen kind's value with the
API's rules, and the form's `superRefine` puts the problem under its field.
**Rule**: `docs/patterns/frontend-forms.md` → "The schema checks what the API's DTO
checks".
**Category**: discounts · forms · `apps/app.saroh.in/components/stores/discount-form.tsx`

## Orders — a counter-paid order edited up asked for its whole new total

**Symptom**: an order paid in cash at the counter, edited to cost more, asked
for its whole new total online instead of the difference; on a plan without
online payments the edit said "the money didn't settle" and nothing could
record the difference by hand (audit, 6 Oct 2026).
**Root cause**: the edit worked out what was paid from SUCCEEDED payment
intents only. A counter payment (`takeCounterPaymentInTx`, "Record as paid")
writes no intent and kept no amount, so `kept` was 0. The read had papered
over the same gap with "paid by hand: nothing is due".
**Fix**: `Order.paidByHand` keeps what was taken outside Saroh;
`orders/hand-payments.ts` counts it beside online payments for the edit, the
read, the list row and the pay link (0 on an older order paid by hand reads
as its total). With no way online (`orders/order-online.ts`) nothing is
tried, and "Record payment" (`POST orders/:id/record-payment`) settles the
difference and its supplementary invoice. Edited down, the till gives back
what was paid by hand. `order-kitchen.service.spec.ts` ("the difference after
an edit…") and `order-difference.db.spec.ts` cover it.
**Rule**: "what the order was paid" is every payment it received — online
and recorded by hand — read through `hand-payments.ts`, never intents alone.
**Category**: orders · money · `apps/api.saroh.in/src/modules/orders/order-kitchen.service.ts`

## Seeds — the clinic's 70-day sweep timed out on CI, not locally

**Symptom**: PR #825's unit job failed twice on `clinic.test.ts` ("keeps
every booking, bill and state, 70 days running"): 123s and 125s against a
120s limit. The same test took 16s in `pnpm prepush`.
**Root cause**: CI's unit job runs `turbo run test` across every affected
package at once on a small runner, so the CPU-bound sweep (490 seeds) runs
about 8 times slower than on a laptop. The database package's tests only run
on CI when that package changes, so the seed's growth since the limit was set
(E9's treatment orders) went unseen until a migration landed.
**Fix**: the sweep's limit is 300s, with the reason beside it.
**Rule**: a CPU-bound test's timeout gets at least 8 times its local time;
don't set it just above what a laptop takes.
**Category**: seeds · CI · `packages/database/src/seed/showcase/clinic.test.ts`

## Gate — every integration spec failed after merging a schema change

**Symptom**: after merging a unit that added `BookingRules.bookingPayment`,
`pnpm prepush --all` failed nearly every int and int-rls shard with
`PrismaClientValidationError` on the new field. Lint, types and the browser
specs passed.
**Root cause**: `@saroh/database`'s build runs `prisma generate`, but turbo
caches only `dist/**`. The unit's worktree had built the same inputs, so the
batch's build was a cache hit: `dist` was restored and the Prisma client in
`node_modules` stayed the old one.
**Fix**: the gate's int-build step runs `prisma generate` before the turbo
build, every time (about a second).
**Rule**: anything generated outside a task's turbo `outputs` must be
regenerated before it is used; a cache hit won't do it.
**Category**: gate · Prisma · `scripts/prepush.sh` (int-build)

## Tests — a db spec passed in every local gate and failed in CI on PAYMENTS_ENC_KEY

**Symptom**: `plan-limits.db.spec.ts` ("integrations … refuses a new
connection past the cap") passed in every `pnpm prepush --int`/`--all` and
failed in CI's integration shard with "PAYMENTS_ENC_KEY is not set".
**Root cause**: connecting a provider encrypts its credentials. The local gate
exports a test `PAYMENTS_ENC_KEY` for every step (`scripts/prepush.sh`); CI's
integration job sets none. Specs that connect providers mock `../../env` with
the test key; this one read the real env, so it only worked locally.
**Fix**: the spec mocks `../../env`, keeping the real values and adding the
test key, as the payments specs do.
**Rule**: a db spec that encrypts or connects a provider brings its own test
key (mock `../../env`); never rely on the gate's exported one. Check by running
it with `env -u PAYMENTS_ENC_KEY`.
**Category**: tests · CI vs local gate

## Plans & modules — an empty instance could never get its first pricing

**Symptom**: on an instance with nothing published (dev, 6 Oct), the console's
Plans & modules page said "Change anything below to start a draft" with
nothing below it; the first catalogue had to go in through the API. Once a
draft existed, Review & publish blocked it with "Nothing differs from the live
version".
**Root cause**: every edit cloned the live catalogue (`draft-store.tsx`, `if
(!base) return`), and the publish check counted changes against live, which
are always zero when nothing is live. Every test fixture had a live version,
so neither path was ever drawn.
**Fix**: a first-run screen (starter catalogue or blank) through the store's
`start`, and "first version" wording with publishing allowed when nothing is
live. Tests in `plans-shell.test.tsx` and `tab-publish.test.tsx` start from
no live version.
**Rule**: a screen that edits "the live thing" needs a test with no live
thing; an empty instance is a real state, not an edge case.
**Category**: admin console · empty states
**Symptom**: A security review of the link preview tool (5 Oct, before
release) found its email gate could send any text to any inbox from
Saroh's address: the report quoted the checked page's title, description,
site name, picture address and tags, and named its domain in the subject.
Anyone could host a page saying what they liked, type a stranger's email,
and have Saroh deliver it — and tick "Also send me Saroh news" on their
behalf. The caps on it were in one process's memory, the API took calls
without saroh.in's relay, the checked address rode in a logged query
string, and DNS for a stranger's name ran on libuv's four-thread pool
(`dns.lookup`), where a never-answering nameserver could stall SMTP,
database connects, zlib and crypto for every user.
**Root cause**: The email was designed as "the report, mailed", without
asking who chooses its words; and the tool was built like an internal
endpoint (in-memory limits, GET, the system resolver) though anyone on the
internet drives it.
**Fix**: `report-email.ts` writes our words only: a fixed subject, the
score, fix titles from a fixed list, size advice and one link back to the
tool. No consent is asked or stored (`newsConsent` false). Both caps (3 a
UTC day per address, 300 a day in all) are counted in `WaitlistSignup`.
Both routes need the signed relay (`SiteRelayGuard`), the check is a POST,
`redactUrl` drops `/public/tools/` query strings, and the stored link is
origin and path. DNS goes over c-ares (`dns.promises.Resolver`, 1.5 s, one
try) and at most 8 checks run at once (`busy` past that).
**Rule**: `docs/patterns/backend-integrations.md` — "An email a stranger can
trigger carries only our words".
**Category**: security · email · `apps/api.saroh.in/src/modules/link-preview/`

## Layout — a phone zoomed out on text it never showed

**Symptom**: On the batch-2026-10-05-5 gate, a customer's Orders tab
measured `innerWidth` 557 at a 375px phone, and New invoice's "Issue with
pay link" could not be clicked on a Pixel 7: each try hit another element
(the quantity box, the h1). Neither failed alone on a fresh seed.
**Root cause**: Two widths no one could see. (1) An order card's
`sr-only` ", order #1042" sits inside the truncated title link, but it is
`position: absolute` and its containing block was the card's `li`
(`relative`), so the link's `overflow: hidden` never clipped it: placed
after a long title, it widened the page by 180px. (2) New invoice's left
column was a `grid` with an implicit `auto` track, whose least width is
its widest item's min-content — the contact picker's one-line
"name · email". A parallel spec's 60-character email, first in the list,
made it 1089px; the phone zoomed out and Playwright's clicks landed short.
**Fix**: `OrderCardFrame` wraps the title in a `relative` span, so the
truncated link clips its screen-reader words; the invoice form's column is
`grid-cols-[minmax(0,1fr)]`.
**Rule**: An `sr-only` inside truncated text needs a positioned ancestor
inside the clip; a `grid` that holds one-line, truncating content names
its track `minmax(0,1fr)` (`min-w-0` on the grid itself is not enough).
**Category**: layout · phone · `components/commerce/orders/order-row.tsx`,
`components/invoices/invoice-form.tsx`

## Email — nodemailer says CONN for every timeout, whatever the stage

**Symptom** (U1 review, 6 Oct; the first fix was wrong too, caught by the
branch's code review the same day): the Saroh business sender has to tell
"failed, safe to retry" from "unknown, may have gone, never retry". It first
classed a send as unknown when the error's `command` started with `DATA`;
nodemailer never produces that for a lost connection. The first fix then
read the stage from `responseCode` 354, as if nodemailer attached the last
reply to a dropped connection. It doesn't: a drop after "354" arrived as
`ECONNECTION` (or `ESOCKET`) with no `responseCode`, was classed `failed`
and retried, and the customer could be emailed twice.
**Root cause**: both rules were written from the error shape we expected.
In nodemailer 10.0.10 (`dist/cjs/smtp-connection/index.js`) every drop and
inactivity timeout is `command: 'CONN'`, and `_onClose` passes on only the
unparsed `_remainder` — a reply already handled (the 354) is never on the
error. So the stage cannot be read from the error at all: a drop after 354
and a drop during EHLO look the same.
**Fix**: `outcomeOfError` classes by what can be known. A 4xx/5xx
`responseCode` is `failed`. Errors that only happen before the hand-over
are `failed`: `EAUTH`, `EDNS`, `ETLS`, `ECONNREFUSED`/`ENOTFOUND` (which
nodemailer re-tags `ESOCKET`, keeping Node's `syscall: 'connect'` or
`'getaddrinfo'`), and the "Connection timeout" and "Greeting never
received" timeouts. Any other drop with no server reply (`ECONNECTION`,
`ESOCKET`, the mid-session "Timeout") is `unknown` and never retried. The
spec drives a real nodemailer session against a stub server on loopback
that closes after "354", so the shape is nodemailer's, not ours.
**Rule**: Classify a library's errors from its source, and test against the
library itself (a stub server is minutes of work), not a hand-made object.
When the stage can't be known, a send that may have gone is never retried.
**Category**: email · `modules/communications/providers/saroh-email.sender.ts`

## Readiness — a step the plan can't let the business finish is not "setup left"

**Symptom** (UX audit, 7 Oct, UX-006/017/019): on Free, Home's Needs you,
Settings › Modules ("Finish setup"), the Turn on sheet ("Connect Razorpay or
Cashfree now", pre-selected), its toast, every Connect on Providers, the
Providers tab note and Profile all sent the owner to connect a payment or
email provider. The API refused the connect correctly, but only after the
whole key form was typed. Home and Settings also counted different steps
("1 of 2" against "2 of 5"), Settings counting a logo and a pipeline as
payment readiness.
**Root cause**: readiness was worked out from the data alone (no provider →
SETUP_REQUIRED) while the plan's say (`payments`, `integrations`, DEC-091)
was only asked by the write. And Settings added its nudges to the count.
**Fix**: the PAYMENTS readiness adapter reads the plan first: no provider on
a plan without online payments is ACTIVE (offline Payments), with no
blocker, since a blocker on an ACTIVE module would shut its routes
(`ModuleEnforcementGuard`). Home skips "connect a messaging provider" where
`integrations` has no room. The app reads the plan once per screen
(`connectLocksOf`, `ownAccountsRoom`) and says "Comes with ‹plan› · See
plans" in place of Connect, before any form. Provider connect asks the plan
before the business details. Settings counts exactly Home's steps; its
nudges are "Make it yours", never counted. On a plan without online
payments, How to pay us is the counted step.
**Rule**: anything that offers an action asks the same plan check the
write does, up front. A step the plan holds back is said beside the steps,
never counted, never a Connect.
**Category**: plans · `capabilities/readiness/module-readiness.registry.ts`, `app.saroh.in/lib/providers/connect-lock.ts`, `lib/settings/ready.ts`

## React — JSX text split across lines can hydrate differently

**Symptom** (UX audit, 7 Oct, UX-086): Settings › Business (and Hours,
the same page) logged a hydration mismatch in `PayPreview`: the server's
text ended `asked you to.”` and the client's had trailing spaces.
**Root cause**: a sentence written as JSX text across several lines, with
an interpolation and HTML entities (`&ldquo;`, `&apos;`), was collapsed
differently by the two renders under dev.
**Fix**: the sentence is one template string in a single `{…}` expression;
the component test asserts the exact text.
**Rule**: a sentence with an interpolation in it is one string expression,
not JSX text wrapped over lines.
**Category**: react · `components/organizations/pay-instructions-section.tsx`

### Next's dev server logged provider keys and sign-in codes from server actions

**Symptom**: during the 7 Oct local UX audit, the stack log held the Razorpay and email API keys typed into Settings › Providers, plus sign-in codes.
**Cause**: Next 16 defaults `logging.serverFunctions` to true. In development (`NODE_ENV === 'development'` only; production never logs them) every server action's arguments go to the terminal, and a dev log captures them.
**Fix**: `logging: { serverFunctions: false }` in the Next config of every app whose server actions carry a secret (app, admin, accounts, saroh.app). Local logs that already held keys were scrubbed.
**Rule**: A server action that takes a credential or code must not rely on logs staying private. Turn off dev argument logging in any app that has one, and never treat a dev log as safe to share.
**Category**: security · `apps/*/next.config.*`

## Time zones — server-rendered times read UTC for a business that never set its zone

**Symptom** (UX audit, 7 Oct; #836): Order Detail said "Today, 04:28" on a
full load and 09:58 after a client navigation; the site editor said "In
review … 04:39 UTC" and "Last published 04:24 UTC"; the console showed the
business's time zone as "Not set".
**Root cause**: two halves. A business set up with no profile fields had no
`BusinessProfile`, and setup never stored a zone, so most businesses had
none. And the app had no shared way to write a time in the business's
zone: `ViewerDate` renders the server's UTC first and corrects in the
browser, and the site editor's `exactDate` pinned UTC on purpose to dodge
hydration mismatches.
**Fix**: setup always stores a zone (the country's when it keeps one, else
the browser's, else India's; `organizations/business-zone.ts`), and
`20261029153000_business_time_zone_backfill` gives every existing business
the zone its readers already fell back to, never overwriting one. `GET
/organizations` carries `timeZone`; the app shell provides it
(`BusinessZoneProvider`), and `BusinessDate` / `useBusinessZone` /
`activeBusinessZone()` write times in it, so server and browser agree from
the first paint. `invoiceZone` (#836) is the same rule (`businessZone`).
**Rule**: A time a business reads about its own work (an order, a version,
a review) is written in the business's zone, never the viewer's or the
server's: `BusinessDate`, or `useBusinessZone()` for a string. Pinning UTC
avoids a hydration mismatch by being wrong for everyone.
**Category**: dates · `app.saroh.in/components/shared/business-zone.tsx`

## Team — a custom role was lost when the invitation was accepted (UX-004)

**Problem**: Someone invited as "Front desk" joined as a Member: no New
booking, no order changes, and Roles said "Front desk · 0 people". The
invitation row read `role=front-desk ACCEPTED`; the membership `MEMBER`.
**Root cause**: `accept` stored `toRole(invitation.role)`, the helper that
narrows a stored key to the four built-ins for display. Every unit test
mocked Prisma and checked a Reviewer invite, so nothing ran invite → accept →
resolve with a role the business made.
**Fix**: Accept stores the invited key when that role still exists in the
business (MEMBER when it was removed since); migration
`20261029141100_invited_custom_role` puts back the memberships the old accept
dropped, only where nobody changed the role since.
`invite-custom-role.db.spec.ts` runs the whole path and then asks the booking
and order services what the role may do.
**Category**: roles · rule in `docs/patterns/backend-auth-and-access.md`
(invitations). `toRole` is for the response's `role` field only — never for
what is written.

## Payments — fake provider keys show CONNECTED; Pay then 500s and nobody is told (UX-012)

**Problem**: An audit connected made-up Razorpay and Resend keys and both
came back 201 CONNECTED. A customer pressing Pay got "can't take payment
online right now", the API logged an unhandled 500
(`Razorpay order creation failed (HTTP 401)`), and the business saw a green
badge and heard nothing.
**Root cause**: Connecting only sealed the keys; nothing asked the provider.
At checkout the adapter's plain `Error` reached the global filter as a 500,
and no code read a 401 as "these keys stopped working".
**Fix**: An authenticated read on connect refuses keys with a field error;
a 401/403 on a live call throws `ProviderKeysRefusedError`, which marks the
connection `attention: KEYS_REFUSED` and queues the team's alert once; a
failed provider order is a deliberate 503 in the customer's words. Tests in
`common/providers/provider-key-checks.spec.ts`, `payments.service.spec.ts`
and `message-send.handler.spec.ts`.
**Category**: integrations · rule in `docs/patterns/backend-integrations.md` ("Keys are checked before they are kept, and watched after")

## Renderer — an unknown page on a merchant's site answered 200 (UX-071)

**Problem**: `/news/anything` on a live site showed the not-found page, but the
response was `200` — a soft 404 that search engines and uptime checks read as
a real page.
**Root cause**: `apps/saroh.app/app/[domain]/loading.tsx` wrapped every page of
a site in a Suspense boundary, so the response started streaming (status and
headers sent) before the page ran `notFound()`. Next can't change the status
after that; it only adds a `noindex` tag. The middleware already worked around
it for `/account`.
**Fix**: The segment loading state went. A site's pages render fully before
the first byte, so `notFound()` (unknown page, post or product) answers 404.
`e2e/tests/site-not-found.spec.ts` pins it. Don't put a `loading.tsx`, or a
`<Suspense>` around `children`, above a page that can 404.
**Category**: renderer · Next streaming

### Two migrations with one timestamp

**Symptom**: on 7 Oct two parallel units in one batch each added a `20261029153000_*` migration. An older pair (`20261024100000_*`) was already on development unnoticed.
**Cause**: unit agents pick timestamps on their own, and nothing compared them. Prisma replays folders in name order, so two folders with one timestamp run in an order nobody chose.
**Fix**: renamed the unapplied one (`20261029160000_billing_first_month`). `check:migration-ids` (prepush and CI) fails on any shared timestamp. The applied 24 Oct pair is allowlisted, because a migration that has run can't be renamed.
**Rule**: before merging parallel units, the orchestrator runs `check:migration-ids`. A clash is fixed by renaming the migration that hasn't reached any database.
**Category**: database · `scripts/check-migration-ids.mjs`

## Notifications — the audit saw no booking confirmation, order notice or review alert (UX-041–043)

**Problem**: The 7 Oct audit found no booking confirmation in any log, no
"order placed" message in the customer's thread, no email to the owner for
a web order, nothing for review events or a plan change, and "You've
reached your 1 websites on Free" on day one.
**Root cause**: Several. Booking notices did work: every `booking.notify`
wrote its thread message (the audit database had 24); nothing was emailed
because the business had no provider and `SAROH_BUSINESS_EMAIL` is off by
default, so there was no log line to find. "Order placed" was never a
notice kind. Team alert email went only through the business's own
provider with New order off by default, so a Free business (which can't
connect one, DEC-091) could never hear of a web order. Review writes and
plan overrides queued nothing. A total cap of one was crossed by setup, and
limit notices were never taken back when the count fell.
**Fix**: `ORDER_PLACED` through the one `emailRoute`; Saroh's own mail
(after commit) for a web order to owners and admins and for reviewers;
`team.alert` `review`; `plan.change.notice`; `quietAtOne` and
`limit-notice-clear.ts`; `countedWhat` for "1 website". Tests beside each.
**Lesson**: when checking a notice by hand, read `CustomerNotice` and the
thread before the mail log: a missing email is often the route saying no.
**Category**: jobs · rules in `docs/patterns/backend-jobs.md` (Customer
notices, Team alerts, Plan limit notices, Plan change notices)

## Images — one Help screen never loaded in CI, and the retry hung on the same one

**Symptom**: `help.spec.ts` "the article draws its five real screens" failed
twice in a row on PR #845, on phone and then on desk, both times with the
retry too. Each time one shot's `/_next/image?url=…&w=…` request never got a
response (trace status -1 after 15s). The other four loaded in about 0.2s.
Within a run it was the same image and width on both tries (product-5 at
1200 on phone, product-4 at 750 on desk). The test passed in every earlier
PR's CI and 256/256 times locally on a cold image cache.
**Root cause**: not pinned down. CI runs the marketing site with `next
start`, so Next's own image optimizer serves every shot. A request for one
key stalled, and later requests for that key waited on it. On Vercel the
optimizer is separate infrastructure, so it's a CI-stack failure.
**Fix**: Help's shots are captured as WebP at the size they're shown
(≤ ~110 KB), so `help-step.tsx` passes `unoptimized` and they're served as
files. The optimizer only re-encoded them.
**Rule**: An image we capture and compress ourselves doesn't go through
`/_next/image`. If a browser spec waits on an image's `naturalWidth`, a
trace showing one `/_next/image` request with no response points at the
optimizer, not at the page.
**Category**: marketing · `apps/saroh.in/components/help/help-step.tsx`

## Permissions — the permission suite's fake API stopped giving a Member any Orders (DEC-098)

**Symptom**: on batch-2026-10-07-3, `permissions.spec.ts` "a business with
no orders yet is empty" and "a failed Orders read says so" showed Orders'
locked card ("Your role … doesn't include orders"). Sell was also missing
from the Member's rail.
**Root cause**: DEC-098 made the app decide money and orders by the role's
resolved permissions only (`permits()`). A response without `actions` now
permits nothing. The real API always sends `actions`, but the fake API
(`e2e/fixtures/permissions-api.mjs`) sent only `role: "MEMBER"` for its
default scenarios, which the app's old role-name fallback used to fill in.
**Fix**: the fixture sends a built-in Member's permissions (the policy's
read-only floor plus `order:stage`) for any scenario without its own role.
**Rule**: when the app changes which field of an API response it decides
on, update the permission suite's fake API to send what the real API does.
The fake API mirrors the API's answers, not the app's fallbacks.
**Category**: e2e · `e2e/fixtures/permissions-api.mjs`

## Billing — a catalogue version move read as a downgrade to Free (N1)

**Symptom**: after a pricing publish with policy `move`, Settings › Plan and
billing told every business "Your plan changes to Free on 14 Oct". That
included businesses already on Free, and ones on a plan override directly
under "Pro free until 31 Dec 2027".
**Root cause**: the plan view's pending-move note named the move's target
plan and never compared it with the plan the business moves from. A move
publish puts every subscription on the same plan of the new version, so a
Free business's move is Free to Free. An override business's subscription
is on Free underneath, so its move read "changes to Free" beside the
override.
**Fix**: the access read's `pendingMove` carries `fromPlanId`. The plan
view says nothing when only the version changes, lets a live plan override
speak until it ends (its note names where the business lands), and keeps
the authorise prompt, worded for a new price on the same plan.
**Rule**: a version move isn't a plan change. Before saying "your plan
changes", compare the target with the plan the business moves from, and
let a live plan override speak first.
**Category**: billing · `apps/app.saroh.in/lib/saroh-billing/plan-view.ts`

## Dependencies — a catalog bump that changed nothing

**Symptom**: the `next16` catalog in `pnpm-workspace.yaml` moved from
16.3.6 to 16.3.8 (the Cloudflare adapter needs at least 16.3.8), and
`pnpm install` finished cleanly. Every Next 16 app still installed 16.3.6,
and the adapter's build used it. `pnpm install --frozen-lockfile` passed.
**Root cause**: pnpm 9.9 rewrote the lockfile's catalog `specifier` to
16.3.8 and kept `version: 16.3.6`. better-auth's peer resolution in two
importers also kept 16.3.6. `pnpm update` did not move it either.
**Fix**: set the catalog entry's `version` and the two peer references to
16.3.8 by hand, then `pnpm install` (which also dropped the entries only
16.3.6 had used).
**Rule**: after changing a catalog pin, check what got installed
(`node -p "require('next/package.json').version"` from an app), not only
that the install passed. `pnpm run check:catalog-lock` (prepush and CI)
fails when an exactly pinned catalog entry and the lockfile disagree.
**Category**: tooling · `pnpm-workspace.yaml`, `scripts/check-catalog-lock.mjs`

## Sites — behind Cloudflare, every visitor had Cloudflare's address

**Symptom**: none reported. Found while preparing merchant sites for
Cloudflare Workers (7 Oct 2026), the same day `saroh.app` started going
through Cloudflare's proxy to Vercel.
**Root cause**: `visitorAddress` (`apps/saroh.app/lib/site-relay.ts`) read
`x-real-ip`, then the first `x-forwarded-for` entry. Behind Cloudflare's
proxy, Vercel writes Cloudflare's edge address into both, so the address
saroh.app signs into the relay (which the API's per-visitor limits key on)
was one of a few Cloudflare addresses for every visitor. On a Worker it is
worse: `x-forwarded-for` starts with whatever the visitor sent.
**Fix**: read `cf-connecting-ip` first. Cloudflare writes it and overwrites
any a visitor sends, both on a Worker and when it proxies to Vercel.
**Rule**: whoever terminates the visitor's connection names the visitor.
When a proxy or CDN is added in front of an app, check which header the app
takes the client address from (the API's version is
`common/trust-proxy.ts`).
**Category**: sites · `apps/saroh.app/lib/site-relay.ts`

## Sites — every template thumbnail but Starter was a broken image

**Symptom**: on Create a site, the template cards that have a picture
(Blogs, Bakery, Gym…) showed a broken image; only Starter, which is drawn
rather than pictured, looked right. Found while filming the site demo
(8 Oct 2026).
**Root cause**: `apps/app.saroh.in/middleware.ts` gated every path except
`_next/static`, `_next/image` and `favicon.ico`, so `/templates/blogs.webp`
answered 307 to sign-in. `next/image` fetches the file itself, without the
visitor's cookies, got the redirect, and failed with "isn't a valid image".
**Fix**: the matcher also skips paths ending in an image extension
(png, jpg, gif, webp, avif, svg, ico).
**Rule**: a middleware matcher skips the files `public/` serves.
`lib/middleware-matcher.test.ts` runs every image under `public/` through
the matcher and fails if one is gated.
**Category**: frontend · `apps/app.saroh.in/middleware.ts`

## Flags — two first overrides at once answered 500

**Symptom**: forcing a flag on for two businesses at the same moment, on a
database where the flag had never been set, failed one of them with 500
(`Unique constraint failed on the fields: (key)`). Found when two demo films
set `SITE_SHOP` in parallel on a freshly seeded database (8 Oct 2026).
**Root cause**: `setOverride` registers a never-configured flag off for
everyone before writing the override (the override's foreign key needs the
row). It looked the row up, then created it: both requests saw none, and the
second create hit the key's unique index.
**Fix**: register with `createMany({ skipDuplicates: true })`, which waits for
the other transaction and inserts nothing, and audit the registration only
when this request made it.
**Rule**: "find, then create if missing" inside a transaction is not safe
against a concurrent twin; insert-or-skip on the unique key instead.
`feature-flags.service.db.spec.ts` forces two businesses on at once.
**Category**: backend · `apps/api.saroh.in/src/modules/feature-flags/feature-flags.service.ts`

## Security — CodeQL on the 8 Oct release (#901): two alerts from the site-trackers batch

**Symptom**: the release PR (#901) failed CodeQL with 2 high alerts in code
that #902 (site verification and trackers) brought in: `js/incomplete-sanitization`
at `packages/block-contract/src/site-tracking.ts` and
`js/incomplete-url-substring-sanitization` at `e2e/tests/site-trackers.spec.ts`.
**Root cause**:

- `extractVerificationCode` built a RegExp from a meta tag name and escaped only
  `.` and `:`, the characters today's four names contain. A name added later
  with `+`, `(` or `[` would have changed what the pattern matches.
- The browser spec decided a request went to Google with
  `u.includes("googletagmanager.com")`, which a look-alike host or a path
  containing that text would also pass.
  **Fix**: the name is escaped for every regex special character
  (`/[.*+?^${}()|[\]\\]/g`). The spec parses each URL and checks the hostname
  (`googletagmanager.com` or a subdomain of it, never a look-alike) and, where it
  matters, the path and `id` query. The Plausible check does the same. Shipped
  in batch-2026-10-08-9 (#903).
  **Rule**: build a RegExp from a string only through a full escape, never a
  hand-picked character class; and in tests as well as code, decide a URL's
  host with `new URL(u).hostname`, never a substring. CodeQL runs only on PRs to
  `main` (see the #772 entry), so a batch can pass `development` with these in it.
  **Category**: security · CodeQL · `packages/block-contract/src/site-tracking.ts` · e2e

## Security — CodeQL stopped the 8 Oct release on six alerts

**Symptom**: the release PR (#881) failed CodeQL with 1 critical and 5 high
alerts in code it changed.
**Root cause**, one by one:

- `verifyPreviewToken` took the `?preview=` query as a string; a repeated
  parameter arrives as an array (type confusion).
- `domainOf` (email provider) and `studioHasEmail` (templates) used regexes
  that backtrack: quadratic or worse on a long hostile value (ReDoS).
- `site-flags.ts` `words()` and `content/templates.ts` `plain()` decoded
  `&amp;` before other entities, so `&amp;nbsp;` was decoded twice.
- A test stripped tags with a regex to read text (flagged as incomplete
  sanitisation).
  **Fix**: the token check refuses anything but a string; `domainOf` cuts at
  `indexOf(">")`; the email pattern has one way to match (labels without dots)
  and a 254-character cap; `&amp;` is decoded last; the test reads text through
  the DOM. Each has a test, including hostile inputs that must answer in
  under 200 ms.
  **Rule**: a value from a request is `unknown` until checked (a query can be
  an array). A regex on outside input has no two quantifiers that can match
  the same characters; when in doubt, use `indexOf`/`split`. Decode `&amp;`
  last. `eslint-plugin-regexp`'s `no-super-linear-backtracking` and
  `no-super-linear-move` catch the regex cases; they flag 53 existing places,
  so turning them on is its own task.
  **Category**: security · CodeQL on PRs (`.github` code scanning)

## Tooling — prepush failed every step on Linux again

**Symptom**: `pnpm prepush` printed `mktemp: too few X's in template
'prepush'`, then FAIL for every step in about five seconds, none of them run
(8 Oct 2026).
**Root cause**: the 3 Oct fix (`mktemp -d "${TMPDIR:-/tmp}/prepush.XXXXXX"`)
was undone by two branch merges (`34fb8004`, `59dc3265`) that kept the
branch's older `mktemp -d -t prepush`. BSD mktemp takes `-t prefix`; GNU
needs the X's. Nothing ran prepush on Linux to notice: CI runs its own steps.
**Fix**: the X template again, and prepush stops with one clear line when it
cannot make its log directory.
**Rule**: a fix that only a developer's own machine would notice needs a
check CI runs. `pnpm run check:mktemp` (prepush and CI) fails on any `mktemp
-t` without X's in `scripts/` and `.husky/`.
**Category**: tooling · `scripts/prepush.sh`, `scripts/check-mktemp.mjs`

## Marketing site — on Cloudflare, the waitlist lost the visitor's address and country

**Symptom**: none reported. Found 8 Oct 2026 while removing what was left of
Vercel, a day after www.saroh.in moved to a Cloudflare Worker.
**Root cause**: `visitorAddress` and `visitorCountry`
(`apps/saroh.in/lib/waitlist-forward.ts`) read `x-real-ip` and
`x-vercel-ip-country`, which only Vercel's edge writes. On a Worker neither
arrives, so a waitlist join carried no relay (the API counted every join
against the Worker's address) and no country, and every link-preview call
was counted against one stand-in address. The same miss as "Sites — behind
Cloudflare, every visitor had Cloudflare's address" a day earlier, in the
other app.
**Fix**: read `cf-connecting-ip` and `cf-ipcountry` first (Cloudflare's
`XX` and `T1` aren't countries); the Vercel headers stay as fallbacks.
**Check**: `pnpm run check:edge-headers` (prepush and CI) fails when a file
reads `x-real-ip` or `x-vercel-ip-*` without the Cloudflare header beside it.
**Rule**: when a platform moves, grep for every header the old one wrote.
**Category**: web · `apps/saroh.in/lib/waitlist-forward.ts`

## Security — the websites sent no browser security headers

**Symptom**: none reported. Found 8 Oct 2026 in a security review: the API
sent the full set (Helmet), but www.saroh.in, app, accounts, admin and the
merchant sites sent no HSTS, no framing rule and no `nosniff`, on Vercel and
then on Cloudflare, and announced `X-Powered-By: Next.js`.
**Root cause**: nothing set them. Next.js sends none by default, and each app
only added headers for its own special pages.
**Fix**: `SECURITY_HEADERS` on every path in each app's next.config, and
`poweredByHeader: false`. Frames: `'self'` only (the editor's previews are
same-origin). Merchant sites' HSTS has no `includeSubDomains`: on a merchant's
own domain it would reach subdomains Saroh doesn't serve.
**Check**: `pnpm run check:security-headers` (prepush and CI).
**Category**: security · `apps/*/next.config.*`

## Storage — an upload could skip the byte check, and an SVG was a 500

**Symptom**: found 8 Oct 2026 building #873 (UX-037). On R2, a photo whose
object was never stored passed the completion check and became READY; and
the app's pickers take any `image/*`, so an SVG or HEIC reached the storage
port's allowlist and came back as a 500, "Something went wrong", instead of
a reason.
**Root cause**: the completion check let unreadable bytes through for every
photo, because the in-memory adapter of local development never sees the
browser's PUT; nothing told the service which storage it had. The type was
only checked inside the port, where a refusal is a thrown zod error.
**Fix**: the port says whether it `seesUploads` (R2 yes, memory no), and
where it does, no bytes is a FAILED upload. `media/upload-checks.ts` refuses
a type outside the allowlist, and a logo outside PNG, JPG and WebP, before
signing, in the words the screens already show.
**Check**: `upload-checks.spec.ts` (real PNG/JPEG/WebP headers, a text file
renamed `.png`, a type mismatch, an SVG) and `media.service.spec.ts`.
**Rule**: `docs/patterns/backend-integrations.md` → "Media storage".
**Category**: security · storage · `apps/api.saroh.in/src/modules/media/`

## Access — store access alone still read a storefront's totals (#868)

**Symptom**: found in the 7 Oct UX audit follow-ups. A business role with
"See locations" (`store:read`) and no order read could open the store-scoped
order list and read (`GET stores/:id/orders`) and customer list, with every
order's total and what each customer had spent.
**Root cause**: `requireOrderRead` refused the kitchen's roles (`order:stage`
without `order:read`) and, since DEC-106, a storefront role alone, but let
anyone in whose business role carried `store:read`. Store access was read as
a money grant, which DEC-098 rules out. The money scans only looked for role
names, so they couldn't see it.
**Fix**: the store-scoped reads that send amounts take `order:read` on the
business role (`StoresService.moneyAllows`; the storefront's owner on the
older per-store path), never `store:read`. The workspace no longer reads the
store-scoped order list, and the customer page already falls back when the
store-scoped customer read is refused.
**Check**: `organizations/money-by-permission.spec.ts` → "store access grants
no amounts" fails on `store:read` in `order-read-access.ts`, and on a
store-scoped orders or customers method that serializes amounts without
asking `requireOrderRead` first. `stores/order-read-access.authorization.spec.ts`
pins Member, store-only, `order:read`, Owner and Admin.
**Category**: access · `apps/api.saroh.in/src/modules/stores/order-read-access.ts`

## The quick gate skipped the api's unit tests on a batch that changed the api

**Symptom**: on batch-2026-10-09-1 (93 changed api files) `pnpm prepush`
printed "api-unit:changed PASS (the api is not affected)".
**Cause**: `affected()` in `scripts/prepush.sh` asks `turbo ls` which
packages changed, with its errors sent to `/dev/null`, and read an empty
answer as "nothing affected". Run right after a fresh `pnpm install` in a new
worktree, the query came back empty, and every "only if affected" step
skipped silently.
**Fix**: a failed query counts every package as affected, and an empty answer
counts only if git agrees that nothing under `apps/` or `packages/` changed.
Otherwise every package is affected and the step runs.
**Check**: the helper fails closed in both cases. A gate that can't tell what
changed runs everything.
**Category**: tooling · `scripts/prepush.sh` → `affected()`

## The dev environment's demo login used the password written in the repo

**Symptom**: the demo owner on the dev environment (saroh.io), and every
other seeded login there, signed in with the fixture password the public
repo documents (owner, 9 Oct).
**Cause**: every seeded login took one hard-coded fixture password, and the
seed upserts it on every run (`update: { password }`), so any seed of a
shared database put, and kept putting, a published password on it.
**Fix**: `seedPassword()` in `packages/database/src/seed/data.ts`. The
fixture is used only when the database is on this machine (localhost, as on
CI and a local stack). Anywhere else the seed needs `SEED_PASSWORD`
(12+ characters, never in the repo) and refuses the fixture, and it never
prints a password it didn't get from the docs. Passwords already on the dev
database were changed by hand.
**Check**: the seed throws before writing anything to a database that isn't
on this machine without `SEED_PASSWORD`; `seed/seed-password.test.ts`.
**Category**: secrets · `packages/database/src/seed/data.ts` → `seedPassword()`

## Insights — the orders figure read 0 because nothing wrote order.paid (#867)

**Symptom**: Insights' orders figure was always empty for a real business,
however many orders it was paid for. Seeded businesses looked fine, because
the seed writes the daily rollups directly.
**Cause**: the analytics contract declared `order.paid` (S7-002), but no
payment path ever wrote one. A declared type with no writer validates, rolls
up and reads as zero, so nothing failed.
**Fix**: `analytics/order-events.ts` writes `order.paid` once per order in the
transaction that made it PAID: `moveOrderPayment` (checkout, pay link,
webhook or lookup), Record as paid, the counter payment and a treatment paid
in full at booking. `dedupeKey` is the order's and the insert skips
duplicates, so a replay never aborts the payment's transaction. An order
refunded in full writes `order.refunded`, dated at the sale, and Insights
subtracts it. An order paid before the change is never taken off.
**Check**: `analytics/event-contract.spec.ts` → "every declared type is used"
fails for any `*_TYPE` the contract exports that no other source file names.
**Category**: analytics · `apps/api.saroh.in/src/modules/analytics/order-events.ts`

## Flaky tests — a timestamp, a real popover and a lost click (#846, #847, #854)

**Symptom**: three tests failed now and then and passed on a re-run. (1)
`order-kitchen.service.spec.ts` → "a Member gets the kitchen view" failed
with `not "360"` (#847). (2) `site-editor.test.tsx` → "opens the rail from
the foot" timed out at 5 s in two loaded `prepush --all` gates (#854). (3)
`business-settings.spec.ts` → "the address tab is Registered address"
couldn't find the region, on desk and phone, in CI (#846).
**Cause**: (1) The no-money check searched the whole read for `360`, the
fixture's total, and the read carries wall-clock timestamps. One ending in
`.360Z` matched. (2) The test is synchronous and takes ~20 ms. On the
batches that failed (cut before 07c263d8), the bar's menus were the real
Radix popover. Once a test opened one, every later test in the file spent
2–12 s in jsdom selector matching (profiled: `nwsapi` `matches`). Under load,
the foot test crossed the timeout. (3) The settings page is server-rendered,
so the tab is visible before React hydrates. A click before hydration does
nothing, so the panel stays on Identity and there's no "Registered address"
region. The serial and parallel phases don't overlap (`e2e/run.mjs` runs them
one after the other, and each CI shard has its own Postgres), and what
Northwind is set up as never renames that region or changes its lead.
**Fix**: (1) Cut ISO timestamps out of the JSON before the check. (2) Keep
the plain Popover mock (07c263d8). With it the file runs in ~1.5 s, and
under 8 concurrent copies the foot test stays under 50 ms. No timeout was
raised. (3) The spec clicks the tab until it shows `aria-selected=true`
(`expect(…).toPass`), like the other "a press before hydration does
nothing" specs, and then reads the region.
**Check**: a browser spec that clicks a server-drawn control and then expects
something new waits for the control's own state (`aria-selected`,
`aria-expanded`) inside `toPass`. A unit test asserts on the text of a
serialized read only after stripping the timestamps.
**Category**: tests · `e2e/tests/business-settings.spec.ts`,
`apps/app.saroh.in/components/sites/site-editor.test.tsx`,
`apps/api.saroh.in/src/modules/orders/order-kitchen.service.spec.ts`

## Flaky tests — two settings specs on PR #913, already fixed underneath it

**Symptom**: CI on PR #913 (run 37917139224, 9 Oct) failed two phone tests,
first try and retry, and passed on a re-run. (1) `business-settings.spec.ts`
→ "the address tab is Registered address": no "Registered address" region,
Identity still selected, and a "Choose your business type" card on the
page. (2) `ux-polish-874.spec.ts` → "Settings' tabs say there is more at
320px": `expect(got.inView).toBe(true)` got false on /settings/activity,
whose feed was full of other tests' changes.
**Cause**: neither was another test changing Northwind. The run was cut
before both fixes reached `development`. (1) is #846's lost click: the tab
is server-drawn and a press before hydration does nothing; the trace has the
click 0.5 s after the page loaded. The business-type card is the seed's
state (not registered, no type), and the six tabs and the region's title
are constants (`TAB_KEYS`, `SECTIONS` in `organization-settings-form.tsx`),
so nothing a parallel test saves changes them. Fixed by 1b5224de8 (clicks
until `aria-selected`). (2) `useEdgeFade` revealed the open tab once, on
first paint, and web fonts widened the tabs after it; the spec looked once.
Fixed by 310085602 (reveals again as the strip or tab resizes, and the spec
polls `inView`). What was left in (2): the fade and the "no sideways scroll"
checks were still one look each after the poll, the page check compared
`scrollWidth` with `innerWidth`, which a phone widens to fit an overflow
(so it passed on the bug), and it read Northwind's Activity and Providers
tab, which other tests write to. The Business tab strip test pressed the
last tab without waiting for hydration, so it could pass on Identity.
**Fix**: Settings' tabs are read on a business the test sets up
(`makeBusiness`), and one `expect.poll` checks the strip overflows, fades,
shows the open tab, and that the page neither scrolls nor zooms out past
the width set. The Business strip test presses until `aria-selected`, then
polls. No product change: read from the code, nothing on Activity widens the page; its rows are
clipped by the card's `overflow-hidden`, not spilled.
**Check**: before calling a CI flake a data race, check the failing run's
tree against `development` (`git merge-base --is-ancestor <fix> <head>`) and
read the trace's timings. A one-shot `expect(await page.evaluate(…))` in a
spec is the pattern the skill bans (#718); five remain in `e2e/tests` and a
grep in `scripts/prepush.sh` could refuse new ones.
**Category**: tests · `e2e/tests/ux-polish-874.spec.ts`,
`.agents/skills/saroh-browser-tests/SKILL.md` → Waiting

## A bakery's footer said "when the studio is open"

**Symptom**: a new business, Rehearsal Bakery, started its site from Store
and got "Your area and town — and when the studio is open" saved as its
footer, shown in Website › Settings › Footer and on the site.
**Cause**: Store (`ceramics`, offered to every shop and creator) was
designed as a ceramics studio, and its footer line kept the design's
"studio". The footer is saved to `Site.footer` at creation, so the words
read as the merchant's own, on any kind of shop.
**Fix**: the line names no kind of business ("Your area and town · when you
are open"). The old line moves to `footer.formerLines`, so the pre-publish
check still flags a site made with it and never changed; saved data is
untouched. `frame.test.ts` now fails any template whose footer names a kind
of business its own name does not, and any template for anyone (no
`kinds`) that names one anywhere. Store's page body (clay, glaze, firing,
"The studio", "Throwing since") is still ceramics-specific and left for an
owner decision.
**Category**: templates · `packages/templates/src/frame.test.ts`,
`packages/templates/src/manifest.ts` → `TemplateFooter.formerLines`

## A module switched off would have hidden its own history

**Symptom**: the #117 audit found `@RequireModule("COMMERCE")` on the
whole of both order controllers. With `MODULE_ENFORCEMENT` on and Commerce
off, Sell › Orders answered 403 for orders the business had already taken,
and the same was true of store customers and of bookings under Appointments.
The runbook said history reads are never gated, but nothing checked it, and
the guard logged nothing, so a shadow run could not have shown it either.
**Cause**: a class-level gate is the easy way to annotate a controller, and
it covers the reads beside the writes. Dark enforcement made the mistake
invisible.
**Fix**: those four controllers gate each write or operational handler and
leave their history reads open. The guard has a `shadow` mode that refuses
nothing and logs `module_enforcement_would_refuse`, and logs
`module_enforcement_refused` when on (throttled, ids only).
**Check**: `capabilities/history-reads.gate.spec.ts` names every handler of
those controllers as a history read or a gated route and runs the real guard
on each; `module-annotations.spec.ts` (now in the unit project) lists them as
method-level, so a class-level gate fails it.
**Category**: access · `apps/api.saroh.in/src/modules/capabilities/module-enforcement.guard.ts`

## Lifecycle — "deleted" changed only a label (#921)

**Symptom**: found 9 Oct 2026 building the deletion runner (#907). A
business past its deletion window was marked `DELETED_RETAINED`, and nothing
else changed: Saroh's billing subscription went on renewing, its website and
custom domains stayed online, its members could still sign in and read, and
its media, Cloudflare hostnames, payment keys and pending jobs stayed.
**Cause**: the lifecycle states (`SUSPENDED`, `PENDING_DELETION`,
`DELETED_RETAINED`) were added for the admin console (DEC-021) with one
consumer, the "no new activity" gate, which lumped all three together.
Billing, the public site reads and the member's door never read the state at
all, and nothing asked them to: a state could be added, or given a new
meaning, without a decision for each place it touches.
**Fix**: one decision table, `organizations/organization-lifecycle.policy.ts`
(`Record<state, { activity, billing, publicSite, members }>`), which every
consumer reads instead of its own list of names. Billing refuses to start or
send a charge for `PENDING_DELETION` and `DELETED_RETAINED`
(`billing/business-closing.ts`; the merchant's renewals and autopay too), and
scheduling deletion ends Saroh's provider subscription with the period paid.
A deleted business's site answers 404 from every address
(`SITE_ONLINE_ORGANIZATION`, `PublicSiteOnlineGuard`) and its members are
refused (`assertMembersMayOpen`, `ORGANIZATION_DELETED`). The runner queues
`organization.deletion.cleanup`, which cancels the subscription at the
provider, removes custom hostnames, media and payment keys and cancels
pending jobs, keeping orders, invoices, credit notes, customers and the audit
trails (ADR-008). DEC-021 amended.
**Check**: `organizations/organization-lifecycle.policy.spec.ts` — the
states in the database's `Organization_lifecycleStatus_check` must equal the
table's rows (and the `Record` type fails to compile without one); every
billing charge path, public site read and membership door listed there must
still ask the table; every `@Controller("public/sites")` must carry
`PublicSiteOnlineGuard`; every file that asks for a paused member must also
ask `assertMembersMayOpen`. A new state, site controller or member door fails
it until it is decided.
**Category**: lifecycle · `apps/api.saroh.in/src/modules/organizations/organization-lifecycle.policy.ts`

## Lifecycle — store-scoped writes never asked the lifecycle (DEC-120)

**Symptom**: found 9 Oct 2026 building the deletion window's wind-down. A
suspended business, or one scheduled for deletion, was documented as taking
no workspace writes, and still took a New order, a product, a category, an
import and a storefront invite.
**Cause**: the lifecycle gate lived only in `OrganizationGuard`. Every
`stores/:storeId/…` controller (orders, products, product details, the
catalogue, categories, customers, imports, storefront members, `PUT
stores/:id`) resolves its business in the service and never runs that guard,
so nothing asked. The gate's own spec tested the guard, not the routes that
skip it.
**Fix**: `StoreLifecycleGuard` (`common/guards/store-lifecycle.guard.ts`)
finds the store's business and asks the same question, with the route's
`@LifecycleWrite` class, on every store-scoped controller.
**Check**: `organizations/lifecycle-wind-down.spec.ts` scans every
controller with a `stores` route and fails one without the guard; the same
spec names every write route of the order, booking, payment, invoice,
membership, class pack and course controllers as wind-down or refused.
**Category**: lifecycle · `apps/api.saroh.in/src/common/guards/store-lifecycle.guard.ts`

## A browser spec that only passed on weekdays

**Symptom**: `public-booking.spec.ts` › "pay at the desk…" failed on desk and
phone, first try and retry, in a Saturday gate; it had passed every weekday.
**Cause**: it asserted the first day button's `aria-label` ends in
"N times free", "full" or "closed". The first button is today, and on a day
Northwind is open but nobody takes the service the label is "no times"
(`dayAria`, UX-054), which the pattern left out.
**Fix**: the pattern accepts all four endings `dayAria` can give.
**Check**: none added. A spec that reads "today" must accept every state today
can be in; read the function that writes the words, not one day's screen
(`saroh-browser-tests` skill: date-dependent assertions).
**Category**: browser tests · `e2e/tests/public-booking.spec.ts`

## Every merchant's tab showed the framework's default icon

**Symptom**: every merchant site, on its Saroh address and on its own domain,
showed the same black circle with a triangle in the browser tab: the
framework's default mark, not the merchant's and not chosen by anyone.
**Cause**: `apps/saroh.app/app/favicon.ico` was the file the app was scaffolded
with. Next serves `app/favicon.ico` on every host, and the middleware's
matcher skips dotted root paths, so no merchant route was ever asked. The
"merchant sites never inherit Saroh's brand" gates (`check:blocks`) look at
tokens and typefaces, not at metadata files.
**Fix**: the file is gone and the renderer ships no icon of its own. A site
shows its own icon, else the business logo, else a plain tile with its
initial (DEC-124); `/favicon.ico` and `/site-icon.svg` are in the
middleware's matcher and answered per host.
**Check**: `apps/saroh.app/lib/site-icon.test.ts` fails if `favicon.*`,
`icon.*` or `apple-icon.*` appears under `apps/saroh.app/app`, or
`public/favicon.ico`; `app/[domain]/layout.test.ts` and
`favicon.ico/route.test.ts` pin the three cases.
**Category**: merchant sites · `apps/saroh.app/lib/site-icon.ts`

## A test that is quick locally times out at 5s on CI

**Symptom**: PR #925's "Unit tests" failed on three cases in
`packages/ui/src/lib/qr-art.decode.test.ts` with "Test timed out in
5000ms". `pnpm prepush --all` had passed on the same tree.
**Cause**: each case draws eight QR versions in five colours and reads every
one back through a real decoder. Run alone on the laptop that is under a
second. On CI's runners, beside every other package's tests, it took 5.3 to
5.6s, past vitest's 5s default.
**Fix**: the three cases carry their own 30s limit, with a comment saying why.
**Rule**: a test that does real work in a loop (decoding, rasterising,
hashing many inputs) gets an explicit timeout. CI ran this one six times
slower than the laptop, so the local time says little.
**Again (28 Oct, development after #1260)**: `form-sheet.test.tsx` read focus
right after pressing Cancel; on CI the close animation hadn't handed focus
back yet. Wait for it (`vi.waitFor`), never read focus once after a close.
The 70-day showcase seed test also brushed its 300s limit on the same run.
**Again (27 Oct, #1256)**: saroh.in's `lib/site-pages.test.ts` reads every
changelog and Help entry and timed out the same way. saroh.in's and
`@saroh/search-pages`' vitest configs now set `testTimeout: 30_000` for the
whole app, since most of their tests read content from disk.
**Category**: tests · `packages/ui/src/lib/qr-art.decode.test.ts`

## The gate's quick API test step hung for ever on watchman

**Symptom**: `pnpm prepush` (and so `git push`) sat on `api-unit:changed`
for ten minutes or more with jest at 0% CPU, four times in one day, in the
batch worktree and in three agent worktrees. Killed by hand, the step
failed and the push was refused.
**Cause**: jest uses watchman to find changed files when watchman is
installed. With many worktrees of the same repo open, watchman never
answered `--changedSince`, and jest waits without a timeout.
**Fix**: `watchman: false` in `apps/api.saroh.in/jest.config.js`. Jest crawls
the files itself, which is about a second slower and always returns.
**Rule**: a test runner must not depend on a machine-wide daemon. A step
that goes silent at 0% CPU is a hang, not a slow test: kill it and find why.
**Category**: tooling · `apps/api.saroh.in/jest.config.js`

## Enter in an invoice field issued the invoice

**Symptom**: pressing Enter in any field of a new or draft invoice numbered
it and locked its lines (UX audit, 10 Oct). Nothing on screen said Enter
would do the irreversible thing.
**Cause**: the form had two `type="submit"` buttons and chose between them
with an `intent` state that started as `"issue"`. Enter is the form's own
submit: it runs the first submit button in the form, which was "Issue it".
**Fix**: the form's one submit is Save as draft; Issue is a `type="button"`
that calls the submit itself. The course form had the opposite fault (its
primary was a `type="button"`, so Enter ran "Save as draft") and is fixed
the same way round.
**Check**: `components/invoices/invoice-form.enter.test.tsx` and
`components/courses/course-form.enter.test.tsx` pin which button is the
form's submit and what submitting the form does.
**Category**: forms · `docs/patterns/frontend-forms.md` (Enter runs the
form's first submit button, so that button is the reversible one)

## Typed work was lost to a stray tap, a link or a Cancel

**Symptom**: fourteen create and edit flows guarded leaving in six different
ways or not at all; every settings sheet dropped its draft on a press
outside; a stock count's Cancel dropped every number typed (UX audit, 10
Oct).
**Cause**: each flow and each sheet wrote its own leave dialog,
`beforeunload` and `SheetContent`, so the rule was whatever the last author
remembered. Two frames were copies "until the two are lifted into one".
**Fix**: one guard (`components/shared/use-leave-guard.tsx`), one sheet
frame (`components/shared/settings-sheet-frame.tsx`) that reads whether its
draft changed from its own fields (`use-draft-changed.ts`), and Undo on the
count's Cancel (`components/commerce/stock/use-count-mode.ts`).
**Check**: `components/shared/leave-guard-flows.test.ts` lists the flows and
fails one that words its own question; `settings-sheet-frame.test.tsx`
lists the sheets and fails one that draws its own `SheetContent`;
`cancel-way-out.test.ts` fails a `ConfirmDialog` that pairs a Cancel verb
with the default "Cancel".
**Category**: forms · `docs/patterns/frontend-forms.md`

## People met buttons they couldn't use, and refusals in a developer's words

**Symptom**: a UX audit that walked every role (10 Oct 2026) found a Member
with live Move, Cancel and outcome buttons on every booking, a Reviewer in the
post editor with Save and Publish, create and edit pages that opened for
anyone who typed the address and refused on Save, and refusals reaching the
screen as `Role "MEMBER" may not perform "store:create"`.
**Cause**: three habits. A page drew its write controls without asking the
permission the API asks of the write, because the API refuses anyway.
`authorize()` threw a sentence written for a developer, and the exception
filter keeps a 4xx's message. And each screen worded its own denial, 28 ways.
**Fix**: `requireCan(action, { thing })` (`lib/access/require-can.tsx`) is the
first line of every `new`, `edit` and `import` page, and a page a role may
read but not change is drawn to read. `authorize()` throws a readable 403 with
`details: { code: "ROLE_DENIED", action }`, which the app says in
`lib/api/role-denied.ts`'s words. Every denial reads `whoCanChange()`.
**Check**: `lib/access/guarded-pages.test.tsx` fails a new create, edit or
import page with no guard; `lib/access/who-can-change.test.ts` scans for the
old wordings; `components/shared/quick-actions.test.ts` fails a command menu
row that names no permission; `organization-policy.spec.ts` pins the refusal's
shape.
**Category**: access · `docs/patterns/frontend-error-feedback.md`,
`docs/patterns/backend-auth-and-access.md`

## Every screen drew its own tabs, pills, notices and links

**Symptom**: a UX audit (10 Oct 2026) counted fourteen tab strips in two
colours and three type sizes, about twenty pill components and ninety pills
drawn by hand (six of them in capitals), eighty-five boxed alerts in
thirty-four styles, a hundred Saffron links, seventeen clipboard calls with
nine failure sentences, and seven words for "customers can get it".
**Cause**: each screen was built from its design file alone. The library had
a tooltip, an alert and a progress bar that nothing used, so the next screen
copied the last screen's markup and changed it.
**Fix**: one of each, in `@saroh/ui` (`TabStrip`, `Segmented`, `ListSearch`,
`Notice`, `TextLink`, `IconButton`, `Tip`, `CopyButton`, `ShareLink`,
`ProgressBar`, `CountBadge`, the `.label` utility) and in
`components/shared` (`StatusBadge`, `SectionList`, `Chip`), with the status
words in `lib/status/vocabulary.ts`. Every call site was moved and the old
pieces deleted.
**Check**: `apps/app.saroh.in/lib/consistency/shared-pieces.test.ts` fails a
hand-rolled `role="tablist"`, a boxed alert outside `Notice`,
`navigator.clipboard` outside the copy pieces, `uppercase` outside `.label`,
any Saffron class outside the menu's marker, and a transition with a literal
duration. Its allowlists name what is left, each with its reason.
**Category**: design system · `docs/patterns/frontend-design-system.md`

## A tooltip made a jsdom test take seconds

**Symptom**: wrapping a button in the library's tooltip timed out twenty
component tests in `apps/app.saroh.in` at 5s each.
**Cause**: the one `packages/ui/vitest.setup.ts` already describes. jsdom's
selector engine answers `:modal` and `:popover-open` by recursing to a stack
overflow, and floating-ui asks both of every positioned tooltip. The app had
no setup file, so it had no fix.
**Fix**: `apps/app.saroh.in/vitest.setup.ts` mirrors the library's patch (a
no-op under `node`), wired through `setupFiles`.
**Check**: the suite itself: the order sheets' tests press tooltipped buttons.
**Category**: tests · `docs/patterns/devops-tooling-and-deploy.md`

## Every page said "Home" for a moment on its way in

**Symptom**: moving between sections of the app, the loader's breadcrumb read
"Home" before the page's own name appeared.
**Cause**: the router shows the outermost loading file first on a move between
top-level sections, before the section's own. `app/(shell)/loading.tsx` was
written as Home's loader, with "Home" fixed in it, though it stands in for
every address under the shell.
**Fix**: the shell's loader is `ShellLoading`, which reads the address against
the menu (`shellLoadingWords`) and names the section and page being opened,
with a bar for a title it can't know.
**Check**: `shell-loading.test.ts` (never "Home" for another address), and
`page-chrome.test.ts` still holds every loader to the one loading shell.
**Category**: frontend · `docs/patterns/frontend-app-structure.md`

## A sign-in that answered 500 never reached error tracking

**Symptom**: rehearsing PostHog on dev, 10 Oct 2026:
`POST /api/auth/sign-in/social` for Google, on a host with no Google keys,
answered 500 and logged "ERROR [Better Auth]: … CLIENT_ID_AND_SECRET_REQUIRED".
Nothing arrived in PostHog, and there was no `unhandled_exception` line.
**Cause**: every 5xx was reported from `AllExceptionsFilter`, and Better
Auth's handler is mounted beside Nest, not inside it. It catches what it
throws and answers the request itself, so the filter never ran. Sign-in,
sign-up, password reset, email verification and session reads could all
fail unseen. "Every 5xx goes through the filter" was true of Nest's routes
only.
**Fix**: `createAuth` takes `onServerError`, wired to Better Auth's
`onAPIError.onError` (`packages/auth/src/server-errors.ts`); the API passes
`reportAuthServerError` (`src/common/auth/report-auth-error.ts`), which
calls `reportError` with the status, the method, the request id and the
route's shape (`/api/auth/reset-password/:token`). Only what was answered
5xx: an `APIError` below 500 (wrong password, unverified email, rate limit,
validation) is an outcome and is dropped. The reporter is wrapped, so it
can't throw into a sign-in.
**Check**: `packages/auth/src/server-errors.test.ts` drives Better Auth's
real handler: the 500 above reaches the hook once, and a wrong password and
an invalid body do not. `report-auth-error.spec.ts` pins what is sent and
that a token, an email and a password are not.
**Rule**: a handler mounted outside Nest (Better Auth's today) has its own
way to `reportError`. When one is added, ask where its 5xx goes. Read the
installed version's source for the hook: `onError` here is handed the
error and no request, which no type says loudly.
**Category**: observability · `packages/auth/src/server-errors.ts`

## The consistency pass broke seven things only a browser could see

**Symptom**: the first browser run after the UX consistency pass (11 Oct
2026), with every unit test, type check and lint green:

- Customer Detail's ⋯ More actions opened nothing, so nobody could merge,
  delete or remove a customer's details from there.
- With the keyboard on a control that has a hint, Escape closed the hint and
  left the sheet open. The site editor's block sheet on a phone took two
  presses, and so did its Publish menu.
- A product with a photo had no title: the heading was zero wide.
- On a phone, a record's page (a customer, an order, an invoice) was wider
  than the screen, and Chrome zoomed the page out to fit it.
- A product's Orders tab on a phone was the error page.
- A location's Pick-up sheet closed on Save with "3 minutes" typed, saying
  nothing and keeping nothing.
- The eyebrow on the sign-in panel was dark on dark (contrast 2.1).

**Cause**: one shared piece each, changed for every screen at once.

- `Tip` was put between a trigger and its control
  (`<DropdownMenuTrigger asChild><Tip><Button/></Tip>`). `asChild` hands the
  trigger's ref, handlers and state to its child, which was now the Tip, and
  the Tip kept them. Four places did this.
- A showing tooltip is Radix's topmost layer, and Radix gives Escape to the
  topmost layer alone. Turning every `title=` into a `Tip` put a layer over
  every focused icon button.
- `PageHeader` wrapped `lead` in a block box. The product's cover is an
  inline link around a photo with `size-full`: in a block box its `size-14`
  did nothing, and the photo drew at its own 1600px.
- `PageHeader` moved the actions inside a wrapping row and kept their
  `shrink-0`. As a child of that row they were held to the width of all
  their buttons in a line, so they couldn't wrap.
- `arrivalProps` was exported from `use-arrivals.ts`, a "use client" file,
  and `order-row.tsx` (drawn by a server component too) called it.
- The sheet frame closes an edit whose draft is unchanged without running
  its submit. The Pick-up sheet said "unchanged" from what the draft would
  send, and a time it couldn't read sends nothing.
- `.label` gained a colour (muted Ink) when the label styles became one, and
  the panel's eyebrow, which had inherited the panel's, took it.

**Fix**: `Tip` passes on what it is handed and takes itself off the page
before Radix reads an Escape (`packages/ui/src/components/ui/tooltip.tsx`);
`PageHeader`'s lead is a flex box and its actions hold their width only from
`sm` up; `arrivalProps` lives in `components/shared/arrival-props.ts`, which
is not a client file; `wayChanged` (`lib/stores/delivery-summary.ts`) counts
a draft with something to fix as changed; the eyebrow is `text-inherit`.
**Check**: `tooltip.test.tsx` and `tooltip-escape.test.tsx` (a real Radix
dialog), `page-header.test.tsx`, `split-shell.test.tsx`,
`use-arrivals.test.tsx` (neither file may say "use client") and
`delivery-summary.test.ts`. The browser specs that found them:
`customer-detail`, `customer-merge`, `person-page`, `site-editor-narrow`,
`site-versions`, `product-editor`, `phone-reflow`, `product-page-stock`,
`storefront-settings` and `a11y`.
**Rule**: a change to a shared piece is checked in a browser, on desk and
phone, before it is merged: none of these was visible to jsdom, which has
no layout, no server components and no layer stack unless a test builds
one. A wrapper that can sit under `asChild` passes on what it is given. An
overlay's `dirty` is "differs from what is saved", not "would send
something".
**Category**: frontend · `docs/patterns/frontend-verification.md`

## A customer picked "13:00" on the page and was emailed "1:00 pm"

**Symptom**: on a merchant's site the booking page offered "09:00 … 13:00 …
16:30" and the account area wrote "Mon 5 Oct, 14:00", while the email the
same customer got said "1:00 pm" and the merchant app "1:00 pm" (seen in a
browser, 11 Oct 2026).
**Cause**: the 12-hour decision (10 Oct) gave the merchant app and the API
one formatter each, with a check on each. The site (`packages/site-blocks`)
had neither: `timeIn`, `bookingWhen` and a message's time each asked `Intl`
for `hour12: false`, and the timetable and On today drew the API's "HH:MM"
as it came.
**Fix**: `packages/site-blocks/src/lib/clock.ts` (`timeWords`, `clockWords`,
`timeRangeWords`), the twin of the API's `timeWords`, drawn everywhere a
customer reads a time. `timeIn` and `clockValue` stay the 24-hour value for
an address and a comparison.
**Check**: `lib/clock.test.ts` runs the API spec's cases, and fails any
other file in the package that formats an hour.
**Rule**: a format decided for "everywhere" has three homes: the merchant
app, the API's sentences and the merchant's site. Change all three, and give
each its own check.
**Category**: frontend · `docs/patterns/frontend-design-system.md` → Numbers
and dates

## The code scanner found what the gate could not

**Symptom**: every check on the batch's pull request passed but CodeQL, which
raised five findings in new code: a customer's phone number written to
`sessionStorage` with a kept booking, tags taken out of a post's body by
replacing patterns (twice), and two test helpers that unescaped an ampersand
first or matched `<script` in one case only. One came back after the first
fix: a second pattern replace, done in a loop.
**Cause**: nothing local runs the scanner, and each of these reads as
reasonable code. Replacing a tag pattern can leave the same pattern behind
(`<scr<script>ipt>`), however many times it is done.
**Fix**: the kept booking holds no phone number (a signed-in customer's comes
from their account); `postParagraphs` reads the body a character at a time
and copies no bracket (`lib/content/plain-text.ts`, with tests for nested
tags); the helpers unescape `&amp;` last and match without regard to case.
**Check**: `plain-text.test.ts`; the booking flow's reload test asserts the
phone is not in storage. The scanner itself stays CI's: read its findings on
the pull request before calling a batch green.
**Category**: security · `docs/patterns/frontend-data-and-state.md`

## A large batch's pull request ran no integration and no browser tests on CI

**Symptom**: on a pull request of 2,200 files every listed check was green,
and three were "skipped": the integration shards, the browser shards and the
permission states. The summary jobs passed in two seconds.
**Cause**: CI's "What changed" job asked `printf '%s\n' "$files" | grep -qE …`
under `set -o pipefail`. `grep -q` leaves at its first match. With a list
longer than the pipe holds, `printf` is still writing, dies of a broken pipe,
and pipefail turns the match into a failure: "the API didn't change", "no
browser test is needed". A short list fits in the pipe, so small pull
requests were right and only the largest ones were wrong.
**Fix**: `has()` reads the list from a here-string and sends grep's output to
`/dev/null`, so nothing is left writing. The same shape in `scripts/prepush.sh`
(seven places) is changed the same way.
**Check**: proven by hand on a list of 60,000 lines (old: no match; new:
match). A skipped job on a pull request that touches `apps/` or `packages/`
is a finding: read the "skipping" rows, not only the red ones.
**Category**: ci · `docs/patterns/devops-tooling-and-deploy.md`

## A row of four buttons ran past a phone's edge, on CI's fonts only

**Symptom**: once CI ran its browser shards on the batch, four own-domain
specs failed on the phone project: the page had zoomed out to 414px at a
412px screen. The same specs passed on a Mac.
**Cause**: a site setting's row (`Row` in `components/sites/settings-rows.tsx`)
held its actions in a `shrink-0` box. Web address has four (Copy, QR code,
View, Change), wider than the card on a phone, so the box ran out of the card.
On a Mac it stopped 9px short of the screen's edge. On CI's Linux fonts it
went 2px past, and the browser zoomed out to fit.
**Fix**: the actions' box may shrink on a phone (`min-w-0 max-w-full
sm:shrink-0`), so the buttons wrap inside the card.
**Check**: the specs' own `expectNothingHiddenSideways`. A row that reaches
the screen's edge on a Mac is past it somewhere else: nothing inside a card
may be wider than the card.
**Category**: frontend · `docs/patterns/frontend-verification.md`

## Four list screens side by side did not match

**Symptom**: the owner put Stock, Customers, Discount codes and Locations
side by side the day after the UX consistency pass. Each had its own toolbar
order and search width, tabs on one and chips on another, three count styles
("Needs you · 4", "Returning 9", a grey badge, a dark one and a red one), a
tinted table head on two and a plain one with inset rules on a third, and
page actions at three heights.
**Cause**: the pass built one of each small piece (tabs, chips, search,
badges) and a scan for each, but nothing said how a list is put together
from them, so each screen composed the right pieces its own way. A scan per
piece cannot see a wrong arrangement of right pieces.
**Fix**: one anatomy, in code: `ListToolbar`, `ListFilter` and `listTable`
(`@saroh/ui`), which `DataView` draws itself, and every list moved onto
them. Tabs are views. Every filter is a dropdown in the toolbar's one row
(the first pass drew status filters as a row of chips under it. The owner
looked again and asked for one row). `PageHeader` puts its actions level
with the title in every case.
**Check**: `components/shared/list-screens.test.ts` reads the app for a
hand-drawn head row, a search outside the toolbar or at its own width, a
hand-sized select, a new tab strip that is not a named set of views, a row
of chips for a filter, more than three dropdowns or more than one attention
toggle, a filter that reads "Any …" or a bare "All", a placeholder too long
for the field, a pager drawn by hand, a dot-joined count and an unnamed
attention count. Compare
screens side by side before calling a consistency pass done, not one at a
time.
**Category**: frontend · `docs/patterns/frontend-design-system.md` → A list
screen's anatomy

## The 12-hour clock broke times in two in narrow columns

**Symptom**: Stock's Log read "2:40" over "pm". Activity's "Today, 12:30 pm"
and the Bookings agenda's times wrapped the same way.
**Cause**: the move from "14:40" to "2:40 pm" made every time a word longer
and gave it a space to break at. The columns had been sized for the 24-hour
clock (42px, 64px, 96px) and nothing held a time to one line.
**Fix**: `ViewerDate` keeps a time on one line itself, the hand-drawn time
cells take `whitespace-nowrap`, and each column was widened to fit
"12:30 pm" at its type size.
**Check**: `list-anatomy.test.tsx` ("a time never wraps") and the Log's own
test. When a formatter's output gets longer, grep every fixed-width column
that draws it.
**Category**: frontend · `docs/patterns/frontend-design-system.md` → Numbers
and dates

## A separator drawn as its own flex item led its line

**Symptom**: a location's readiness card read "· Sells in person only".
**Cause**: the count and the note were two flex items in a wrapping row, and
the note's text began with the dot. Whenever the heading wrapped, the note
started a line, dot first.
**Fix**: `joinFacts` (`lib/format/join.ts`) joins what is there with a dot
held to both neighbours by no-break spaces, in one element.
**Check**: `list-anatomy.test.tsx` ("no separator leads or trails").
**Category**: frontend · `docs/patterns/frontend-design-system.md` → Numbers
and dates

## A header button was stretched to the width of its busy label

**Symptom**: Orders' "Export" was about 184px wide beside "New order".
**Cause**: `Button` lays its label and its `busyLabel` out in one cell so
nothing beside it moves when it is busy. Export's busy label was a sentence
with its progress in it (`Exporting… 50 of 532`), so the button was that
wide at rest.
**Fix**: the busy label is the verb alone ("Exporting…") and the progress
is said beside the button while it runs.
**Check**: a `busyLabel` is one word, the verb's "-ing" form, as the button
rules already say. No other template-string busy label is left in the app.
**Category**: frontend · `docs/patterns/frontend-design-system.md` → A list
screen's anatomy

## The code scanner found the same tag strip again

**Symptom**: CodeQL failed the list batch's pull request with three findings
of `js/incomplete-multi-character-sanitization`, all in one new test file
(`components/shared/list-anatomy.test.tsx`): helpers that read a button's
words with `markup.replace(/<[^>]+>/g, "")` (11 Oct 2026).
**Cause**: the same miss as the entry above, three days on. That entry fixed
the code and wrote the rule down, and prose did not stop an agent writing
the pattern again in a test.
**Fix**: the helpers take tags out in a loop until nothing changes
(`without`). `pnpm check:tag-strip` (`scripts/check-tag-strip.mjs`) now fails
a tag pattern replaced with nothing in one pass, anywhere in `apps`,
`packages` or `e2e`; prepush and CI run it.
**Rule**: to read markup's words, loop the replace until the string stops
changing, or put a space where the tag was. Never one pass with `""`.
**Category**: security · CodeQL on PRs · `scripts/check-tag-strip.mjs`

## A notice's button sat against its words, on twenty screens

**Symptom**: on Orders, the late-rule notice drew "Change it" and the
dismiss cross straight after its sentence, with the rest of the bar empty,
and its glyph a few pixels above the words (owner, 11 Oct 2026). Invoices'
overdue notice, Subscriptions' unpaid one and about twenty others did the
same.
**Cause**: each caller laid out its own row inside `Notice` (words with
`flex-1`, then a button) and expected the row to span the bar. `Notice`'s
text column had no `flex-1`, so the row was only as wide as its content
and the button had nothing to be pushed across. The glyph is set on the
first line of text, and a row with a button in it is taller than a line.
**Fix**: the text column in `Notice` takes the row's width, so every such
row reaches the right edge; `align="center"` sets the glyph level with a
row the caller's button made taller, and the callers with such a row pass
it. The late-rule notice uses the `action` slot.
**Rule**: a button that belongs to a notice goes in `action`. Where the
caller needs its own row, it passes `align="center"`.
**Check**: `packages/ui/src/components/ui/notice.test.tsx`.
**Category**: design system · `packages/ui/src/components/ui/notice.tsx`

## A toast took the press meant for a row's menu, on a phone

**Symptom**: `products-list.spec.ts` ("quick look, Stop selling with Undo, and
Duplicate") failed on the phone project in CI on `development`, both tries:
the press on the row's "More actions" timed out because a toast "intercepts
pointer events" (11 Oct 2026). It had passed on the pull request and locally,
and had been written off as flaky before.
**Cause**: the test searches down to one row, so on a phone that row sits at
the foot of the screen, where toasts are drawn. The test had just pressed
Undo inside a toast, and its pointer stayed there. A toast under the pointer
waits rather than going, so it never left: waiting 20 seconds for it failed
every time. Before, the run passed only when the list happened to lay the
row clear of the toast.
**Fix**: the spec moves the pointer off the toast, waits for the toasts to
go, then presses the menu.
**Rule**: in a browser spec, after pressing a button inside a toast, move
the pointer away (`page.mouse.move(1, 1)`) and wait for
`[data-sonner-toast]` to reach 0 before pressing anything that can sit under
it on a phone. A test that fails "sometimes" has a cause; read the call log
before calling it flaky.
**Category**: tests · `docs/patterns/frontend-verification.md`

## The loser of a booking race was told the class was full, not that they were booked

**Symptom**: on the release pull request, one integration shard (RLS mode)
failed `account-bookings.controller.db.spec.ts`, "two tabs racing for one
class": the two answers were 201 and 409 as they should be, but the 409
carried no `reason: "already-booked"` (11 Oct 2026). The same test had
passed on every run before it.
**Cause**: when two bookings race, Postgres stops one of them, and can tell
it so while the other is still committing. The service then read at once for
"does this customer hold the slot already?", on another connection, and
sometimes read before the winner's booking could be seen. Finding nothing,
it sent the plain "fully booked" refusal. A real customer with two tabs
would have been told a class with room in it was full.
**Fix**: the loser of a race reads again, briefly (20, 80, then 200 ms),
before the refusal is decided (`RACE_REREAD_MS`,
`bookings/public-bookings.service.ts`; `lostRace` in `reservation.ts`). A
refusal that reaches the service as Prisma's own error (P2002, P2034) is
read the same way, where before only a `ConflictException` was.
**Rule**: after a transaction loses a race, a read on another connection
may not see the winner yet. Read again before deciding what the loser is
told.
**How it was confirmed**: the spec would not fail on demand (30 of 30 passes
without the fix), so the cause was measured in Postgres itself: two
Serializable transactions racing to insert the same slot, 600 times, with
the loser reading on another connection the moment it was refused. In 11 of
599 lost races the winner's row could not be read yet; in all 11 it could
50 ms later.
**Check**: the spec itself, run twelve times in RLS mode after the fix.
**Category**: backend · `docs/patterns/backend-data-and-money.md`

## The signed-in apps were unindexed by accident, and their tabs didn't say what they were

**Symptom**: none reported. Found 12 Oct 2026 in an audit before early
access. The workspace, accounts and the console said "do not index" nowhere
in production: no `X-Robots-Tag`, no robots tag in a root layout. They
stayed out of search engines only because they redirect to sign-in, and on
17 Oct accounts' sign-in, sign-up, password and invitation pages answer 200
to anyone. Live, the workspace's redirect to sign-in also carried none of
next.config's headers, not even HSTS. And the tabs: Home had no title, no
title named the business, one record page named its record, accounts'
`/account` and its 404 read "Sign in · Saroh", and Settings › Plan and
billing fell back to the bare "Saroh" while plans were hidden.
**Cause**: nothing set any of it. The dev environment's `noIndex()` runs
only where `DEV_ACCESS_KEY` is set. next.config's `headers()` reaches what
Next answers, never what the middleware answers itself, and on Workers the
files in `public/` and `/_next/static` are served without running the Worker
at all. Titles were each page's own business, so a page that forgot showed
its layout's.
**Fix**: `robots: { index: false, follow: false }` in the three root
layouts, and `X-Robots-Tag: noindex, nofollow` with the security headers
from three places: next.config, `withPrivateApp`
(`packages/auth/src/private-app.ts`) outermost in each `middleware.ts` /
`proxy.ts`, and `public/_headers`. Accounts' sign-in page carries the one
share card a pasted link to any signed-in page previews, static, with
`og:url` and the canonical fixed to `/login`; the invitation and
reset-password pages send no referrer. Titles: `‹Page› · ‹Business› ·
Saroh` from the shell's layout (`lib/page-title.ts`), a record by its
reference or name and never a person, every not-found titled.
**Check**: `pnpm run check:titles` (every page titled, each root layout
noindex) and `check:security-headers` (the three places agree and the
middleware is wrapped), both in prepush and CI; `private-app.test.ts`,
`page-title.test.ts`.
**Rule**: a header meant for every answer is set where the answer is made:
next.config for pages, the middleware for what it answers, `_headers` for
files. Curl the redirect, not only the page. And "private because it
redirects" is not a mechanism.
**Category**: security · frontend · `docs/patterns/frontend-app-structure.md` → Titles, and staying out of search

## The marketing site's files went out uncacheable, and its comments promised a nightly rebuild that doesn't exist

**Date**: 12 Oct 2026 · saroh.in
**Symptom**: an SEO audit of production found every fingerprinted script,
stylesheet and font served `Cache-Control: public, max-age=0,
must-revalidate`; each page's hero screenshot taking about a second to its
first byte through `/_next/image`, with no cache header; `/tools/link-preview`
rendered on every request while every other content page was a file; and
five comments (and the deploy workflow's header) saying a page dated today
appears "through the nightly rebuild at 00:00 IST" or "the root layout's
five-minute revalidate". Nothing rebuilds at night and nothing revalidates.
**Cause**: on Workers, files in `public/` and under `/_next/static` are
served without the Worker, so they get Cloudflare's default header and none
of next.config's; nobody had looked at a response header on production.
`next/image` on OpenNext re-encodes per request. The page awaited
`searchParams` for one optional `?url=`. And the comments described a plan
(KTD-2) the owner had ended on 9 Oct ("no scheduled deploys"): the docs
were corrected then, the code's comments weren't. `proxy.ts` asked the
clock whether Help was shown, so at midnight on 17 Oct it would have sent
help.saroh.in to a `/help` the running build didn't have.
**Fix**: `apps/saroh.in/public/_headers` (a year, immutable, for
`/_next/static/*`; a day for `/shots/*`; the four security headers for
every file). Screenshots as files with a `srcset`
(`scripts/shot-sizes.mjs`, `lib/shot-sources.ts`, `shot-image.tsx`). The
tool reads `?url=` in the browser through `readAddress`. The comments say
what is true, and `builtContext()` asks the build's own moment
(`SAROH_BUILT_AT`) for anything that answers per request about a dated
page. Launch day is a checklist:
`docs/architecture/runbooks/LAUNCH_DAY_17_OCT.md`.
**Check**: `public-headers.test.ts`, `lib/shot-sources.test.ts` (a missing
sized copy fails, naming the command), `app/(site)/seo-pages.test.tsx` (the
link preview page takes no props and awaits nothing),
`lib/help-host.test.ts`.
**Rule**: a static site's caching is set where its files are served, so
curl a file on production, not only a page. A page that reads one optional
query parameter reads it in the browser. And when a plan is dropped, grep
the code's comments for it the same day: a comment that promises a job is
read as the job existing.
**Category**: performance · frontend · devops · `docs/patterns/frontend-app-structure.md` → saroh.in and search

## Three unit tests passed on the laptop and failed on CI: an address, two timeouts and a pattern built from text

**Date**: 2026-10-12 · **Area**: tests · CI
**Symptom**: the batch's gate passed in full (`pnpm prepush --all`), and its
pull request failed "Unit tests" and CodeQL. `redirects.test.ts` expected the
waitlist to move to `http://localhost:3000/signup` and got
`https://accounts.saroh.in/signup`. `seo-pages.test.tsx` and
`service-editor.test.tsx` each lost their first test to the five second
limit, and in the editor's file every test after it failed too. CodeQL
flagged "Incomplete string escaping" in `bookings-view-switch.test.tsx`.
**Cause**: three different things, none of which the laptop shows.

- CI sets `NEXT_PUBLIC_ACCOUNTS_URL`; the laptop's unit run does not. The
  test compared `launched("open")`, which falls back to the production
  address, with `SIGN_UP_URL`, which reads the variable.
- The first test in each of the two files loads a whole page. That takes
  two to three seconds here and more than five on a shared runner. A test
  that times out is not unmounted, so the next tests find its page.
- A test helper made a `RegExp` from an address and escaped only `?`.
  **Fix**: the redirect test passes the address the site was given, and checks
  the unset default apart. The two files take `vi.setConfig({ testTimeout:
20_000 })`, as the template picker's and the turn-on sheet's already do. The
  helper finds the tag by plain text.
  **Check**: the tests themselves. Nothing new in `prepush.sh`: it cannot make
  the laptop slow, and CodeQL runs only on GitHub.
  **Rule**: a test never compares a value that reads an environment variable
  with one that does not. A test file whose first test renders a whole page
  sets its own timeout. A test never builds a pattern from text: find it with
  `includes`, or write the pattern out.
  **Category**: tests · devops · `docs/patterns/devops-tooling-and-deploy.md`

## A browser test that types in a list's search, then clicks a row at once, loses the click

**Symptom**: the gate failed `subscriptions.spec.ts` on desk and phone, on
both tries: the row was clicked and the quick look never opened. By hand the
same steps worked every time.
**Cause**: the shared list narrows a moment after the last keystroke and
redraws its rows. Playwright clicked the row in that moment, so the press
landed on a row that was replaced before the click finished. A person cannot
type and click that fast; a test always does.
**Fix**: the test waits for the list's own count ("1 of 8 subscriptions")
before it opens the row.
**Check**: the test itself. Agents do not run browser specs, so a spec an
agent edits is run once against the local stack before the gate
(`playwright test <file> -g "<name>" --no-deps`).
**Rule**: after typing in a list's search, a browser test waits for the
count or for the row it does not expect to go, then clicks.
**Category**: tests · `.agents/skills/saroh-browser-tests/SKILL.md`

## A new plan version was published, and the pricing page still showed the old one

**Symptom**: version 4 of the plans went live on the development API
(`GET /public/pricing` answered it), the marketing site was rebuilt twice
after that, and its pricing page still drew version 3: the old prices and a
yearly switch the new version doesn't have.
**Cause**: the site is static and reads the published plans once, as it is
built, with `cache: "force-cache"`. The deploy workflow keeps `.next/cache`
between runs so a build recompiles only what changed, and that folder also
holds every answer a build fetched (`fetch-cache`). So each build replayed
the answer the first one got. A publish started a new build, as designed,
and the build never asked the API.
**Fix**: the deploy workflow removes `apps/*/.next/cache/fetch-cache` before
it builds. The compile cache stays.
**Check**: `check:deploy-env` fails when the workflow builds without dropping
it first.
**Rule**: a cache kept between builds may hold code, never data. Anything a
static build reads from the API is read afresh by every deploy.
**Category**: devops · `docs/patterns/devops-tooling-and-deploy.md`

## A second plan version was published from the version before the last one, and undid it

**Symptom**: on the development console, version 5 of the plans was
published with three wording changes. Ten minutes later one more change was
published as version 6, and version 6 was version 4 plus that one change:
everything version 5 had changed was gone. Nothing warned anyone.
**Cause**: a draft is a copy of a published version, and neither side
checked which one.

- A version with paid plans isn't live at once: it waits until its plans
  are at the billing provider, and the version before it stays live. The
  editor showed and copied the live version, so in that wait it opened on
  the old wording, and the first edit started a draft from the version
  under the one just published. Publish was held while the version waited;
  the draft stayed, and went out once it was live.
- The editor never said which version it had copied; the API wrote down
  whichever was live. So a page that was read before a publish (a second
  tab, a page the browser's Back restored as it was left) started its draft
  from the old version just the same.
- A page restored by Back was never read again: Next puts its own router
  state back as the page is shown, and drops a `router.refresh()` asked for
  at that moment.

Reproduced in a browser on the local stack, on each of the three.
**Fix**: a draft starts from the newest published version, waiting or live,
and the editor shows that one. A start names the version it copied, and the
API refuses it (409, the draft's conflict shape with `newestVersion`) when a
newer one has been published; a publish is refused the same way when one
went live after the draft was started. The refused changes stay on screen,
listed, with "Start again from version N". The page is read again when it
comes back into view, after every write that changes versions and while a
version waits for billing; restored by Back, it loads again. The status bar
has a Save draft button that says Saved, and when.
**Check**: `catalogue-writes.db.spec.ts` (a stale start, a start under a
waiting version, a publish a scheduled version overtook), `draft-dto.spec.ts`,
and `plans-shell.test.tsx` (the start names its version, a refused start
keeps the edit, focus and Back read the page again).
**Rule**: a draft that is a copy of something says what it copied, and the
server refuses it when that is no longer the newest; it never fills that in
for the client. "Live" and "the newest published" are different while a
version waits, and an editor starts from the newest. A page restored from
the back/forward cache is loaded again, not refreshed.
**Category**: admin · pricing · `docs/patterns/frontend-data-and-state.md`

## A business in its first month moved between paid plans for nothing, and used the dearest one for the first month's amount

**Symptom**: found 13 Oct 2026 in a test payment on the dev environment,
with the first-month offer on both paid plans. A business on Free started
the dearest plan with its first month, a minute later switched to the
cheaper one, and two minutes later switched back. Each switch was a new
checkout with nothing charged and the same first-charge date, and each took
effect at once.
**Cause**: the quote read "the business is `TRIALING`" as "another paid
plan is still a trial, to the same end". It never looked at which plan the
offer was on or which way the business was moving, so the first month
followed the business from plan to plan. Free during a first month took
effect at once for the mirror-image reason: "a trial paid nothing ahead",
which stopped being true when the first month began to cost something
(DEC-093).
**Fix**: DEC-159. When a change takes effect is one rule
(`billing/change-timing.ts`) that the quote, the change and the webhook all
read: a dearer plan starts today at its full price, and anything else waits
until what was paid for has run out, a first month included. The first
month's provider subscription is cancelled at once when the business leaves
it, because it has no cycle to end with and would otherwise take the full
charge at the month's end.
**Check**: `checkout-quote.spec.ts` fails if any target plan quotes a
`TRIAL` while one runs. `checkout.db.spec.ts` replays the three steps and
asserts the plan kept, the dates and what the provider is told.
**Rule**: an offer belongs to the thing it is set on, and is spent by the
business once. A state like `TRIALING` says where a business is, never what
its next change costs: ask `change-timing.ts`.
**Category**: backend · `docs/patterns/backend-billing-and-classes.md`

## The Privacy page's date moved, and the footer's copy of it didn't

**Symptom**: a later pull request failed CI on
`packages/ui/src/lib/saroh-links.test.ts`: "privacy is the marketing site's
own publishOn", expected 10 Oct, received 13 Oct. The change that moved the
date had passed the gate and CI the day before.
**Cause**: the day a legal page publishes is written twice: in the marketing
site's table (`content/resources.ts`) and in `@saroh/ui` (`PUBLISHED_ON`),
which the other apps' footers read. The test that holds them together lives
in the package, and the gate and CI run only the tests of what a change
touches. A change to the site's table alone never ran it.
**Fix**: the package's date follows the site's.
**Check**: the marketing site's own `content/resources.test.ts` now compares
the two as well, so moving either date runs a test that sees both.
**Rule**: a test that ties two files together sits where a change to either
one runs it, or it is written on both sides.
**Category**: tests · `docs/patterns/devops-tooling-and-deploy.md`

## Two tooltips over one icon button

**Symptom**: hovering the products quick look's Previous button showed
"Previous (K)" and "Previous product (K)" stacked over each other (owner,
16 Oct). The variant row's Remove button did the same.
**Cause**: `IconButton` turns its `label` into a tooltip, and a `<Tip>` was
also wrapped around it with near-identical words.
**Fix**: the extra `<Tip>`s are gone. Where a `<Tip>` is wanted (shorter
words than the accessible label, or why a button is disabled), the button
sets `tooltip` itself.
**Check**: `pnpm run check:icon-button-tips` (prepush and CI) fails on a
`<Tip>` around an `<IconButton>` that doesn't set `tooltip`.
**Rule**: an icon button is its own tooltip; never wrap it in another.
**Category**: frontend · `docs/patterns/frontend-design-system.md`

## A hint opened by itself when a sheet opened

**Symptom**: opening a product's quick look showed "Previous product (K)"
straight away, with no pointer over it (owner, 16 Oct).
**Cause**: a sheet moves focus to its first control as it opens, and Radix
opens a tooltip on any focus, keyboard or not.
**Fix**: `Tip`'s hint opens for a pointer over the control, or for focus that
didn't arrive within a second of a mouse, pen or touch press anywhere on the
page (a press that opened a sheet, which then focused its first control).
Tab still shows it. (`:focus-visible` was tried first; jsdom can't tell
keyboard focus from any other, so it broke the keyboard test.)
**Check**: `small-pieces.test.tsx` — "shows no tooltip for focus a press just
moved there", beside "shows the label as a tooltip on keyboard focus".
**Fix**: `Tip`'s hint opens only for a pointer over the control or for focus
the keyboard brought (`:focus-visible`). Focus left by a click, or moved by
a sheet or dialog, shows nothing. Tab still shows it.
**Check**: none automatic yet (jsdom has no real `:focus-visible`); checked
by hand in the quick look. A browser spec for it belongs with the next
quick-look spec change.
**Rule**: a hint answers a hover or a keyboard visit, never a focus the app
moved.
**Category**: frontend · `docs/patterns/frontend-design-system.md`

## Everyone but the owner was told "No locations yet" and "Product not found"

**Symptom**: on Northwind, an Admin's New product and Import said "No
locations yet" and Edit said "Product not found"; a Member opening Edit got
the same "not found" instead of the read-only editor (16 Oct audits, SEV 4).
**Cause**: `listBusinessStores()` started from `GET /stores`, the locations
the signed-in person OWNS (`StoreOwner`/`StoreMembers`), and only then kept
the business's. Ownership decided what a role could see, and the edit page
turned "not in my list" into `notFound()`.
**Fix**: the list is the business's storefronts (`GET /organizations/:org/
storefronts`, scoped by the API); a role without `store:read` falls back to
the locations it was invited to. A failed read throws (`readBusinessStores`
gives `null`), and the chooser says "Couldn't load your locations", never
"No locations yet". Edit never calls `notFound()` for a product that exists;
`store:write` decides read-only.
**Check**: `lib/stores/business-stores.test.ts` (never asks `GET /stores`
for a role that can read the business's locations; a failure is not `[]`),
and `e2e/tests/products-roles.spec.ts` (Admin edits and creates, Member
reads, Admin's import chooser lists every location).
**Rule**: what someone sees comes from the business, what they may change
from their permissions; never from who owns a location.
**Category**: frontend · `docs/patterns/backend-auth-and-access.md`

### A Razorpay cancel ended a paid month at once (17 Oct 2026)

**Symptom**: on launch day the owner paid ₹1.18 for Grow's first month,
stopped the autopay, and was on Free straight away: "The plan has ended".
Saroh's own Change plan → Free keeps the month; this didn't.
**Cause**: the webhook only kept the plan for a `cancelled` event when Saroh
had a move waiting (`runsToMoveDate`). A cancel made at the provider (a UPI
or bank app, Razorpay's page) has none, so it fell through to
`status: CANCELLED`, which access reads as Free.
**Fix**: `billing-webhook.service.ts` — a `cancelled` event with no move
waiting and a paid period still running sets Free from that period's end
(`endTermAtInTx`), first month included. `halted` (payments failed for good)
still ends it at once.
**Check**: `checkout.db.spec.ts` — "autopay stopped at the provider in the
first month" and "… mid-period".
**Rule**: nothing paid for is cut short (DEC-093), whoever ends the autopay.
**Category**: backend · `docs/patterns/backend-billing-and-classes.md`

### Saroh invoices were written with no buyer email (17 Oct 2026)

**Symptom**: on launch day the owner's first Saroh invoice billed the
business by name and address only: no email, no phone. Razorpay's customer
for the business had an empty name and GSTIN, and a business with no
registered address could set up autopay with nothing on its profile.
**Cause**: three gaps. `SarohInvoicesService.recordInTx` wrote
`billToEmail: null` (a placeholder from U17 never filled) and the model had
no phone. The checkout asked for an address only when a GSTIN was given,
so a business could be charged with no address or state. And Razorpay's
`POST /customers` with `fail_existing: "0"` hands back an existing customer
(same email and phone) **unchanged**: one made before the business had a
legal name or GSTIN kept them empty for good.
**Fix**: `billing/billing-details.ts` — every checkout that charges or sets
up autopay (all but a move to Free, and the legacy `POST billing/subscribe`)
is refused with a 400 naming the field until the business has a billing
name, an email, a whole registered address (line, city, six-digit PIN) and
a state; the quote's `billingDetails.missing` tells the change-plan dialog
what to ask, in place. The invoice now carries the billing email (the
owner's, by the checkout's own rule) and `billToPhone`, and prints both. An
existing Razorpay customer whose name, email or phone differ is updated
with `PUT /customers/:id` (failure-tolerant; only a customer made for this
business, see the next entry). Customers made before
are left as they are until the business next checks out.
**Check**: `billing-details.spec.ts`, `billing-details.db.spec.ts` (each
missing field refused before the provider; what was given kept),
`saroh-invoices.db.spec.ts` (email and phone on the invoice and its
renewal), `billing-provider.spec.ts` (the PUT), `saroh-invoice-terms.spec.ts`
(the paper).
**Rule**: a field on Saroh's invoice is filled where the invoice is
written, or the column does not exist; never a `null` placeholder. Who is
billed is checked before money, by the checkout, not after.
**Category**: backend · `docs/patterns/backend-billing-and-classes.md`

### Razorpay could charge while Saroh showed Free, or not at all for a paid plan (17 Oct 2026)

**Symptom** (a review, before any real case): a checkout replaced or lapsed
and approved late took the money with no plan, no invoice and no word; a
halted subscription paid through Razorpay's link stayed on Free; a
past-due business that chose Free kept being retried by Razorpay; an
upgrade's subscription, its charges still ahead, was told to end "at
cycle end" and would take a full charge; a renewal cancelled before it
started left the paid plan running forever, unbilled.
**Cause**: each path assumed the provider did what it was asked. Razorpay
cancels only an active or authenticated subscription, and the cancel job
dropped every refusal as "already cancelled"; `onCheckout` ignored any
event on a checkout that wasn't OPEN or SCHEDULED; CANCELLED → ACTIVE was
illegal, so a charge on it was answered 200 and dropped;
`leavesWithCycle` only knew TRIALING as "no cycle running"; the RENEW
branch cleared the move it ended.
**Fix**: `paid-after-end.ts` and the webhook's `onDroppedCheckout`,
`onLeftCheckout`, `chargedAfterCancel` (honour, or refund a double charge
automatically, DEC-164); `provider-cancel.job.ts` asks where a refused
subscription stands and retries; `expire_by` on every subscription and a
checkout capped at its start date; `charges-start.ts` for
`leavesWithCycle`; the RENEW branch moves to Free on the same date.
**Check**: `billing-safety.db.spec.ts`, `checkout-term.db.spec.ts` ("a
renewal cancelled at the provider before it starts"),
`billing-provider.spec.ts` (expire_by, standing, refund).
**Rule**: a provider's refusal or a late event is an answer to act on,
never "nothing to do"; money the provider took always ends in a plan, an
invoice, or a refund.
**Category**: backend · `docs/patterns/backend-billing-and-classes.md`

### A grandfathered business that bought Pro kept Grow's limits (17 Oct 2026)

**Symptom** (a review): every business from before launch has a `plan`
override (grandfathering); one that paid for Pro was charged for Pro and
read Grow everywhere until the override ended.
**Cause**: `effectivePlanId` let the newest live plan override win over the
plan billed, unconditionally.
**Fix**: `packages/pricing-catalog/src/overrides.ts` — with the catalogue's
prices (`planPriceOf`) the dearer of the billed plan and the override's
wins; the access read reports an override only when it is the plan read,
so `planEnding` says nothing for one shadowed.
**Check**: `access.test.ts`, `catalogue-access.db.spec.ts`,
`entitlement.service.spec.ts`, `entitlement.plan-override.db.spec.ts`.
**Rule**: an override is a gift; it never takes away what is paid for.
**Category**: backend · `docs/patterns/backend-billing-and-classes.md`

### Renewal invoices kept the GSTIN given at checkout (17 Oct 2026)

**Symptom** (a review): a business that corrected its GSTIN or moved state
kept the old GSTIN and tax split on every renewal invoice, while the
address came from its profile.
**Cause**: `invoiceRenewalInTx` passed the checkout's snapshot
(`billToOf(checkout)`) for every charge of its subscription.
**Fix**: the snapshot only for the checkout's own first charge; a renewal
is billed from the live profile.
**Check**: `saroh-invoices.db.spec.ts` — "a renewal is billed to the
business as it is now".
**Rule**: a snapshot is for the moment it was taken.
**Category**: backend · `docs/patterns/backend-billing-and-classes.md`

### A suspended business couldn't stop paying (17 Oct 2026)

**Symptom** (a review): a SUSPENDED business — still billed — got 403
ORGANIZATION_NOT_ACTIVE moving to Free or lowering an add-on.
**Cause**: billing routes declared no lifecycle class, so the guard read
them as `new`, which suspension refuses.
**Fix**: a `lower-charges` class (open while the business is billed or
winding down) on change-plan and add-ons; the services ask `new` for
anything that charges more.
**Check**: `organization-lifecycle.policy.spec.ts`,
`billing-safety.db.spec.ts` ("a suspended business …").
**Rule**: whoever is charged can always stop being charged.
**Category**: backend · `docs/patterns/backend-auth-and-access.md`

### One owner's two businesses shared a Razorpay customer, and each checkout renamed it (17 Oct 2026)

**Symptom** (review, before release): the `PUT /customers/:id` added the
same day would rewrite the name of a customer another business owned, and
send a GSTIN Razorpay's Edit Customer doesn't document; a monthly checkout
waited on two Razorpay calls it never used; `+91…` against `…` made it PUT
on every checkout.
**Cause**: `fail_existing: "0"` matches on email and phone. The owner's
email and phone are the same for each business they own, so the second
business is handed the first's customer.
**Fix**: `razorpay.provider.ts` `ensureCustomer` PUTs only when the
customer's `notes.organizationId` is this business's (else logs
`billing_customer_shared`), sends only name, email and contact in the PUT
(GSTIN on create only), and compares phones without +91 or a leading 0.
`checkout.service.ts` asks for a customer only for a yearly order.
**Check**: `billing-provider.spec.ts` (shared customer, no-notes customer,
+91, PUT body), `checkout-term.db.spec.ts` (monthly asks for no customer,
yearly one).
**Rule**: a provider record found by a person's email or phone is not the
business's until its notes say so; update only what the provider's docs
list for that call.
**Category**: backend · `docs/patterns/backend-integrations.md`

### A CSV update set live products back to Draft and wiped blank cells (17 Oct 2026)

**Symptom** (review): importing with "update existing" and the status
column left blank turned live products into drafts; a blank description,
photo or customer phone cell erased what was there; a row that took a
product out of the archive was not counted against the plan's product cap.
**Cause**: `imports.service.ts` built one `data` object for create and
update with `status: v.status ?? "DRAFT"` and `?? null` for the rest, and
`addsProduct` counted only `CREATE` rows.
**Fix**: an update writes only the cells a row fills (status, description,
photo, each customer field); a new product still starts as Draft. A row
that moves an archived product to any other status counts as an add in the
room check and in "import only what fits", as the editor's restore does;
`archivedAt` is stamped and cleared as the editor does.
**Check**: `imports/imports.db.spec.ts` (blank cells keep values),
`plan-limits.db.spec.ts` ("an import row that brings a product back from
the archive counts as one more").
**Rule**: a blank cell is no value — an import never clears what a cell
doesn't say; a write that can change status asks the cap the same way as
the editor's.
**Category**: backend · `docs/patterns/backend-nestjs.md`

### Razorpay showed no customer on a subscription until it was paid (17 Oct 2026)

**Symptom.** In Razorpay's dashboard a subscription Saroh created read "No
customer yet" while waiting to be approved, and "No customer details" once
cancelled; only a paid one showed an email and phone, taken from the payer.

**Cause.** The code assumed `POST /subscriptions` doesn't take a
`customer_id`, so only yearly orders were linked to the business's Razorpay
customer; a monthly subscription carried who it bills only in its notes.
The assumption was never checked: in test mode Razorpay takes `customer_id`
on create and returns it.

**Fix.** Every checkout asks for the customer (`ensureCustomer`) and a
subscription is created with its `customer_id`.

**Rule.** A provider limitation is checked against the provider in test
mode before code is built around it (`backend-integrations.md`, Razorpay
customer).

### The double-charge refund failed on the real database's check (17 Oct 2026)

**Symptom.** A signed `subscription.charged` for a double charge returned
500 on the local stack: `AdminAuditEvent_outcome_check` refused the refund's
claim row, so nothing was refunded. Every integration test had passed.

**Cause.** The claim wrote `outcome: "QUEUED"`; a migration's CHECK allows
only SUCCESS, FAILURE and DENIED. The integration suite builds its schema
with `prisma db push`, which never applies a migration's CHECK, so the specs
couldn't see it.

**Fix.** The claim is written as SUCCESS (its action says a refund is owed).

**Rule.** A column a migration constrains takes only the values the CHECK
lists, whatever `schema.prisma` types it as; a new write path is run once
against the migrated dev database before it ships (`apps/api.saroh.in/AGENTS.md`,
"The integration suite builds its schema with prisma db push").

### A paid plan's invoice had no payment and no customer (17 Oct 2026)

**Symptom.** A NEW checkout paid in Razorpay test mode through the window
left `Subscription.providerCustomerId` null and Saroh's invoice
`providerPaymentId` null: nothing tied the payment in Razorpay's dashboard
to the invoice or the business.

**Cause.** The return from paying (`checkout-confirm.service.ts`) wrote the
invoice from `GET /subscriptions/:id`, which carries no payment, and the
charge's later `subscription.charged` found the period already invoiced and
was dropped. The customer id was copied from the checkout only, so a
checkout made before customers were linked (or whose customer call failed)
gave the subscription none, and a move to Free cleared it.

**Fix.** The status lookup asks `GET /invoices?subscription_id=` for the
paid invoice's `payment_id`; a later event for the same charge fills in an
invoice's missing payment or customer; the customer comes from the checkout
or the provider's event and is never cleared; `SarohInvoice` keeps
`providerCustomerId`; the `billing.payment.notes` job puts Saroh's invoice
number on the payment (`provider-ids.db.spec.ts`).

**Rule.** Every money row keeps the provider's ids both ways
(`backend-integrations.md`, "What Saroh keeps of Razorpay's ids").

### A billing problem an operator had to act on reached no operator (17 Oct 2026)

**Symptom.** A refused double-charge refund, a provider cancel stuck for
days, a webhook for a subscription Saroh had no row for: each left an
ERROR log line and, at most, an admin note on one business, which only
someone with a support session could read. The Billing role saw none of
it, and a webhook that matched nothing was marked processed as "ignored".

**Cause.** The ops notice wrote a note, not something listable; the
webhook's no-match branch had no outcome but "ignored"; nothing read back
what Razorpay took, so a charge whose webhook never arrived was never
noticed.

**Fix.** DEC-166: every ops notice also writes a `BillingAction`, listed
across businesses in Admin › Billing › Needs action and flagged in the
directory; an unmatched charge or subscription event is raised and left
not applied; the daily `billing.reconcile` raises a payment with no
invoice and an amount that differs (`billing-reconcile.db.spec.ts`,
`admin-billing-controls.db.spec.ts`).

**Rule.** A money problem the code gives up on is a row an operator can
list and close, never only a log line or a note (`backend-jobs.md`,
Saroh billing).

### Admin Jobs couldn't retry the cancel that stops a closing business's billing (17 Oct 2026)

**Symptom.** A `billing.provider.cancel` of a business scheduled for
deletion failed on a network error; Admin › Jobs called the retry
"unsafe", so Razorpay could renew-charge the closing business.

**Cause.** `classifyJobs` refused every job of a business not ACTIVE, on
the rule that a retry acts for the business. A cancel, a refund and
payment notes stop or give back money; they never act for it.

**Fix.** `PROTECTIVE_JOB_TYPES` are retried whatever the lifecycle
(`admin-operations-protective.db.spec.ts`).

**Rule.** A guard that refuses on a business's state lists the jobs that
protect money as exceptions, with a spec.

### A db spec's afterAll clean-up failed with "Cannot use a pool after calling end" (17 Oct 2026)

**Symptom.** `admin-billing.db.spec.ts` passed every test and still
reported "Test suite failed to run: Cannot use a pool after calling end on
the pool". Moving its `deleteMany` before `app.close()` didn't help.

**Cause.** The integration setup's own `afterAll`
(`test/integration-setup.ts`: truncate, then end the pool) is registered
before the spec's and runs first, so any query in the spec's `afterAll`
meets a closed pool.

**Fix.** The spec's `afterAll` only closes the app; the setup's truncate
clears every row.

**Rule.** An integration spec never cleans rows up in `afterAll`: the
setup truncates after every file.

### A move to Free dropped a year the business had already paid for (17 Oct 2026)

**Symptom** (review, before release): a monthly business that had paid a
yearly order waiting to start could press Cancel plan (or pick Free); the
paid SCHEDULED checkout was cancelled, its move cleared, the business put
on Free, and nothing refunded or flagged the year's money.

**Cause.** `cancelOffer` hid Cancel only when the plan _now_ was yearly,
and `toFree` gave up every OPEN and SCHEDULED checkout alike — but a
SCHEDULED one-time checkout is paid at authorisation, unlike a scheduled
autopay.

**Fix.** `toFree` refuses with a 409 (`paid-year-scheduled`) while a paid
year is scheduled; `cancelOffer` hides Cancel whenever the scheduled
checkout is `ONE_TIME`.

**Check.** `billing-safety.db.spec.ts` ("a monthly plan whose next year is
already paid is never moved to Free"), `plan-view.test.ts`.

**Rule.** Code that gives up a checkout asks whether money was already
taken for it; a paid one is refused or refunded, never dropped
(`backend-billing-and-classes.md` › Cancelling a plan).

### A retried Razorpay create read its own lost answer as another business's (17 Oct 2026)

**Symptom** (review): a customer made at Razorpay whose answer was lost (a
timeout, or the 40-second transaction around the call rolling back) left
no id in Saroh; the retry got "already exists" for that same customer,
took it for the owner's other business, and made a second customer
without the phone. A checkout whose customer call failed went on and
Razorpay made a third customer of its own from the prefill.

**Cause.** "Exists" was read as "someone else's" without asking whose; the
id was stored in the same transaction as the provider call; a checkout
treated "couldn't ask" like "refused".

**Fix.** On "exists", the same create with `fail_existing: "0"` names the
customer, adopted when its notes' `organizationId` is this business's; the
lock's transaction only holds the lock and each id is stored the moment it
is answered, on its own connection; a customer Razorpay made at an earlier
payment is adopted; a checkout whose customer can't be made is a 503 before
the subscription is made.

**Check.** `billing-customer.db.spec.ts` ("a create whose answer was lost",
"paid before DEC-165", "a provider that can't make the customer stops the
checkout").

**Rule.** A provider write with no idempotency key is followed by a lookup
that can recognise Saroh's own earlier write (its notes), and its answer is
stored outside any transaction that can still roll back
(`backend-integrations.md`, Razorpay customer).

### A Razorpay blip left an autopay live while Saroh showed Free (17 Oct 2026)

**Symptom** (review): a cancel answered with a 5xx, a 429 or a network
error got the queue's five quick retries (about 30 s) and was then FAILED,
so the provider subscription went on charging; a cancel already running
when the webhook honoured a payment could queue itself again and cancel
the subscription just reinstated.

**Cause.** Only a refusal joined the long retry chain; `withdrawProviderCancelsInTx`
takes back only PENDING jobs, and the handler never re-read whether the
subscription was the business's again.

**Fix.** After the queue's last try an unanswered cancel joins the same
chain (standing `unknown`, operator note at 8 tries); the job stands down,
before asking the provider and before queuing itself again, when the
business is billed through that subscription again and isn't closing.

**Check.** `billing-safety.db.spec.ts` ("a provider that can't answer: the
queue's quick retries, then the long chain", "a cancel still in flight
…is withdrawn").

**Rule.** A job whose failure leaves money moving never ends on the queue's
short backoff; it hands itself to a long chain with an operator note, and
re-reads the state it acts on before every provider call
(`backend-jobs.md`, `billing.provider.cancel`).

### Double charges: a spurious "refund by hand", and a second plan honoured (17 Oct 2026)

**Symptom** (review): a dropped checkout paid while another plan ran got a
`subscription.activated` (no payment named) that told the owner to refund
by hand, then a `subscription.charged` that refunded the same payment
automatically. A checkout dropped because a late payment reinstated the
old plan was honoured when paid too: two plans paid for one period.

**Cause.** Every paid phase was recorded as the double charge, though only
`charged` names the payment; `droppedCheckoutConflictInTx` looked only at
other checkouts, not at a plan reinstated with no checkout of its own.

**Fix.** An `activated` event naming no payment stops the autopay and
leaves the refund to the charge that names it; a checkout dropped as
`plan-reinstated`, or a NEW one paid while a paid plan's period runs
through another subscription, is a conflict (refund path).

**Check.** `billing-safety.db.spec.ts` ("an activation naming no payment",
"halted, a new plan started, then the old one paid").

**Rule.** A webhook phase that carries no payment never stands in for the
one that does; "nothing conflicts" asks what the business is billed for,
not only which checkouts exist (`paid-after-end.ts`).

### An owner's new email never reached Razorpay (17 Oct 2026)

**Symptom** (review): the billing email is the first owner's account
email, but an owner who changed it (Better Auth's change-email) kept
receiving Razorpay's receipts at the old one, and Saroh's next invoice
disagreed with Razorpay's customer.

**Cause.** The customer sync was queued only by sign-up, Settings › Business
and checkouts; the user row is written by Better Auth with no hook, and a
change of owners queued nothing.

**Fix.** `@saroh/auth` `onUserEmailChanged` (Better Auth `user.update`
before/after hooks); the API queues `billing.customer.sync` for every
business the user owns; a role change to or from OWNER and an owner
leaving queue it too.

**Check.** `auth-layer.test.ts` (`userDatabaseHooks`),
`billing-customer.db.spec.ts` ("the owner's email reaches the customer").

**Rule.** A value copied to a provider is re-sent from every place that
writes its source, including writes another library makes
(`backend-integrations.md`, Razorpay customer).

**Since (18 Oct 2026).** DEC-167 replaced DEC-165's customer per business
with one per billing profile, which holds its own billing email: an
account email change and a change of owners no longer touch billing, so
`onUserEmailChanged` and the owner-change queueing were taken out, and
the customer follows the profile's saves (`billing.profile.sync`). The
rule stands for the profile's own fields.

### The contact form's focus test flaked on CI (17 Oct 2026)

**Symptom.** `contact-form.test.tsx` "send another message" failed on CI (focus still on `<body>`) and passed locally and on development.

**Cause.** The form moves focus in an effect after the card changes over; the test asserted `document.activeElement` straight after the click, so a slow runner could check before the effect ran.

**Fix.** The assertions wait (`await waitFor(...)`): the message box's, then the thanks heading's, which flaked the same way on #972.

**Rule.** Focus that a component moves in an effect is asserted with `waitFor`, never synchronously after the event (`docs/patterns/frontend-verification.md`).

### The order Edit panel didn't open on CI's phone run (17 Oct 2026)

**Symptom.** `order-detail.spec.ts` "Add an item before preparing" failed on CI's phone run, twice in a row (no `Edit #` dialog), and passed locally on desk and phone and on development.

**Cause.** The press on "Edit items or address" landed before the built page was ready to answer it, so it did nothing; one press, then a wait for the dialog, never recovers.

**Fix.** The spec presses until the panel opens (`expect(...).toPass`, as `business-settings.spec.ts`'s `openSheet`).

**Rule.** A browser spec that opens a sheet or dialog presses again until it shows, never once and waits (`saroh-browser-tests` skill).

### The release PR showed a conflict that wasn't there (18 Oct 2026)

**Symptom.** Release PR #976 (development → main) showed "conflicting" on GitHub and ran no CI, although a local merge of development into main was clean.

**Cause.** Main and development had two merge bases. The demo-business units of #972 were cut on 16 Oct from main (its #956 release merge commit) instead of from the batch, so that main-only commit reached development, while development's own history (#973) had reached main through #971. GitHub's mergeability check fails on such a criss-cross even when git merges it cleanly.

**Fix.** The release went from a branch that is development with main merged in (#977), so GitHub saw no conflict. Once it merged, main contains development again, and the next release has one base. Main is never merged into development (owner).

**Rule.** Work branches start from development or a batch made from it, never from main; unit worktrees are created from the batch branch by name. `pnpm run check:branch-base` (in `scripts/prepush.sh`) refuses a branch holding a commit main has and development doesn't (`docs/patterns/devops-tooling-and-deploy.md` › Branches, batches and pull requests).

### A job with no business was refused under RLS (18 Oct 2026)

**Symptom.** The batch gate's integration run under RLS failed 276 tests with `new row violates row-level security policy for table "Job"`, plus a CHECK on `BillingProfile` and one on `BillingCheckout`; the plain integration run passed.

**Cause.** `billing.profile.sync` was queued with no `organizationId`, since a billing profile spans businesses, but it is queued inside a business's transaction, where the Job policy takes only that business's rows. Two specs made rows the migrations' CHECKs refuse (a profile with an empty email, an UPGRADE checkout with no start). The unit agents ran their specs only without RLS, and `db push` has no CHECKs.

**Fix.** The enqueue reads the transaction's business (`current_setting('app.current_organization_id')`) and records it on the job, or none outside one; the specs were made true to the constraints.

**Rule.** A job written inside a business's transaction carries that business's id, even when its work spans businesses. Every unit's specs are run with `TEST_RLS=on` before the unit lands, not only in the gate (`docs/patterns/backend-jobs.md`, `.agents/skills/saroh-migrations/SKILL.md`).

### Billing profiles: six holes the code review found (18 Oct 2026)

**Symptom.** The DEC-167 review found: a renewal moving a business to a profile deleted with its owner's account failed on `Organization_billingProfileId_fkey` on every webhook and sweep; a switch dropped a running coupon; a business left without a profile couldn't upgrade until its renewal; an Admin's `GET checkout` handed out the profile's email, phone and GSTIN; an app from before profiles couldn't create a second business; and the migration's data move had never met a row.

**Cause.** `BillingCheckout.billingProfileId` has no foreign key, so it outlives the profile; the switch rule treated "no profile" as a profile to move from; the handoff was built for every `billing:read` caller; the onboarding refused a missing choice even when there was only one; the replay runs migrations on an empty database.

**Fix.** The repoint checks the profile exists (else adopts, leaves the pointer and raises `billing_profile_gone`), account deletion raises `billing_profile_owner_left`; `discount-running` 409; no profile applies at once; handoff and quote profile gated on `billing:manage` and ownership; one profile is the default; `pnpm run check:migration-fold` runs the migration on fixtures.

**Rule.** A data migration that moves rows gets a check against fixtures beside the replay (`check:migration-fold` is the example); an id column without a foreign key is checked before it is written to one that has one (`docs/patterns/backend-billing-and-classes.md`).

### A profile was refused the customer its owner's other business already had (18 Oct 2026)

**Symptom.** On saroh.io the billing-profile backfill's second run still queued one profile, whose sync failed with "the provider has a customer with these details": the seeded demo owner's profile (no phone, one of the owner's twelve businesses on it).

**Cause.** Under DEC-165 each business had its own Razorpay customer, with the owner's email. The profile's create was refused as a duplicate, and the customer Razorpay handed back named, in its notes, another business of the same owner that is on no profile yet. Adoption took a customer only for a business on the profile, so this one counted as someone else's; without a phone to withhold, the retry was refused too.

**Fix.** A profile may also adopt a customer for a business its owner owns (OWNER membership) that is on no profile yet. Never one naming another profile, another owner's business or a business on another profile, nor one another profile holds (`billing/billing-customer.ts`, `isOwn`). The owner's memberships are read outside the business's RLS context (`outsideOrgContext`), because a checkout runs scoped to one business and Membership is isolated per business, so inside it only that business's membership would be seen. The fake provider now refuses the same email with no phone as Razorpay does.

**Rule.** A read that spans an owner's businesses (memberships, anything org-isolated) is made with `outsideOrgContext`, and its spec runs one path scoped to a single business under `TEST_RLS=on`. A job runs with no context, so a job-only test passes either way (`docs/patterns/backend-data-and-money.md`, cross-business reads).

### The console said a module was On while its release was off (18 Oct 2026)

**Symptom.** A business page's "What they see" listed Bookings under "On" for a business whose Bookings release was off for everyone: the business saw no Bookings, and the operator was told it had them. A module outside their plan with plan limits enforced read On the same way.

**Cause.** The console worded only the business's own switch (`OrganizationModule.status` in the business page's `modules` panel). Whether a business can use a module is `ModuleAvailabilityService.evaluate()`: the release, their switch, the project, the plan and readiness, in that order. The console re-derived the answer from one of those gates.

**Fix.** `GET /admin/organizations/:id/modules/state` (`admin/admin-business-modules.service.ts`, `organization:read`, no support session) runs `evaluate()` for every module that isn't hidden, as the business's owner role, and returns On, Off or Locked with the gate in the way, its reason in words, the fix, dependencies as information, and "Plan limits not enforced yet" once per business. `lib/what-they-see.ts` only words that answer. Hidden modules are left out by `moduleHidden` in `capabilities/module-registry.ts`, the source `moduleRolledOut` reads.

**Rule.** A console or app screen that says whether a business can use a module reads `evaluate()`'s answer through the API, never one gate's row; dependencies are information, never a blocker the workspace doesn't enforce (`.agents/skills/saroh-module-capability/SKILL.md` › Rules; `admin-business-modules.db.spec.ts` checks the release-off case).

### A component test stalled for ten seconds on a ⋯ menu (18 Oct 2026)

**Symptom.** In the Releases component tests (U7), opening a dialog from a Radix `DropdownMenu` item blocked the event loop for 2 to 11 seconds a test, enough to time out. The same dialog opened from a plain button took milliseconds.

**Cause.** When the menu closes, Radix looks for somewhere to put the focus, and every candidate is checked with `getComputedStyle`. In jsdom that cascades jsdom's whole built-in stylesheet through `nwsapi` for each element, which is slow. A browser does it in microseconds, so the screen itself is fine.

**Fix.** `components/releases/releases.test.tsx` mocks `@saroh/ui/dropdown-menu` with plain buttons (`role="menuitem"`). The real menu is covered by the browser spec `e2e/tests/admin-releases.spec.ts`. A dialog opened from a menu is a controlled `OperatorDialog` (`open`, `onOpenChange`, no `trigger`), and the menu doesn't hand the focus back to ⋯ while one is open (`onCloseAutoFocus`).

**Rule.** A vitest that opens a Radix menu mocks the menu, and leaves the real menu to the browser spec. A test that suddenly takes seconds is usually jsdom's `getComputedStyle`: profile it with `--pool=forks --execArgv=--cpu-prof` before raising the timeout.

### Mark verified kept a password nobody had proven (19 Oct 2026)

**Symptom.** The owner, reviewing U9's Mark verified, asked what happens if the account wasn't the person's own. Anyone can sign up with someone else's email and set a password; Better Auth then refuses that password until the address is proven. When staff pressed Mark verified, `emailVerified` became true and the stranger's password started working. When the real owner later signed in with a code, nothing was removed, because Better Auth's `revokeUnprovenAccountAccess` only runs for an address that is still unverified.

**Cause.** Mark verified set `emailVerified` and nothing else. Staff can check the mailbox is the caller's; they can't know who set the password on an address nobody had proven. Nothing records who set a password, so there is nothing to "track"; the only safe answer is to treat it as unproven.

**Fix.** `markVerified` (`admin/admin-sign-in-help.service.ts`) does what a first code sign-in does: in the same transaction it deletes the `credential` account and every session, and the ledger row says whether a password was removed (`unprovenSignInRemoved`, `sessionsEnded`). Provider accounts stay. The dialog tells staff the person signs in with a code and can set a new password. `admin-people.db.spec.ts` checks it, plain and under `TEST_RLS=on`.

**Rule.** Anything outside Better Auth that marks an address verified removes the password and sessions set before the address was proven, as `revokeUnprovenAccountAccess` does. An audit metadata key never contains `password`, `credential`, `token` or `secret` (`SECRET_BEARING_KEY` refuses the write).

### A redesign took away per-plan counting (19 Oct 2026)

**Symptom.** In the admin plan editor's new feature sheet (U12), how a feature's limit is counted (in total or each month) could only be set for every plan at once. Before, each plan set its own. The owner: "we should have full control, I thought we are only improving the UI and not changing the functionality".

**Cause.** The unit's agent folded the per-plan "Counted" select into one "on every plan" control to match the mock, and flagged it only in its report.

**Fix.** Each plan's line in the feature sheet has "Counted on <plan>" again (`components/plans/plans/module-row.tsx`); "Counted, for every plan at once" stays as a shortcut and shows "Differs by plan" when they differ. `sheets.test.tsx` checks a single plan can count differently.

**Rule.** A redesign changes how a screen looks and reads, never what it can do. Every control the old screen had is still reachable on the new one; a unit that thinks a capability should go stops and asks the owner before building it, and the brief says so.

### Billing profiles passed every test and still needed fixing in a browser (19 Oct 2026)

**Symptom.** #1015's pages passed unit, component and db tests. Tried by hand on the local stack (owner: "the UI has to be verified"), saves from accounts.saroh.in were refused until U24 sent an `Origin` header with server-side writes, and four smaller problems showed: a 10-digit Indian phone was refused ("Start with + and the country code") although the box shows +91; a saved phone read "+919876543210"; the Move dialog's "+ A new billing profile" lost the business being moved; the Move dialog said "pays for 0"; and the State list was in GST-code order, not by name.

**Cause.** Component tests mock the server actions and the API, so nothing exercised the real request; the phone rule asked for a + that an owner in India never types.

**Fix.** `normalisePublicPhone` (API) and `phoneProblem` (app) read a number typed without + as Indian (10 digits, a trunk 0, or 91 / 0091 in front); accounts shows phones grouped (`phoneLabel`); the Move dialog's link carries `&bill=<business>` so the new profile bills it; "pays for nothing yet"; states by name.

**Rule.** A unit with a form that writes is not done until one save of each kind has been made in a browser on the local stack (`docs/patterns/frontend-verification.md`); a phone field takes the number as an owner says it.

### A saved plans draft listed add-ons nobody touched (19 Oct 2026)

**Symptom.** On the admin Plans screen, after one price edit was undone, the draft bar said "0 changes, not live yet" and then "14 businesses on Grow and Pro would move at their renewal"; "Changes in this draft" listed eight "Add-on changed" rows.

**Cause.** `draftChanges` (`components/plans/preview/changes.ts`) compared add-ons with `JSON.stringify(was) !== JSON.stringify(now)`. A draft read back from the API has its keys in another order and empty fields filled in, so equal add-ons looked different. The bar's count came from the API check, which compares field by field, so the two halves of one sentence disagreed.

**Fix.** `sameValue` compares by what a value says: key order doesn't count, and a missing field equals null or undefined. `preview.test.tsx` has an add-on read back in another order. The empty draft now says "No changes in this draft yet."

**Rule.** Never compare objects with `JSON.stringify`; a value that made a round trip through the API changes key order. Use a field-by-field or order-blind compare (`sameValue`, `sameCell`, `samePlan`).

### Hidden words for screen readers widened whole pages on a phone (19 Oct 2026)

**Symptom.** At 390px, every admin Billing page measured 420px wide. The tab strip scrolled and clipped correctly, so nothing visible ran off the edge, but the document was wider than the screen.

**Cause.** A tab's count badge carries `sr-only` words ("1 open"). `sr-only` is `position: absolute`. The strip's scroller (`ScrollX`) had `overflow-x: auto` but no positioning of its own, so the absolute text was placed against the page, not the scroller, and its clipping didn't apply.

**Fix.** `ScrollX`'s scroller is `relative` (`packages/ui/src/components/ui/scroll-x.tsx`). That fixes every tab strip and wide table built on it. Found by loading every admin route at 390px and checking `scrollWidth`; the cause was found by hiding one section at a time.

**Rule.** An element that clips with `overflow` must also be the positioning parent (`relative`) if anything inside it can be absolutely positioned, including `sr-only` text. A phone check measures `documentElement.scrollWidth`, not only what looks cut off.

### "You're on the team" turned into "can't be used" the moment someone joined (19 Oct 2026)

**Symptom.** The browser test for a staff invite reached Join the team, the API accepted (200), and the page then showed no "You're on the team". A real invitee would have read that their invite can no longer be used, right after joining.

**Cause.** `acceptStaffInviteAction` deleted the invite's cookie once the invite was over. In Next, a server action that sets or deletes a cookie re-renders the page, so the server page ran again: with no token, and an invite now used, it drew "gone" over the client's answer. Final refusals ("You're already on the team") were lost the same way. Unit tests mocked the action, so none saw the re-render.

**Fix.** The action leaves a ten-minute `saroh_staff_invite_done` cookie (joined or the final refusal's code) in place of the token, and the page draws that outcome before anything else (`app/staff-invite/page.tsx`, `doneAfterAccept` / `doneWords`).

**Rule.** A server action that changes a cookie re-renders its page. Whatever answer the client is showing must survive that render: let the page draw it from the server state, not only from the client's `useState`.

### Staff invites failed with a 500 when two were sent at once (19 Oct 2026)

**Symptom.** Under the parallel browser run, `POST /admin/staff/invites` answered 500 `TransactionWriteConflict`.

**Cause.** Invite, resend and withdraw run Serializable transactions with no retry; another staff write at the same moment (any test granting access) failed the snapshot. Accept already retried.

**Fix.** All three go through `serializable()` in `admin-staff-invites.service.ts`, which runs again on `isSerializationFailure`; the checks inside run again, so a real conflict is still refused.

**Rule.** Every `isolationLevel: "Serializable"` transaction retries a serialization failure a few times (`isSerializationFailure`), or says why it must not.

### A seed test passed locally and failed in CI on DATABASE_URL (19 Oct 2026)

**Symptom.** PR #1037's Unit tests job failed on `seed/staff.test.ts` ("grants no console access on a database that isn't on this machine"): `Cannot read properties of undefined (reading 'upsert')`. `pnpm prepush --all` had passed.

**Cause.** The test called `seedStaff(prisma, undefined)` to mean "no URL", but an `undefined` argument takes the default, `process.env.DATABASE_URL`. CI's unit job sets that to a localhost name, so the seed ran against the stub; the local gate had no DATABASE_URL, so it returned null.

**Fix.** The test stubs `DATABASE_URL` (`vi.stubEnv`) instead of passing `undefined`. The next CI run then failed `user-menu.test.tsx`, which expected `https://accounts.saroh.in/…` while CI sets `NEXT_PUBLIC_ACCOUNTS_URL` to a local address; it now compares with `billingProfilesUrl`. `scripts/prepush.sh` runs the vitest and seed steps with CI's unit job environment (`CI_UNIT_ENV`), so both read the same values.

**Rule.** Passing `undefined` never tests "not set" for a parameter with a default. A test that depends on an environment variable sets it itself; the local gate runs unit tests with CI's environment.

### Clearing a saved phone "didn't save" in a hand check, and the product was fine (19 Oct 2026)

**Symptom.** Settings › Business › Contact › Phone on your website: with a phone saved, the number box was emptied with chrome-devtools `fill` and Save pressed. The sheet closed with no request and no toast, and the phone stayed. Changing it to another number saved.

**Cause.** The checking tool, not the field. Puppeteer's `Locator.fill(value)` (what chrome-devtools `fill` runs) empties a text box by setting `input.value = ""` in the page and then types what is new; for `""` there is nothing to type, so no `input` event fires. React tracks a controlled input's value through that same property, so it never hears the change: `PhoneInput` keeps its number, react-hook-form stays clean, and the sheet's `!isDirty` path closes it without a request. Any controlled field emptied that way behaves the same; another number "worked" only because it was typed key by key. A person's Select all + Delete or Backspace fires `input` with `""`, and `PhoneInput` sends `""`, the sheet sends `{ profile: { phone: "" } }`, and the API clears it. Every other edit form with a phone was read for the same bug (customer edit sheet, customer form, invoice details, site Contact and CTA fields, accounts billing profile, admin lead and teammate profile, the site's Me sheet): each sends `""` or `null` for an emptied phone.

**Fix.** No product change. Pinned instead: `business-field-sheet.test.tsx` ("clearing a saved phone and saving sends it empty") and `phone-input.test.tsx` (a saved number emptied sends `""` and stays empty after the box is left). The same test with the box emptied the way `fill("")` does it (`el.value = ""`, no event) reproduces the browser's "nothing sent".

**Rule.** In a hand check, empty a field the way a person does: click it, Select all (Meta+A), Backspace (`press_key`), never `fill("")`. Before calling a "clearing doesn't save" bug, read the field's value back from React's side (the form's request, or the field after a re-render), not the box. `docs/patterns/frontend-verification.md`.

### A held Came or cancel that never got there stayed on screen (19 Oct 2026)

**Symptom.** Review of the Bookings rebuild: Came, Didn't come, a cancel and a class cancel on the calendar, All bookings and the booking page are held ten seconds, then written. When the write threw (offline, a deploy mid-request) the row stayed Came or Cancelled with no message and nothing saved; a refused first mark also wiped a newer mark made inside the ten seconds. Several Undos had the same shape: Undo sent a whole snapshot (the week as the sheet opened, all four person rules, every "Who can book it" box) over changes made since.

**Cause.** `startHold` ends a hold whose commit throws as `failed`, and `useHold` only dropped it: no `onUndo`, no toast. Each screen's refusal branch restored its "was" value unconditionally. And Undos were written as "put back the state before", not "take back this change".

**Fix.** `useHold` catches a commit that throws (`UNREACHED`) or answers `{ ok: false }` (the API's reason), says it and runs `onUndo`; callers return the action's result and their `onUndo` restores only while their own mark is still shown (`use-calendar-actions.ts`, `bookings-view.tsx`, `use-outcome-mark.ts`). Undos send only what their change changed: person rules the one key, "Every <weekday>" the week as saved minus its range, "Who can book it" its own fields merged into what is shown; and a new change dismisses the previous Undo toast.

**Rule.** A held commit returns its result to `useHold` and never swallows a throw itself; its `onUndo` takes back only its own change. An Undo sends the inverse of its change, never a snapshot of the whole thing. `docs/patterns/frontend-error-feedback.md` → the ten-second hold.

### Review of the Bookings rebuild: races a sequential spec never sees (19 Oct 2026)

**Symptom.** The code review of batch-2026-10-19-1 found, with every spec green: asking again for a rules change could overwrite an approval or turn-down that committed first (a 500 against the decided-reason check); two people saving different rules of one person lost one change, and Undo put back a change someone else made; two `PUT saved-views` at once left two "opens on" rows; a backdated own rate over a replaced one hit the table's trigger (500); the sweep re-picked an invoice forever when the month's first later manager was off commission; and booking a new phone could make a second contact beside a walk-in order's.

**Cause.** Read-then-write by id at Read Committed (`findFirst` then `update where id`) re-checks only the id after waiting on a lock. Saves wrote a whole object built from a row read outside the transaction. A replace (deleteMany + create) had no lock and no unique index. An ended `BusinessCommissionRate` row is immutable, but the overlap rule still tried to end it. The sweep's SQL and `linkForPaymentInTx` described "the later manager" differently. And in a Serializable transaction the snapshot is taken by its first statement, so an advisory lock taken later in it does not make a Read Committed writer's commit visible; under the RLS proxy, even the ambient `prisma` inside a `$transaction` callback joins that transaction.

**Fix.** Lock the row (`FOR UPDATE`) or guard the write (`updateMany where status = 'WAITING'`, act on `count`); re-read under the lock and write only the changed columns, returning only those as `previous`; `pg_advisory_xact_lock` on the replace's key; refuse a new own rate over an ended one with a 409 naming its days, and only cut (not end) a rate replaced from a day to come; one SQL rule for the sweep equal to `linkForPaymentInTx`; after taking the phone lock, read the phone's contact on its own connection (`outsideOrgContext`) and retry the reservation when it exists. The month's lines on assigning a manager are written after the link commits, one short transaction per business. Each has a db spec that runs the two writers at once or holds one lock by hand (plain and `TEST_RLS=on`).

**Rule.** A spec for a write that can race runs the race: `Promise.allSettled` of the two writers, or one writer held on the lock in a test transaction while the other starts. Two code paths that pick "the same" row (a job and its sweep) share one written rule and a test of its edge case. `docs/patterns/backend-data-and-money.md`.

### A sideways strip in a flex row zooms the phone out (19 Oct 2026)

- **Symptom:** on All bookings on a phone, the floating New booking button and row menus sat in the wrong place; browser specs tapped the wrong thing.
- **Cause:** the view-chip strip (`overflow-x-auto`) sat in a flex item without `min-w-0`, so the item grew to the chips' full width (816px) and the phone zoomed the whole page out.
- **Fix:** wrap the strip in a `min-w-0` item (`components/bookings/bookings-view.tsx`).
- **Rule:** any horizontally scrolling strip inside a flex or grid item needs `min-w-0` on that item; `expectNothingHiddenSideways` in phone specs catches it.

### CI-only unit timeouts on drawn sheets (19 Oct 2026)

- **Symptom:** `profile-list.test.tsx` (accounts) timed out at 5s on CI; 1s locally.
- **Cause:** the first sheet open in jsdom loads the shared phone field's country picker; CI runners are several times slower.
- **Fix:** `testTimeout: 15_000` in `apps/accounts.saroh.in/vitest.config.ts`.

### Two phone specs on development after #1039: a press before hydration, and a business picked by name (19 Oct 2026)

- **Symptom:** development CI (run 39274313584, shard 3/4) failed `bookings-desk.spec.ts` "a booking paid online is cancelled with the refund choice" on the phone, first try and retry (`Cancel booking` never showed after More), and `calendar-month.spec.ts` "What to show rises from the foot" once (no dialog). Both had passed on the PR and in the local gate.
- **Cause:** (1) #846's lost click again. In both traces the press landed on the server-drawn button before the page's own client components had hydrated: the shell's links prefetched before the click, the page's own (`/bookings/all`, `/calendar?month=…`) only after it. On a slow runner, a page's own content can hydrate well after the shell. (2) The refund spec read the first showcase business, by name, with an upcoming booking paid online. That day it was CarePoint Clinic, where the demo user is a Member (front desk), not the owner whose refund choice the spec reads.
- **Fix:** `e2e/fixtures/press.ts` `pressUntil(button, answer)` presses until a Locator shows or a check holds, and never presses again once it has (a toggle or a late sheet isn't pressed shut). Both specs use it for every first press after a load: More, New booking, Came, What to show, a day. The refund spec reads only businesses where the demo user holds `payment:manage` and `booking:write`. `calendar-month.spec.ts`'s sideways check polls, and measures against the width set, not `innerWidth`.
- **Rule:** the first press on a page after `goto` or `reload` goes through `pressUntil` (`saroh-browser-tests` → Waiting). A spec that reads a showcase business it doesn't name picks it by what the session may do there, never by list order. No lint catches a bare first click, because a click after an awaited state change is fine. The older specs' inline `toPass` loops do the same job; new code uses the helper.

### Insights drew money from before the period as the period (20 Oct 2026)

**Symptom**: Northwind, Insights › Overview, Last 4 weeks (22 Sep to 19 Oct):
the sentence said "₹5,48,284 came in over the last 4 weeks", and the chart's
"Last 4 weeks" bar for the week of 21 Sep read ₹8.3L, more than the whole
period.
**Cause**: the twelve bars were calendar weeks (Monday to Sunday), each marked
PERIOD when four of its days fell inside the window. The 21 Sep week held one
day from before the period and all of its money was drawn as "now"; the dark
bars never added up to the sentence.
**Fix**: the bars are rolling weeks ending today (`moneyBuckets`,
`apps/api.saroh.in/src/modules/analytics/period.ts`): each window's bars hold
exactly its days (a 3-month window's oldest bar holds the days over whole
weeks, and is never "best week"), so the PERIOD bars add up to money in and
the BEFORE bars to the period before.
**Rule**: a picture of a window is cut on that window's own days.
`money.db.spec.ts` asserts the PERIOD and BEFORE bars sum to `moneyIn` for
7 days, 4 weeks and 3 months, and that the day before the period sits in a
BEFORE bar; `period.spec.ts` checks the bars cover each window exactly.

### The Home and Insights release gate: four app bugs no spec had reached (20 Oct 2026)

**Symptom.** The first `pnpm prepush --all` on batch-2026-10-20-1 failed 34 browser tests. Most were the new specs' own mistakes (below), but four were the app: What sells answered "Couldn't load Insights" on every business; Calendar only's New on Home named only "Sending invoices" as outside their role; Needs you's "24 more orders" link was 17px tall on a phone; a phone's Bookings opened from Home's Book someone dropped `?new=1` from the address under the open flow; and a booking made by hand beside another answered 500 under load.

**Cause.** (1) `best-customers.tsx`, a server component, called `avatarInitials()` from `@saroh/ui/avatar`, a "use client" module: on the server that import is a client reference and calling it throws. Its unit test renders it in jsdom, where it is a plain function. (2) Home's New dropped every module whose readiness read DISABLED, and readiness is DISABLED for a role the module doesn't reach (`UNAUTHORIZED`) as well as for a module the business has off. (3) `coarse:min-h-11` on a `TextLink` inside a `<p>`: an inline `<a>` ignores min-height. (4) `useOpeningView` replaced the address with List's and kept nothing else. (5) A serialization failure inside a `$queryRaw` arrives as `P2010` "Raw query failed. Code: `40001`", which `isSerializationFailure` did not read, so `reserve` threw it as a 500 instead of "That changed while you were booking. Try again."

**Fix.** (1) `initials` from `@/lib/names` (`@saroh/ui/lib/names` underneath); `share-image-thumb.tsx` takes `webImageUrl` from `@saroh/ui/lib/share-facts` too. (2) `homeNewModuleKeys` counts a module that is on for the business but closed to the role only by `UNAUTHORIZED`, so the role line names it. (3) `coarse:inline-flex coarse:items-center` beside the min height. (4) `withArrival` carries `new` and `contactId` onto the List address. (5) `prisma-errors.ts` reads P2010 with 40001 (in `meta` or the message) as P2034.

The specs' own mistakes, for the next unit that writes one: Insights specs read Rye & Co., which has no Insights module (now Pulse Fitness, read only); `home-needs-groups` made its records with the bare `request` fixture, which carries no session (401), and asserted on every row of a group other tests share; geometry of a sheet or the phone's + was measured while it slid in (poll the box); Home's `<main>` is one when settled, but while it streams the loading frame's `<main>` sits beside it, so wait for the greeting, not `locator("main")`; `.or()` of two parts of the same card matches both; a stretched link's own box is its line of text, its target the row; a group of Needs you whose last row is acted on folds to "All done" while the hold runs (by design, `need-groups.test.tsx`), so a spec opens it again to reach the row's Undo; and `bookings.spec`'s "Book on this day" looked for the day's number in the whole New booking sheet, which matched a recent customer's phone number on some days and nothing on others.

**Rule.** A server component calls no function from a "use client" module (`pnpm run check:client-calls`, in prepush and CI). A module's readiness says what this person can do, not what the business does: read `lifecycle` and the blockers when the question is the business's. `min-h` on a link needs a block or flex box. A page that rewrites its own address keeps the arrival's parameters. Every Postgres 40001 is a lost race, whichever Prisma code carries it.

### PR #1159's first CI run: a replayed Enter, and two jsdom files past 5s (20 Oct 2026)

- **Symptom:** run 39383484916 failed `home-new-menu.spec.ts` "Enter opens it on the first row…" (desk, first try and retry: the menu was open, its first row never focused), `shop.test.tsx` "the bag through a reload … finds the way…" (5088ms) and `new-booking-flow.test.tsx` "books a caller…" (5103ms) with the 29 tests after it. All passed in the local gate; this branch touched none of the unit-tested code.
- **Cause:** (1) The trace has one Enter, ~250ms after the page loaded, while the page's own routes still prefetched. React replayed the pre-hydration keydown on the trigger, which opened the menu, but Radix's document-level keydown listener (attached in an effect) had not seen it, so it treated the open as a pointer's and left focus on the menu, not its first row. The spec's `toPass` only waited for the menu to show. (2) Both files walk whole sheets in jsdom with real settle waits, ~2s a test locally. A test that times out leaves its `act()` running ("overlapping act() calls"), which fails every later test in the file.
- **Fix:** the spec presses Escape and Enter again until the first row holds focus (`toBeFocused` inside `toPass`). Both New booking describes and the bag-through-a-reload describe get `{ timeout: 15_000 }`.
- **Rule:** a keyboard spec's first press after a load waits for the focus it expects, not only for the menu or sheet to show: a replayed press can open it in pointer mode. A jsdom file whose tests take over a second locally sets a describe timeout, so one slow test can't fail the file.

### Demo invoices would have kept their emails after a re-seed (20 Oct 2026)

- **Symptom:** while giving Rye & Co. and Pulse invoices that were emailed and reminded (#1129), a second `db:seed:showcase` run would have left the first run's `INVOICE_SENT` and `INVOICE_REMINDER` messages behind, with no invoice, in Messages.
- **Cause:** `Message.invoice` is `onDelete: SetNull`, so deleting a seeded invoice keeps its emails. The ledger rows and the share log cascade with the invoice; the emails don't.
- **Fix:** both clears (`bakery.ts` `clearVolume`, `run.ts` `clearVolume`) delete `Message` rows on the business's seeded id prefix. Invoice states are planned in one place (`seed/showcase/invoice-states.ts`), and an invoice's status and paid columns come from its planned ledger through `settleLedger`, the API's settle rules, never typed beside it.
- **Rule:** a seed that writes rows a parent's delete only unlinks (`SetNull`) clears them by its own ids. `check.ts` now fails on a status that doesn't follow the payments, a paid date that isn't the last payment's, cheque fields that don't fit, a payment, share or email out of the invoice's life, a rewrite from paper that wasn't cancelled, and a style the API wouldn't store (`backend-billing-and-classes.md` → Payments on an invoice are a ledger → Demo data).

### A backfill run inside the API's container restarted it (20 Oct 2026)

- **Symptom:** running the invoice-payments backfill with `docker exec` in the development API's container (saroh-api-dev) ended with exit 137, and the API restarted once.
- **Cause:** the container has a 448 MB memory limit and the API already uses about half of it. `tsx` compiling the backfill beside it went over the limit, and Docker killed the container.
- **Fix:** run a backfill in a one-off container from the same image: `docker run --rm --network coolify --env-file <the API container's env, written to a mode-600 temp file and removed on exit> --memory 2g -w /repo/packages/database <image> …`. `DATABASE_TARGET_CONFIRM` is read from the URL's database name inside that container, so no value is printed. Dry run first, the real run, then a dry run again that must write 0.
- **Rule:** never run tooling inside a serving container; it shares the container's memory limit with the app.

### Invoice screens: four races and a page that threw its own editor away (20 Oct 2026)

- **Symptom:** the 20 Oct code review (#12–#15) found, on the invoice screens: Remind many could send an older pick (Next, Back, untick, Next, and the first preview answered last); Home's Remind all could show the read from an earlier opening; a double tap on "Email the receipt" sent two; "Share receipt on WhatsApp", offered ten seconds after a payment, did nothing once the details had closed, or opened the next invoice's share sheet once they had moved on; and on a new invoice "Make this my default", the logo or How to pay us sheet, or the business-details step before Issue closed the Style sheet and lost the last 800 ms of typing.
- **Cause:** (1) a read set state on whatever it answered, with no check that it was still the newest. (2) The receipt send had no busy guard and its button stayed on. (3) The offer's toast is a module timer that called the share-sheet opener of the screen that offered it, whatever that screen was showing by then. (4) Those saves went through `saveOrganizationSettings` / `saveBusinessLogo`, which revalidate; any revalidation makes the router read the page it is on again, and a new invoice's address is already `/<id>/edit` while the `/new` tree is drawn, so the form remounted.
- **Fix:** `useLatestCall` (`components/shared/use-latest-call.ts`) drops an answer that is no longer the newest; Back, close and reopen drop what is in flight. The receipt send runs through `runAction` with a ref guard, and its item says "Sending…" and is off. `RecordPaymentSheet` answers whether it is still mounted and on that invoice (`useShareHere`); if not, the toast opens WhatsApp itself. The editor saves the draft first (`saving.flush()`), then uses `saveOrganizationSettingsInPlace` / `saveBusinessLogoInPlace` (`inPlace` on the logo, How to pay us and business-details sheets), which revalidate nothing.
- **Rule:** a screen that can read twice keeps only the newest answer. Anything that sends to a customer has a busy guard. A callback kept past a timer checks its owner is still there and on the same thing. Nothing saved from the invoice editor revalidates (`components/invoices/paper-editor/no-redraw.test.ts` scans the actions and the editor's files).

### Home, reminders and Change who: a paid booking turned down, a shell that built all of Home, and a request of 3,000 queries (20 Oct 2026)

- **Symptom:** the 20 Oct code review found: Home's Turn down cancelled a booking the customer paid during its ten-second Undo (#11); every page's rail badges ran the full Home build, about 20 sources, with the unpaid bills read twice and the overdue-bills where built twice (#16); Remind many with 100 bills made about 3,000 serial queries in one request (#17), and one unexpected error failed every row (#34); Change who answered a lost serialization race with "That time is fully booked." and no retry (#33); two Home specs slept 11 seconds (#24), and the signed-in-request check missed `openNorthwindAs` and `request.get(…)` (#37).
- **Cause:** (1) The cancel after the hold carried nothing about what the merchant had seen, so a payment that landed meanwhile was overwritten. (2) The shell called `getHome()` because Home's actions were the badges' source, and `cache()` only joined it with Home's page on Home itself. (3) Remind many asked `channelsFor` and `remind` per invoice, each re-reading the business's provider, plan, thread switch and zone, and the per-invoice reads one at a time; the send loop rethrew anything that wasn't an `HttpException`. (4) `booking-move.ts` read any 40001 as "full". (5) The no-sleep rule was prose only.
- **Fix:** `DELETE bookings/:id?ifUnpaid=true` re-checks under the booking's locks and refuses 409 "They just paid" (`details.reason: "paid"`); Home's row says it. `GET home?parts=rail` (`HomeService.rail`) returns the ranked actions alone and the shell reads it (`getHomeRail`); a full build shares `unpaidBillsOnce` and one overdue where. `channelsForMany` hoists the business reads, batches the per-invoice ones with IN and reads addresses five at a time (`mapLimit`); Send reminds five at a time with the hoisted reads, and a non-HTTP error is logged and that row says "Couldn't send this one just now." `retrySerializable` tries a move three times with 20–80 ms jitter, then says "Lots of people are booking right now. Try again."
- **Rule:** a held write that runs after Undo carries the state the person saw, and the API refuses when it changed. Every-page reads ask only for what they draw. A batch over records reads business-wide facts once and per-record facts with IN, and each record answers for itself. A serializable write's lost race is retried before it is reported, and reported as busy, not full. `e2e/eslint.config.mjs` now fails `waitForTimeout` in `tests/` and `fixtures/`, and `check-e2e-signed-in-request` also catches `openNorthwindAs` and direct `request.*(…)` calls (a deliberate signed-out call says "signed out on purpose").
- **Also:** integration specs must run with `maxWorkers: 1` (the config's own): `--maxWorkers=2` on the command line overrides it, and two files then TRUNCATE each other's rows mid-test (seen as 11 RLS failures that passed alone).

### The invoice ledger's hand routes skipped guards the others made (code review, 20 Oct 2026)

- **Symptom:** a review of the invoice ledger (#1113–#1129) found money moving where it shouldn't: Cancel credited an invoice a pay link had just paid (#2); a cheque could be marked in the bank on a credited invoice and sent a "paid" receipt, a credit went through while a cheque could still bounce, and credited invoices stayed in "Cheques not in the bank" (#5); two real ₹500 cash payments within ten minutes recorded once, and Undo on the second removed the first (#6); a banked cheque could never bounce (#7); Record payment ran while autopay was charging (#8); Email receipt went out for a cheque not in the bank and stopped its real receipt (#9); Undo after removing a bounced cheque brought it back live (#10).
- **Cause:** each route was written on its own, and one of four skipped the check the others made (`cleared` had no `assertMoneyCanMove`, `record` no `chargeUnderWayOn`). The credit re-checked under the lock only what the API had read a moment before, not what the merchant saw. Repeats were matched on fields (method, amount, reference), which can't tell a retry from a second real payment. "Live" (`isLive`) was used where "in hand" was meant.
- **Fix:** the guards on every route; Cancel and Refund send `expectStatus` / `expectPaidSoFar` and the credit compares them under the ledger lock ("This invoice was just paid. Reload it."), and refuses while a cheque waits; Record payment sends an idempotency key per opening of the sheet (`InvoicePayment.idempotencyKey`, unique per invoice, migration `20261222100000`), and the app says "Already recorded" with no Undo; CLEARED → BOUNCED is allowed and keeps `clearedAt` (the cheque CHECK now allows it); receipts skip a waiting cheque; a bounced cheque is not removable, and Undo puts one back bounced.
- **Rule:** a guard that one ledger route needs, every route that moves the same money needs: `invoice-payments.guard.spec.ts` reads the service and fails a route without `assertMoneyCanMove` or a record without the autopay check. A destructive action re-checks what the person saw, not what the server read. Dedupe a retry on a key the client made, never on matching fields. `backend-billing-and-classes.md` → Payments on an invoice are a ledger.

### Money in was worked out three ways, and the desk read paid from the last method (code review, 20 Oct 2026)

- **Symptom:** a review of #1159/#1162 found (1) the Invoices strip's Paid this month counted ledger payments by `receivedAt`, while Home (Money in today, This week, How it's going, the last 24 hours) and Insights' takings counted an invoice's whole total on its `paidAt`, and Insights only once PAID: a part payment showed nowhere but the strip until the last rupee, then the full total landed on that day; a bounced cheque dropped a whole total out of a past week; a back-dated payment moved it. (2) At the desk, a ₹1,000 booking whose pay link invoice was paid ₹400 by hand on Invoices and ₹600 online read as ₹400 still to take: paid online counted the intents, paid at the desk counted PAID paper whose last method was by hand, and the last method read ONLINE. (3) How it's going and Insights compared part of today with a whole day seven (or 28) days back.
- **Cause:** the ledger (DEC-173) changed what "paid" means, and the readers written before it kept their own reading: the invoice's total and paid date, and the legacy `paymentMethod`, which names only the last payment. Each surface had its own copy of the rule, so nothing made them agree.
- **Fix:** one rule, `invoices/money-in.ts` (`readMoneyIn` for Prisma, `moneyInPaymentSql()` for SQL), read by the strip, Home and Insights; `money-in.db.spec.ts` pins all of them to one figure for a part-paid invoice, a bounced cheque on a paid invoice and a back-dated payment. The desk take, the booking's Due and the calendar's Due read the paper's ledger (`paidOnPaperCents`). The earlier window of a "so far" comparison ends at the same time of day (`beforeSoFar`, `withDaySoFar`). One zone reader (`businessTimezone`), one owed `where` (`OWED_VIEW_WHERE`, `isPastDue`), and one paise parser in the app (`minorOf`, `lib/format/money`).
- **Rule:** money that came in is the ledger by `receivedAt` (an order's paper by `paidAt`), read through `money-in.ts` and nowhere else; what a booking has paid is its paper's ledger, never a payment method; a new money surface joins `money-in.db.spec.ts`. A db spec that writes a PAID invoice gives it its ledger row (`test/ledger-paid.ts`). `pnpm run check:formats` now fails `Math.round(Number(x) * 100)` in the app's invoice, Home and Insights libraries (`backend-billing-and-classes.md` → Money in is one rule).

### A customer's Spent still read PAID invoices after money in moved to the ledger (21 Oct 2026)

- **Symptom:** a customer who had paid ₹4,000 of an ₹8,400 bill showed ₹0 spent (and was not on the Customers list at all if that was their only bill); a bounced cheque on a paid bill dropped the whole bill out of Spent, not just the cheque. Insights' best customers and "came back" read the same way, on the bill's `paidAt`.
- **Cause:** the money-in rule (`invoices/money-in.ts`) moved the strip, Home and takings to the ledger, but `spent.sql.ts` kept `PAID_NON_ORDER_INVOICE` (`i.status = 'PAID'`, the whole total), and the Customers list's "has paid" and Insights' best customers reused it. PAID only means "the ledger covers the total".
- **Fix:** `spentLedgerRowsSql` reads each payment that counts (`moneyInPaymentSql()`), net of credit notes latest payment first; Spent, the list's "has paid on an invoice", best customers' bills (payments received in the period) and "came back" (`paidOnInvoiceSql`) all read it. `PAID_NON_ORDER_INVOICE` is gone. `customer-spent.money-in.db.spec.ts` pins the list, Customer Detail and Insights to `readMoneyIn` for a part-paid bill, a bounced cheque on a paid bill and an order, plain and under RLS.
- **Rule:** nothing works out money a customer paid from an invoice's status or total; it reads the ledger through `money-in.ts` / `spent.sql.ts`. `spent.sql.spec.ts` fails if Spent or the Customers list's people read `i.status = 'PAID'` (`backend-billing-and-classes.md` → Money in is one rule).

### The live "today" read fanned out per service, per tab, uncached (review #4, #21; 20 Oct 2026)

- **Symptom:** On today and the Timetable, polled `no-store` every 30 s by every open tab, worked each site's answer out from scratch: `publicDays` once per service for today, and again over 13 days for every service whenever nothing was free today (every evening, closed days, full days). About 12 queries a call, so 15 services and 50 tabs came to some 20,000 queries a minute for one site. The Live shop polled the whole catalogue (photos, prices, terms) for its "N left".
- **Cause:** each read was written as the booking page's read, per service, and nothing was shared: not between services in one read (the zone, rules, closures and hours were read again for each), nor between visitors, whose answers are identical.
- **Fix:** `LiveReadCache` (`common/live-read-cache.ts`): one answer per site kept 30 s, single-flight, bounded, never a failure, retired early when a start it names begins or the business's day turns. `publicDays` takes a per-read `once` (`onceReads()`) for the business's own reads. On today reads each service's window once (no second fan-out). A success says `public, max-age=0, s-maxage=<what is left of the 30 s>` and its CORS answer is `*` (`EDGE_KEPT_READ`), so a shared cache may keep it without serving one site's origin to another; a 404 or 429 stays `no-store`. Pages poll once a minute (`POLL_EVERY_MS`), a count shows for 75 s (`FRESH_FOR_MS`, longer than a poll plus its slowest read). The Live shop polls `GET /public/sites/:id/shop/stock`.
- **What a visitor sees:** an answer at most 30 s old at the API, then up to a minute and a bit in the page. A time booked or a place taken in that window may still show as free until the next read, and booking it is refused honestly by the booking, which never reads the cache.
- **Rule:** a public read every visitor polls is worked out once per site and shared (`LiveReadCache`), and its several services share the business's reads. `public-today.db.spec.ts` and `public-timetable.db.spec.ts` bound `publicDays` calls per read and per window; a new live read gets the same test.

### A removed customer's name stayed on their done data request (review #19; 20 Oct 2026)

- **Symptom:** after a privacy removal marked a customer's "Ask to remove my data" request DONE, Customers › Requests still named them, and the request kept their email for good.
- **Cause:** the list fell back to `requesterName` when the contact was anonymised, and `markRequestsDoneInTx` left both requester fields as they were; `personal-data.ts` called them kept.
- **Fix:** `markRequestsDoneInTx` clears `requesterName`; the "done" email handler clears `requesterEmail` once that email has gone (migration `20261221120000_data_request_email_cleared` makes it nullable, with a CHECK that only a DONE request may have none). The API names nobody on a DONE row and the list says "A removed customer". `personal-data.ts` marks both cleared.
- **Rule:** a record kept after a removal keeps only what its purpose still needs, for as long as it needs it: say when each field goes in `personal-data.ts`.

### A busy booking page told visitors a free time was fully booked (review #33; 20 Oct 2026)

- **Symptom:** when several people booked at once, a visitor could be told "That time is fully booked." for a time that had room.
- **Cause:** the site's reservation tried once more after a lost serializable race, with no wait; two losses in a row threw the race's message, "fully booked", though no try had seen the time full.
- **Fix:** `reserve` takes `tries` (the site's is 3), 20 to 80 ms apart (`RACE_RETRY_WAIT_MS`), and `busy`, said when every try lost: "Lots of people are booking right now. Try again." A full time is still refused by the capacity check, with its own words.
- **Rule:** a lost race is not an answer: retry with jitter, and when the tries run out say it is busy, never what no read saw.

### Account specs had never run, and a refused form said nothing under the React Compiler (review #25; 20 Oct 2026)

- **Symptom:** the first gate with `SITE_ACCOUNT_AREA=on` failed ten tests. Most were stale specs: an email matched twice on Your details (the emails card says it in a sentence), the Move sheet's first radio was a disabled day, the header's account link had gained "My account", and a DONE data request no longer names anyone (#19). One was a real bug: pressing Close request with no reason showed no "Say why you're closing it", though the jsdom test saw it.
- **Cause:** the specs skipped themselves on every stack without the flag, so they drifted with the screens. The bug: the app builds with `reactCompiler: true`, and the shadcn `useFormField` read errors from the context's `formState`, which only updates when the form's owner re-renders into the field. The compiler memoizes a field whose JSX doesn't change, so after a refused submit React Hook Form held the error and nothing drew it. Vitest runs without the compiler, so the unit test passed.
- **Fix:** `useFormField` (`packages/ui/src/components/ui/form.tsx`) subscribes to its own field with `useFormState({ name })`, as current shadcn does. The specs scope to the region they mean, pick a time by its name, and tell a done request apart by count.
- **Rule:** a spec behind a flag runs on a stack with the flag, or it is not a test; a form's error state comes from a subscription the field owns, never from a parent re-render the compiler can skip. Only a production build (the e2e stack) shows compiler-only bugs.

### Pay at the desk after a failed payment went back to choosing on a busy stack (21 Oct 2026)

- **Symptom:** the gate's phone run of `public-booking.spec.ts` "pay now falls back to the desk" failed twice in a row: after the double tap on "Book it to pay at the desk" the hold was let go, but nothing was booked, no message showed and the page was back on choosing. It passed alone, with its file and with every booking spec at once; only the full suite's load hit it.
- **Cause:** signing in sets the session cookie in a server action, so Next draws the page again in the action's answer, now with `?service=` in the address; `useTimes` loads that service's days again. The Book press is pressed meanwhile. When the days read reaches the database after the hold is written, the customer's own held time is no longer offered, and `chosenStart` (a chosen start _still offered_) falls to null. `leaveHold("desk")` booked `chosenStart`, so with none it quietly went back to choosing. Not from the money batch: `hold-actions.ts` was unchanged; the looks release's day picking only moved which time the test held.
- **Fix:** the desk booking books the start the hold was made for (`times.start`, when it is the held booking's `startAt`), with its person, never the start the public list still offers. `booking-flow.test.tsx` draws the page again with `initialServiceId` while the hold stands and its days no longer offer the time.
- **Rule:** what follows a hold (book it at the desk, pay it, let it go) reads the hold and the choice it was made from, never the public list of free times, which the hold itself empties. A spec that only fails under the full suite is a race to find in the trace's request order, not a flake to retry.

### The waitlist claim link chose a class the list kept behind "Show more" (notices U18; 21 Oct 2026)

- **Symptom:** the batch gate's `site-waitlist-claim.spec.ts` could not find the held class ("Held for you until …") on the booking page the claim link opens, though the summary already said "When: Fri 23 Oct at 11:00 am".
- **Cause:** the class list shows the first `SESSIONS_SHOWN` (10) sessions and offers "Show more classes"; a session chosen by the address (`?service=&date=&start=`) two days out sat past the tenth, so it was chosen but not on the page. The unit flow test used a short list, and the spec had never run before the gate.
- **Fix:** `sessionsOnShow` (`booking-flow/use-times.ts`) shows never fewer sessions than reach the chosen one; both booking layouts (`choose-steps.tsx`, `look-body.tsx`) use it; `sessions-on-show.test.ts`.
- **Rule:** a choice made by the address is always on the page it was made on: a paged or collapsed list opens far enough to show what is chosen. A unit's browser spec is run before its unit is called done, not first in the batch gate.

### "Bring in my details" put the same staff on the page twice, and a look's Preview palette was dropped without a word (DEC-182, DEC-172; 22 Oct 2026)

- **Symptom:** a review asked for the DEC-182 db spec to run before the push; its second fill run filled again instead of finding nothing. With fewer staff than the sample's people, the first run filled the first places and the second started from the first member of staff again, so a team block showed the same people twice. Separately, Live's Preview drew in the gym's dark colours, not its board's.
- **Cause:** `fillPerson` counted staff from the start on every run, never asking who the block already showed; the agent that wrote it couldn't run db specs (they reset a database, which Prisma refuses an agent without the owner's word), so the spec that would have shown it never ran. The palette: `presetSiteStyle` keeps a palette only when `parsePalette` passes, and the board's lime accent reads 1.10:1 as link text; the look-showcase tests checked the palette existed, not that it was kept.
- **Fix:** `fill-details.ts` skips staff already on the block (unit test "finds nothing to fill the second time"); a test that every `LOOK_SHOWCASE_PALETTE` parses.
- **Rule:** a fill or migration-like write is idempotent and its spec runs the same action twice; a db spec an agent couldn't run is run by the owner's consent before the unit is called done, not left to the gate. A style value that can be silently dropped is tested for being kept, not for being present.

### The People drawer carried one owner's unsaved extras to the next person (organizations refactor audit; 22 Oct 2026)

- **Symptom:** open an owner (with another owner in the business) in Settings › Team › People, tick an extra permission, press "Remove from {business}", Keep in the confirm, then Edit anyone else: their drawer showed the first owner's tick as an unsaved change.
- **Cause:** `MemberDrawer` is one sheet that is never remounted between people. `close()` reset both drafts, the role and the extras (`useMemberExtras`), but the owner's Remove path reset only the role.
- **Fix:** Remove resets the extras too (`team/member-drawer.tsx`); `team/member-drawer.test.tsx` ticks, removes, opens another person and checks nothing is ticked. Keying the drawer by person would also fix it but remounts the sheet on close and loses its closing animation.
- **Rule:** a sheet that is reused for one record after another clears every draft it holds on each way out, not only on Close; a test opens it for a second record after each exit.

### Nine trust-boundary gaps a whole-repo audit found (ponytail audit; 22 Oct 2026)

- **Symptom:** a read-only audit, checked line by line against the code, found input from strangers or merchants reaching places it shouldn't: a sign-in `redirect=/\evil.example` (or `/<tab>/evil.example`) leaving Saroh; a public availability read for a century of slots; a merchant's email or WhatsApp relay `baseUrl` aimed at the API's own network; every sign-in behind Cloudflare and Traefik sharing one rate-limit bucket; a GitHub account with an unverified copy of someone's address linking to their account; a public enquiry rewriting a known customer's phone; an unproved domain claim holding a hostname for good; stored IP hashes a laptop can reverse; invitation tokens in request logs.
- **Cause:** each check covered the case its author pictured: `//` but not the `\` and tab the browser rewrites into it; a range checked for order, not length; a relay field added for SendGrid bridges with no address rule; Better Auth's IP reader (which refuses a multi-address `X-Forwarded-For` without trusted proxies) never told our proxies; GitHub listed with Google as always-verified; "fill what was supplied" on a form anyone can send; a claim that never expires; sha256 over a four-billion-value space; new token routes not added to the redaction list.
- **Fix:** `safeDestination` and `safeArrival` refuse `\`, tab, CR and LF; `parseRange` caps a read at `MAX_RANGE_DAYS`; `relayBase` sends a relay through the link-preview SSRF guard on connect and on every send; `trustedProxyRanges` hands Better Auth the proxies Express trusts; `trustedProviders` is Google only; an enquiry fills only empty contact fields; another org's unproved claim lapses after `CLAIM_LAPSE_DAYS`; `hashClientIp` is an HMAC with the server secret; the three invitation routes are in `TOKEN_PATHS`. Each has a test.
- **Rule:** an address, range or hostname that comes from outside is checked against what the platform will do with it (the browser's URL parser, the proxy chain, DNS), not against the string as typed. A new public route with a secret in its path goes into `TOKEN_PATHS` in the same commit. A stored hash of a small value space is keyed.

### A merchant webhook that hit a passing error was kept FAILED for good (money review; 22 Oct 2026)

- **Symptom:** a refund.processed or a mandate event that met a lock timeout or a dropped connection stayed FAILED in the inbox; the provider's redelivery was answered "duplicate" and nothing applied it until staff replayed it by hand.
- **Cause:** `WebhooksService.handle` committed the inbox row first, then on any reconcile error marked it FAILED and answered 200. The row's unique key then turned every redelivery into a no-op. A 5xx is no answer either: Razorpay and Cashfree switch a merchant's webhook off after enough failures, and only the business can switch it back on.
- **Fix:** store, answer, then apply. The inbox row commits with a `webhook.process` job (12 tries, the queue's backoff). The request tries once; an unexpected error answers 200 `queued` and the job retries. A 4xx refusal (an illegal state move) or the job's last try keeps the row FAILED for replay. Only a row that could not be stored is a 5xx. Each try claims the RECEIVED row in its own transaction, so the request and the job never both apply it. `webhooks.service.spec.ts` ("stores, answers 200, then applies"), `webhooks.inbox.db.spec.ts`.
- **Rule:** `backend-integrations.md` › Inboxes are idempotent: a merchant webhook is acknowledged once stored, and a passing error is retried from the inbox, never by the provider.

### A second tab's payment on a paid order was counted, not owed back (money review; 22 Oct 2026)

- **Symptom:** a customer with the order's pay page open in two tabs paid in both; the order showed paid once, but both payments counted as taken and nothing asked for a refund.
- **Cause:** the pay page makes a fresh intent per tab. When the second capture arrived, `applySuccess` saw PAID → PAID as a no-op, took it for an edit's difference, and marked the intent SUCCEEDED with a CAPTURED attempt. Only superseded charges and the invoice path recorded money that arrived for something already settled.
- **Fix:** under the order's lock, a capture on a paid order with nothing left to take (`dueCentsOf` ≤ 0) marks its intent SUPERSEDED and goes through `applySupersededSuccess`: CAPTURED_NEEDS_REFUND, invoiced, shown as owed back, never counted. A balance or a difference charge still has money due and settles as before. `webhooks.service.spec.ts` ("a second tab's payment on an order paid in full is owed back").
- **Rule:** `backend-integrations.md` › Money that arrives for something already settled is kept, not lost: an order's too, decided by what is due, not by the intent's kind.

### Cashfree refused every second payment on the same Order or Invoice (money review; 22 Oct 2026)

- **Symptom:** on a Cashfree business, paying again after a failed try, paying an edit's difference or a balance link, or retrying after a create that timed out answered the customer with a 503 ("online payment is down").
- **Cause:** `CashfreeProvider.createOrderIntent` sent the Order's or Invoice's id as `order_id`, which Cashfree requires to be unique, so the second order on one target was refused. Refunds and refund look-ups also posted to `/orders/<cf_order_id>/…`, while Cashfree's refund API takes the merchant `order_id`.
- **Fix:** each intent sends `<target id>_<12 hex>` and keeps it as `providerIntentId`; refunds, refund look-ups, payment look-ups and the webhook's `providerIntentId` all use it. Intents made before (a numeric `cf_order_id`, no `_`) fall back to their Order's or Invoice's id, passed as `merchantRef` (`cashfreeOrderId`). `cashfree.provider.spec.ts` ("order ids (one per intent)"), `webhook-provider.spec.ts`.
- **Rule:** `backend-integrations.md` › A provider order id Saroh chooses is unique per intent.

### A Razorpay add-on could be put on a business's next charge twice (money review; 22 Oct 2026)

- **Symptom:** found by reading, not seen live: an add-on charge whose Razorpay answer was lost (a timeout, a 5xx) or whose SENT mark failed would be posted again by the job's retry, and the business charged for it twice.
- **Cause:** `billing.addons.sync` moves a row QUEUED → SENT only after `POST /subscriptions/:id/addons` answers. An UNKNOWN answer is rethrown and the row stays QUEUED, and Razorpay has no idempotency key for add-ons, so the retry made a second one.
- **Fix:** `RazorpayBillingProvider.addToNextCharge` first reads the newest add-ons (`GET /addons`, as `findPlan` reads plans) for one on the same subscription whose description is `saroh_ref:<row id>`, and returns it without posting. The lookup decides, so no SENDING state was needed. `billing-provider.spec.ts` ("never adds an item twice").
- **Rule:** `backend-jobs.md` › `billing.addons.sync`: a provider call with no idempotency key looks for its own reference before it creates.

### A job could run twice when it waited behind a long one in the same batch (money review; 22 Oct 2026)

- **Symptom:** found by reading: with two API containers (or two overlapping during a deploy), a job that sat late in a batch could be run by both, so a refund send, a charge or a notice could go out twice.
- **Cause:** `claimDue` claims up to ten jobs under one `lockedAt`, and the worker runs them one by one. While the first ran past `JOB_VISIBILITY_MS` (5 min), the rest of the batch looked abandoned, and another worker reclaimed and ran them while this one still meant to.
- **Fix:** before running each job the worker renews its lease (`JobQueue.renew`: `lockedAt = now` where it is still PROCESSING and `lockedBy` this worker) and skips it, with a WARN, when no row changes. `job-worker.service.spec.ts` ("skips a job of the batch whose lease another worker took"), `prisma-job-queue.db.spec.ts` ("renewing a claimed job's lease").
- **Rule:** `backend-jobs.md` › Terminal writes are fenced on the lease: a claim that covers several jobs is renewed per job before it runs.

### The looks' showcase changed and its db and browser specs never ran until the gate (DEC-182, DEC-172; 22 Oct 2026)

- **Symptom:** the batch gate failed the starter-content db spec (it still copied Live's Gym) and 13 browser tests across the looks' specs; behind them were three real bugs: Folio's next-free sentence read "free on today", Folio's timetable Book link was 30px wide, and a phone's Brand sheet closed when starter content restarted the editor.
- **Cause:** the showcase moved to Prana and the boards' changes landed through agents that ran unit tests only; the db spec and the looks' browser specs, which pin exactly these words and sizes, first ran in the gate. The unit test for the sentence had the same "on today" baked in.
- **Fix:** `next-free-sentence.ts` says "on" only before a date; the Book link is `min-w-11`; the open sheet carries across an editor restart (`use-editor-layout.ts`); the specs read Prana and the boards' intended words.
- **Rule:** a change to what a look or a template draws runs the browser specs that cover it (`pnpm prepush --e2e`) and its db specs before the unit is called done; a unit test's expected words are read as a customer would read them, not copied from the output.

## A Next.js bump failed the local browser gate, and a bookings spec broke by the calendar date (23 Oct 2026)

- **Symptom:** after Next.js 16.3.8 → 16.4.2 (two critical advisories), `prepush --all` failed to build saroh.app: "Can't resolve '@vercel/turbopack-next/internal/font/google/font'", 30 times. A fresh `next build` in the worktree passed. Separately, `bookings.spec.ts` "open extra hours on a closed stretch" failed on phone twice in a row, though it passed the day before.
- **Cause:** not the bump. `next/font/google` downloads each font's CSS from Google at build time, and Turbopack fails ("next/font/google queries have exactly one entry") when Google's CSS lists font files by URLs with no file extension, which it did on and off that day (vercel/next.js#99114). It comes and goes with Google's answer: the same tree failed on CI and passed locally an hour later. Clearing the gate worktree's `.next` on a new lockfile is kept as hygiene, but it was not the fix. The spec opened the phone's day without a person, and a seeded booking with no one on it, placed relative to today, put the Unassigned lane on that day instead of the test's diary.
- **Fix:** the spec opens `&person=${person.id}`. The merchant-site fonts are self-hosted since 23 Oct (#1178, `next/font/local`, files in `packages/site-blocks/fonts`), so no build asks Google; ESLint bans `next/font/google` in every Next app (`tooling/eslint-config-custom/nextjs.js`).
- **Rule:** a spec that looks at one person's day on a phone names the person in the URL (as `bookings-day.spec.ts` does).

## Every Cloudflare page returned 500 after a Next.js bump, and no gate saw it (23 Oct 2026)

- **Symptom:** release #1176 (10:19 UTC) took Next.js 16.3.8 → 16.4.2 for two critical advisories. From about 10:26 every server-rendered page on the Workers returned 500, `Error: Unexpected loadManifest(/.next/server/preview-props.json) call!`: accounts' /login, /signup and /forgot-password (nobody could sign in), some www.saroh.in pages and the merchant sites. The API was fine. Every local and CI gate had passed.
- **Cause:** Next 16.4 reads a new file at start-up, `.next/server/preview-props.json`, and `@opennextjs/cloudflare` up to 1.20.11 (we had 1.20.9) didn't bundle it (opennextjs/opennextjs-cloudflare#1356, fixed in 1.20.12). Its peer range (`next >=16.3.8`) claimed support, so no peer check would have warned. `next build`, the unit tests and the browser specs all run Next under Node (`next start` or dev); only `opennextjs-cloudflare build` and `wrangler dev` run what the Workers run.
- **Fix:** #1179 moved to `@opennextjs/cloudflare` 1.20.13 (checked with `pnpm cf:build` and `wrangler dev`: accounts' sign-in pages 200), released in #1180; down about 50 minutes, to 11:16 UTC.
- **Rule:** a Next.js or OpenNext version change is checked in the Workers runtime before release. `scripts/check-cf-runtime.sh` builds accounts for Cloudflare, serves it in `wrangler dev` (local, no login) and fails unless its sign-in pages answer 200 with no `Unexpected loadManifest` or 5xx. CI's "Cloudflare runtime (accounts sign-in)" job and `pnpm prepush` (step `cf-runtime`) run it when the lockfile, the workspace file, an app's `package.json` or an app's `next.config`, `open-next.config` or `wrangler` config changes. It failed on 1.20.9 and passed on 1.20.13 when it was written. `devops-tooling-and-deploy.md` › Cloudflare runtime.

## A phone's block settings "closed by themselves" on CI (DEC-185; 23 Oct 2026)

- **Symptom:** on CI's phone runs, `site-editor-sheets.spec.ts` saw a block's Subheading field and then lost it: the block outlined with its toolbar, no settings sheet. A second test pressed Add on Hero instead of Contact. Locally both passed.
- **Cause:** the server can't know the window, so the editor's server markup was the desk layout (`useEditorLayout`'s server snapshot is `wide`), the remembered block's inspector column in it. On a slow runner that markup stood until hydration; `[data-layout]` was already visible, so the spec read the desk inspector's field, and hydration then swapped in the phone layout, where nothing opens a sheet on its own. A phone user saw the same three columns, and taps on them did nothing, until hydration. The Add spec clicked the first Add before the search had filtered the list.
- **Fix:** the editor body is invisible and carries no `data-layout` until hydrated (`useLayoutKnown`, `use-editor-layout.ts`; `editor-panels.tsx`), so the specs' wait on `[data-layout]` waits for the real layout. The Add spec clicks Add Contact by name.
- **Rule:** markup that depends on the window (`useSyncExternalStore` with a guessed server snapshot) is not shown, or named for a spec, until hydration; a spec clicks a filtered row by its name, never `.first()` straight after typing.

### Phone specs that failed a different test each CI run: three spec races, no app bug (23 Oct 2026)

- **Symptom:** development CI failed one phone spec per run, retry too, a different one each time: `subscriptions.spec.ts` archive (Archive menuitem already disabled), `role-member.spec.ts` booking page (no Cancel booking after More), `order-detail.spec.ts` B8 (no Hand to courier sheet), `bookings-desk.spec.ts` refund (More pressed, "Everything else" opened), `bookings.spec.ts` This day sheet (never opened) and Move from the page (no "Moved" toast).
- **Cause:** read from the traces (runs 39941919228, 39950594059, 39953516637, 39964511898). (1) #846's lost click: the first press after `goto` landed 0.4–0.7 s after the load, before the page hydrated (This day, Hand to courier, the booking page's More). (2) `more()` matched `getByRole("button", { name: "More", exact: true })` anywhere: while the booking page still showed its skeleton, the only visible "More" was the phone tab bar's, which is named exactly that when nothing waits, and `pressUntil` pressed it. (3) Plans' search narrows the list a beat after typing; the spec found the row while all nine showed, the list narrowed between mousedown and mouseup, the row moved up 86 px, and the mouseup landed on the opened menu's Archive (Radix selects on pointerup), so the spec's own click then met a disabled item. (4) Move picked the day's first free time, the one parallel specs' `bookOwn` books on the same Northwind service; it went between showing and pressing Move ("10:00 am was just booked by someone else").
- **Fix:** every one of these first presses goes through `pressUntil`; a booking page's More is looked for inside `main`; the plans spec waits for "1 of N plans" before touching the row; both Move specs pick the day's last free time.
- **Rule:** a phone spec's "More" is scoped to `main` (the tab bar has one). After typing in a list's search, wait for the narrowed count before pressing a row. A spec that books or moves on a shared seeded service avoids the earliest free time, which `bookOwn` takes.

## A data export whose upload failed could crash the API with ENOENT (24 Oct 2026)

- **Symptom:** in the local gate's RLS run, `data-export.db.spec.ts` › "says it failed, in words, once the tries run out" failed with `ENOENT: … open '…/saroh-data-export-<id>.zip'`; alone it passed. A timing race, not RLS.
- **Cause:** `buildDataExport` handed `putObject` a `createReadStream(path)` and removed the zip in `finally`. A store that rejects without reading the body (the spec's broken store; in production, a refusal before upload) left the stream still opening the file, which `finally` had just deleted, so it emitted `error` with no listener: an uncaught exception, which in the API could end the process.
- **Fix:** the upload stream is kept and destroyed in `finally` before the file is removed (`data-export-build.ts`).
- **Rule:** a stream handed to a call that may fail without reading it is destroyed by the code that made it, before what it reads goes away.

## A business made during a browser test has no modules rolled out (24 Oct 2026)

- **Symptom:** `onboarding-trade.spec.ts` picked Take bookings (Salon or Something else), and setup landed on Home saying "Bookings isn't on offer for this business yet" instead of opening Services.
- **Cause:** every `MODULE_*` flag is off globally in the seed; the seeded businesses get per-business overrides. Setup creates the business and turns its first goal on in the same press, so a spec has no moment to add an override, and `firstRunJobs` rightly finds nothing rolled out. No browser spec had walked setup into a module before.
- **Fix:** the two setup tests roll `MODULE_CRM` and `MODULE_APPOINTMENTS` out for everyone through `PUT /admin/flags/:key` as staff, put them back in `finally`, and run `@serial`.
- **Rule:** a spec that creates a business and expects a module turns its rollout on first: per business (`admin/flags/:key/organizations/:id`, as `booking-page.spec.ts` does) when it can, or globally and `@serial` when the business is made in the same press. Production depends on the same flags: a module off for everyone isn't offered at setup.

## Specs that waited on images.unsplash.com stalled a whole browser run (24 Oct 2026)

- **Symptom:** `product-editor.spec.ts` stuck on "Checking…" after adding a photo by its address, and `a11y.spec.ts` › Products timed out in `page.goto`, desk and phone, retry too, on development as well as the batch. The image loaded in 141 ms in a lone browser.
- **Cause:** the seed's products and the spec's photos point at images.unsplash.com. In a full run the trace shows the request sent and never answered; the editor's check waits for `load` or `error` on `new Image()`, and `goto` waits for every image, so neither ever finished.
- **Fix:** `fixtures/remote-images.ts` answers images.unsplash.com with a 1×1 PNG via `page.route`; both specs call it first.
- **Rule:** a spec never waits on an outside host. A screen that shows seeded Unsplash photos, or a test that adds one, calls `answerRemoteImages(page)` before it navigates.

## CodeQL: a Markdown table cell escaped the pipe but not the backslash (24 Oct 2026)

- **Symptom:** CodeQL failed PR #1226 with a high alert, "This does not escape backslash characters in the input", on `apps/saroh.in/lib/pricing-md.ts` (`/pricing.md`, #1187). Every local check had passed.
- **Cause:** `cell()` turned `|` into `\|` but left `\` alone, so a backslash already in catalogue text (`a \| b`) would undo the escape and split the row.
- **Fix:** escape `\` first, then `|` (`cell()`, with a test in `pricing-md.test.ts`).
- **Rule:** any escaping by `replace` escapes the escape character itself first. CodeQL (`js/incomplete-sanitization`) is the check; the gate doesn't run it, so a new hand-written escaper gets a test with a backslash in its input.

## A check's test committed onto the real branch from inside the pre-push hook (24 Oct 2026)

- **Symptom:** `git push` failed at `content-dates`, and afterwards the batch branch had a new commit `base` by `t <t@example.com>` whose tree was the test's three fixture files (everything else deleted), plus a local tag `base`. Caught before it left the machine: the push itself was refused.
- **Cause:** `scripts/check-content-dates.test.mjs` builds a throwaway repo in a temp folder and runs `git init/add/commit/tag` there. Inside `.husky/pre-push` (a worktree), git exports `GIT_DIR` and related variables, which win over `cwd`, so those commands ran against the real repo.
- **Fix:** the branch was reset to its last real commit (files untouched) and the tag deleted; the test now runs git with every `GIT_*` variable removed (`ENV`), and passes with `GIT_DIR` set to the real repo.
- **Rule:** any script or test that runs git in a repo of its own passes an env without `GIT_*`. Run it once with `GIT_DIR=$(git rev-parse --git-dir)` set to prove it.
- **Again, 12 Nov 2026:** `scripts/check-edition-branches.test.mjs` ("fails when it scans nothing") listed the real repo from inside the pre-push hook and blocked a worktree push; fixed the same way.

## Local pentest: two low access-control gaps on the API (24 Oct 2026)

- **Symptom:** a running-app pentest (authorized, local) found (1) `GET /stores/:storeId/imports/:entity` returned 200 to an authenticated non-member of that store — every other store-scoped read 404s — leaking the generic import-field schema (no tenant data); (2) a media upload presign over the 10 MB image cap returned a 500, not a clean 400.
- **Cause:** (1) `ImportsService.describe` ran the query with no access check, unlike `preview`/`apply` which call `requireWrite(storeId, userId)` first; the controller never passed the user. (2) `assertUploadType` capped videos (50 MB) but not images, so an over-cap image fell through to the storage port's Zod schema, which threw as an unhandled 500.
- **Fix:** `describe` now takes `userId` and calls `requireWrite` first (`imports.service.ts`, `imports.controller.ts`); `assertUploadType` enforces the 10 MB image cap for every non-video (photo or logo) with a plain `IMAGE_TOO_BIG_MESSAGE` (`media/upload-checks.ts`). Tests: `imports.service.spec.ts` (describe refuses a non-writer), `upload-checks.spec.ts` (over-cap and at-cap image).
- **Rule:** every store-scoped read calls the shared `access.*`/`require*` check — the `StoreLifecycleGuard` never denies, so authz is the service's job. A size/type cap that the storage port enforces is restated in `upload-checks.ts` so the merchant gets a 400 in words, never a 500. Tenant isolation held everywhere else, incl. with RLS and module-enforcement off.

## go-live scheduling picked the wrong instant for a DST fall-back time, and it detonated on 25 Oct (25 Oct 2026)

- **Symptom:** `go-live.handler.spec.ts` › "takes the first of a time that happens twice" began failing on 25 October (expected `2026-10-25T00:30:00.000Z`, received `...T01:30:...Z`), red on Unit and Integration, blocking every PR's CI — not just the one that noticed it. The input is a hardcoded ambiguous time; luxon and the code were byte-identical to `development`.
- **Cause:** `scheduleInstant` (`test-release-schedule.ts`) took luxon's default resolution of an ambiguous DST fall-back wall time (01:30 happens twice in London on 25 Oct). Luxon's pick of the two drifts with the **server's current UTC offset**: before the 02:00→01:00 change the box was BST (+1) and it chose the earlier 01:30 (00:30Z, the test's expectation); from the change onwards it is GMT (+0) and chose the later (01:30Z). So a hardcoded-input test was secretly time-of-run dependent.
- **Fix:** force the first/earlier occurrence — if the same wall clock one hour earlier carries a larger offset, luxon handed back the later one, so step back an hour (`test-release-schedule.ts`). Deterministic year-round; the existing spec is the check.
- **Rule:** resolving an ambiguous local time (DST fall-back) must be explicit about which occurrence; never rely on a date library's default, which can depend on the host's current offset. A date test that only exercises one side of a transition is a time-bomb — pin both the skipped (spring) and doubled (autumn) cases, as this spec now does.

## Two e2e specs assumed the wrong thing about "today" and went red on 25 Oct (25 Oct 2026)

- **Symptom:** alongside the go-live DST bug, `calendar-week.spec.ts:218` and `bookings.spec.ts:870` failed in CI on 25 October (a Sunday, DST-change day). Both products behaved correctly; the specs were date-brittle.
- **Cause:** (1) calendar-week clicked `[data-strip-day="<tomorrow>"]` guarded by `isEnabled()` — but when today is the week strip's last day, tomorrow starts the next week and isn't on the strip, so `isEnabled()` on a missing locator hangs 15s and times out. (2) bookings "opens on List" used `region[Free times].or(heading /Closed on|Nothing booked/)` — an open, unbooked day shows **both** "Nothing booked today" and a Free times section, so `.or()` matched two and tripped strict mode.
- **Fix:** guard with `(await next.count()) > 0` before `isEnabled()`; add `.first()` to the `.or()`. Both in `e2e/tests/`.
- **Rule:** an e2e assertion about "today"/"tomorrow" must survive week and DST boundaries — `isEnabled()`/`isVisible()` on a locator that may not exist waits the full timeout (use `count()` first), and an `.or()` that can match more than one state needs `.first()`.

## An audit called every "Start free" false because a pattern doc still said sign-up was waitlist-only (26 Oct 2026)

- **Symptom:** the /for/ phone UX audit rated "Every CTA promises a sign-up that isn't open" severity 4 and proposed "Join the waitlist" buttons, nine days after launch.
- **Cause:** `docs/patterns/saroh-product.md` → "Saying what is true" still read "Signup is waitlist-only … until then no CTA points at sign-up". Agents treat that file as current truth; nobody rewrote it when the launch switches were flipped on 17 Oct.
- **Fix:** the bullet now says sign-up is open since the 17 Oct launch (both switches flipped) and keeps the old rule as history. Checked live: www.saroh.in's Start free links to accounts `/signup?src=…`, and `/signup` answers 200 "Sign up · Saroh" without the key.
- **Rule:** when a launch or release flips a switch a pattern doc describes as "until then…", update that doc in the same batch; an audit claim about what's live gets checked against the live site before it's reported.

## prettier-plugin-tailwindcss glues a class onto the one before it (26 Oct 2026)

- **Symptom:** the /for/ pages' picked time, service and person weren't highlighted, taken times weren't struck through, and pills wrapped. The agent's screenshots had been right; the committed code was not.
- **Cause:** the commit hook runs Prettier with `prettier-plugin-tailwindcss`, which trims the whitespace at the edges of each string inside a `className` template. `` `vc-time${on ? " on" : ""}` `` became `` `vc-time${on ? "on" : ""}` ``, so the class came out `vc-timeon`.
- **Fix:** keep the space in the template's fixed text, outside `${…}`: `` `vc-time ${on ? "on" : ""}` `` (or use `cn()`/`clsx`). Every other className template in the repo already did this.
- **Where the rule lives:** `packages/search-pages/src/search-page.test.tsx` ("class names") fails when a page draws a class `styles.css` doesn't style. Screenshots for review are taken from committed code, never from a working copy before the hook runs.

## `@saroh/search-pages`' index pulled react-dom/server into every Server Component (26 Oct 2026)

- **Symptom:** the admin's first Server Component importing `@saroh/search-pages` failed `next build`: "You're importing a component that imports react-dom/server". Moving the import into a route handler failed the same way ("App Route").
- **Cause:** `searchPageChecks` (`checks.tsx`) reads a page by drawing it with `renderToStaticMarkup`, and the package index re-exported it, so `listSearchPages()` or `<SearchPage>` from a Server Component brought react-dom/server along. Next refuses it on the whole server graph (Server Components and route handlers); the package's own vitest never sees that rule.
- **Fix:** the index no longer exports it; it is `@saroh/search-pages/checks` (package.json `exports`). The admin runs it in a client component (`components/search-pages/page-checks.tsx`).
- **Rule:** a shared package a Next app imports on the server never re-exports a module that imports react-dom/server from its index; that goes behind its own subpath, used from client components or Node scripts. Check a new package with the consuming app's `next build`, not only its own tests.

## A new API controller must be named in the module rollout list (26 Oct 2026)

- **Symptom:** `pnpm prepush --all` failed `module-annotations.spec.ts` ("names every controller under src/modules in one of the lists") after the search-pages unit's own quick gate had passed.
- **Cause:** the unit added two controllers but no row in `CLASS_LEVEL`, `METHOD_LEVEL` or `NEVER`; its quick gate ran only the affected unit tests.
- **Fix:** both are in `NEVER` (Saroh's own pages, not a tenant surface). When you add a controller, add its row in the same commit and run that spec. The local Playwright browser cache had also gone missing (`~/Library/Caches/ms-playwright`); `pnpm --filter @saroh/e2e exec playwright install chromium` restores it.

## A hand-merged stylesheet broke the site build while every test passed (26 Oct 2026)

- **Symptom:** saroh.in's build failed "CssSyntaxError … Unclosed block" in `packages/search-pages/src/styles.css` after four tool branches were merged; the package's 475 tests were green.
- **Cause:** each branch appended its own CSS; resolving the conflicts by keeping "both sides" of each hunk dropped a closing brace the hunks shared. No test loads the stylesheet.
- **Fix:** rebuilt the file as the base plus each branch's appended part; `search-page.test.tsx` now fails when the stylesheet's blocks don't close. When several branches append to one file, rebuild it from base + each branch's suffix rather than hand-resolving hunks.

## CodeQL flagged regexes in build-time content checks (26 Oct 2026)

- **Symptom:** PR #1252's CodeQL check failed with four warnings in `packages/search-pages`: polynomial ReDoS on `<[^>]+>`, `[\w.-]+@[\w.-]+` and an unanchored `[^?.]*[?.]`, and double unescaping (`&amp;` replaced before `&lt;`). `pnpm prepush --all` had passed; it doesn't run CodeQL.
- **Fix:** `[^<>]*` in the tag match, email words found by splitting on spaces first (`emailsIn`), `indexOf` for the first sentence, `&amp;` unescaped last; tests pin each.
- **Rule:** in any matcher run on text, never put an unbounded class that can match the next token's first character in front of it (`[\w.-]+@`, `<[^>]+>`), and never unescape `&amp;` before the other entities.

## An API outage blocked every website deploy (26 Oct 2026)

- **Symptom:** a production build of saroh.in reads the /for/ publish list (DEC-193) and the published pricing from the API, and fails when it can't, after a minute of retries. So with the API down, no saroh.in deploy could go out, not even an urgent fix unrelated to either list.
- **Fix:** every production build writes what it read to `public/_build/state.json` (served at `https://www.saroh.in/_build/state.json`, robots-disallowed, `noindex`). When the API can't be read, the prebuild (`search-pages.config.js`, `build-state.config.js`) fetches the live site's copy once, validates it with the same checks, builds from it for both lists and prints a `::warning` annotation with when that snapshot was built. Pricing is read once, in the prebuild, and `lib/pricing.ts` reads it back from `.build-pricing.json` in a production build. Neither answering, the build fails as before. Previews are unchanged.
- **Rule:** a build that depends on a live service has a last-known-good fallback that is itself public and versioned with the site; it warns loudly and never invents data. Pattern: `docs/patterns/frontend-app-structure.md` (saroh.in, "What a build reads from the API"); tests: `apps/saroh.in/build-state.test.ts`.

## Every Help and Integrations share card was a 500 on saroh.in (27 Oct 2026)

- **Symptom:** og:image for every `/help/<slug>` and `/integrations/<provider>` page answered 500 ("Image failed to load" in link previews); the hub pages' cards were fine.
- **Cause:** those `opengraph-image.tsx` files read the article's .mdx through `lib/help-docs.ts` / `lib/integration-docs.ts` (`readdirSync`). Cards under a dynamic segment with `generateImageMetadata` are drawn on request by the Worker, which has no `content/` on disk; `generateStaticParams` doesn't make Next pre-draw them. The Solutions and Features cards work because their words are TS modules.
- **Fix:** `og-cards.config.js` writes `lib/og-cards.gen.ts` (each article's title/area, each integration's name/intro); the cards import that. `lib/og-cards.test.ts` fails when the file is behind the articles, and when any `opengraph-image` imports an .mdx reader or `node:fs`. Checked with `opennextjs-cloudflare preview` (a plain `next start` reads files and hides it).
- **Also 27 Oct:** `@saroh/search-pages` tests timed out on CI (lazily loaded tools; 5s test / 1s findBy defaults) — the package now sets testTimeout 30s and asyncUtilTimeout 10s.

## site-booking-steps "a pay-now hold survives a step back" failed in full runs (27 Oct 2026)

- **Symptom:** failed twice in a row in 2 of 5 `prepush --all` runs (desk or phone): Back from pay landed on "when", not "details"; passed alone and on re-runs.
- **Cause:** it booked the Warehouse walkthrough on the same day and last time as site-booking-looks (`count - (phone ? 5 : 1)`). When both ran together one lost the time; `bookUntilOurs`'s retry goes back through "when", so the history behind pay was different.
- **Fix:** the spec books 4th from the end on desk, 9th on a phone, days no other spec books this service on. Rule: a spec that asserts history or a specific time picks a day/time no other spec uses for the same service (`saroh-browser-tests`: a spec owns its data).

## Every WhatsApp sign-in code from MSG91's widget was refused by Meta (27–28 Oct 2026)

- **Symptom:** on saroh.io, phone sign-in on WhatsApp never arrived; MSG91's log showed Meta refusing each send. The same template sent by hand from MSG91's dashboard with all its values was delivered.
- **Cause:** Saroh's approved authentication template `saroh_merchant_login` (en_US) has four body variables (code, app name, validity, number to call) plus a copy-code button. MSG91's OTP widget fills only `body_1`, `body_2` and the button, so Meta rejected every send for missing parameters.
- **Fix (owner, 28 Oct: "widget is for SMS"):** WhatsApp codes for Saroh accounts are made, sent and checked by the API (`account-phone/phone-codes.ts`, `AccountPhoneCode`), with all four variables in en_US (`Msg91Provider.sendWhatsappAuth`). The widget does SMS only. Rule: a WhatsApp template with more than two body variables is server-sent, never through the widget; `msg91.provider.spec.ts` pins the four variables and the language (`docs/architecture/MESSAGING_MSG91.md`).

## A webhook's secret header reached the error line

**Symptom**: local pentest (28 Oct): a 2 MB body to `POST /public/webhooks/msg91`
answered 500, and the `unhandled_exception` line carried
`x-saroh-webhook-secret` in clear. The error tracker gets the same headers.
**Cause**: `SENSITIVE_HEADERS` didn't list the new header, and body-parser's
`entity.too.large` wasn't mapped, so it took the 5xx path that logs headers.
**Fix**: the header is redacted; an oversized body is a 413
(`AllExceptionsFilter`). saroh.io's logs were checked: no copy of the secret.
**Rule**: a new header that proves who is calling goes into
`SENSITIVE_HEADERS` in the same commit (`common/logging/redact.ts`).
**Category**: security · logging

## A limit checked and recorded apart lets a burst through

**Symptom**: local pentest (28 Oct): 20 simultaneous `POST /account-phone/start`
for one number sent 19 WhatsApp codes; the 30-second cooldown and daily caps
were meant to allow 1.
**Cause**: `phone-limits.ts` counted rows, then the service wrote the START row
later; every request in the burst counted before any wrote. Its own `shortcut:`
comment named the gap.
**Fix**: `claimStart` checks and writes the START row in one transaction under
`pg_advisory_xact_lock` per phone, then per address (fixed order), as
`messaging/abuse-guard.ts` already did; a failed send marks the row instead of
writing another. A DB spec fires 20 at once and expects 1.
**Rule**: a limit that guards money or sends is checked and recorded in one
locked step; never "count now, write later".
**Category**: security · rate limits

## A WhatsApp authentication template with extra variables is refused on API sends

**Symptom**: 28 Oct, saroh.io: every server-sent sign-in code with
`saroh_merchant_login` (code, app name, validity, number to call, plus a
copy-code button) came back FAILED from WhatsApp within a second: six tries,
with and without the template namespace, with the number as digits or
"+91 …". The same template sent by hand from MSG91's dashboard was delivered.
**Cause**: not found in detail (MSG91 showed no reason); Meta's authentication
category is built for its fixed text with one variable, the code.
**Fix**: `saroh_login_code`, Meta's standard authentication template (the code
and a copy-code button), delivered on the first try. `sendWhatsappAuth` sends
only `body_1` and `button_1`; `MESSAGING_SUPPORT_PHONE` is gone.
**Rule**: sign-in codes use the code-and-button authentication shape only. Before
spending more test sends on a failing template, get WhatsApp's error code.
**Category**: integrations · messaging

## Moving files under a running `next dev` 500s every page

**Symptom**: after `git mv`-ing app.saroh.in's settings pieces into
`@saroh/ui` (DEC-199), every page of the running dev server answered 500 with
`ENOENT … components/shared/forms/form-sheet.test.tsx` from Tailwind's
`resolveChangedFiles`; restarting the server alone didn't help.
**Cause**: Turbopack's persistent cache under `.next/` kept Tailwind's list of
content files, including the moved ones.
**Fix**: stop the app, delete its `.next/`, start it again.
**Rule**: after moving or deleting source files a dev server scans, clear that
app's `.next/` before trusting a 500.
**Category**: tooling · local dev

## A library's own CORS made every public answer credentialed

**Symptom**: 29 Oct pentest, saroh.io: a GET to any `/public/*` route from
any Origin came back with that origin in `Access-Control-Allow-Origin` and
`Access-Control-Allow-Credentials: true`, though `common/cors.ts` answers
public routes without credentials (its spec passed).
**Cause**: `@thallesp/nestjs-better-auth` calls `enableCors({ origin:
trustedOrigins, credentials: true })` for every path unless told not to. Two
`cors` middlewares ran: ours set the reflected origin, the wrapper's added the
credentials header (a preflight looked right, since ours ends it first).
**Fix**: `disableTrustedOriginsCors: true` in `AuthModule.forRoot`; main.ts's
`corsOptionsFor` is the only CORS layer (`app.bootstrap.spec.ts` checks it).
**Rule**: one CORS layer. Check response headers on a real request, not only
the options function, and read what a module does in `configure`.
**Category**: security · CORS

## A db spec under `src/common` never ran

**Symptom**: 30 Oct: `common/auth/code-mail-limits.db.spec.ts` (the per-address
code cap) was committed "tested", but neither jest project ran it.
**Cause**: the unit project (`jest.config.js`) skips every `*.db.spec.ts`, and
the integration project matched only `src/modules/**`.
**Fix**: `jest.integration.config.js` also matches `src/common/**/*.db.spec.ts`.
**Rule**: a new spec's first run is by its path; "No tests found" means no
project picks it up, not that it passed.
**Category**: tooling · tests

## A data export failed now and then with ENOENT on its own zip

**Symptom**: 30 Oct gate: `data-export.db.spec.ts` ("says it failed … once the
tries run out") failed once under RLS with ENOENT opening the temp zip; it
passed in other runs.
**Cause**: `buildDataExport` handed the store a lazily opened
`createReadStream(path)`. A store that refused without reading it let
`finally` delete the file before the stream's own open ran.
**Fix**: open a `FileHandle` before the upload, stream from it, and close it
before `rm` (`data-export-build.ts`).
**Rule**: never delete a file that a lazily opened stream may still open; hold
the handle and close it first.
**Category**: api · files

## A privacy check failed because a timestamp held the same digits

**Symptom**: 30 Oct, CI on #1273: `booking-flow-customer.test.tsx` failed
"not to contain '98450'" though no phone number was stored; the draft's
`savedAt` was `1793343798450`.
**Cause**: the check searched the whole stored JSON for five digits of the
sample number, which any millisecond timestamp can contain.
**Fix**: assert on the whole number in both forms (`98450 12345`,
`9845012345`).
**Rule**: a "not stored" check looks for the full value, never a fragment
short enough to appear in an id or a timestamp.
**Category**: tests · flakes

## A seed sweep timed out on CI only when every package's tests ran

**Symptom**: 30 Oct, #1273: `clinic.test.ts` "70 days running" passed
locally in 13s but timed out at 300s on CI, twice in a row.
**Cause**: the zod upgrade touched every package, so the unit job ran every
package's tests at once; the 490-seed sweep starved under that load (it had
needed over 120s on CI before, #825).
**Fix**: the unit step sets `SEED_SWEEPS=later` (passed through by turbo for
`@saroh/database#test`), the sweeps skip there, and a "Seed sweeps" step runs
them alone right after. Locally nothing changes.
**Rule**: a test that needs minutes of CPU runs in a CI step of its own, not
inside the all-packages run.
**Category**: tooling · CI

## A Reviewer's own approval didn't count for the Reviewer (30 Oct 2026)

**Symptom**: the batch gate for DEC-200: a Reviewer approved, saw "Marked as
approved.", reloaded, and was offered Approve and Ask for changes again
instead of Change your review. Later review specs then met a bar they didn't
expect.
**Cause**: `getReviewState` asks "what if THIS caller published now", and an
approval by the publisher never settles a review. For a Reviewer, who can't
publish, that made their own approval not count, so a request stayed
"pending" for them while the owner saw it settled.
**Fix**: the caller is the publisher only when they hold `site:publish`
(`reviewer-state.db.spec.ts` covers it). The review specs' fixture presses
Change your review first when an earlier approval left it there.
**Rule**: a "who is acting" check in a read must ask whether the caller can
do that act at all. Specs that record a verdict on shared seeded data must
work from either standing.
**Category**: sites · review

## A booking-flow test missed its 1s wait on CI under every package's tests

**Symptom**: 30 Oct, development after #1273: `booking-flow.test.tsx` "opens on
the day and says so when the time has just gone" could not find its message;
74/74 pass locally.
**Cause**: Testing Library's `findBy*` waits 1s by default; the all-packages
CI run (zod 4 touched every package) is slower than that.
**Fix**: `packages/site-blocks/vitest.setup.ts` sets
`configure({ asyncUtilTimeout: 10_000 })`, as `search-pages` did on 27 Oct.
**Rule**: a package whose tests wait on findBy* sets asyncUtilTimeout in its
setup; the 1s default is a CI flake waiting to happen.
**Category**: tests · flakes

## CI's unit job failed one run in four, always on timing

**Symptom**: 25–30 Oct, about 11 of 40 CI runs failed, nearly all in "Unit
tests" and nearly all timing: 5s test timeouts (saroh.in, search-pages ×2),
a 1s findBy wait (booking flow), a focus check (form-sheet), an update after
jsdom's teardown (Move class), a 300s seed sweep. The same commit's other run
usually passed; everything passed locally.
**Cause**: the job ran `turbo run test` with turbo's default concurrency (ten
packages at once), each vitest starting a worker per core: ~40 jsdom
processes on the runner's four cores. Timing tests starved. A change touching
every package (zod 4) made it run everything together.
**Fix**: `--concurrency=2 -- --maxWorkers=2` on the unit step (four
processes, four cores), and the seed sweeps in their own step. The individual
flakes were also fixed where they were real (savedAt digits, Move class).
**Rule**: CI parallelism is sized to the runner's cores; raising one test's
timeout treats the symptom. When unrelated timing tests fail at random, look
at the job's process count first.
**Category**: tooling · CI

## "window is not defined" from a sheet's read that answered after it closed

**Symptom**: 30 Oct, release #1262's unit job: `ReferenceError: window is not
defined` at `site-blocks/src/account/move-class.tsx:62`; the same commit's
other run passed.
**Cause**: Move class read the class's days on open and set state when the
answer came, even after the sheet was gone; a test that ended first let the
answer land after jsdom's teardown. A customer closing the sheet early hit
the same late update.
**Fix**: the read ignores an answer once the sheet has closed (`open` ref).
**Rule**: a fetch started in an effect checks the component is still there
before it sets state.
**Category**: react · tests

## A seeded random roll left the showcase without a state its check needs

**Symptom**: 31 Oct, `pnpm prepush --all`'s browser step failed before any
spec ran: "Pulse Fitness is missing what its films show: class places paid
by membership, pack, online and at the desk". Nothing in the seed had changed.
**Cause**: the showcase is generated from today's date, and a class place
that is neither membership nor pack is paid online on a 40% roll. That day
only 8 places in the next fortnight fell to the roll and none came up online,
so `checkPulse` refused the seed, on every machine and in CI, for the day.
**Fix**: after the roll, the first place at the desk in the next fortnight is
made online when none is (`seed/showcase/pulse.ts`).
**Rule**: a state the seed's own check requires is placed, never left to a
roll; a roll only adds variety on top.
**Category**: seed · tests

## /sitemap.xml disappeared when sitemaps were split by group

**Symptom**: 31 Oct, with `generateSitemaps` in `app/sitemap.ts`, the build
served `/sitemap/<id>.xml` but no `/sitemap.xml`; robots.txt pointed at a 404.
**Cause**: Next 16's `generateSitemaps` writes no index file.
**Fix**: `/sitemap.xml` is a route that writes the index, and each group is
`app/sitemap/[group]/route.ts`, from `lib/sitemaps.ts`.
**Rule**: `docs/patterns/frontend-app-structure.md` → saroh.in and search;
`lib/sitemaps.test.ts`.
**Category**: next · seo

## A committed generated file would have shipped draft pages' words

**Symptom**: 31 Oct, review of the share cards for GST pages, guides and
downloads: they were planned to read `lib/og-cards.gen.ts`.
**Cause**: that file is committed, so it holds every page's words, drafts
too, and goes into every production build.
**Fix**: share cards read the build's live-only generated module
(`lib/docs-content.gen.ts`); `og-cards.test.ts` fails an import of
`docs-embedded` or an `.mdx`.
**Rule**: words of a page that may be a draft come only from the live-only
build output (DEC-201); `pnpm check:draft-words` scans the built site.
**Category**: build · content

## client-bundle.test missed what packages pulled into the browser

**Symptom**: 31 Oct, the test passed while a client file reached a package
entry that carried every page's words.
**Cause**: it followed only relative imports, not `@saroh/*` package imports.
**Fix**: it now follows package imports, and saroh.in may not import
`@saroh/search-pages/docs-embedded`.
**Rule**: `apps/saroh.in/client-bundle.test.ts`.
**Category**: tests · build

## Prisma refused an agent's `db push --force-reset`

**Symptom**: 31 Oct, the download gate's db specs couldn't set up the test
database from an agent: Prisma stopped on the reset.
**Cause**: Prisma refuses destructive commands when it detects an AI agent.
**Fix**: the db specs run with `TEST_RLS=on` against the already-migrated
test database instead of resetting it.
**Rule**: `.agents/skills/saroh-migrations/SKILL.md`; never force a reset
from an agent.
**Category**: tests · database

## A canvas board claimed a feature Saroh doesn't have

**Symptom**: 31 Oct, the guides' canvas board said Saroh sends booking
reminders; it doesn't.
**Cause**: board copy was written without checking the claims list.
**Fix**: the guides' "In Saroh" notes name only claimed features
(BK2/BK8/BK9).
**Rule**: content is checked against `docs/architecture/MARKETING_CLAIMS.md` before it is
built, whatever the design says (`docs/patterns/saroh-product.md`).
**Category**: content · claims

## A dev database snapshot copied production's instead

**Symptom**: 1 Nov, snapshotting saroh.io's database before the demo-businesses run, the dump came from production's database server. It only read data, nothing was written, and the copy was deleted at once.
**Cause**: the two environments' databases share a name on different database servers. The step took the name from the dev API's connection string but ran `pg_dump` in a hard-coded database container.
**Fix**: the snapshot takes the host from the target API's connection string, refuses unless it is the expected one, and runs `pg_dump` inside that host's container as its admin user (the app's role is under row-level security, so a dump as the app role fails or comes out partial).
**Rule**: `docs/architecture/runbooks/DEMO_BUSINESSES.md` step 1; any server step that touches a database checks the host, never only the name.
**Category**: operations · databases

## A double refresh wiped a toast under load

**Symptom**: 1 Nov, deleting a draft invoice sometimes showed no "Draft deleted." toast: the page reloaded instead. It failed the gate twice, and development failed 4 of 20 runs under CPU throttling.
**Cause**: the dialog called `router.refresh()` while the delete server action's own `revalidatePath` was already refreshing the page. On a slow browser the two raced, Next gave up the soft navigation and reloaded the document, and the reload took the toast with it.
**Fix**: the dialog no longer calls `router.refresh()`; the action's revalidation redraws the list (`components/invoices/details/invoice-actions.tsx`).
**Rule**: after a server action that revalidates the page, don't also call `router.refresh()`. About 170 files in app.saroh.in call it; the ones paired with a revalidating action are a follow-up sweep. To reproduce such races, throttle the CPU (CDP) in a throwaway spec.
**Category**: frontend · Next navigation

## A new loading.tsx made browser specs see every control twice

**Symptom**: 1 Nov, the batch gate failed five admin specs (Users' search, Team's "Show permission codes", and a flaky "Not authorized") with "strict mode violation: … resolved to 2 elements". Only on the production build; dev never showed it.
**Cause**: the console-wide audit fix added `loading.tsx` to every admin section and the root. With a loading boundary, Next streams the page, and React 19.2 keeps the finished page in a hidden container for a moment before revealing it (and may draw a client copy beside it). The specs found controls by placeholder, label or text, which count hidden elements, so they saw two.
**Fix**: the specs find them by role (`getByRole("searchbox" | "switch" | "heading", { name })`), which leaves hidden elements out. People never see the hidden copy.
**Rule**: in browser specs, find a control by its role and name; placeholder, label and text lookups also match the hidden copy of a streaming page. Reproduce on a production build (`next build && portless <name> next start`), not `next dev`.
**Then**: the next gate (1 Nov) hit four more admin specs the same way (Billing, a business's page, Modules, the owner refusal), at random: patching specs one by one can't keep up. `useSession` (`e2e/fixtures/sessions.ts`) now makes every `page.goto` wait until no `<div hidden id="S:…">` is left, so every spec that signs in meets the revealed page.
**Category**: testing · Next streaming

---

## A GST page's side rail slid over the closing band

**Symptom**: 1 Nov, the owner saw a GST page's cards ride down over the dark "Bills with the right rate" band, with the "More GST guides" links dark on dark. 239px of overlap at a 1800px wide window.
**Cause**: `.sp-cl-aside` was a sticky grid item, and the band is a second row of the same grid (so a phone can put it between the main column and the rail). A sticky grid item here stopped at the bottom of the whole grid, not at the end of its own row, so it kept sticking past the main column.
**Fix**: the aside stretches to its row and an inner `.sp-cl-aside-in` is the sticky box, so the rail stops where the main column ends.
**Rule**: when a grid has a row below a sticky column, make an inner box sticky inside a stretched cell. Held by "a GST page's rail never sits on the closing band" in `e2e/tests/search-pages-content.spec.ts`, desk and phone.
**Category**: frontend · CSS

---

## A rebuilt gate served no download files after a cached web build

**Symptom**: 2 Nov, the gate's download spec waited 15s for a file and the page said "Your files are ready" with no download. `/downloads/<slug>/<file>` was a 404, on both desk and phone, though nothing about downloads had changed.
**Cause**: `docs-content.config.ts` copies the files to `public/downloads` during `web:build`, and that folder wasn't one of the build's Turbo outputs. A rerun with the same code hit the cache: Turbo restored `.next` and replayed the logs, including the `[docs-content]` line, but the copy never ran, and the gate's worktree had been cleaned.
**Fix**: `public/downloads/**` is a build output in `turbo.json`, so a cache hit restores it.
**Rule**: a file a build writes outside `.next` and needs at run time is a Turbo output. "cache hit, replaying logs" means the build's scripts did not run, whatever the log says.
**Category**: tooling · Turbo cache

---

## A package's `exports` named files its build never wrote

**Symptom**: 2 Nov, `@saroh/edition` failed to resolve under Vitest ("Failed to resolve entry"), while the API's Jest and type check had passed on the same package.
**Cause**: its `exports` were copied from `@saroh/pricing-catalog`, which isn't `type: module`. Under `type: module` tsup writes `index.js` (ESM) and `index.cjs`, not `index.mjs` and `index.js`, so `require` would have loaded ESM in the running API.
**Fix**: `exports` name `index.js` and `index.cjs`, with a test holding them there, and both entries were run in plain Node.
**Rule**: after adding a built package, load it the way its consumers do (`node -e 'require(...)'` from the API). A green Jest doesn't prove it.
**Category**: tooling · packages

---

## A test that reads every page timed out only beside the full gate

**Symptom**: 2 Nov, saroh.tech's template gate test passed alone and hit Vitest's 5s limit during `prepush --all`.
**Cause**: it audits all pages at once, which took over 6s with the integration and browser runs on the same machine.
**Fix**: that test has its own 30s limit. Admin's search pages table hit the same limit on two different tests, on the gate and on CI, so that file sets 30s for all of its tests.
**Rule**: a test that walks all of a site's content, or draws a whole table with its menus, sets its own timeout, per file when it's more than one test. A pass alone says little about the same test under the gate's load.
**Category**: testing · timeouts

---

## A shared builder's new behaviour reached every caller

**Symptom**: 3 Nov, code review found a Global desk payment of 100 writing an invoice total of 120, against a payment of 100. Tests and the full gate were green, and the change had been described as affecting manual invoices only.
**Cause**: the tax line was put on the profile that `buildManualInvoice` reads, and six other callers (bookings, plans, packs, renewals) share that builder and profile.
**Fix**: the tax line is now an argument only the manual invoice path passes, with a test that a caller without it adds nothing.
**Rule**: before changing a shared function's behaviour, grep every caller. New behaviour for one caller is an explicit argument, not something read from shared data.
**Category**: backend · invoices

---

## A changed unique key still type-checked, in tests that no longer ran

**Symptom**: 4 Nov, after one lead per email became one per edition, the full gate failed four tests in `saroh-leads.db.spec.ts` with a Prisma validation error. Type checks and unit tests had passed.
**Cause**: those tests look a lead up with `where: { emailKey }`, which stopped being a unique key. The API's `tsconfig.json` leaves specs out, and ts-jest doesn't fail on type errors, so only running them against a database showed it.
**Fix**: the tests use `edition_emailKey`.
**Rule**: when a `@unique` changes, grep the specs for the old key too, as `tsc` won't find them. Type-checking specs would catch this, but they have older type errors to clear first.
**Category**: testing · database

---

## Prettier re-sorted classes in a package with no Tailwind config

**Symptom**: 4 Nov, committing the move of saroh.in's primitives to `packages/marketing` changed `m-0 font-display` to `font-display m-0`, and `live-pages.snapshot.test.ts` failed on the committed tree after the gate had passed on the staged one.
**Cause**: lint-staged runs prettier with the Tailwind plugin, which looks for a config near each file. The package has none, so its classes were sorted without the site's `mk-*` theme.
**Fix**: a `prettier.config.js` override gives `packages/marketing/**` saroh.in's Tailwind config, and the moved files were restored.
**Rule**: a package holding Tailwind classes needs that override when it's added. Run the gate again after a commit whose hook rewrote files: its tree isn't the one that passed.
**Category**: tooling · formatting

---

## A zero with no currency was drawn in rupees on a Global business

**Symptom**: 4 Nov, a Global business saw a ₹ icon on Money in today, "Drafts ₹0" on Invoices and "To pay ₹0" on its booking page.
**Cause**: the API sends no totals for nothing and a null currency on a free service, and the screens filled the gap with a literal `"INR"` rather than the business's own. Icons were `IndianRupee` by name.
**Fix**: a zero asks `useStartingCurrency()`, the shell's `Organization.currency` or rupees; the public booking page sends `currency` too. `components/shared/money-icon.tsx` is the one money icon.
**Rule**: money with no currency of its own is in the business's, never a literal. Use `MoneyIcon`, not `IndianRupee` (`frontend-design-system.md`).
**Category**: currency · editions

---

## Customers wrote an order's time an hour behind Orders

**Symptom**: 4 Nov, a saroh.tech shot had Maya's last order at 9:40 on Customers and 10:40 on Orders.
**Cause**: Customers used `ViewerDate` (the browser's zone) and Orders `BusinessDate` (DEC-033). The capture's browser had moved on the hour from the zone the seed gave the business, as `morningZone` does, so the two parted. A real owner travelling sees the same split.
**Fix**: Customers' Last order is a `BusinessDate`, with a test. The capture takes the seed's zone from `SHOTS_ZONE`.
**Rule**: an order's time is written in the business's zone, on every screen (`BusinessDate`).
**Category**: dates · screenshots

---

## A saroh.tech shot contradicted the page it sat on

**Symptom**: 4 Nov, a re-audit found a "You've reached your 1 team member… See plans" banner, "comes with a paid plan" and a dentist's root canal under "Shown with Larkspur & Vane", on pages saying one person and nothing to buy.
**Cause**: a look through the images checked for India's details only, not for what the page around them claims. The demo diaries also ran far past what one person on Free looks like.
**Fix**: shots clip to the true region (`shots.global.ts`), the salon has its own treatment order, `checkGlobal` asserts a quiet diary (`BOOKINGS_A_MONTH`), and `lib/shots.test.ts` refuses "team" and "plan" in an alt and a `who` naming another business.
**Rule**: read every shot against its page's claims as well as for rupees, and clip or drop what a screen says to everyone until the app's words are fixed. Never retouch.
**Category**: screenshots · editions

---

## Folding a list broke two browser specs, seen only after the merge

**Symptom**: 5 Nov, main's CI failed `public-booking:316` and `site-booking-steps:173` once Classic's booking page folded its steps: one waited for a heading that now folds, one looped over a service list that had folded after its first pick. The page itself was right.
**Cause**: the specs were updated by reading them, typechecked and never run. The PR merged before its checks finished, so the first run was on main.
**Fix**: the first checks the folded row, the second presses Edit between picks.
**Rule**: a spec changed for a new behaviour is not done until it has run. Say so plainly when a PR is asked to merge before its browser checks finish.
**Category**: tests · booking

---

## A signal turned off fetch dedupe, and a live site could 404 on a blip

**Symptom**: 5 Nov, review of the 8-second server read: a site's metadata, layout and page each read the API separately, so a layout that read fine and a page whose read failed called `notFound()`, a real 404 for a live site. Plans, packs, grids and posts read twice per render, spending the visitor's rate limit, and a 429 drew `FeedFailed`. A custom domain whose read failed or 404'd then asked by its first label, so `shop.client.com` could draw the merchant at `shop`.
**Cause**: Next's `fetch` dedupe skips any request with a `signal` (`next/dist/server/lib/dedupe-fetch.js`), and `serverReadSignal()` went on every read. `lib/in-page-menu.ts` still said the reads were memoized. `getSiteForHost` was never in `cache()`, its callers read a failed read as "none", and `subdomainFromHost` fell back to the first label for any host.
**Fix**: readers shared in a render are in React's `cache()`, with a normalised host as the key; pages read `getSiteForPage`, which throws on a failed read; a custom domain is looked up by hostname alone, in `getSiteForHost` and `siteReadFailed`; with no root domain set, behaviour is as it was. `lib/site-read-failed.test.ts` counts fetches through a `cache` stand-in and fails a page that reads the site and calls `notFound()`.
**Rule**: a reader shared in one render goes in `cache()`, because a signal means nothing else shares it (`frontend-data-and-state.md`). A test of `cache()` outside a render proves nothing: the real one calls straight through.
**Category**: data · merchant sites

---

## A field read from the wrong table passed every unit test

**Symptom**: 6 Nov, the full gate failed every privacy removal and the retention eraser: `Invalid tx.organization.findUnique()`, `taxRate` unknown.
**Cause**: the tax rate lives on `BusinessProfile`, not `Organization`. The unit test passed a hand-made business, so nothing checked the select against Prisma's schema. The Stripe webhook db spec also made an India business and used made-up keys with underscores, which the key check rightly refused.
**Fix**: read `businessProfile.taxRate` through the relation; the db spec makes a Global business and uses key-shaped fake values.
**Rule**: a new field in a Prisma `select` is not done until a db spec that runs it has run. Fake keys in tests take the real key's shape.
**Category**: tests · database

## A changed webhook rule broke a spec I hadn't run (7 Nov 2026)

- **Symptom:** PR #1318 (DEC-210) failed CI integration shard 4. `offers.db.spec.ts` › "a failed charge at the trial's end lands the business on Free" still expected `halted` to mean CANCELLED.
- **Cause:** the change moved what `halted` does in `billing-webhook.service.ts`. Only the three specs I edited were run locally. Nine db specs deliver `halted`, and this was one of the six not run.
- **Fix:** the spec now expects the payment due for 7 days, then Free from the sweep. All nine specs that deliver `halted` pass.
- **Rule:** before changing what an event does, grep every spec that sends it (`rg -l '"halted"' --glob '*.db.spec.ts'`) and run them all, not only the ones being edited.
- **Category:** tests · billing

## A new export the code called wasn't in a spec's mock (7 Nov 2026)

- **Symptom:** `admin-people.db.spec.ts` failed in the full gate: staff couldn't send a sign-in code ("couldn't be sent"). Separately, `product-milestones.spec.ts` failed only when run after another file.
- **Cause:** `SignInCodeSender` began calling `authOfEdition()` from `common/auth/auth`, and the spec's `jest.mock` of that module exported only `auth`, so the call threw. The unit run never loaded that spec: it's a `.db.spec`. The analytics spec shared the 10-minute workspace facts cache between tests, so its result hung on run order.
- **Fix:** the mock exports `authOfEdition` returning the same stub; the analytics spec calls `forgetWorkspaceFacts()` before each test.
- **Rule:** when a module gains an export its callers now use, grep the specs that `jest.mock` that module (`grep -rn 'jest.mock(".*<module>"'`) and run them, `.db.spec` included, before calling the change done. A module-level cache needs its test seam called in `beforeEach`.

## The showcase seed stopped late in the IST evening (7 Nov 2026)

- **Symptom:** the full gate's browser run failed before any test: `db:seed:showcase` threw "Gulmohar Salon & Bridal: no time for the scene farida_pedicure (day 0)" when run at 20:00 IST.
- **Cause:** a day-0 scene starts at least 3 hours after the seed clock, so after the salon's last slot there is no room today, and only scenes from day 1 on fell back to next week.
- **Fix:** scenes from day 0 on fall back to the next week's first slot (`diary-shop-plan.ts`); checked with `--now=2026-11-07T20:00:00+05:30`.
- **Rule:** a seed that plans around "now" is run at a late-evening `--now` before it's called clock-proof. Also, a spec that counts telemetry sends filters to the events it means: a milestone can also be a workspace event that reads the real database under the integration runner.

## Global codes failed on dev: the fallback didn't know SES's policy refusal (8 Nov 2026)

- **Symptom:** on the Global dev site a customer's sign-in code never came (`site_code_send_failed`, 3 attempts, 503).
- **Cause:** a Global business's codes go from `codes@saroh.tech`. The dev AWS account's sending user may only send `*@saroh.io` (IAM `ses:FromAddress`), so SES refused with "not authorized to perform ses:SendRawEmail", which the fallback (built for "Email address is not verified") didn't recognise. The dev API also hadn't been redeployed since `EMAIL_FROM_GLOBAL`/`SITE_CODES_EMAIL_FROM_GLOBAL` were set.
- **Fix:** `isUnverifiedSender` also treats the policy refusal as "this sender can't be used" (nothing was sent, so a retry can't send twice); dev API redeployed to pick up the saroh.io senders.
- **Rule:** a new sender address needs both an SES identity and the sending IAM user's `ses:FromAddress` condition, in every environment; env changes on Coolify reach the API only on its next deploy.

## Stripe refused a payment on an Indian account: an export needs a description and an address (7 Nov 2026)

- **Symptom:** the first live test of a Global business's Stripe payment, on an Indian Stripe test account, was refused: "As per Indian regulations, export transactions require a description." Saroh's own card window (a PaymentIntent with Stripe's Payment Element) had no way to fix it.
- **Cause:** an Indian Stripe account charging a customer abroad must send a description, the customer's name and a billing address (and a shipping address for goods). Saroh's window collected none of them; DEC-208 was built and checked against a US-shaped account only.
- **Fix:** Stripe payments go through Stripe's hosted Checkout (DEC-208, 7 Nov amendment; plan 2026-11-07-002). Every PaymentIntent carries `paymentDescription`, the account's country is read at connect, and an `IN` or unreadable account's sessions send `billing_address_collection=required` (and the order's shipping country for goods). Stripe's page asks for whatever else the account's country needs.
- **Rule:** a provider fact is checked against the provider's docs for every country the merchant's account can be in, not only the edition's, and recorded with its source in `payments/providers/STRIPE.md` before code is written. An owner test on an account from the strictest country (India for Stripe) comes before the flag goes on.
- **Category:** payments · providers

## Stripe's return to a live site timed out in the browser specs (8 Nov 2026)

- **Symptom:** the full gate's `stripe-checkout.spec.ts` booking-hold tests (desk and phone) waited on `/paid` on a blank page after "Pay"; the invoice and order tests, which return to the renderer apex, passed.
- **Cause:** `platformOrigin` (`sites/site-origin.ts`) wrote `https://` before the renderer's host, so on the plain-http e2e stack (`RENDERER_URL=http://localhost:3005`) a business with a live site was sent to `https://<address>.localhost:3005`, which nothing serves.
- **Fix:** the address takes the renderer's own scheme; `site-origin.spec.ts` pins production (`https://<address>.saroh.app`, custom domain on https) and the http stack.
- **Rule:** an origin built from `RENDERER_URL` keeps its scheme; never hard-code `https://` in front of `rendererHost()`.
- **Category:** sites · e2e

## Global's price history still said MRP, and the window spec waited on a request the browser never makes (8 Nov 2026)

- **Symptom:** the full gate's new Global words check (`global-screens.spec.ts`, U13) found "MRP set to $150,000" in a US product's Price history; the Stripe card window spec timed out on `waitForResponse(/payment-intent)` with the window open; the `@serial` none-chosen Global test opened another spec's business. Phone booking-hold tests failed beside them on 429s.
- **Cause:** U10 moved the struck price's word to `MRP_LABEL`, but `lib/price-history/words.ts` kept its own `"MRP"` literal. The invoice pay page starts the intent server to server (`apps/saroh.app/lib/invoice-pay.ts`, a server action), so the browser only sees the action's POST to `/pay/<token>`. With none chosen the app opens the first of this edition's businesses by name (`listForUser`), and U13's `global-details` sorted before `global-home`. The window spec's failures and retries restarted workers, whose `asNewVisitor` counter starts again, so later customers reused an address already at the pay limit (10 per 10 minutes).
- **Fix:** price history takes `MRP_LABEL` (pinned in `mrp-label.test.ts` for both editions); the spec reads the intent from the action's answer; the none-chosen test's business is `global-a-home`.
- **Rule:** an edition word gets one constant, and every place that says it imports the constant: grep the old literal across the app when you add one. A browser spec on a renderer pay page waits for the page's own POST, not an API path.
- **Category:** edition · e2e

## Phone booking holds hit the payment limit even with a new address per customer (8 Nov 2026)

- **Symptom:** the full gate failed only the three phone booking-hold tests in `stripe-checkout.spec.ts`, each refused 429 on its first `payment-intent`, after `asNewVisitor` was keyed on the worker index.
- **Cause:** the booking page starts the payment from the browser straight to the API (`site-blocks/booking-flow/api.ts`), not through the renderer, so `cf-connecting-ip` never mattered. The e2e API ran with `TRUST_PROXY` unset, which under `SKIP_ENV_VALIDATION` trusts nothing, so every browser in the run was one caller (loopback) for the pay limit (10 per 10 minutes). Desk and the 503 Cashfree tests spent it first.
- **Fix:** the e2e stack's API runs with `TRUST_PROXY=private` (`ci.yml`, `scripts/prepush.sh`), and `asNewVisitor` sends its address as `x-forwarded-for` as well.
- **Rule:** a public limit a browser spec meets directly on the API is keyed on `@Ip()`; give the customer an address the API reads (`x-forwarded-for` on the trusted e2e stack), not only the renderer's header.
- **Category:** e2e · rate limits

## saroh.tech's Tailwind content check failed in CI only (8 Nov 2026)

- **Symptom:** CI's unit job failed `apps/saroh.tech/tailwind-content.test.ts` ("expected [ 'lib/money.ts' ] to deeply equal []") after `option-select.tsx` in `@saroh/ui` began importing `lib/money.ts`; the local gate had passed.
- **Cause:** the gate runs vitest with `--changed`, which picks tests by their import graph. The check reads `@saroh/ui` files from disk, so no change in `packages/ui` ever selected it.
- **Fix:** `lib/money.ts` added to `UI_FILES`; saroh.tech's `vitest.config.ts` lists `packages/ui/src/**` in `forceRerunTriggers`, so a `@saroh/ui` change reruns its whole suite under `--changed`.
- **Rule:** a test that reads another package's files by path, not by import, needs a `forceRerunTriggers` entry for them, or the local gate never runs it.
- **Category:** tooling · tests

## The showcase seed failed on a Monday morning: "a past visit nobody has marked" (9 Nov 2026)

- **Symptom:** every Browser E2E shard on PR #1332 failed at `db:seed:showcase`: "Gulmohar Salon & Bridal is missing what its demos need: a past visit nobody has marked". The run seeded at 04:30 UTC on Monday 9 Nov (10:00 Kolkata); nothing in the PR touched the seed.
- **Cause:** the salon's `priyanka_blowdry` scene is `day: -1, outcome: "UNMARKED"`, but the scene search (`diary-shop-plan.ts`) looks from that day _forward_ three days for a free slot. With the salon shut on Sunday, it found Monday's or Tuesday's slot, so the "past, unmarked" visit was upcoming and the seed's own check refused the run.
- **Fix:** a scene with `day < 0` looks only for a slot that has already ended, on its day or the days before it, before the forward search; `diary-shop-plan.test.ts` plans at CI's exact `now` and asserts a past unmarked visit at every `now`.
- **Rule:** a seeded scene that means "in the past" must never be moved forward to find a slot; test a planner at the time of day CI seeds, not only noon.
- **Category:** seed · e2e

## A new plan said its own name was taken (9 Nov 2026)

- **Symptom:** on Payments → Plans → New plan, typing a name and moving on showed "There's already a plan called Personal training" under the name, for the plan being made, and Publish counted it as a problem. Caught on film in the gym demo, on both laptop and phone takes.
- **Cause:** the new-plan page passes the other plans' names to the editor, read with `planEditorContext(null)`, so nothing is left out. The first autosave makes the draft, and the page is read again with the draft in the list. A list of bare names can't tell this plan's draft from another plan with the same name.
- **Fix:** the page passes `takenPlans` (id and name), and the editor leaves out the record's own id (`namesBesides`) when it checks the name. Tests: `plan-editor.test.tsx` (a new plan's own draft is not a clash) and `plan-editor.test.ts`.
- **Rule:** a "name already taken" list for an editor that creates its record on the first save carries ids, and the check leaves out the record's own id. A list keyed on names alone breaks the moment the record exists.
- **Category:** app · editors

## A new plan's untouched price turned red while its name was typed (11 Nov 2026)

- **Symptom:** on Payments → Plans → New plan, typing the name and the "What's included" line showed "Add the price" in red under the empty price, before anyone had reached it. Caught by OCR on the gym demo's Memberships re-film (laptop and phone, about 0:21), and present in the 9 Nov take too.
- **Cause:** the editor shell drew every field's problem under its field as soon as anything was typed or the record existed. The page-form rule (`PAGE_FORM` is `onTouched`) says nothing of a field until it is left; the shell kept that only for problems a published record was opened with.
- **Fix:** `fieldErrors` (`lib/editor-shell/state.ts`) draws a problem only for a field changed or left, after Publish is pressed, or on a never-published draft opened again. The line beside Publish names what is left, and says "They're marked below" only when they are. Tests: `state.test.ts` (which fields say their problem), `plan-editor.test.tsx` (an untouched price stays quiet after autosave) and the two GST tests that had pinned the old behaviour.
- **Rule:** an autosaving editor says a field's problem once that field has been reached, like any page form; the Publish line carries the rest.
- **Category:** app · editors

## The dark Global Workers failed their first production deploy: "routes assigned to another worker" (9 Nov 2026)

- **Symptom:** release #1337's frontend deploy failed `Deploy application-global`, `admin-global` and `auth-global` (production): wrangler refused routes held by `saroh-app-dev`, `saroh-admin-dev` and `saroh-accounts-dev` on the dev zone. India's Workers and saroh.tech deployed.
- **Cause:** with `GLOBAL_ROUTES` off, `scripts/cf-global-prod.mjs` left `routes` out of `env.production`. Wrangler fills a missing env key from the top level, which in the India apps holds the dev Worker's routes, so each Global Worker asked for the dev hosts. saroh.tech has no top-level routes, so it passed.
- **Fix:** a dark Global Worker gets `routes: []`, which overrides the top level; the tests assert the empty list.
- **Rule:** to switch off an inheritable wrangler key in an env (routes, vars-like lists), set it empty, never omit it.
- **Category:** deploy · edition

## CI's seed sweeps failed on a scripts-only PR: "Failed to resolve entry for package" (9 Nov 2026)

- **Symptom:** PR #1338 (only `scripts/` and docs) failed CI's Unit tests at "Seed sweeps", twice: `Failed to resolve entry for package "@saroh/pricing-catalog"` and `"@saroh/block-contract"`. The local gate passed.
- **Cause:** the sweeps step runs on every PR, but the packages the seed imports are built only by the step before it, which runs `turbo run test` for the affected packages. A PR touching no package builds none, so the sweeps found no `dist`. Locally the packages are always built.
- **Fix:** the step builds `@saroh/database`'s dependencies first (`turbo run build --filter=@saroh/database^...`, cached when already built).
- **Rule:** a CI step that runs outside turbo's affected filter builds what it imports itself.
- **Category:** CI

## The storefront browser spec failed with "Failed to fetch" though the API answered CORS correctly (11 Nov 2026)

- **Symptom:** `e2e/tests/api-storefront.spec.ts` failed in `pnpm prepush --all` (desk-serial and phone-serial): the in-page `fetch` from the test's website at `http://localhost:4599` threw `TypeError: Failed to fetch`, and the API logged no `/v1/storefront/*` call. curl with the same Origin got the right preflight and `Access-Control-Allow-Origin`.
- **Cause:** Chrome's Local Network Access (Playwright 1.63's Chromium). A page served by `page.route` has no address, so Chrome counts it public, and a public page may not call loopback (`localhost:3333`) without the `local-network-access` permission. The console says "Permission was denied for this request to access the `loopback` address space". A page from a real server on localhost is loopback itself and passes, which is why the API, its db spec and curl all looked right.
- **Fix:** the spec grants `local-network-access` for its website's origin (`page.context().grantPermissions([...], { origin })`). No API change: a real merchant site and the API are both public addresses.
- **Rule:** a browser spec whose page is served by `page.route` at a made-up origin and calls the stack on localhost grants `local-network-access` for that origin. When a browser `fetch` fails with no server log, read the page's console before the API's CORS code.
- **Category:** e2e · browser

## AI connections were built for one business though the plan's requirement said several (11 Nov 2026)

- **Symptom:** a review of the MCP build found the sign-in pick page offered one business, where the plan's requirement (owner decision) says a connection covers the businesses ticked at consent, with a `business` argument on every tool and a `list_businesses` tool.
- **Cause:** the plan's unit text for the sign-in unit still said "one business" from an earlier draft. The build briefs were written from the unit text, and every unit after it built on that.
- **Fix:** tick boxes at pick and consent; the business set on the grant and in the token; the guard checks the set and the tool registry resolves the target business per call against the person's live role there; `list_businesses`; disconnect takes one business off the set.
- **Rule:** a build brief starts from the plan's Requirements and Key Decisions, then the unit; where the unit text and a requirement disagree, the requirement wins and the brief says so. Before calling a unit done, check its report against the requirements it traces to.
- **Category:** process · planning

## Storefront catalogue reads sent their refusals with a public Cache-Control (11 Nov 2026)

- **Symptom:** the load test (U17) found that a storefront catalogue read (`GET /v1/storefront/{pk}/products…`) refused by the shop's per-visitor limiter answered 429 with `Cache-Control: public, max-age=30, s-maxage=30`, as would a 500: Cloudflare could keep one visitor's refusal and serve it to every visitor for 30 seconds.
- **Cause:** Nest sets a route's `@Header(...)` once its guards pass, before the handler runs, so the header is already on the response when the handler throws, and the exception filter wrote its error body under it. The live public reads avoid this by keeping `no-store` on the route and marking only a success (`common/live-read-headers.ts`); U7's catalogue routes put the public value on the route.
- **Fix:** `AllExceptionsFilter` sets `Cache-Control: no-store` on every error except 404 and 410, which are the same for every visitor and may be kept like a success (the launch offer keeps its 404 on purpose). Unit test in the filter's spec; the storefront db spec checks a 200's header and ETag.
- **Rule:** a `public` Cache-Control on a route covers its success and its "not there"; any other refusal is `no-store` (the filter enforces it). Pattern: `docs/patterns/backend-nestjs.md` → Responses and errors.
- **Category:** api · caching

## The webhook browser specs failed because the test stack had no WEBHOOK_SECRET_KEY (12 Nov 2026)

- **Symptom:** in the full gate, "an Owner makes a key" and "Send a test" in `settings-api-and-ai-apps.spec.ts` failed: no signing secret was shown, and the key's sheet stayed open after "I've saved it". The same gap had stopped keys and webhooks on the local stack and on the development API, each found by hand.
- **Cause:** `WEBHOOK_SECRET_KEY` was added to the API's env (U3) and its specs set it themselves, but no stack had it: not `scripts/prepush.sh`'s browser stack, not CI, not local `.env`, not development. The spec, written with the screens, was never run before the gate. Separately, the spec pressed "Copy key" without the clipboard permission, so the copy failed and "I've saved it" asked first.
- **Fix:** a test `WEBHOOK_SECRET_KEY` beside `APIKEY_ENC_KEY` in the gate's stack and every CI job; the spec grants the clipboard like the other copy specs; development got its keys made on the box.
- **Rule:** a new API env variable that a feature can't work without lands in the same commit as: its test value in `scripts/prepush.sh` and `ci.yml`, its name in `.env.example`, and a line in the batch's PR body naming each environment that needs it set. A new browser spec runs once (`pnpm prepush --e2e`) before its batch's gate.
- **Category:** process · environments

## Every server render of the workspace logged use-intl's ENVIRONMENT_FALLBACK (12 Nov 2026)

- **Symptom:** `[WebServer] Error: ENVIRONMENT_FALLBACK: There is no timeZone configured…` in the app's server log on page loads, seen while filming demos.
- **Cause:** `app/providers.tsx` gave `IntlProvider` a locale and messages but no `timeZone`. use-intl checks for one on the server, the first time a component asks for a translator, and reports the fallback through `onError` (a console error). No date was wrong: every date is formatted with its business's own zone, never through intl.
- **Fix:** `timeZone={PROFILE.defaultZone}`, the edition's default, which is India's until a business saves its own (the time zone decision in DECISIONS.md). `lib/language/intl-time-zone.test.tsx` server-renders the providers and fails on the report.
- **Rule:** an intl provider always gets a `timeZone`; a test of it renders on the server, because use-intl only checks there.
- **Category:** app · i18n

## A new product said "MRP can't be lower than the price" while the MRP was still being typed (13 Nov 2026)

- **Symptom:** filming the gym tour, typing an MRP of 2,999 under a price of 2,499 flashed the header's red "MRP can't be lower than the price it sells for." at the first "2". The MRP box itself already waited until it was left.
- **Cause:** the product editor's sections report one `problem` that both blocks Create/Save and is what the header, the section card and the jump dots say. Basics worked its problem out from the values as typed, so a half-typed MRP was "wrong" on the first keystroke. The same rule had been fixed for the plan and pack editors on 12 Nov (an untouched field says nothing while others are typed), but this editor has its own section state.
- **Fix:** `SectionState.quiet`: Basics marks its problem quiet when only the MRP is wrong and the box hasn't been left (and Create hasn't been pressed). A quiet problem still blocks Create and Save; the header, the card and the dot don't say it until the box is left or Create is pressed. `useSection` passes the new field through (its comparison lists fields by name, so a new field must be added there too). Tests in `editor-fixes.test.tsx`.
- **Rule:** in every editor, a problem with a field still being typed blocks but isn't said until that field is left or the action is pressed (`docs/patterns/frontend-forms.md`). A field added to a section's reported state goes through `useSection`'s destructure, its report and its dependency list.
- **Category:** app · forms

## Claude rejected list_templates after it gained two fields (13 Nov 2026)

- **Symptom:** after #1382 deployed to development, calling `list_templates` from Claude failed: "Structured content does not match the tool's output schema … must NOT have additional properties", once for each template.
- **Cause:** the MCP SDK lists each tool's output schema as Zod writes it, with `additionalProperties: false` on every object. Claude.ai keeps the tool list from when the connector connected and checks each answer against it, so `preview_url` and `picture_url`, added later, failed every call until the person reconnected. In production, every added field would have broken every connected Claude and ChatGPT user.
- **Fix:** `src/modules/mcp/open-output.ts`: the registry lists each output schema without `additionalProperties: false`, at every depth. Answers are still checked against the contract's Zod schema. `open-output.spec.ts` checks both, and `mcp.controller.db.spec.ts` asserts that no tool in `tools/list` carries it.
- **Rule:** a tool's answer can gain fields; it never loses one or changes one's type without a new tool name. Apps that hold an older tool list must keep working.
- **Category:** api · mcp

## A new plan's form jumped to the top when its first save moved the address (13 Nov 2026)

- **Symptom:** filming the gym tour on a phone, picking a plan's sessions (4, 8, 12) threw the page back to the top of the form, and the camera had to scroll down again. A probe in Chromium showed why: about 300 ms after the address moved from `/billing/plans/new` to `/billing/plans/<id>/edit`, the form's element was gone and the page sat at scroll 0.
- **Cause:** the first autosave moves the address with `history.replaceState` (UX-080). Next 16 follows that write, as it must (the 20 Oct entry above), and renders the route at the new address: `[planId]/edit` is a different page from `new`, so the editor mounts again, fresh, at the top. The record is saved by then, so only the page's place is lost: its scroll and its focus.
- **Fix:** `leavePlace` / `takePlace` (`lib/editor-shell/address.ts`): the old page leaves its scroll and focused control's id in sessionStorage for the new address, and the editor mounted there takes it once, within five seconds, and carries on from there. Unit tests in `address.test.ts`; checked in Chromium with the probe scene.
- **Then:** carried across, the editor at the new address took the draft for one opened again and said every problem at once: an untouched empty price turned red. It now reads `placeWaiting` on its first render (`continued`), so a record it carries on keeps the quiet rule (12 Nov) until its fields are reached or Publish is pressed.
- **Rule:** an editor whose address moves from `/new` to the record's own page (the shell's plans and packs, and any page that follows) carries the page's place across; never write the address past Next's router to avoid the remount.
- **Category:** app · editors

## Share card thumbnails showed as broken pictures (13 Nov 2026)

- **Symptom:** on saroh.io, Create post's style picker (Photo, Price tag, Simple, Colour) showed four broken images, while the large previews beside them drew. Fetching the same address answered 200 with a PNG.
- **Cause:** Helmet adds `Cross-Origin-Resource-Policy: same-origin` to every API answer. The previews fetch the picture with CORS and show a blob, so they pass; the thumbnails are plain `<img>` tags on app.saroh.io, and the browser refuses a same-origin resource from api.saroh.io. Any other site showing the card (a post, a chat preview) would be refused the same way. The unit test checked the headers the handler set, never what Helmet adds.
- **Fix:** `public-share.controller.ts` sends `Cross-Origin-Resource-Policy: cross-origin` with each public card; the controller spec asserts it.
- **Rule:** an API answer meant to be shown on another site (a public picture, a file link) sets `Cross-Origin-Resource-Policy: cross-origin` itself; `Access-Control-Allow-Origin` alone covers `fetch`, not `<img>`.
- **Category:** api · share

## A new section scrolled sideways on a 320px phone, seen only in CI (14 Nov 2026)

- **Symptom:** PR #1408's browser suite failed "every page … doesn't roll sideways at 390 or 320" on `/features/website`: the new templates preview figure was 336px wide in a 278px column. The visual pass had compared every new page with its board and passed.
- **Cause:** the visual pass shot pages at 1440 and 390 only, though `frontend-verification.md` names 320px as the floor. Inside the figure, an auto grid column sized to the browser frame's address bar, and the swatch row couldn't wrap.
- **Fix:** the figure's grid takes `grid-cols-[minmax(0,1fr)]`, the frame `min-w-0`, and the swatch row wraps (`feature-templates.tsx`). Also in that run: `/developers` joined the sitemap spec's Resources list, and the AI assistants spec expects the copy-address step only where the API has an `api.` host (CI's localhost has none).
- **Rule:** a visual pass, or a brief for one, shoots 320 as well as 390 and 1440, and checks that nothing inside `main` passes the viewport's right edge at 320. A drawn figure in a grid gets `minmax(0,1fr)` columns.
- **Category:** frontend · verification

## A new catalogue row never reached businesses on an older version (14 Nov 2026)

- **Symptom:** after Ask AI's row was published on saroh.io, a business on Grow still read Ask AI as locked. Its subscription sits on an older catalogue version, as every existing business's does after a `keep` publish.
- **Cause:** `withLiveAdditions` (DEC-186) only turned on cells of rows the older version already had. A row added since, such as `ask-ai`, was missing entirely, and Ask AI fails closed on a missing row. Its tests covered only rows present in both versions.
- **Fix:** `withLiveAdditions` appends any live row the older version lacks, as the live version has it; `moves.test.ts` covers it.
- **Rule:** a rule that merges two catalogue versions is tested with a row only the newer one has, as well as with a changed cell.
- **Category:** billing · catalogue

## A changed fallback broke a database spec only CI runs (15 Nov 2026)

- **Symptom:** PR #1413's integration shard failed `mcp.controller.db.spec.ts`: an AI app's activity summary read `Rename a site`, not the expected `Renamed site <id>.`
- **Cause:** the activity line's fallback moved from the reply's first line to the tool's title, done (`doneLine`). The unit spec covered the real tools' titles; the database spec's own test tool (`rename_site`) relied on the old fallback, and its verb wasn't one `doneLine` knew. The database specs don't run in the quick gate.
- **Fix:** `Rename` joins the done verbs; the spec expects `Renamed a site`.
- **Rule:** when a shared fallback changes, grep the `*.db.spec.ts` files for what they assert about it before pushing (`git grep -n summary -- '*.db.spec.ts'`), and run that spec where a test database is set up.
- **Category:** api · mcp

## A retaken shot kept serving its old sized copies (15 Nov 2026)

- **Symptom:** after Ask AI's shots were retaken with product photos, `shot-sizes.mjs` reported `0 written`; phones and narrow desks still got the old copies with initials on the cards.
- **Cause:** the script wrote a sized copy only when it was missing (or with `--force`), so a retaken capture at the same key kept its stale copies.
- **Fix:** a copy older than its capture is written again (`apps/saroh.in/scripts/shot-sizes.mjs`); its output doesn't change between runs, so a fresh checkout's times only rewrite identical files.
- **Rule:** a derived file is rebuilt when its source is newer, never only when it is missing.
- **Category:** marketing · tooling

## Ask AI's own page had no way to the history on a phone (15 Nov 2026)

- **Symptom:** at 390px, `/ask` showed one conversation and no list; the marketing capture couldn't open a past conversation there. The follow-up box also sat half under the tab bar.
- **Cause:** the page's list is `hidden` below 760px, and only the panel's header (not the page's) had the "Your conversations" button. The page's height left out `--tab-bar-inset`.
- **Fix:** the page header gets the button under 760px, swapping the conversation for the list until one is picked; the page's height subtracts `--tab-bar-inset` (`ask-ai-panel.tsx`).
- **Rule:** a list hidden at a breakpoint needs a control that reaches it at that breakpoint; a full-height workspace screen subtracts `--tab-bar-inset`.
- **Category:** frontend · ask-ai

## A page couldn't change twice on the day it was dated (15 Nov 2026)

- **Symptom:** the push of batch-2026-11-15-1 failed content-dates: `features.ts`'s words changed but its date was still 2026-11-15, though that was today. The morning's merge had already set it.
- **Cause:** the check asked for a new date whenever the words changed, and a date can't move past today.
- **Fix:** a page already dated today passes (`scripts/check-content-dates.mjs`, `CONTENT_DATES_TODAY` for its test); a test covers it.
- **Rule:** a freshness check accepts "already today" as fresh.
- **Category:** tooling · content

## Ask AI said "This didn't use a question" for one it used (16 Nov 2026)

- **Symptom:** after a question ended with "This didn't use a question.", the month's count went from 1 to 2. Common questions, which the owner decided don't count, counted too, and on a phone the clock's list never loaded.
- **Cause:** the panel chose its words from its own view of how a turn ended, not the API's `done.counted`. A connection that dropped was drawn as cut off ("didn't use"), while the API reads every turn to its end and counted the answer; a `NO_ACCESS` answer (counted) fell into the "couldn't answer" branch. The API had no notion of a common question. The phone's clock set the view without reading the list.
- **Fix:** the panel keeps `counted` from `done`; a turn without `done` says the connection dropped and adopts the saved answer once it is there (`savedTurn`); a counted answer is drawn as an answer. The API counts by `countsFor(outcome, question)`: the panel's common questions (`ASK_AI_STARTERS`), asked as written, never count. History opens through `showHistory`, which reads the list, desk and phone alike.
- **Rule:** a screen that says what something cost repeats the server's verdict, never its own guess; a view switch that needs data reads it in the same handler.
- **Category:** frontend · api · ask-ai

## Ask AI built its own dialog (17 Nov 2026)

- **Symptom:** Ask AI's desk panel was an `<aside role="dialog" aria-modal>` with its own focus trap (`keepTabInside`), Esc, focus return, border, shadow and z-index, kept mounted with `hidden`; on a phone it used `@saroh/ui/sheet` but overrode its size and position and switched its close off. `ask-ai-panel.tsx` had grown to 1,480 lines holding every piece of state, the raw `fetch` calls and five drawing pieces, and the reply language had two pickers (a radio menu on a desk, a second sheet on a phone).
- **Cause:** the shared overlay rule ("Overlays come in fixed sizes and one head and foot") and DEC-183's split of drawing from state were in the pattern files, but nothing checked them; keeping the conversation alive across a close was solved by never unmounting the panel, which only a hand-built dialog allows.
- **Fix:** the host holds the conversation in `use-ask-ai.ts` and draws the shared `Sheet` as it comes (right on a desk, bottom on a phone); the stream reducer and derivations are pure in `turns.ts`, asking and Stop in `lib/ask-ai/turn-requests.ts`; the panel only draws, split into `composer`, `suggestions`, `about-label`, `more-menu` and `language-select`. Reply language is one `Select` in the panel's foot. Report this answer moved from a popover marked `role="dialog"` to the shared small `Dialog`. `keepTabInside` is gone. The host returns focus to the opener itself, since Radix's modal returns it only to a `SheetTrigger`.
- **Rule:** an app never writes `role="dialog"` or `aria-modal`. Overlays are `@saroh/ui`'s, unpatched, and state that must survive a close lives in a hook above the overlay. `pnpm run check:overlays` (`scripts/check-overlays.mjs`, in prepush and CI) refuses a new one; the seven files that had it before are allowed until they are next changed. `frontend-design-system.md` → Overlays.
- **Category:** frontend · ask-ai · tooling

## Hand-built radio groups had no arrow keys (17 Nov 2026)

- **Symptom:** 22 files in the workspace and the admin console wrote `role="radiogroup"` themselves; 18 of them (the new order's location, customer, payment and way out, take payment, deposits, the pack and plan editors' chips, time off's When, the clock picker, caption kinds, Works as, …) had no arrow keys and a tab stop on every chip, and in the week view the date sheet marked seven days "checked" at once.
- **Cause:** `Chip` is a `role="radio"` on its own, so a `div role="radiogroup"` around chips looked done; the shared `ChipGroup`, `RadioCards` and `ChoiceGroup` existed, but nothing pointed a screen at them.
- **Fix:** each moved onto the shared piece that draws it (`ChipGroup`; `ChoiceGroup` with `chipClass` where a chip is sized for its place; `ChoiceGroup` with its own drawing for the Whose rows, Whose bookings and the admin offers switch). The date sheet's week is a `group` of day buttons with `aria-current`, as its month is, since each press goes somewhere. The new order's customer chip choice is `customer-choice.ts`. Three that jump with Home and End (the two day strips and the share card picker) are allowed until `ChoiceGroup` has Home and End.
- **Rule:** one of several in an app is `@saroh/ui/choice-group` or `Segmented`, never a hand-written `role="radiogroup"`. `pnpm run check:choices` (`scripts/check-choices.mjs`, in prepush and CI) refuses a new one; its allowlist only shrinks. `frontend-design-system.md` → shared pieces.
- **Category:** frontend · accessibility · tooling

## A page's heading sat low beside its words, again (16 Nov 2026)

- **Symptom:** on Ask AI, Website and Share (desk), the h1 sat at the bottom of its column while the lede and buttons sat at the top (bug #47), after the same thing had been fixed on Keep pages, Home's chapters and Features (#9, #26).
- **Cause:** the "h1 left, words and buttons right" opening was written by hand in seven files, and each fix changed one copy (`items-end` to top). The shared Reach top (`feature-pages/reach/page-top.tsx`) was missed. Under it, `cn()` didn't know the kit sizes (`text-mk-kit-h1`, `-h2`, `-h3`, `-lead`), so a later colour class silently dropped them (and vice versa), the same trap as `text-mk-note`.
- **Fix:** one `SplitHero` (`@saroh/marketing/split-hero`), top-aligned once, used by Keep pages, the Reach top (Website, Share, Ask AI), AI apps, trade pages, the Solutions hub and Home. `split-hero.test.tsx` scans the package and fails on a `grid … items-end` whose children hold an h1/h2. The kit sizes are in `cn.ts`'s font-size group.
- **Rule:** fix a pattern in its shared component, then grep the pattern everywhere; before writing a section, find the component and pass values (`frontend-design-system.md` → shared pieces).
- **Category:** frontend · marketing

## 16 Nov 2026: Paper text on Saffron and white inside an Ink section

- **Symptom:** on the Website page's dark sections the "Make a test release" button, the current stage's number and the approval chip had Paper text on Saffron or white (owner saw it).
- **Cause:** `Section`'s `ink` tone rewrote every `.text-foreground` descendant to Paper, including buttons and light chips.
- **Fix:** the rewrite now skips `a` and `button`; dark text on a light surface inside Ink uses `text-[hsl(var(--foreground))]`.
- **Rule:** when a section flips colours for its descendants, check every light surface and every button inside it in the browser before calling it done.

### A grid with no column template grows past a phone screen (16 Nov 2026)

- **Symptom:** at a true 320px, the Ask AI hero rows, the Orders card, the saroh.tech features example and the AI apps connector card ran off their frame and were cut mid-word. The page's own width stayed 320, so the overflow check passed.
- **Cause:** `grid` with no `grid-cols-*` makes one `auto` column, and an `auto` column is never narrower than its widest child's min-content (a `truncate` line, a no-wrap list). An `overflow-hidden` ancestor then hides the excess. Separately, a desktop Chrome window doesn't shrink below 500px, so earlier "320px" screenshots were really 500px wide.
- **Fix:** `grid-cols-[minmax(0,1fr)]` on single-column grids that hold rows or cards; `flex-wrap` on step lists. Check phones with DevTools device emulation (`emulate` viewport `320x720x1,mobile`), not by resizing the window, and look for text cut by a clipping ancestor, not only for page scroll.

### A white card on a dark band loses its words (16 Nov 2026, again)

- **Symptom:** on the trade pages' night hour, ChatGPT's card and "Waiting for her in Saroh" drew light grey text on white.
- **Cause:** the `lamp` and `ink` Section tones rewrite every `.text-foreground` and `.text-mk-copy` inside them, white cards included. Each earlier fix patched one card with an explicit colour.
- **Fix:** the rewrite now skips anything marked `mk-paper` and its contents (`sections/section.tsx`); a white card on a dark band adds `mk-paper` (the trade moments' `CARD` does). New white cards on dark bands: add `mk-paper`, don't hand-pick colours.

### CI's lint job dies with no log: the runner ran out of memory (17 Nov 2026)

- **Symptom:** on #1424, "Lint, typecheck and repo checks" stopped about 50 minutes into "Lint and typecheck" on both attempts, with no log and the annotation "The hosted runner lost communication with the server". In the 80 runs before it, the step took 0.7 to 9.3 minutes and never hung. The same command on the same commit finished locally in 2.5 minutes.
- **Cause:** turbo runs ten tasks at once by default; with nearly every package affected (a merge from development), several `tsc` and ESLint processes for the big apps at once starve the 16 GB hosted runner.
- **Fix:** `--concurrency=4` on that step (`.github/workflows/ci.yml`), as the test step already caps itself. A job that dies with "lost communication" and no log is memory, not the code: cap the parallelism, don't re-run it again and again.

### A public rate limit reset by changing one header (18 Nov 2026)

- **Symptom:** the local pentest sent eight enquiries from one machine: with a fixed `X-Forwarded-For` the sixth was refused (429), and with that header changed on each request all eight went through. The same held for booking holds, share cards, public pay pages and site visits.
- **Cause:** 22 controllers keyed their limits on Nest's `@Ip()`, which is Express's `req.ip`. Express walks `X-Forwarded-For` from the right past every trusted proxy, and Cloudflare's whole published ranges are trusted, so a request sent through anyone's own Cloudflare Worker could put any address left of the Worker's and be counted by it. `visitorAddress()` (`CF-Connecting-IP` from a Cloudflare or private peer only) already existed for exactly this, and only the keyed public API used it. Separately, nearly every limiter lived in process memory: a deploy emptied it, each replica counted on its own, and one class forgot live windows past 10,000 keys.
- **Fix:** `@ClientAddress()` (`requestAddress()` → `visitorAddress()` behind Cloudflare) replaces `@Ip()` everywhere; `pinForwardedFor()` in `main.ts` rewrites `X-Forwarded-For` to Cloudflare's address so `req.ip` and Better Auth's own limit can't be steered either. The limits that guard money, sends or outbound work moved to `SharedRateLimiter` (Redis, in-process fallback at WARN), and the one in-memory class never drops a live window.
- **Rule:** a limit keys on `@ClientAddress()`, never `@Ip()` or a header. Enforced by the API's ESLint config (`no-restricted-syntax` on importing `Ip` from `@nestjs/common`); pinned by `common/client-ip.spec.ts` (a forged `X-Forwarded-For` through a Cloudflare address). Pattern: `docs/patterns/backend-nestjs.md` → Cross-cutting.

### Saroh paid to send sign-in codes to numbers with no account (18 Nov 2026)

- **Symptom:** the WhatsApp and rate-limit review (03-H1, 03-M4) found that `POST /account-phone/start` sent a Saroh-paid WhatsApp code to any Indian mobile, account or not, from any script that set `Origin` and solved one Turnstile (solvable on a merchant site, since one key serves every site). Strangers got codes, and Meta's daily limit and quality rating on Saroh's number could be spent by someone else.
- **Cause:** the start answered the same for every number by sending to every number; nothing tied the Turnstile token to the accounts site, and `OriginGuard` accepted any Saroh origin.
- **Fix:** a sign-in code goes only to a number verified on an account; others get the same answer after the same work, and the send runs after the answer so timing and send failures say nothing. Turnstile's `hostname` must be an accounts host from env, and the phone start and Better Auth code-mailing routes refuse any `Origin` but accounts (`common/accounts-origins.ts`). New people sign up with email, then add the phone.
- **Rule:** an answer that must not reveal whether something exists has to cost the same and fail the same in both cases: do the work that differs after the answer. Pinned by `account-phone.db.spec.ts` (unknown number, slow provider, failed send), `accounts-origins.spec.ts`, `code-mail-origin.spec.ts`, `challenge.spec.ts`. Pattern: `docs/patterns/backend-auth-and-access.md`.
- **Category:** backend · security

### The built API didn't boot: a package it used but never listed (18 Nov 2026)

- **Symptom:** on PR #1434 every Browser E2E shard failed with "api never came up"; the stack log said `Cannot find module 'express'` from `dist/modules/messaging/meta-webhook-body.js`. Unit and integration tests, run from source under jest, passed.
- **Cause:** the Meta webhook's own JSON parser imported `json` from `express`, which the API reaches only through `@nestjs/platform-express`. pnpm doesn't hoist it, so `node dist/main` can't resolve it.
- **Fix:** `express` is a direct dependency of `@saroh/api` (the version Nest already brings). The API's ESLint config turns on `import/no-extraneous-dependencies` (type-only imports and the developer CLIs excepted), so the next one fails lint, not the browser shards.
- **Category:** backend · tooling

### Launch coupons: a refused Offer blocked checkout, and "first N" wasn't N (18 Nov 2026)

- **Symptom:** the 18 Nov security review found that an automatic coupon whose Razorpay Offer was refused turned every new monthly checkout on its plan into a 409 "Try without it" with nothing to leave out; that `maxRedemptions` didn't count trials or hold under a race; that unpaid day-long checkouts from throwaway businesses could hold a limited offer; that "once per business" was once per coupon (two plans' offers, Free and back, a failed renewal); and that a wrong Offer was only seen invoice by invoice.
- **Cause:** the coupon was checked once, before the provider call and outside the transaction that records the checkout, counting redemptions and open checkouts only; the automatic coupon reused the typed code's refusal path; nothing tied a coupon to the business's history beyond its own redemption.
- **Fix:** one place count for quote, checkout and the public offers (`couponPlacesTaken`: redemptions, completed checkouts, unlapsed open ones), re-counted under a per-coupon advisory lock in the checkout's transaction; automatic checkouts held an hour; the automatic coupon falls back to the full price and raises `billing_coupon_offer_refused` once; `hadPaidPlanOrLaunchOffer` for every automatic coupon; a coupon's terms can't change under the same Offer, and a mismatched discounted charge raises `billing_coupon_offer_mismatch` once. Specs: `offers.db.spec.ts` → "coupon abuse refused".
- **Rule:** a limit that a provider call sits between checking and recording is re-checked under a lock in the recording transaction; an "automatic" offer never reuses a typed code's error path (`PRICING_ROLLOUT.md` → Automatic and percent coupons).

### A check made only when connecting is not a check (18 Nov 2026)

- **Symptom:** the Google Calendar review (GC-02, GC-03) found that a business moved down to Free, a person who lost `calendar:connect-own`, or one taken off the diary kept syncing for good, and the person couldn't even disconnect: only connecting asked the plan and the permission.
- **Cause:** the gate lived in the connect service; the two jobs and the slot reads trusted the connection's own status.
- **Fix:** one `calendar-allowed.ts` asked by both jobs and every slot read; a connection that fails it reads PAUSED and resumes by itself; disconnect needs only a membership. Rule for any provider a person connects: what lets them connect is asked again wherever it acts (`backend-integrations.md` → Google Calendar).

### Revoking one Google token ended the person's other connections (18 Nov 2026)

- **Symptom:** GC-06: disconnecting Google Calendar in one business would have broken the same Google account in another, and the person's Google sign-in consent.
- **Cause:** Google's revoke ends the whole grant for the client, not the one token.
- **Fix:** revoke only at the last use (`CalendarReleaseService.lastUse`); otherwise delete Saroh's stored token. `calendar-connect.service.db.spec.ts` pins it.

### Words typed before hydration vanish when a phone layout takes over; a clean-up in `finally` never runs after a timeout (18 Nov 2026)

- **Symptom:** on #1431, `social-channels.spec.ts` passed on desk and timed out on phone: Create post's headline was empty and pressing "Schedule for tomorrow" sent nothing. The retry then found Instagram still connected, because the `finally` that disconnects it had no time left.
- **Cause:** `useNarrow()` is false on the server, so the phone first gets the desk layout and swaps to its own after hydration, with a new input. `fill` landed on the server's input and was lost. The composer's `save()` then returned quietly when there was nothing to post. A `finally` in the test body shares the test's 60s; `afterEach` gets its own.
- **Fix:** Schedule, Post now and Save as draft say "Write a headline or add a photo first." when there's nothing to post (`use-social-post.ts`). The spec types until the post is saved (`toPass`), and connects/rolls out in `beforeEach` (disconnecting anything left) and puts back in `afterEach`.
- **Rule:** in a spec, type into a field until the screen shows it took (it saved, it drew), like `pressUntil` for presses; set up and put back business-wide state in `beforeEach`/`afterEach`, never `finally`. A button never does nothing: say what it needs.

### A phone page wider than the screen zooms out, and Playwright then clicks the wrong thing (18 Nov 2026)

- **Symptom:** on #1431, `social-channels.spec.ts` on phone failed both tries at "Delete post" in the post's sheet: the button resolved and was "visible, enabled and stable", but the sheet's own header "intercepts pointer events". The trace's viewport grew from 412 to 476 on Create post and to 606 on Social with the sheet open; the screenshot showed the sheet cut off on the left.
- **Cause:** two rows ran wider than the phone: the composer's "Schedule for tomorrow" button (a `Button` is `whitespace-nowrap`, so its two-line suggestion never wrapped), and Social's page header with `compactOnPhone` (meant for one button) holding the meter and two buttons to their own width, about 600px. A mobile browser zooms out to fit the widest content; Playwright's hit point then lands on whatever is drawn there. The page's own `scrollWidth` read 412 in the end state, so a scroll check didn't show it. Separately, `QuickLook` focused the sheet while it was still below the screen, which scrolled the page behind to its foot.
- **Fix:** `whitespace-normal` on the composer's big button; `compactOnPhone` only on the Channels tab; `focus({ preventScroll: true })` in `QuickLook`. The spec now checks `window.innerWidth` equals the viewport on the composer and with the sheet open.
- **Rule:** a phone spec that can fail on a click asserts `innerWidth === viewport width` first; a zoomed-out page is a layout bug, not a flaky click. Find the culprit by rendering the trace's DOM snapshot (drop its `<base>`, point the CSS at `resources/`) in a non-mobile 412px context and listing elements past 412. `compactOnPhone` is for one action.

### New booking routes in another module skipped the own-diary check (20 Nov 2026)

- **Symptom:** the security review of Google Calendar v2 found `GET`/`PUT …/calendar/google/bookings/:id/meeting` checked only `booking:read`/`booking:write`, so a Calendar only person could read a colleague's booking, its host's Google address, and paste their own link onto it. `disconnectMember` checked `member:role:update` without the reach rule, so an Admin could disconnect the Owner.
- **Cause:** both routes live outside `bookings/` and `organizations/`, so they didn't go through `requireOwnedBooking` or the members service's `assertWithinReach`; the action check alone looked complete.
- **Fix:** `assertOwnBooking(prisma, ctx, booking, "read" | "write")` on both meeting routes; `assertWithinReach` is now a module function in `organization-members.service.ts` and `disconnectMember` calls it. Specs in `calendar-bookings.service.db.spec.ts` and `calendar-connect.service.db.spec.ts`.
- **Rule:** any route that reads or changes one booking calls `assertOwnBooking`, wherever it lives; any route that acts on another member calls `assertWithinReach` on their role and extras (`docs/patterns/backend-auth-and-access.md`).

### Off features and dead connections read as working (20 Nov 2026)

- **Symptom:** the 20 Nov review (03 #1, 04 H1-H3): saroh.in's trade days and Website page told Claude, ChatGPT and Ask AI as working while they were off; the email sheet offered SendGrid and "SMTP relay" and WhatsApp offered Twilio, all "Connected" and none able to send; the shop's order page promised an email the business couldn't send; production booted without Saroh's SMTP and logged sign-in codes.
- **Cause:** a trade day's hour and the Website page's AI paragraph had no release switch, only claim switches on some words. The comms adapters posted every provider to Resend's or Meta's API. `placedNext` didn't read `reach`. `SMTP_*` wasn't in `REQUIRED_IN_PRODUCTION`.
- **Fix:** `DayHour.release` and `note.release` draw "Coming soon" or drop the link while the switch is off; the API's `SUPPORTED_COMMS_PROVIDERS` is Resend and Meta, and a row of another kind reads "Not working" (`cantSend`); Meta's token is checked on connect; `placedNext` follows `reach`; `SMTP_HOST`/`USER`/`PASS` are required in production.
- **Rule:** an hour, paragraph or option that shows a feature carries its release switch, and a provider is offered only when its adapter sends through it and its key is checked on connect.

### A hardening fix that opened a new oracle, or blocked what it guarded (20 Nov 2026)

- **Symptom:** the batch fix review (07 F1, F4-F12) found the phone fix answering "expired" only for a known number while its send was in flight; invite budgets dodged with `+tag` and used up by strangers or by refused invites; the password lockout with no way in on the screen; a 30 s statement limit under a 120 s erase; a `RESET lock_timeout` that dropped the caller's; `db:seed:reset` blocked by a new `Restrict`; a boot check stricter than the mailer; and a WhatsApp check refusing send-only tokens.
- **Cause:** each fix was checked only for the case it closed, not for timing, the other callers of what it changed, or the names and setups that already worked.
- **Fix:** the sign-in code row is saved before the send; invite windows on a normalised address, per business-and-address, account and overall, taken after the seat check; "Get a code by email instead" on the 429; long transactions raise their own `statement_timeout`; the lock wait puts back the setting it found; the reset deletes the grant first; the boot check takes every name the mailer reads; Meta codes 10 and 200 accept.
- **Rule:** a security fix is reviewed for the oracle it may open (answer and timing alike for both sides), every caller and job of the shared setting it changes, and every environment or account that works today; a limit counts only what passes the checks before it.

### The admin session check refused every session in the integration suite; fixtures and a stale CHECK broke coupons (20 Nov 2026)

- **Symptom:** batch-2026-11-20-2's integration run: every `/admin` spec answered 401 `reauth_required` with a session made a moment before; offers' H-1 test saw `billingCycle: "month"` after paying a year; in RLS mode plan-limits-hardening's trial fixture was refused by `BillingCheckout_completed_at` and `_start_shape`; coupons and offers' percent-coupon tests were refused by `PricingCoupon_amounts_positive` whenever `pricing-catalogue.db.spec.ts` ran before them on the same database (on development too).
- **Cause:** `adminSessionMaxAge()` read `env.ADMIN_SESSION_MAX_AGE_MINUTES` bare; under `SKIP_ENV_VALIDATION` (CI's and prepush's integration runs) the schema default is gone, so the age limit was `undefined` and every session was too old (the `PORT` entry above, again). H-1 paid `r.checkout.providerSubscriptionId`, which the checkout view doesn't carry, so the webhook matched nothing. The trial fixture wrote a COMPLETED TRIAL with no `completedAt` or `startAt`; `db push` has no CHECKs, so only the RLS run (migrations) saw it. `pricing-catalogue.db.spec.ts` adds its migrations' CHECKs to a `db push` database, but not `20270217120000_coupon_automatic`, which replaced the coupon CHECK; it added the old one, and the old one stayed for every later spec in the shard.
- **Fix:** the two admin accessors take `Number(...) || default`, as `limits.module.ts` does; H-1 pays `fake_order_<checkout id>`; the fixture sets `startAt` and `completedAt`; the catalogue spec takes the coupon migration too and replays ADD and DROP in order, the last one winning.
- **Rule:** a numeric env read with a schema default is `Number(env.X) || default` at the read. A spec that writes rows by hand runs once with `TEST_RLS=on` too, because only that build holds the CHECKs. A spec that adds migration CHECKs by hand lists every later migration that changes them.

### One Free business per person was blind under RLS, and every setup spec ran into it (20 Nov 2026)

- **Symptom:** PR #1437's CI: in RLS mode plan-limits-hardening's N2 found nothing paused, and both N3 tests were refused by `BillingCheckout_start_shape`; in the browser shards about 40 specs that set a business up as Asha (`founder`) answered 409 `FREE_BUSINESS_TAKEN` or 429 `BUSINESS_CREATES_LIMITED` (setup-kind, onboarding-trade, stripe-checkout, global-screens, providers-customer-emails, …).
- **Cause:** `free-business.ts`'s `atLimit`, `trialTakenBy`'s other businesses, `couponUsedByPayer` and `hadPaidPlanOrLaunchOffer` read the person's or payer's OTHER businesses through the caller's client; inside one business's request (`OrgRlsInterceptor`, or the RLS suite's wrapper of `overLimit.pausedNow`) row-level security shows only that business, so the rule never saw the other one. A real production bug once RLS is on. The N3 fixtures wrote TRIAL checkouts without `startAt` and a coupon without its discount. Asha owns seeded Free businesses and sets up one per spec, past both new limits.
- **Fix:** those reads go through `outsideOrgContext(... prisma ...)`, as `couponPlacesTaken` and `holdPayerOffersInTx` already did; the fixtures set `startAt` and the discount; the seed gives Asha staff's exception (`extraFreeBusinesses`), and the browser stack (CI, prepush) sets `BUSINESS_CREATES_PER_DAY=0`.
- **Rule:** a read across businesses (same owner, payer, GSTIN) is made outside the org context, never through the caller's client or `tx`. A new per-person limit is checked against the seeded people the browser specs act as, before the push.

### A regex in a site-blocks test broke every merchant page's CSS (18 Nov 2026)

- **Symptom:** on batch-2026-11-18-2 every saroh.app page answered 500 in `next dev`; unit tests, lint and typecheck all passed.
- **Cause:** Tailwind scans every file under `packages/site-blocks/src`, tests included, for class names. A lookahead `(?!-visible\))` in `component-theme.test.tsx` read as an arbitrary-value class and crashed the CSS build.
- **Fix:** written `(?![-]visible\))`. The quick gate builds no CSS, so this only shows in a page render or CI's build: after a change to site-blocks, open one template render (or let CI build) before calling it done.

### An API spec passed alone and failed in the gate: `env.X = undefined` stored "undefined" (21 Nov 2026)

- **Symptom:** `post-approval.spec.ts` passed with `pnpm exec jest`, but failed under `pnpm prepush`. The failing case was "unset under development counts as on".
- **Cause:** the gate and CI set `SKIP_ENV_VALIDATION=1`, and then the API's `env` is `process.env`. Assigning `undefined` to a `process.env` key stores the string `"undefined"`, so the switch read as set and off.
- **Fix:** a spec unsets a variable with `delete env.X` and never assigns `undefined`. To reproduce a gate-only failure, run the spec with `SKIP_ENV_VALIDATION=1 CI=1`.

### Opening a post autosaved it: Tiptap's `setEditable` emits an update (21 Nov 2026)

- **Symptom:** opening a live post showed "Unsaved changes", autosaved to "Saved · just now" and raised the post's "changes waiting" count, with no edit.
- **Cause:** the desk post editor calls `editor.setEditable(!previewing)` on mount. Tiptap's `setEditable(editable, emitUpdate = true)` fires `onUpdate`, so the rich text handed back the HTML it already held and `usePostDraft` marked the post dirty.
- **Fix:** `setEditable(x, false)` (`posts/editor/post-shell.tsx`, as `description-editor.tsx` already did), and `usePostDraft`'s `set` ignores a value equal to the one held. `post-shell.test.tsx` stands in an editor that re-reports its value on mount and checks nothing saves. Any Tiptap call that is not an edit (`setEditable`, `setContent`) passes `emitUpdate: false`.

### The post editor crashed on `editor.commands` in a click handler (21 Nov 2026)

- **Symptom:** opening a post showed "Couldn't load this post", or logged "Cannot read properties of null (reading 'commands')" from `SlashMenu`, even though `editor.commands` was only used inside a click handler.
- **Cause:** the React Compiler memoises the handler on the property path `editor.commands` and reads it during render. Tiptap's `commands` is a getter that throws until the editor is mounted, and with `immediatelyRender: false` the first render has no mounted editor.
- **Fix:** render the menus only once `editor` exists, and call `editor.chain().focus().run()` instead of reading `editor.commands` in render scope. A Tiptap getter (`commands`, `view`, `state`) never goes in a component body or a closure the compiler can lift; keep it inside an effect or a chain call.

### The pending mark under tabs never showed: `.skeleton-sweep` overrode `absolute` (21 Nov 2026)

- **Symptom:** `LinkPending` (the bar under a pressed tab) never appeared, on any `TabStrip`, admin pager or `SectionList`. Its unit tests passed, because a DOM without layout can't see where the bar is placed.
- **Cause:** `.skeleton-sweep` in `globals.css` sets `position: relative`. Unlayered CSS beats Tailwind's `@layer utilities`, so the `absolute` on the same element lost.
- **Fix:** an outer span takes `absolute` and the inner span takes `.skeleton-sweep`. Never put a class from `globals.css` that sets `position` on the same element as a position utility. Check a positioned loading mark in a browser on Slow 3G, not only in a unit test.

### One post-checks call froze the whole API for 7 seconds: quadratic regexes (21 Nov 2026)

- **Symptom:** `POST …/posts/:postId/checks` with 100k `<` as the writing took 7.3–7.8 s, and `/health` sent at the same time waited 7.0–7.6 s, because Node runs every request on one thread. A signed-in member could stall the API at will.
- **Cause:** patterns that rescan to the end of the text from every start position: `/<[^>]*>/g` (`textOf`, in `publish-checks.ts` and `site-flags.ts`), `<a\b[^>]*?\bhref…` and `<div\b(?=[^>]*…)` (`post-checks.ts`), and `^[^\s@]+@[^\s@]+\.[^\s@]+$`, which backtracks over every dot. The price check also recomputed a service name's spans once per price token, so it was quadratic too.
- **Fix:** a tag is matched as `<name\b[^<>]*`. A class that also excludes `<` ends at the next possible start, so each character is read once. Attributes are read inside that tag with an unclosed quote running to the tag's end (`"([^"]*)"?`), and there is a `MAX_TAGS` bound. The email check is a split plus `includes`. Each name's spans become one `nearMask` per sentence. The route also has a per-person `SharedRateLimiter` (30 a minute). Timing specs in `post-checks.spec.ts` and `site-flags.spec.ts` feed 100k adversarial input. After the fix the live call takes 0.08 s and `/health` 0.006 s.
- **Rule:** a regex that runs on member- or visitor-written text never has a `[^x]*` (or `.*`) that can run past a character where a new match could start, and never has two adjacent quantified parts that can match the same character. Give it a 100k-character adversarial spec. No lint rule is wired: `eslint-plugin-regexp` is not installed. Its `no-super-linear-move` rule is the one that flags `<[^>]*>`, but it is off in `recommended` and noisy, so adding it is a separate tooling change.

### A Reviewer published a draft nobody sent: approve trusted the role alone (21 Nov 2026)

- **Symptom:** `POST …/posts/:id/approve` as a Reviewer (`site:read`, `site:comment`, `site:approve`) put an owner's unsent draft live, with "Publishing needs approval" off and on any plan. Five approves at once gave one 200 and four 500s. Related misses in the same approval: a teammate who published a lead's post could republish their own unapproved edit within the hour (K1), and an owner's schedule carried a teammate's later edit live (K2).
- **Cause:** `approve` checked the permission, the site and "not the last editor", then called `publishPostInTx`. It never asked whether approval applies (`postApprovalOn`: the setting, the plan, DEC-103) or whether anything was waiting to be answered. The editor hid the button, so nothing in the UI showed it. K1: `revisionAfterSave` skipped the autosave after any revision by the saver, including a `published` one, so the post's last editor stayed the lead. K2: `post.go_live` asked only whether the scheduler was a lead.
- **Fix:** Approve and Ask for changes require approval on, an open request (a `sent` revision newer than the last `approved` or `published`, `postRequestOpen`) and the fingerprint the approver read; otherwise 409. The verdict takes the post's row lock first, so a parallel one finds the request answered (409). The autosave skip reads only edit revisions (`EDIT_REASONS`, without `sent`), and a save or restore that changes nothing writes none. The go-live payload carries the post's fingerprint: an owner's or admin's schedule covers the post as scheduled, and a later edit has to be approved for its own last editor. DB specs in `post-approval.db.spec.ts`.
- **Rule:** a verdict route that has a side effect (publish, go live) checks every condition the UI uses to show its button, on the server: the switch, the plan, an open request. Each gets a DB spec from the role with the least power that holds the permission.

### An injected `<img onerror>` would have run: the only enforced CSP was frame-ancestors (21 Nov 2026)

- **Symptom:** the security review of website-editor-redesign found the CSP on app, admin and accounts report-only (with `unsafe-inline`), saroh.app with no script policy at all, and no `Referrer-Policy` on the Next hosts. Any markup that slipped past a sanitiser could run an inline handler.
- **Cause:** a full `script-src` needs nonces from Next and a list of every merchant's trackers, so nothing beyond `frame-ancestors` was ever enforced.
- **Fix:** `ENFORCED_CSP` in `@saroh/auth/security-headers` (`frame-ancestors 'self'; script-src-attr 'none'; object-src 'none'; base-uri 'self'`) is enforced on app, admin, accounts and saroh.app, repeated in `withPrivateApp` and each `public/_headers`; `pageSecurityHeaders` and saroh.app send `Referrer-Policy: strict-origin-when-cross-origin`. It names no script host, so trackers added as `<script>` elements (GA, Meta) still load; checked live. The report-only policy is unchanged.
- **Rule:** `check:security-headers` fails when one of the four drops `ENFORCED_CSP` or any app drops the Referrer-Policy. Never add an inline `on…=` attribute in HTML a Saroh page renders (React's `onClick` is fine). Nonce-based `script-src` is a separate owner decision.

### The script CSP is enforced with a nonce; two traps on the way (21 Nov 2026)

- **Symptom:** the full `script-src` stayed report-only with `'unsafe-inline' 'unsafe-eval'` after `ENFORCED_CSP` shipped. Building the nonce version turned up two silent traps. (1) With `'strict-dynamic'`, the policy Next's guide shows, Chrome still ran an inline `<script>` that page code added through the DOM, with no nonce. (2) On Workers, OpenNext lets a next.config header replace the middleware's header of the same name (`middlewareHeadersOverrideNextConfigHeaders` is off by default). The `Content-Security-Policy` that next.config already sent would have wiped out the per-request nonce in production only. `next dev` lets the middleware win, so the problem never shows locally.
- **Fix:** the middleware enforces the policy with a fresh nonce on every answer: `withPrivateApp(…, (nonce) => contentSecurityPolicy({ ...cspSources, nonce }))` on app, admin and accounts, and `withSitePolicy` (`apps/saroh.app/lib/csp.ts`) on the merchant sites. The policy and `x-nonce` go onto the page's request (`x-middleware-request-*`), where Next reads the nonce for its own scripts. The root layouts read `x-nonce` for the theme and skin scripts, which also makes every page render per request. Script sources are `'self'`, the nonce and named hosts, with no `'strict-dynamic'` and no `'unsafe-inline'`. `'unsafe-eval'` is added only under `next dev`. The site trackers' loader text carries the page's nonce, and their hosts are listed (`LOADER_HOSTS` plus what each loader fetches). Styles keep `'unsafe-inline'`. The next.configs no longer send a `Content-Security-Policy`; `public/_headers` keeps `ENFORCED_CSP` for files.
- **Rule:** `check:security-headers` fails when one of the four apps sends a `Content-Security-Policy` from next.config, when its middleware isn't wrapped, or when its policy allows `'unsafe-inline'`, `'strict-dynamic'` or (outside dev) `'unsafe-eval'` for scripts. A new third-party script means adding its hosts (`SOURCES` or `SITE_SCRIPT_HOSTS`). A new inline `<script>` takes `nonce` from `headers().get("x-nonce")`.

## Client state seeded from props kept a stale Publish count (22 Nov 2026)

- **Symptom:** after a page was added and then deleted in the site editor, Publish said "3 changes waiting" although the server's count was 0.
- **Cause:** `use-publish.ts` copied the server's counts into `useState` once. `router.refresh()` brings new counts as props, but state initialised from props never follows them.
- **Fix:** the state takes the server's counts whenever they change (test: `components/sites/publish/use-publish.test.tsx`).
- **Rule:** state seeded from a server prop must re-sync when the prop changes (or not be state at all). `docs/patterns/frontend-data-and-state.md`.

## A business switch rendered the page three times (25 Nov 2026)

- **Symptom:** on saroh.io a top-bar business switch took 3.3 to 5.1 s and 122 to 154 API calls after the React Query layer landed (1.5 to 4.3 s, 81 to 192 before). Locally on Orders: one action POST plus two RSC refreshes, 38 API calls.
- **Cause:** (1) a Server Action that sets a cookie already renders the page in its own response, and the switcher then called `router.refresh()` as well; (2) `broadcast.ts` assumed a tab never hears its own `BroadcastChannel` message, but only the sending channel object is skipped: `announce` opens a new one, so the tab's own listener cleared the cache and refreshed a third time.
- **Fix:** each message carries the tab's id and the listener drops its own; the switcher no longer refreshes; a switch keeps the cache (keys carry the business). One action POST, no RSC request, 14 API calls on Orders.
- **Rule:** after a Server Action that sets a cookie or revalidates, don't `router.refresh()`. Tests in `lib/query/broadcast.test.ts` and `query-provider.test.tsx` post as another tab; a same-tab `announce` must not be heard. `docs/patterns/frontend-data-and-state.md`.

## Links on screen cost two Worker requests each (24 Nov 2026)

- **Symptom:** on saroh.io each Home load started ~50 Worker invocations and every page ~37, most of them RSC prefetches; a Products search added 30+.
- **Cause:** every merchant-app page is dynamic, and a plain `<Link>` prefetches when it is on screen: a route-tree request (`next-router-segment-prefetch: /_tree`) and then the page from its first unshared segment down to `loading.tsx` (that section's layout gates plus the `generateMetadata` business read). The sidebar alone was ~22 of them on every page; a list's tabs and paging links carry `?q=`, so each keystroke prefetched them again.
- **Fix:** every in-app link is `IntentLink` (`@saroh/ui/intent-link`, moved from `@saroh/marketing`): no prefetch until pointer, touch or focus. A production build now makes 0 prefetches on load for Home, Products, Orders and Customers, and 0 on a search. A cold click paints the new loading state at once, as before.
- **Rule:** the default import of `next/link` is a lint error in `apps/app.saroh.in` (`eslint.config.mjs`). `docs/patterns/frontend-data-and-state.md` → Links fetch ahead on intent.

## A save that relied on the server's render left a client-loaded screen stale (25 Nov 2026)

- **Symptom:** after React Query screens moved to loading in the browser (#1475), Track stock on a product page said "Stock is tracked for this product again" and moved to `?tab=stock&sheet=stock`, but the stock sheet never opened (`track-stock.spec.ts`). On a phone, Home's Remind all spec found no bills line.
- **Cause:** (1) `StartTrackingButton`/`StopTrackingButton` saved, then `router.push`ed, counting on the page's server render to prefetch and hydrate the product again. With no hydration the product's query kept its untracked answer, so the Stock tab never drew the sheet. (2) The spec counted `[data-phone-line]` right after `goto`, which only worked while Home's data came in the HTML.
- **Fix:** both buttons read the product's queries again (`useProductSaved`) before moving on. The spec waits for Needs you through `openPhoneGroup`. `page-chrome.test.ts` lists the pages whose container now draws the `PageContainer`.
- **Rule:** on a client-loaded screen, every save invalidates the queries it changes; a navigation or `router.refresh()` brings no data. A spec waits for a landmark drawn from the data before counting anything in it. `docs/patterns/frontend-data-and-state.md`.

## Bookings' phone header: a frame remounted after hydration, a spec read a label before the read (25 Nov 2026)

- **Symptom:** PR #1482's CI: `bookings.spec.ts` (phone Week) took the strip's day label without its count and asserted "Closed or Nothing booked"; `new-booking.spec.ts` "closing with someone picked" never saw the sheet open after one press of New booking; `booking-flow.test.tsx` (G18) opened on the time an earlier test had chosen.
- **Cause:** (1) the week strip is drawn before the diary read lands, so its `aria-label` has no count yet. (2) The Calendar header drew both its phone and desk frames until the width was known, then returned only one: the frame in use changed its place in the tree and was remounted just after hydration, and a press around then was lost. (3) The flow's kept choice could be written after the previous test's `afterEach` cleared it.
- **Fix:** the spec waits for the strip label to carry its count; each header frame keeps its slot (`{known === false ? null : phone}{known === true ? null : desk}`), so the one in use is never remounted; New booking is pressed with `pressUntil`; the flow tests clear the kept choice before each test too.
- **Rule:** a component that draws alternatives until something is known keeps each alternative in a fixed slot. A spec reads a data-driven label only after waiting for its data, and presses a server-drawn button with `pressUntil`. `docs/patterns/frontend-verification.md`.

## An apostrophe in a comment hid a registry's entries (25 Nov 2026)

- **Symptom:** `check:rq-refresh` flagged a route's `router.refresh()` although the route was listed in `lib/query/chrome-refresh.ts` (U17's first build).
- **Cause:** the check reads the registry as text and took every quoted string in the array; an apostrophe in a comment between entries ("the others' writers") paired with the next quote and swallowed the entries after it.
- **Fix:** `stringList` in `scripts/check-no-refresh-in-rq.mjs` drops `//` comments before reading the strings (test in `check-no-refresh-in-rq.test.mjs`).
- **Rule:** a list a check reads as text holds plain string literals; comments in it are fine now, but keep quotes out of them where another check parses the same way.

## Moving a page to the browser dropped what the server render had been doing (25 Nov 2026)

- **Symptom:** PR #1501's CI: a Member, Reviewer, Calendar-only or location-team person opening `/settings/billing` no longer saw "You can't open Plan and billing"; the Plan Editor's first save left "Saved as a draft…" on screen and never moved to the plan's own page (`subscriptions.spec.ts`).
- **Cause:** both behaviours came from the server render, not from the data. (1) The old billing page refused the role itself; once the page only rendered `SettingsTabScreen`, the read route's 403 reached a generic section error. (2) The editor's next save used to `revalidatePath`, which redrew the page at the moved address and mounted the edit route; with saves that revalidate nothing, the `/new` page stayed mounted.
- **Fix:** the billing page checks `mayReadBilling()` on the server and draws its own denied view, as Activity and Your data do; the editor remembers the moved address and, on the next landed save with nothing pending, `router.replace`s to it (`use-autosave.ts`).
- **Rule:** before moving a page's data to the browser, list what its server render did besides reading data (refusals with their own wording, remounts after `revalidatePath`, redirects) and keep each one on purpose. A screen unit runs its screens' browser specs (`pnpm prepush --e2e`) before it is called done. `docs/patterns/frontend-data-and-state.md`.

## A kept gate answer outlived a write the browser sent to the API itself (26 Nov 2026)

- **Symptom:** PR #1507's CI: after a spec turned a module on or off through `page.request` (`turnOn`, `setLifecycle`), the next page still drew the old modules: no Invoices link, no "Turn on Insights" sheet. The Permission-states suite drew the previous case's role.
- **Cause:** the gate memo (`lib/access/gate-memo.ts`) keeps `/me` and `/modules` for 30 s, keyed on the session and the `gate_epoch` cookie. Only the app's own saves bumped the epoch; a write that went straight to the API left it alone. The mock-API suite gives every case the same session cookie.
- **Fix:** the API sets a new `gate_epoch` on any write a signed-in browser sends it (`apps/api.saroh.in/src/common/gate-epoch.ts`), and the suite's `scenario()` sets one per case.
- **Rule:** a cache keyed on the browser has to be cleared by every way that browser can change what it keeps, not only by the screens that call it. Writes from somewhere else (another device, MCP, the admin console) wait out the 30 s, and the memo's doc comment says so.

## Limits — a public route the site server calls keys on the relayed visitor

**Symptom**: 26 Nov 2026 release review: the order pay page and the Book
page's timetable read counted their limits per calling address, not per
visitor.
**Cause**: `lib/order-pay.ts` called `public/order-pay` without `withRelay`.
Invoice pay, written earlier, did it right; order pay copied the shape but
not the relay. The timetable route ignored a relay saroh.app already sent.
**Fix**: both order pay calls send the signed relay and the controller keys
on `visitorKey(ip, relay)`, as invoice pay does; the timetable read too.
**Rule**: a public route saroh.app calls from its server keys every limit on
the relayed visitor. Enforced by `src/common/public-limit-keys.spec.ts`: a
public handler that reads `@ClientAddress()` without the relay fails unless
it is listed with who calls it (only a browser may).
**Category**: security · limits

## Messaging — site verification codes take a per-visitor limit

**Symptom**: 26 Nov 2026 release review: the site verification-code route,
not yet in use, had no Redis limit of its own.
**Fix**: a `SharedRateLimiter` keyed on business and relayed visitor, taken
before anything is held or sent. Before the route is switched on, add the
bot challenge site sign-in asks (`passChallenge`).
**Rule**: a public route that sends on a business's balance or from Saroh's
sender takes a per-visitor Redis limit (lens 2). Tested in
`public-verifications.controller.spec.ts`.
**Category**: security · messaging

## Middleware — a matcher names what may skip it

**Symptom**: 26 Nov 2026 release review: the site and app middleware matchers
decided "is a static file" from the path's shape, not from the files.
**Fix**: the matchers skip only Next's own files and the files that are in
`public/`, by name or folder. Everything else goes through.
**Rule**: a middleware matcher names what may skip it. Enforced by
`apps/saroh.app/middleware.test.ts` and
`apps/app.saroh.in/lib/middleware-matcher.test.ts`.
**Category**: security · `apps/*/middleware.ts`

## API — a store's order and customer lists are paged

**Symptom**: 26 Nov 2026 release review: the two oldest store-scoped list
reads had no page size.
**Fix**: both take `page` and `size` (10, 25, 50 or 100; anything else is a 400) and answer `{ rows, total, page, pageSize }`, as the workspace lists do
(`common/store-list-query.ts`). Spend is summed by the database for the
page's customers. The app's one caller now asks for a single email.
**Rule**: a list read that grows with a business's activity has a page size
and a hard maximum (`store-list-query.spec.ts`).
**Category**: performance · `orders`, `customers`

## Sign-in — a wrong password answers the same for every account

**Symptom**: 26 Nov 2026 release review: the per-address code-mail cap was
asked before the password was checked, so the answer to a wrong password
depended on what kind of account the address had.
**Fix**: a password sign-in asks the cap only after Better Auth has checked
the password and answered `EMAIL_NOT_VERIFIED`; the code is then mailed by
`signInCodeMailHook` (`@saroh/auth`), and `emailVerification.sendOnSignIn`
is off. A wrong password asks nothing and mails nothing.
**Rule**: a check that depends on the account runs after the credential is
proven; before it, every address gets the same status, body, headers and
work. Tested in `packages/auth/src/sign-in-code.test.ts`.
**Category**: security · `packages/auth`

## Site sign-in — every address takes the same code path

**Symptom**: 26 Nov 2026 release review: with email sign-in off, a code
request for an address that may sign in by email did more work than one
for any other address.
**Fix**: every request takes the same limits and writes a code row; an
address that may not sign in by email gets a decoy row no code matches,
and the one real send goes in the background
(`sign-in-codes.service.ts`).
**Rule**: a public sign-in step answers alike, and in the same time, for
every address, whichever ways the site offers.
**Category**: security · `site-accounts`

## Admin — writes come from the admin console only

**Symptom**: 26 Nov 2026 release review: `/admin` writes were taken from
any trusted Saroh origin, and an address that belongs to no edition left
the edition check out.
**Fix**: an `/admin` write's Origin or Referer must be one of
`adminOrigins()` (`ADMIN_URL`, else each edition's console beside
`BETTER_AUTH_URL`); in production an address with no edition serves no
console. The CI and prepush browser stacks set `ADMIN_URL`.
**Rule**: a control plane takes writes from its own app's origin, not from
every first-party one. `admin-session.ts`, `platform-admin.guard.spec.ts`.
**Category**: security · admin

## Admin and Social — small consistency fixes

**Symptom**: 26 Nov 2026 release review: an Owner change could be confirmed
by the person it was about; an upload's files were deleted before its
ledger rows; disconnecting Facebook or Instagram left Saroh's grant at
Meta; Social's consent state could be used twice; the Channels list read
token columns; a published Our team page carried internal ids.
**Fix**: the confirmer is neither the requester nor the subject (DENIED row
otherwise); objects are deleted after the ledger transaction commits;
disconnect revokes at Meta when it's the person's last channel, logging a
failure; the state's nonce is spent once, as Calendar's; the list selects
its fields; the live team read drops `staffId`.
**Rule**: a two-person check names both people it excludes; files go after
their record; a disconnect revokes at the provider where it can; secret
models are read with a `select`.
**Category**: security · admin, social, sites

## API — a list the screen draws whole reads the newest rows only

**Symptom**: 26 Nov 2026 release review: the inbox, a lead's messages,
timeline and open tasks, and the contacts list read every row; a product's
rating summary read one row per review.
**Fix**: each reads the newest `LIST_LIMIT` (`common/store-list-query.ts`,
the same number as the app's `lib/lists/capped.ts`), and Contacts says when
it shows only the newest. The rating summary counts reviews per star in
the database (`groupBy`).
**Rule**: a list read that grows with a business's activity has a page
size or a "latest N" window, and a summary is counted by the database, not
read row by row and counted in the API.
**Category**: performance · `notifications`, `communications`, `leads`,
`contacts`, `products`

## Limits — a key that opens nothing counts against its caller

**Symptom**: 26 Nov 2026 release review: a public API, storefront or MCP
call with a well-formed key that matched nothing answered 401 however
often it came.
**Fix**: the three front doors count each refused key or token per caller
address (`api-keys/wrong-key-limit.ts`, a `SharedRateLimiter`); past the
window the answer is 429 with `Retry-After`. A key that works is never
counted, so callers sharing an address keep their own per-key limits.
**Rule**: a credential check that reads the database on a miss counts the
misses (lens 2). Tested in `wrong-key-limit.spec.ts`.
**Category**: security · limits

## Providers — every outbound call has a timeout

**Symptom**: 26 Nov 2026 release review: some provider sends (email and
WhatsApp through a business's own provider, some payment calls) and the
main SMTP transport waited on their library defaults, which run to
minutes; one slow provider held its job lane.
**Fix**: each `fetch` passes `providerCallSignal()`, and every SMTP
transport takes `SEND_TIMEOUTS` (`common/email.ts`). A send that times out
throws, so the job's retry rules send it again; it is never marked sent.
**Rule**: an outbound call sets a timeout. Enforced by
`src/common/provider-timeouts.spec.ts`, which lists every `fetch` and
`createTransport` without one. The job worker has no per-job ceiling on
purpose: a handler can't be cancelled, and the data export keeps its
lease past the visibility window.
**Category**: reliability · providers, jobs

## Images — the header is checked before anything decodes

**Symptom**: 26 Nov 2026 release review: the share card decoded a photo's
pixels with no check on its size; an upload's width and height come from
the browser.
**Fix**: `common/image-size.ts` reads the size from the file's header
(PNG, JPEG, WebP, GIF) and the card draws its tile for an image past the
byte or pixel limit, as for one it can't read.
**Rule**: a decode in the API checks the file's own header first. Tested
with header-only images made in `image-size.spec.ts`.
**Category**: performance · `share-posts`

## Validation — a body nested too deeply is a 400

**Symptom**: 26 Nov 2026 release review: a JSON body nested very deeply
made validation run out of stack, and the API answered 500.
**Fix**: `BodyDepthPipe` (`common/pipes/body-depth.pipe.ts`), first of the
global pipes, refuses a body nested past a fixed depth with a 400 before
validation; its own walk uses a list, not recursion.
**Rule**: anything that walks a caller's value walks it without recursion,
or after its depth is bounded. Tested in `body-depth.pipe.spec.ts`.
**Category**: security · validation

## Validation — every whole number a DTO takes has an upper bound

**Symptom**: 26 Nov 2026 release review: a merchant order line's quantity
had a lower bound only; a value past what the column holds passed
validation and failed in the database as a 500.
**Fix**: order and refund lines take the invoice line's bound, stock
fields the stock screens', and an amount in minor units or a revision
with nothing smaller takes `INT_COLUMN_MAX` (`common/validation.ts`).
**Rule**: a DTO's whole number has `@Max` (or `@IsIn`) beside its `@Min`.
Enforced by `src/common/dto-number-bounds.spec.ts`, which reads every
`*dto.ts` file's validation metadata.
**Category**: correctness · DTOs

## Limits — a signed-in call counts the person, not the address

**Symptom**: 26 Nov 2026 release review: coupon tries on Plan & billing
counted per address, and the workspace calls the API from its own
servers, so every merchant shared one count.
**Fix**: coupon tries count per business and per signed-in person
(`billing/checkout.service.ts`). The Book page's timetable read keeps its
per-visitor count in Redis.
**Rule**: a limit on a route only signed-in people reach keys on the
person or the business, never on the address. Tested in
`billing/coupon-tries.spec.ts`.
**Category**: limits · `billing`, `bookings`

## Capabilities — only a write that succeeded forgets module lists

**Symptom**: 26 Nov 2026 release review: any write outside a business's
own path, answered or not, forgot every business's module lists.
**Fix**: `modules-cache.middleware.ts` forgets only after a 2xx or 3xx: a
business's path or the business its guard proved forgets that business's
lists; the admin console, billing and payment webhooks and MCP forget
them all; anything else forgets nothing.
**Rule**: a cache is cleared by the writes that can change it, after they
succeed. Tested in `module-availability.service.spec.ts`.
**Category**: performance · `capabilities`

## API — a board's list holds its open cards first

**Symptom**: 27 Nov 2026, following the 26 Nov release review: Leads and
the Pipeline board, a service's bookings and the consents list read every
row a business had.
**Fix**: `leads.list` holds at most `LIST_LIMIT`: the open leads first,
then the newest won and lost ones in what is left, so a board keeps every
open card for any business with fewer open leads than that. Leads and the
board say so at the cap. A service's bookings and the consents list read
the newest `LIST_LIMIT`; the bookings calendar and list already read a
bounded date range.
**Rule**: a "newest N" window on a screen that groups rows (a board, a
worklist) is taken over the rows the screen exists for first, so the cap
drops history before work in hand. Tested in `leads.service.spec.ts` and
`leads-container.test.tsx`.
**Category**: performance · `leads`, `bookings`, `communications`

## Limits — session reads aren't counted by address

**Symptom**: 27 Nov 2026, following the 26 Nov release review: Better
Auth's per-address limit also counted `/get-session`, which the workspace
and accounts call from their own servers on every page, so many people
shared one count.
**Fix**: `authOptions` sets `rateLimit.customRules` to leave
`/get-session` out of the address limit (`packages/auth/src/server.ts`).
It answers nothing without a session cookie signed with the auth secret,
checked before any database read. Better Auth builds its key from the
address and path before any custom rule runs, so it can't be re-keyed on
the person.
**Rule**: as "a signed-in call counts the person, not the address": a
route the apps' servers call for everyone isn't held to a per-address
count. Tested in `packages/auth/src/sign-in-code.test.ts`.
**Category**: limits · `packages/auth`

## check:draft-words held a page that had stopped being held (27 Nov 2026)

**Symptom**: 26 Nov 2026: `pnpm run check:draft-words` failed three times
on branches that didn't touch saroh.in, naming
`.next/server/app/gst/salon-and-beauty-services.html` and the words of the
salon and gym GST pages. The same thing happens on a clean development
checkout, so it isn't left over from an old `.next`.
**Cause**: the check's stand-in publish list made
`/gst/salon-and-beauty-services` live, counting on its unconfirmed facts to
hold it back. On 15 Nov (ecd6cfcce) every GST fact was confirmed. The page
then passed its checks, and the build rightly built it. The unit tests had
been changed then to add a `toConfirm` of their own; the check had not.
The gym page's "leak" is the salon page's own description, which shares a
sentence with it. Not a leak: production builds only the pages listed as live in admin.
**Fix**: the stand-in list lives in `apps/saroh.in/scripts/draft-words-list.mjs`.
The held page is now `/guides/reduce-no-shows`, which its words' link to a
tool that isn't live holds back. The sitemap assertion now covers the
GST, guide and download groups.
**Rule**: a slow check's fixture that relies on content staying a certain way gets a
unit test that runs in CI: `docs-content.test.ts` ("check:draft-words'
held page is held on today's content") fails the moment the held page
would build.
**Category**: testing · `saroh.in`

## A read route's field list dropped what the sheet drew (27 Nov 2026)

**Symptom**: 27 Nov 2026, saroh.io: a membership whose renewal wasn't
paid opened its quick look with Not paid, Send new link and Record payment,
but no Subscriber card with Call, though the Owner may read contacts and
the contact has a phone. "Payment failed" never showed either, even after
a declined charge.
**Cause**: the API sent `contact.phone` and `chargeFailed`, but the app's
read routes pass on only the fields named in `lib/subscriptions/wire.ts`
(DEC-259), and neither was named. The quick look's tests built the
subscription by hand, so they never went through the route's list.
**Fix**: `phone` and `chargeFailed` added to the subscription's shape. The
API still sends a phone only to `contact:read` (`forViewer`), now tested
on the list as well as the page.
**Rule**: when a screen starts drawing a new field, the read route's
field list gets it too, and the route test says the field arrives
(`app/api/subscriptions/route.test.ts`, "carries the subscriber's phone
and whether a charge was declined"). A component test with a hand-built
object doesn't prove the read carries the field.
**Category**: data · `app.saroh.in`

## A new figure built from orders skipped the location rule (28 Nov 2026)

**Symptom**: the pre-release pentest found a Storefront team member, whose orders list is narrowed to their location (DEC-074), seeing every location's 30-day sales on the products list.
**Cause**: `soldLately` (`products/catalogue-page.ts`) was a new raw-SQL read over orders that took only the organization. The location rule is a `where` the order reads spread in, so a new read that doesn't call it is wide open, and the permission check (`order:read`) passes.
**Fix**: `soldLately` takes the caller and adds `orderLocationSql(who, "o")`; a db spec checks a caller on no storefront sees no sales (DEC-282).
**Rule**: any new read that sums or lists orders (raw SQL or Prisma) takes the caller and applies `orderLocationSql` / `orderLocationWhere`, not just `order:read`. Same pass: refund lines carry money too (`bookings.service.ts` `detailFor`), and a `%00` in a query is now a 400 for every route (`common/pipes/nul.pipe.ts`), not a 500 from Postgres.

## A test's throwaway git repo rewrote the real repo's git config inside the pre-push hook (30 Nov 2026)

**Symptom**: `git push` failed on `private-terms-test` although `pnpm run check:private-terms` passed by hand, and afterwards the repo's shared git config said `user.name=Test`, `user.email=test@example.com`.
**Cause**: `scripts/check-private-terms.test.mjs` runs `git init`, `git config` and `git commit` in a temp folder. Inside a git hook, git exports `GIT_DIR` (and `GIT_INDEX_FILE` and friends); the child processes inherited them, so they ran against the real repository instead of the temp one.
**Fix**: the test spawns git and the check with an env that drops every `GIT_*` variable; it now passes with `GIT_DIR` set, and the real config is untouched.
**Rule**: any script or test that makes its own git repo strips inherited `GIT_*` variables from the child env; prepush steps run inside the pre-push hook, so "passes by hand" is not enough.
**Category**: tooling · `scripts`

## The showcase seed balanced every business's stock log, not only its own (30 Nov 2026)

**Symptom**: found while making the showcase safe to write on a shared database (DEC-284): `seedShowcase` ended with `balanceStockLog(prisma, { at: now })`, which inserts a "counted" stock entry for every shelf in the database whose log doesn't add up, whoever's it is. On a database with real businesses it would have written into their stock history.
**Cause**: the call had no `organizationId`, and on a local or CI database every business is seeded, so it never mattered.
**Fix**: the showcase balances only `seed_` businesses. The same pass found `ensureSampleGlobalPaidPlans` failing on a fresh database (the sample catalogue's rupee-only autopay steps and offer in dollars); it now leaves them out.
**Rule**: a seed write is scoped to the seed's own ids or businesses, even where the seed only ever ran locally: the showcase now runs on production (`backfill/showcase-businesses.ts`). A raw SQL write in `seed/` names an organization or a `seed_` prefix.
**Category**: data · `packages/database`

## Seeded people's example.com addresses could reach Saroh's SES (30 Nov 2026)

**Symptom**: putting the showcase businesses on production (DEC-284) means mail to their seeded people, whose addresses are `example.com` and `*.test`, could leave through Saroh's SES, bounce and cost its sending reputation.
**Cause**: nothing between a send and the transport knew that reserved names (RFC 2606, 6761) never take mail.
**Fix**: `send` in `common/email.ts` drops recipients at reserved or test names, logs count and domains only, and returns `"skipped"` (not a failure, so nothing retries) when none is left (`common/reserved-email.ts`).
**Rule**: a test that checks a real send uses a real-looking domain (`mail.saroh.dev`), not `example.com`; the guard drops the latter. `docs/patterns/backend-integrations.md`.
**Category**: integrations · `api.saroh.in`

## saroh.tech's Global deploy failed on claims the local gate never built (30 Nov 2026)

**Symptom**: the Global development deploy of `apps/saroh.tech` failed its postbuild `check-claims` with `/pricing: "Stripe"` and `/pricing: "who can change"`, after the local gate's `tech-claims` step had passed.
**Cause**: the billing batch (#1533) made Compare the plans draw each catalogue row's description (`m.what`). The deploy builds with `cf-global-dev.mjs`'s vars and `API_URL` at the Global dev API, so /pricing draws the Global catalogue's own words, and its descriptions say "…your Stripe account." and "People who can change things…". saroh.tech's `withoutIndiaWords` only filtered India-only words, never this site's claims. The gate built with neither the vars nor an API, drew the placeholder, and had nothing to find.
**Fix**: `withoutIndiaWords` (`apps/saroh.tech/lib/plans.ts`) runs every catalogue text /pricing prints through `findClaims("/pricing", …)`: taglines, button words, row descriptions and menu words, and cells are blanked; a row, group or add-on named with a claim is hidden. The rules moved to `scripts/claims.mjs` (no file access) so the page can read them; `check-claims.mjs` runs them over the HTML unchanged. A unit test feeds a catalogue with a banned word in each kind of text and checks the model prints none. The gate step is now `scripts/tech-claims-build.mjs`: the deploy's vars, and a stand-in `/public/pricing` serving `scripts/fixtures/tech-claims-catalogue.json` (made-up plans whose every text says a banned word). Without the full filter it fails on /pricing and every /solutions page; with it, it passes.
**Rule**: a check that runs over a build is only as good as the build's env: build it the way the deploy does, data included, and give it data that says the forbidden things. Catalogue words are admin-written and shared across editions: a site passes them through its own claim rules before printing them.
**Category**: tooling · `saroh.tech`

## The seed's reset and the showcase script broke on a database the product had run on (30 Nov 2026)

**Symptom**: on dev, `db:showcase-businesses` refused (Rye & Co. had invoice `RC/26-27/0139`, issued by the running product, on a number the seed needed). `db:seed:reset` then failed twice part-way (`DiscountRedemption_orderId_fkey`, then `OrderItem_productId_fkey`) and, not being one transaction, left dev with the seeded invoices and payments deleted. After a hand clean-up the script failed again on `AnalyticsDailyAggregate`'s unique key, and the dry run after the real run said "would add 16", not 0.
**Cause**: `deleteSeeded` matched rows on their `seed_` id only, so rows made inside a seeded business by a person or by the API (an order on a seeded product, a renewal invoice, aggregates) were never removed and held on (`Restrict`) to seeded rows; `DiscountRedemption`, `Transaction` and `Refund` were never in its list at all; nothing wrapped it in a transaction. The showcase seed writes its own aggregates and invoice numbers where the API had already written. Its "added" count took every table before and after, so whatever the running API wrote for these businesses during the dry run was counted as the seed's.
**Fix**: `deleteSeeded` matches each table with an `organizationId` on its business too, deletes discount uses and legacy payments before orders and the sample plans after the businesses; `reset` runs it in one transaction (`resetSeeded`). The showcase script clears the API's aggregates in these businesses every run, clears the sales the seed didn't write with `--clear-test-data` (counted on every run), counts only tables its own transaction wrote, per table, and checks jobs by `xmin`, so the API's concurrent jobs neither fail nor swell a run. `seed-reset.db.spec.ts` and `showcase-businesses.db.spec.ts` build such a business.
**Rule**: anything that deletes or rewrites seeded businesses assumes a database the product has run on: rows the seed didn't write live inside them. A multi-step delete runs in one transaction. Runbook `SHOWCASE_BUSINESSES.md`.
**Category**: data · `packages/database`

## A Global billing profile couldn't be added: its country never left the app (1 Dec 2026)

**Symptom**: on Global dev, Change plan › Choose who Saroh bills › New billing profile, with United Kingdom chosen in Country, was refused with "Choose the country of the billing address."
**Cause**: the form held the country, and `billingSent` passed it on, but the server action's `cleanProfile` (`lib/saroh-billing/billing-actions.ts`) only keeps the keys of `PROFILE_LIMITS`, which listed India's fields. Country, tax number and phone (stage 9's abroad fields) were dropped before the API, so it saw no country. The edit sheet had the same gap: `profileValues` and `profileEdit` (`lib/billing-profiles/view.ts`) neither filled nor sent them. The edit also stripped spaces from every postcode (India's PIN rule), so a UK postcode counted as changed on every save. The sheets' tests rendered the form and mocked the action, so none saw what reached the API.
**Fix**: `ProfileEdit`, `PROFILE_LIMITS` and the edit's field list carry `country`, `taxId` and `phone`; `postcodeOf` strips spaces only from an all-digit PIN, for both create and edit. `billing-profile-fields.test.ts` mocks the HTTP layer and checks the body the create and edit actions send.
**Rule**: a server action that whitelists fields is tested by the request it makes, not only by its form. A field added to a form (or an edition) is added to every whitelist on its way to the API.
**Category**: frontend · `app.saroh.in`

## A Home test failed in the hour after midnight IST (1 Dec 2026)

**Symptom**: CI's API unit run on PR #1538, at 00:52 IST, failed `home.sources.spec.ts` with "Late · 3 days" where it expected "Late · 2 days". The PR touched nothing in Home.
**Cause**: the fixture's overdue invoice was due 49 hours before the real clock (`ago(2 * DAY + 3600_000, new Date())`), and "Late · N days" counts calendar days in IST. In the hour after IST midnight, 49 hours back lands three calendar days ago.
**Fix**: the fixture is 48 hours and a second back, the same time of day two days ago, so it is two calendar days late at any hour.
**Rule**: a test on the real clock that checks calendar days uses whole days (plus seconds), never whole days plus hours; or it fixes the clock. `docs/patterns/00-universal.md` (tests).
**Category**: testing · `api.saroh.in`

## A second payment on a paid Saroh bill got the real payment refunded too (1 Dec 2026)

**Symptom**: review (pentest): a FIRST bill paid by P1, then a second payment P2 on the same order. P2 was refunded as a double charge, and the next delivery of P1 (order.paid, a redelivered payment.captured, reconcile) refunded P1 as well. The bill stayed PAID with an invoice naming P1.
**Cause**: `applyBillCaptureInTx`'s non-OPEN branch wrote P2 over the charge's `providerPaymentId` before claiming its refund, and "already paid by this payment" only looked at the charges. P1 then looked like a stranger to its own bill. The refund job never asked whether a payment had paid a bill.
**Fix**: a charge already holding a captured payment keeps it; "paid by" also matches the invoice's `providerPaymentId`. `DoubleChargeRefundHandler` refuses a payment that an invoice or a PAID bill's captured charge names, and raises `billing_double_charge_refund_given_up` for a person to check. `bill-capture.db.spec.ts` pays P1, captures P2, redelivers P1 and expects one refund, for P2.
**Rule**: a refund path never trusts its caller's word that a payment is extra: it checks the payment didn't pay anything. A row that records the payment that paid something is never overwritten by a later one.
**Category**: billing · `api.saroh.in`

## A checkout on a business not yet on tokens never expired, so a late payment took the launch offer (1 Dec 2026)

**Symptom**: review (adversarial + pentest): an OPEN FIRST bill on a business whose `collection` was null stayed OPEN after `expiresAt`. Paid later, it was applied and stamped the launch offer, after the offer's hold had lapsed and a second business on the same GSTIN had taken it, or after the last signup day. An expired checkout's SETUP charge also stayed ORDERED, so admin Cancel autopay and Send pay link said "a renewal is being collected" for good.
**Cause**: the sweep's `expireCheckouts` read bills through `subWhere`, which requires `collection = 'TOKENS'`, a value only a paid bill writes. Capture never looked at `expiresAt`. `expireBillInTx` changed only the bill, and the in-flight checks read charges whatever their bill's status.
**Fix**: `expireCheckouts` reads FIRST/CHANGE bills on any collection (scoped to the business when asked). At capture, an OPEN checkout past `expiresAt` is expired and the payment refunded as a double charge (`BILL_ENDED`). `expireBillInTx` abandons the bill's CREATED/ORDERED charges (SETUP too) and fails their PENDING setups (`setup_expired`); `chargeInFlightInTx` and the admin page's charge read count OPEN bills only. Specs in `bill-capture.db.spec.ts` (collection null).
**Rule**: a deadline is enforced where the money lands, not only by a sweep; and a sweep's filter must not depend on a state that only the thing it guards can create.

## The pricing page promised a launch offer checkout didn't charge (1 Dec 2026)

**Symptom**: review of the token billing batch: with a launch offer in the live catalogue and `SAROH_BILLING_TOKENS` off, saroh.in, saroh.tech and the app's plan pages showed the offer price while checkout (the old Subscriptions path) charged list price. After the offer's last sign-up day the marketing pages kept showing it until a redeploy. Separately, the change-plan quote could show the offer while the frozen bill charged full price, for a payer whose GSTIN, typed at checkout, already took the offer.
**Cause**: `GET /public/pricing` served `catalog.offer` as stored, with no check of whether any checkout would honour it or whether its day had passed. The quote asked "taken already?" of the payer before the typed GSTIN was saved, and the bill asked after.
**Fix**: `CatalogueService.visitorCatalog` drops the offer unless `SAROH_BILLING_TOKENS` is on for everyone and today (IST) is on or before `lastSignupDay`, for the live read and the draft preview. Admin's offer editor says it isn't in use while token billing is off. `samePayer` takes a typed GSTIN, the quote passes it, and `changePlan` quotes again once the details are saved, so its quote and its bill read the same payer. `FEATURE_RELEASE.md` says to redeploy `web` and `tech` the day after the last sign-up day.
**Rule**: a public read serves a price only while a checkout charges it, gated by the same switch the checkout reads. A quote reads the payer the bill will read. Tests: `public-pricing.db.spec.ts` (switch, last day, preview), `token-checkout.db.spec.ts` (quote and bill agree).
**Category**: billing · `api.saroh.in`

## A coupon on a CHANGE bill took its full months again; staff could move money on their own business (1 Dec 2026)

- **Symptom:** a monthly-to-yearly or in-year yearly CHANGE inside a coupon's window took the coupon's full months off again; a staff member in a business could change its plan, raise limits, start a trial, mark showcase and sync its customer.
- **Cause:** `period-bill` capped the coupon only at the line and never prorated it, unlike the launch offer; the older lifecycle writes never got `assertNotOwnBusiness` when the newer billing writes did.
- **Fix:** the coupon takes only the months left to `endsOn`, prorated on a yearly in-year change; the guard is on every one of those writes.
- **Rule:** any money or plan write in admin calls `assertNotOwnBusiness`; a discount on a CHANGE bill is bounded by what is left of its window. `backend-auth-and-access.md`, `backend-billing-and-classes.md`.

## Global's Home card linked to a help page that 404s (1 Dec 2026)

**Symptom**: on Global, Home's "The menu has moved" card linked to saroh.tech/help/where-things-are-in-the-menu, a 404. The card is also for people who knew the old menu, which Global never had.
**Cause**: `helpArticleUrl` built every link as the edition's site plus `/help/<slug>`, but the slug list was India's (`apps/saroh.in/content/help`); saroh.tech publishes its own, smaller set. The `new-menu` moment was open to every business.
**Fix**: `EDITION_HELP_SLUGS` in `lib/help/links.ts` lists each edition's slugs; `helpArticleUrl` returns null for one the edition lacks and callers fall back to the Help home or leave the row out. `new-menu` is for India's businesses made before 26 Nov 2026 (the API's membership list now carries `createdAt`). `links.test.ts` reads both sites' content and fails on a slug one doesn't publish.
**Rule**: a help link is built per edition and checked against that edition's site. A new in-app help link goes through `helpArticleUrl`, never a typed `/help/...` URL.

## A payer abroad was told Phone was optional, then refused for having none (1 Dec 2026)

**Symptom**: on Global, Choose who Saroh bills › New billing profile marked Phone "(optional)"; saving through a plan change refused "Add a phone for Saroh's billing: card payments from abroad need one." The change-plan dialog also marked it optional, held a UK postcode to India's six-digit PIN, and drew GST's state and GSTIN.
**Cause**: the API's `missingBillingDetails` requires a phone for every profile abroad before any payment, but the app's `billingProblems` and `detailsAsked` were written for India and never read the edition; `addressProblems` and the step's PIN check had one rule for every country.
**Fix**: `billingProblems(values, billing, abroad)` requires the phone with a leading + in the API's words, and skips the PIN rule abroad; the field loses "(optional)". `detailsAsked` reads `missing: ["phone"]` as required; `addressProblems` takes `india`; `InvoiceDetailsFields` draws state and GSTIN in India only. Tests pass the edition explicitly.
**Rule**: a field marked optional is one no save or payment refuses without; when the API's rule differs by edition, the app's check takes the edition as an argument and its test runs both.

## A Global billing profile couldn't be added: its country never left the app (1 Dec 2026)

**Symptom**: on Global dev, Change plan › Choose who Saroh bills › New billing profile, with United Kingdom chosen in Country, was refused with "Choose the country of the billing address."
**Cause**: the form held the country, and `billingSent` passed it on, but the server action's `cleanProfile` (`lib/saroh-billing/billing-actions.ts`) only keeps the keys of `PROFILE_LIMITS`, which listed India's fields. Country, tax number and phone (stage 9's abroad fields) were dropped before the API, so it saw no country. The edit sheet had the same gap: `profileValues` and `profileEdit` (`lib/billing-profiles/view.ts`) neither filled nor sent them. The edit also stripped spaces from every postcode (India's PIN rule), so a UK postcode counted as changed on every save. The sheets' tests rendered the form and mocked the action, so none saw what reached the API.
**Fix**: `ProfileEdit`, `PROFILE_LIMITS` and the edit's field list carry `country`, `taxId` and `phone`; `postcodeOf` strips spaces only from an all-digit PIN, for both create and edit. `billing-profile-fields.test.ts` mocks the HTTP layer and checks the body the create and edit actions send.
**Rule**: a server action that whitelists fields is tested by the request it makes, not only by its form. A field added to a form (or an edition) is added to every whitelist on its way to the API.
**Category**: frontend · `app.saroh.in`

## Pay now refused every bill with 400 (1 Dec 2026)

**Symptom**: the 1 Dec pentest on the local stack: `POST organizations/:organizationId/billing/bills/:billId/pay` answered 400 for every bill, so no bill could be paid in the app.
**Cause**: the handler took `@Param() params: PayBillParams`, the whole params object. That object includes `organizationId` from the controller's path, and the global `ValidationPipe`'s `forbidNonWhitelisted` refused it as an unknown field. Unit specs called the method directly, so none ran the real pipe.
**Fix**: `@Param("billId", ParseBillIdPipe)`, `PayBillParams` removed; the rest of the API was checked and had no other `@Param()` DTO on a controller with another path param. `bills.controller.spec.ts` boots the controller with the real `validationPipeOptions`.
**Rule**: take path params one by one (`@Param("name", pipe)`); a controller's request shape is tested through the real global pipe, not by calling the method.
**Category**: backend · `api.saroh.in`

## A critical npm advisory stopped every branch's gate at once (1 Dec 2026)

**Symptom**: `pnpm prepush`'s `audit` step failed on every unit branch with GHSA-ghv9-86vm-4v8m (`cross-spawn` 7.0.x, command injection on Windows when spawning batch files), though none of them changed a dependency.
**Cause**: a new advisory against a transitive dependency (`cross-spawn@7.0.6`, pulled in by many tools), published 29 Nov with the fix in 7.1.0.
**Fix**: a pnpm override `cross-spawn@>=7.0.0 <7.1.0 → 7.1.0` (the advisory's patched version, pinned exactly rather than the newer 7.1.1/7.1.2, so the least fresh code comes in). Saroh builds and runs on macOS and Linux, so there was no live exposure.
**Rule**: an advisory that lands mid-batch is fixed once, on the batch, with an exact override in `package.json`'s `pnpm.overrides`, never per unit.
**Category**: tooling · repo

## A checkout paid in time was refunded when Saroh processed it late (1 Dec 2026)

**Symptom**: the security re-check of batch-2026-12-01-2: a FIRST or CHANGE checkout paid at 00:28 against a 00:30 `expiresAt`, its webhook late or picked up by the reconcile at 00:35, was ended at capture and refunded, and the plan change lost. Once the sweep had ended it, an on-time payment was refunded too.
**Cause**: the fix that ends a checkout paid after it ran out (so an old order can't take the launch offer late) compared `expiresAt` with `capturedAt`, which every capture path sets to Saroh's own `now` (webhook, confirm, reconcile, Pay now), not with when the payer paid.
**Fix**: Razorpay's payment `created_at` is carried through capture as `paidAt` (from the webhook's payment entity and the `GET /payments/:id` that `paymentFacts` already makes). A checkout ends at capture only when `paidAt` is known and after `expiresAt`; unknown → applied as before, the sweep still ends unpaid ones. A checkout the sweep ended, paid before `expiresAt`, is opened again and applied (`reopenOnTimeInTx`) unless a newer bill of its stream, another bill holding its credits, or another business of the payer taking the offer stands in the way; then it is refunded.
**Rule**: when a decision depends on when the customer acted, compare against the provider's event time, never Saroh's processing time; processing time is late by design (retries, reconcile).
**Category**: backend · `api.saroh.in` billing

## A Needs-action row told staff to issue an invoice no tool could issue (1 Dec 2026)

**Symptom**: on Global dev, two test payments (Pro, then an upgrade to Max) were captured with no Saroh invoice, each raising `saroh_export_invoice_unset` because `SAROH_INVOICE_PREFIX_GLOBAL` and `SAROH_EXPORT_LUT` weren't set. Its row said "Set them, issue it, then mark resolved", but once the settings were set nothing in the console or the API could issue it: the invoice is written only by the webhook's transaction, and the payment had already been applied.
**Cause**: the refusal (`refuseChargeInTx`) was added with its words for staff, but without the write those words asked for. "Mark resolved" only closes a row.
**Fix**: Issue the invoice on the row (`POST /admin/billing/actions/:id/issue-invoice`, `billing/issue-invoice.ts`, offered for `saroh_export_invoice_unset` only): it re-runs the path that refused the charge (`invoiceCheckoutChargeInTx` for a plan paid by order, `applyBillCaptureInTx` for a Saroh bill) on Razorpay's own word on the payment (`capturedOrderOf`, as the reconcile reads it), refuses with the same rule (`refusalInTx`) while the settings are still unset, writes and emails the invoice, resolves the row and writes the ledger in one transaction; once per charge key. `admin-issue-invoice.db.spec.ts`, `public-pay.db.spec.ts`.
**Rule**: a Needs-action row's fix names a tool that exists. A new action code that asks staff to _do_ something ships with the endpoint that does it, or its words say who does it by hand (the CA, Razorpay's dashboard).
**Category**: backend · `api.saroh.in` billing · `admin.saroh.in`

## New DB spec fixtures passed locally and broke CI's RLS shard on CHECK constraints (1 Dec 2026)

**Symptom**: PR #1540's `Integration (rls, shard 3/4)` failed `bill-capture.db.spec.ts` (`SarohMandate_values`: `method: "upi"`), and locally `renewal.db.spec.ts` then failed `SarohBill_paid` (a PAID bill with no invoice) and `SarohBill_sums` (a discount with totals left unchanged). All of these had passed a full serial run of 2,949 DB tests.
**Cause**: the normal DB-spec mode builds the test database with `prisma db push` from `schema.prisma`, which knows nothing of the raw-SQL `CHECK` constraints in the migrations. Only `TEST_RLS=on` applies the real migrations, so only it enforces them. The fixtures wrote rows the real database refuses.
**Fix**: the fixtures write valid rows: `UPI`, a minimal invoice for the paid bill, totals that add up. All 9 changed DB spec files pass in both modes.
**Rule**: a new or changed DB spec that inserts rows directly is run with `TEST_RLS=on` as well before a push. Tell unit agents so in their briefs.
**Category**: testing · `api.saroh.in`

## One spec's env switch flipped the whole browser stack (1 Dec 2026)

**Symptom**: PR #1540's Browser E2E failed on all four shards, desk and phone: the templates and waitlist specs lost their "Save … for early access" links and the waitlist form, `/coming-soon` took two hops (`/waitlist`, then sign-up), and the pricing offer spec counted the wrong cards. Unit, integration and RLS were green.
**Cause**: to make the new pricing calculator spec run, `NEXT_PUBLIC_LAUNCH_MODE=open` was set on CI's e2e job and in `scripts/prepush.sh`'s `e2e_stack`. It is a build switch for all of saroh.in, so every waitlist-mode spec broke with it, and the change was pushed without running those specs locally. Two more failures were in the same batch: the pay-link spec still matched `/plan/i` against the owner-approved "Pay from Plan and billing…" words, and the offer spec still expected the offer that the P0 fix now hides while token billing is off.
**Fix**: back to the waitlist build. The calculator spec skips there, as it did before, because `/pricing` is a 302 to the waitlist until launch (KTD-16). The offer spec now proves the off side: no `offer` from `GET /public/pricing`, and on an open build no offer note. The on side is covered by `public-pricing.db.spec.ts` and the unit tests. The pay-link spec now checks the page minus the ended words.
**Rule**: an e2e env switch for one spec must not flip the whole stack. Give the spec its own way in, or let it skip. Before pushing a change to CI's or prepush's e2e env, run the browser specs it can reach locally (`PREPUSH_E2E_SPECS=… pnpm prepush --e2e`).
**Category**: testing · CI · `e2e`

## Admin showed rupees and "before GST" for a dollar checkout (1 Dec 2026)

**Symptom**: on Global's admin, Billing › Subscriptions › a business › Invoices, the invoices read "USD 40.00" and "USD 30.00" but the Checkouts under them read "₹90.00 before GST · ₹40.00 charged at once": the wrong currency, and a tax that an export doesn't carry.
**Cause**: admin's `formatPaise(paise, currency = "INR")` defaulted to rupees, so any caller without a currency in hand said rupees silently; "before GST" was written into the lines. A checkout, a refund and a double charge keep no currency of their own, and the API sent none with them. The same default reached the subscription list's last invoice, the Invoices totals, Record a refund ("in rupees"), the Overview's price and custom price, the custom-price offer ("(₹)"), the business's catalogue price and an autopay limit (`?? "INR"`).
**Fix**: `formatPaise` takes a currency, no default, so every caller has to name one (team commission says rupees once, in `formatCommission`: only rupee invoices earn it). The API sends the money with what lacks it: the subscription sheet's `money` (the business's edition's, as the invoice writer decides it), `lastInvoice.currency`, the Invoices totals' `currency` (null when mixed) and `taxed`, the subscriptions summary's `tax`, the Overview's and the offer options' `money`, the business catalogue's `currency`/`tax`, and the autopay mandate's own `currency`. Tax words follow the money: `beforeTax(tax)`; an export invoice's tax cell says "No tax". `pnpm run check:admin-money` refuses "₹" or "in rupees" written into admin outside the formatting helpers.
**Rule**: money is shown in the currency it was charged in, from the data (the row's own currency, else the business's from the API, else the catalogue's), never the console's edition or a default. Tax words ("before GST", "+ GST", "GSTIN") show only where that money has GST.
**Category**: frontend · `admin.saroh.in` · `api.saroh.in` billing

## saroh.tech went live on dev without its plans or offer (1 Dec 2026)

**Symptom**: after a merge, the Global dev pricing page had no plan prices and no launch offer, though the API served both and the deploy was green.
**Cause**: one push deploys the API and the frontends in parallel. saroh.tech built while the API restarted; every `GET /public/pricing` timed out, and `readPricing` fell back to Free's general lines with a warning by design, so the deploy succeeded. saroh.in already retried and failed in that case; saroh.tech did not, and the Global dev workflow didn't set `CF_DEPLOY`.
**Fix**: a saroh.tech deploy's build (`CF_DEPLOY=1`, now set in `deploy-global-dev.yml` as production already was) retries the read for about a minute (`withBuildRetries`, moved to `@saroh/marketing/build-retry`) and then fails; a 404 is no fallback there. Local builds still fall back.
**Rule**: a static site that reads the API at build must fail its deploy, not publish a fallback, when the read fails. A green deploy means the pricing is in it.
**Category**: devops · `saroh.tech` · deploy

## saroh.tech's production deploy would fail on the next release (1 Dec 2026, caught in review)

**Symptom**: none yet: the pre-release review found that the next push to main would fail saroh.tech's production deploy with "API_URL is unset in a deploy".
**Cause**: the fix above made a saroh.tech deploy fail without its catalogue, but its production `vars` never had `API_URL`; until then a missing one quietly showed Free's general lines. Only Global dev's settings (`cf-global-dev.mjs`) set it, so the change was proved on dev only.
**Fix**: `API_URL: https://api.saroh.tech` in saroh.tech's `env.production.vars` (never api.saroh.in: the API picks the edition by host). `scripts/cf-env.test.mjs` checks that both marketing sites' production builds name their own edition's API.
**Rule**: a deploy check that fails on a missing setting needs that setting in every environment it deploys to, with a test reading the production config, before it merges.
**Category**: devops · `saroh.tech` · deploy

## The media headers check failed on a Cloudflare challenge (29 Nov 2026)

**Symptom**: the production API deploy's `media-headers` step failed on media.saroh.tech with a Content-Security-Policy carrying a nonce and challenges.cloudflare.com. The API and frontends had deployed fine, and the headers were right from a laptop.
**Cause**: Bot Fight Mode is on for the saroh.tech zone, and it challenged the GitHub runner (`ruleId: bot_fight_mode` in the zone's security events). The check read the challenge page's headers. On the Free plan, a WAF skip rule can't get past Bot Fight Mode.
**Fix**: `scripts/check-media-headers.mjs` tells a challenge apart (a 403 carrying `cf-mitigated: challenge`, never the header alone, since 2 Dec) and writes a warning on the run instead of failing. Since 2 Dec a run where every domain was challenged fails, because nothing was verified (`exitCode`). Bot Fight Mode stays on (owner).
**Rule**: a live check run from CI against a Cloudflare zone treats a challenge as "not checked", never as a pass or a wrong answer, fails when nothing at all was checked, and says how to check by hand (`backend-integrations.md` → Media storage). Test: `check-media-headers.test.mjs`.
**Category**: deploy · CI

## The pricing page's browser tests never ran in CI (2 Dec 2026)

**Symptom**: `pricing-calculator.spec.ts` and the open-only Pricing tests in `marketing.spec.ts` were green on every run and tested nothing.
**Cause**: they skip on the waitlist build, which is the only saroh.in CI built. Production builds the site open, so the pages customers see had no browser test.
**Fix**: CI builds `web` a second time with the launch switch open (`build:open`, `.next-open`, port 3009, `E2E_WEB_OPEN_URL`) and those tests open it.
**Rule**: a test that skips on CI's only build is no test. A page behind a build switch gets a second build, as Global has (`docs/patterns/devops-tooling-and-deploy.md`).

## Code scanning flagged the Ask AI stream and a generated file, both safe (2 Dec 2026)

**Symptom**: two open CodeQL alerts, `js/reflected-xss` on `res.write` in the Ask AI stream and `js/bad-code-sanitization` on the generated tools list. Sixteen alerts of the same family had been dismissed before.
**Cause**: the stream sets `text/event-stream`, but CodeQL's Nest model never reads a response header, so every `res.write` of request data reads as HTML. The generated file put a checked slug through `JSON.stringify`, which is the exact shape that query looks for.
**Fix**: `sseFrame` writes `<`, `>` and `&` as `\uXXXX` escapes (still the same JSON to the reader). The tools list quotes the checked slug directly.
**Rule**: write the shape the scanner understands before dismissing. `docs/patterns/devops-tooling-and-deploy.md` → Code scanning.

## An integration shard failed two runs in three, on a different file each time (3 Dec 2026)

**Symptom**: `Integration (rls, shard 4/4)` failed twice on one commit and passed twice. No assertion failed: once a hook ran past 30 s (`resolve-contact.db.spec.ts`), once nine tests could not start a transaction (`bills.db.spec.ts`).
**Cause**: the test database's own checkpoints. Every spec file ends by truncating every table, which makes thousands of new files, and a timed checkpoint then synced 130,000 to 270,000 of them for two to three minutes. Both failures fell inside one (the Postgres log at the end of each job shows it): the truncate hit its 30 s statement limit, or the next file's first transaction waited past its limit.
**Fix**: CI's integration database runs with no durability (`fsync`, `synchronous_commit` and `full_page_writes` off) and no checkpoint inside a run (`checkpoint_timeout` 1 h), set by `ALTER SYSTEM` and a reload before the tests.
**Rule**: a database test that fails on a wait, on a different file each run, is the database's doing: read the Postgres log before the spec. A throwaway test database never needs durability.

## A new public route passed the quick gate and failed CI's unit tests (3 Dec 2026)

**Symptom**: `POST public/calendar/google/notifications` went up with a green `pnpm prepush`, and CI's Unit tests failed three specs.
**Cause**: every public route must be entered in three lists: `MERCHANT_API_ROUTES` or `NOT_ON_MERCHANT_API` (`common/merchant-api.ts`), `ASKS` in `organizations/demo-routes.spec.ts`, and, when it limits by the caller's address, `BROWSER_ONLY` in `common/public-limit-keys.spec.ts`. Those specs read the controllers from disk, so the quick gate's `--changedSince` run never selects them for a new controller.
**Fix**: the route is on all three, and the quick gate runs the three specs every time (`check:route-lists`).
**Rule**: a new `public/...` route goes on the three lists in the same commit.
