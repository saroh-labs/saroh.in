# Showcase businesses: write or refresh the team's seeded businesses

**Purpose:** put the seed's businesses, with their logins and their data, on
a shared database (the dev environment, production; India and Global) so
the team can sign in to them for examples, to check that everything works,
and to load test. DEC-284 says what a showcase business is and how it
differs from a public demo (DEC-188, `DEMO_BUSINESSES.md`).

**What it writes** (`packages/database/src/backfill/showcase-businesses.ts`),
from the seed's own modules, on their fixed `seed_` ids:

- India: Rye & Co., Pulse Fitness, Kavi Dental, Gulmohar Salon & Bridal,
  Prana Yoga and the rest of the showcase (`seed/showcase`). Northwind
  Supply only where the base seed already made it (the dev environment);
  production gets none.
- Global: Thistlewick Bakery, Larkspur & Vane, Ironvale Fitness and
  Wrenfield Dental (`seed/global`).
- Their people and logins: the owner `demo@saroh.dev` and each team's
  `@saroh.dev` logins. Their password is `SEED_PASSWORD`: required on any
  database not on this machine, 12 characters or more, never the
  documented fixture password, and never printed. A login that already
  exists keeps its password.
- Their data, as the seed makes it: services, staff, hours, bookings,
  customers, orders, invoices, packs, memberships, sites, posts. Bookings
  and invoices are dated from the time of the run.

Then, so nothing real can start from these rows:

- each is marked `isShowcase`: left out of Home's and the dashboard's
  counts, the attribution export, the inactivity flags and the product
  milestones; listed under Demo in admin's Businesses; its site says
  noindex;
- each is on its plan (Grow or Pro, as the seed puts it) through an admin
  plan override with no end date, and its Saroh subscription is removed:
  the renewal job never sees it and nothing is ever charged. A plan the
  live catalogue doesn't have reads as Free until it does (Global's paid
  plans today);
- on a database not on this machine, no payment or email provider
  connection is written, and the run fails if one reads as connected;
- no job is queued, and the run fails if one was.

People who sign in work in them like a real business: nothing is refused
because of the mark. What they send goes where a real business's would;
the seed's customers have `example.com` addresses.

**Safety:** one transaction. It writes nothing and says why when:

- an address or a login it writes belongs to a business or a person the
  seed didn't make;
- on a database not on this machine, no India or no Global pricing
  catalogue is live (the seed would otherwise install its sample one);
- `SEED_PASSWORD` is missing, short or the fixture's.

A second run adds no row (`would add 0 row(s)` on the dry run after it).
A run does reset the seed's own rows to the seed's data, dated from the
new run; anything someone added by hand is left alone, but for the two
kinds below.

**On a database the product runs on**, these businesses gather rows the
seed didn't write (dev, 30 Nov 2026):

- **Analytics aggregates** the API computes for them (from visits to their
  sites) sit on the keys the seed writes. Every run clears them first and
  says how many; the API computes them again.
- **Sales made in them**, by hand or by the running product (the
  membership renewal job issues invoices for the seeded memberships every
  day): an invoice can hold a number the seed needs, and an order, pack
  sold or membership holds on to a seeded customer, product, pack or plan
  the seed rewrites. Every run counts them. With `--clear-test-data` it
  deletes them (invoices, orders, packs sold, memberships the seed didn't
  write, and what hangs off them) in the same transaction; the dry run with
  the flag says what it would clear. Without the flag, one that blocks the
  seed stops the run, writing nothing, and the message names the flag.
  Contacts, bookings and anything else made by hand are left alone. The
  flag never touches a business the seed didn't make. Renumbering the
  seed's invoices past them was the other choice: it keeps a pile of
  invoices nobody needs and still fails on an order that holds a seeded
  customer, so the flag clears instead.

**What "added" counts.** The seed's own rows, net, per table: the run
prints each table that changed. A table the run wrote no row of is left
out, so what the running API writes for these businesses meanwhile (a job,
a notice, a visit) is not counted; nor is what was cleared. A dry run can
still say a few rows when the API wrote, during the run, into a table the
seed writes too (an aggregate); the per-table lines say which. A second
dry run on a quiet database says 0.

