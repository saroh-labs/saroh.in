# Saroh

**Small business software for shops, studios and clinics in India: your
website, bookings, orders and GST invoices in one place.**

**सारोह** (_saaroh_): _sa_, "with", and _aaroh_, "rising". Let's rise together.

Saroh is built for businesses like a shop or bakery, a salon, a gym or yoga
studio, or a clinic: one login instead of four tools. It is **source-available**,
so you can use, modify and self-host it, including to run your own business
([licence](#licence)).

> **Where it stands:** live in production and built in the open, full-time.
> [Start free at saroh.in](https://www.saroh.in). You can also run your own
> copy; that works but has no step-by-step guide yet
> ([what it takes](setup-instructions.md#running-your-own-copy)).

**Jump to:** [Start free](https://www.saroh.in) ·
[watch the tour](#watch-it) · [what it does](#what-it-does) ·
[run it on your machine](#try-it) · [how it is built](#how-it-is-built) ·
[licence](#licence)

If Saroh is useful to you, starring the repository helps other small
businesses and developers find it.

Follow along: [Instagram](https://www.instagram.com/sarohlabs) ·
[X](https://x.com/sarohlabs) ·
[YouTube](https://www.youtube.com/@SarohLabs) ·
[LinkedIn](https://www.linkedin.com/company/saroh)

## Watch it

https://github.com/user-attachments/assets/196ad18e-6507-4cb5-bdb8-8848e5ef4d00

**A four-minute tour** of the workspace, with
voice-over: a shop's products and orders, a gym's members, memberships and
invoices, a yoga studio's courses and class packs, a team and its roles, and
the same person seeing less as a member of staff. Filmed from the running
product against the showcase seed, so every screen is real. The film is in the
repository too, at
[`docs/demos/tour/saroh-tour.mp4`](docs/demos/tour/saroh-tour.mp4).

**A two-minute look at one product**, a boutique's dress: its page as the team
sees it and as a customer sees it, a quick edit in a sheet and its Undo, the
stock for each size, a new cover photo, and a reply to a review. At
[`docs/demos/tour/saroh-products.mp4`](docs/demos/tour/saroh-products.mp4).

## What it does

Nine parts in one workspace: Dashboard, Products, Orders, Customers, Bookings,
Subscriptions, Billing, Website and Insights. A business turns on the parts it needs; each is a module it can switch on or
off. One login can hold several businesses, and the workspace changes shape
with the one you are in.

### Website

Pages built from blocks — hero, services, booking, enquiry form, gallery, FAQ,
testimonials, rich text — plus posts, and publishing when it is ready. A site
can take a custom domain and verify it, and a draft can be shared as a private
preview link. Photos are made smaller in the browser before they upload, with
the camera's location left behind. Someone can be invited purely to review a site: they read it in
the same editor with the controls hidden, leave notes on sections and posts,
and approve, and see nothing else of the business. Merchant sites carry the
business's own brand, never Saroh's.

### Schedule

Services carry their price, length, capacity and the hours they are open.
People book from the business's own site; a class can be in person or online
with a meeting link sent to whoever books. Bookings can be moved, cancelled, or
marked with how they went, and the business is told when one arrives. The
team works them on a calendar (a day, a week or an agenda, with free times
to book into) or as a list, and only roles that see money get the amounts.

### Courses and class packs

A course is a fixed set of sessions sold as one thing: enrolling someone books
them into every session still to come and invoices them once. Adding a session
later books everyone already on it, and an open course holds its unsold seats
so a walk-in cannot take them.

A class pack is classes bought ahead — ten classes to use within ninety days,
say. Selling one issues its invoice; booking spends a class; cancelling gives
it back; the balance is counted, never stored.

### Sell

A catalogue with variants, SKUs and categories, and stock that knows what is
already promised to an order and warns before it runs low. Products and
customers can be brought in by CSV. Orders move forward only, one confirmed
step at a time, and can be printed. Payment is recorded by hand or taken
online through the business's own provider. Discount codes take a percentage
or an amount off, across the shop or limited to one storefront, collection or
product. After delivery a customer can be invited to review what they bought.

### Billing

Plans and the memberships on them: subscriptions renew on their own, can be
paused, resumed, ended at the period's end or cancelled, and each renewal
writes its invoice. Invoices are GST invoices, or bills of supply for a
business outside GST; they run from INV-0001 with no gaps, carry tax and due
dates, and are paid by hand or through a pay link on the business's own
provider. Where the business's provider supports it, a customer can put their
plan on UPI Autopay. Overdue is worked out, never stored, and the money a person owes
shows on their contact page.

### Contacts and leads

Everyone the business knows, and where they came from. Leads carry their value
and stage, with a pipeline board to move them along and follow-up tasks so
nothing waits on an enquiry nobody opened. A contact's page gathers their
leads, membership, packs, courses and invoices in one place.

### Team and access

People sign in with email, Google, or their phone (Indian mobiles, with a code
on WhatsApp or SMS).

Owner, admin, member and reviewer, and a business can invent its own role and
tick exactly what it reaches. People are invited by email to one business only.
A role that cannot reach a page is refused it by address, not merely shown a
shorter menu.

### Insights and the rest

Site visits, enquiries and sales over the last 7, 30 or 90 days. Home says what
needs doing today across everything at once. Alongside: notifications, payment
and messaging providers, and the modules themselves.

Messaging a business's customers (with their consent, over the business's own
providers) and automations exist in the API but are not switched on yet.
saroh.in also has [free tools](https://www.saroh.in/tools) for small businesses. Platform staff
have an admin app for feature flags and the audit log. The
[roadmap](docs/architecture/PRODUCT_ROADMAP.md) tracks what is next.

## Try it

```bash
pnpm install && cp .env.example .env        # fill in DATABASE_URL and BETTER_AUTH_SECRET
npm install -g portless && portless service install --wildcard   # once per machine
pnpm --filter @saroh/database build && pnpm --filter @saroh/database db:migrate:deploy
pnpm --filter @saroh/database db:seed:showcase && pnpm dev:app
```

Open https://app.saroh.localhost and sign in as `demo@saroh.dev` /
`demo-password-123`. The showcase gives that login a gym, a yoga studio, a
clinic and a shop to look around — the same businesses as the film above.
The password is for a database on your own machine only: seeding any other database (a shared dev one) needs `SEED_PASSWORD`, and the seed refuses the documented one there. Every
step is explained in [setup-instructions.md](setup-instructions.md).

## How it is built

A pnpm + Turborepo monorepo:

- **The websites are Next.js 16 apps** (React 19), running on Cloudflare
  Workers through OpenNext. The ones people use are the merchant workspace
  (`app.saroh.in`), sign-in and accounts (`accounts.saroh.in`), the operator
  console (`admin.saroh.in`), every merchant's own site (`saroh.app`, or the
  business's domain) and saroh.in itself, with its help pages and free tools.
- **One NestJS API** (`apps/api.saroh.in`), shipped as a Docker image. It
  hosts sign-in (**Better Auth**), and it is the only service that reads or
  writes the database.
- **PostgreSQL through Prisma 7.** Each business (an **Organization**) is its
  own tenant. Every query is scoped to it, and PostgreSQL row-level security
  backs that up.
- **Outside services are providers that can be swapped.** Payments go
  through the business's own Razorpay or Cashfree account, never through
  Saroh's; messages, sign-in codes and files each go through their own
  provider.

## Find your way around

| You want to…                                 | Go to                                                                                                                       |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Run it on your machine                       | [setup-instructions.md](setup-instructions.md)                                                                              |
| Understand what it is for and who it serves  | [PRODUCT.md](PRODUCT.md)                                                                                                    |
| See how the code is meant to be written      | [docs/patterns/](docs/patterns/README.md)                                                                                   |
| Read the decisions behind the architecture   | [DECISIONS.md](docs/architecture/DECISIONS.md) · [ADRs](docs/architecture/adr/)                                             |
| Check what is built and what is risky        | [CURRENT_STATE.md](docs/architecture/CURRENT_STATE.md) · [RISKS_AND_TECH_DEBT.md](docs/architecture/RISKS_AND_TECH_DEBT.md) |
| Look up an app's URL or an environment value | [ENVIRONMENT.md](docs/architecture/ENVIRONMENT.md)                                                                          |
| Debug something odd                          | [DEV_LEARNINGS.md](docs/architecture/DEV_LEARNINGS.md)                                                                      |
| Work on it with an AI coding agent           | [AGENTS.md](AGENTS.md)                                                                                                      |
| Contribute                                   | [CONTRIBUTING.md](CONTRIBUTING.md) · [CLA.md](CLA.md)                                                                       |

| Folder      | Holds                                                               |
| ----------- | ------------------------------------------------------------------- |
| `apps/`     | The API and the Next.js apps                                        |
| `packages/` | Shared code: auth, database, UI, site blocks, emails and utilities  |
| `tooling/`  | ESLint, Tailwind and TypeScript configuration                       |
| `e2e/`      | Playwright tests against the running stack                          |
| `docs/`     | Architecture, patterns and product docs, plus plans kept as history |

## Licence

Saroh is licensed under the **[Elastic License 2.0](LICENSE.md)**.

| What you want to do                                      | Allowed?              |
| -------------------------------------------------------- | --------------------- |
| Read it, learn from it, take ideas from it               | Yes                   |
| Modify it, self-host it, run your own business on it     | Yes                   |
| Build client work on it, run it inside a company         | Yes                   |
| Offer it to third parties as a hosted or managed service | Not without asking us |

There is no fee and no registration. Keep the licence and copyright notices in
the source, and mark any copy you modify. That is all the licence asks. Sites
built with Saroh carry no Saroh branding, and the licence doesn't change that.
The one restriction, on offering Saroh as a hosted service, keeps the hosted
service from simply being resold. If that is what you want to build,
[get in touch](mailto:mohit@saroh.in).

The [Open Source Definition](https://opensource.org/osd) doesn't allow limits on
how software is used, so Saroh is source-available rather than open source.

Saroh is built full-time. Issues and pull requests are read, and a nudge after
a few days is fair. Your first pull request needs the one-line
agreement in [CLA.md](CLA.md).

## Contact

<mohit@saroh.in>