**The jobs the API queues for them** (seen on dev after the first run:
14). These businesses are worked in like real ones, so the API's sweeps
reach them: the renewal job renews seeded memberships (invoices, and
`invoice.auto-send`), memberships ending and packs expiring queue
`customer.notify`, visits to their sites queue `analytics.aggregate`
(and an in-app plan-limit notice). None charges money (no mandate is
seeded and no payment provider is connected off this machine), no email
reaches a customer (the seed's are `example.com`, which Saroh's email
drops, and a business's own email goes only through its own connected
provider, which these have none of), and nothing is sent by WhatsApp or
SMS without a person's action. The script itself queues none; it checks
only the jobs its own transaction wrote, so a job the API queues during
the run doesn't stop it.

## Locally, after the product has run on it

`db:seed:reset` removes every seeded business with everything in it,
whoever made it, and no business the seed didn't make. It is one
transaction: if it can't finish (a seeded login made a console admin, say)
it changes nothing and says why.

## Locally

The guard allows `saroh-dev` without a confirmation; any other local
database is named with `DATABASE_TARGET_CONFIRM`. A local database takes
the fixture password and the seed's sample catalogue.

```bash
pnpm --filter @saroh/database db:showcase-businesses --dry-run   # what it would add, and what's theirs
pnpm --filter @saroh/database db:showcase-businesses             # + --clear-test-data if a sale of theirs blocks it
pnpm --filter @saroh/database db:showcase-businesses --dry-run   # must say: would add 0 row(s)
```

## The dev environment and production, in a one-off container

Never run tooling inside the serving API container: it shares the API's
memory limit (DEV_LEARNINGS, "one-off container"). Run a one-off container
from the same image the API serves, on the host that runs it. Everything
below is a placeholder; hosts, container names and credentials stay in the
operator's notes, never in this repository.

| Placeholder  | Meaning                                                 |
| ------------ | ------------------------------------------------------- |
| `<image>`    | the image the API container is running                  |
| `<network>`  | the Docker network the API reaches its database on      |
| `<env-file>` | the API container's environment, written to a temp file |
| `<database>` | the target database's name, as in its URL               |

Before the first run on a database:

- its India and Global catalogues are live (admin › Plans), and India's has
  Grow and Pro;
- the image carries the `Organization.isShowcase` migration (it is applied
  with the release that adds it).

1. Take a snapshot of the database first. Take the database **host** and
   name from the target API container's `DATABASE_URL`, check the host is
   the one you mean (the dev and production databases can have the same
   name), and run `pg_dump -Fc` inside that host's database container as
   its admin user. The app's role is under row-level security, so a dump
   made as the app role fails or comes out partial (DEV_LEARNINGS, 1 Nov).
2. Write the API container's environment to a mode-600 temp file and remove
   it when done (`trap 'rm -f "$ENV_FILE"' EXIT`). Never print it.
3. Read the logins' password into the shell without echoing it, and pass
   it by name so it is never on the command line or in the history:

```bash
read -rs SEED_PASSWORD && export SEED_PASSWORD
```

4. Dry run, the run, then a dry run again that must add 0. Read the first
   dry run's "sales in them the seed didn't write" line: if it fails on
   one of them, or you want them gone, add `--clear-test-data` to the dry
   run and the run (it clears them in the same transaction):

```bash
docker run --rm --network <network> --env-file "$ENV_FILE" \
  -e SEED_PASSWORD -e DATABASE_TARGET_CONFIRM=<database> --memory 2g \
  -w /repo/packages/database <image> \
  pnpm exec tsx src/backfill/showcase-businesses.cli.ts --dry-run

# the same without --dry-run, then once more with it: "would add 0 row(s)";
# if it says more, its per-table lines name the tables: rows the API wrote
# there during the run. Run the dry run again when the database is quiet.
```

`DATABASE_TARGET_CONFIRM` must equal the database name in `DATABASE_URL`,
or the guard refuses before anything connects. The whole write is one
transaction and takes minutes; run it when the database is quiet.

5. Check in admin › Businesses: under Real, none of them; under Demo, each
   with a Demo badge, "Showcase business" on its page. Sign in to one as
   `demo@saroh.dev` with the password you set.

## Photos

The showcase's photos are links: Unsplash images, and files the local app
serves (`https://app.saroh.localhost/demo/…`). On a shared database the
local-app links don't resolve, so those images are missing until the
showcase's photos are hosted through the media store (as for the demo
businesses, `DEMO_BUSINESSES.md`).

## Marking another business, or clearing the mark

In admin, a business's ⋯ More actions › Mark as showcase… (or Clear
showcase mark…), with a reason; it needs `organization:lifecycle:write` and
is on the admin ledger. It changes only which numbers count the business.

## Removing them

There is no undo script. Deleting an `Organization` row cascades to what
it owns; the `seed_` users whose every membership went with it can be
deleted after it.
