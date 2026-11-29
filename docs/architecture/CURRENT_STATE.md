# Current state

As of 29 Nov 2026, the production release that follows development at
`f36a0e718`. The pre-build audit this file used to hold (17 Jul 2026) is in
git history. It described the repo before Stages 0–7 and is no longer true.

What each feature is and what the pages may say is in
[`MARKETING_CLAIMS.md`](./MARKETING_CLAIMS.md). Why things are built the way
they are is in [`DECISIONS.md`](./DECISIONS.md). What is risky is in
[`RISKS_AND_TECH_DEBT.md`](./RISKS_AND_TECH_DEBT.md). What comes next is in
[`PRODUCT_ROADMAP.md`](./PRODUCT_ROADMAP.md).

## Shape

- **pnpm + Turborepo monorepo:** 11 apps, 16 packages, 3 tooling presets.
- **Frontends:** Next.js 16 (React 19) apps on Cloudflare Workers, through
  OpenNext.
- **API:** one NestJS app, shipped as a Docker image. It is the only service
  that touches PostgreSQL (Prisma 7 with `@prisma/adapter-pg`). It also hosts
  sign-in (Better Auth at `/api/auth`).
- **Tenant root:** the Organization (ADR-001), not the Store. Every business
  query is scoped to it.
- **Row-level security:** FORCED on the business tables, and the app role
  doesn't bypass it. With `RLS_ENFORCEMENT` on, each request sets the
  tenant, so the database refuses another business's rows even if the code
  forgets to. It is on in development and turns on in production with this
  release ([`RLS_ROLLOUT_AND_OPS.md`](./RLS_ROLLOUT_AND_OPS.md)).
- **Two editions from one codebase:** India (saroh.in) and Global
  (saroh.tech), chosen per business (`@saroh/edition`). Global is Free-only
  until its paid plans are on (DEC-211).

## Apps

| App                  | What it is                                                                                |
| -------------------- | ----------------------------------------------------------------------------------------- |
| `api.saroh.in`       | The API: every module, background jobs, webhooks, the public `/v1` API and the MCP server |
| `app.saroh.in`       | The merchant workspace (React Query, server prefetch, Server Actions for saves; DEC-259)  |
| `accounts.saroh.in`  | Sign-in, sign-up, profile, billing profiles, choosing a business                          |
| `admin.saroh.in`     | The operator console: businesses, flags, plans and catalogue, billing, jobs, audit log    |
| `saroh.app`          | Every merchant's own website, on a `saroh.app` address or the business's own domain       |
| `saroh.in`           | India's marketing site: features, solutions, /for/ pages, free tools, changelog, pricing  |
| `saroh.tech`         | Global's marketing site                                                                   |
| `help.saroh.in`      | Help articles for merchants                                                               |
| `docs.saroh.in`      | Developer docs, shown once `NEXT_PUBLIC_DOCS` is on                                       |
| `templates.saroh.in` | Template showcase                                                                         |
| `ui.saroh.in`        | Internal component showcase                                                               |

## Packages

`api-contract` (the public API's contract), `auth` (Better Auth, with
frontend-safe entries), `block-contract` and `site-blocks` (the blocks a
website is built from), `charts`, `database` (Prisma schema, migrations,
seeds), `edition`, `emails`, `error-tracking`, `integrations`, `marketing`
(the marketing sites' shared kit), `object-storage` (R2 behind a port),
`pricing-catalog`, `search-pages` (/for/ pages and free tools), `templates`
(versioned site templates) and `ui`. Tooling: ESLint, Tailwind and
TypeScript presets.

## On in production

These parts are on in production for every business that has them switched
on:

- Dashboard (Home)
- Products and stock
- Orders
- Customers and leads
- Bookings: Calendar and List, courses, class packs and waitlists
- Subscriptions and memberships
- GST invoices and bills of supply
- Insights
- The website: blocks, posts, custom domains, preview links and reviewers
- Team roles, including custom roles and location-scoped teams (DEC-074, DEC-282)

Merchants take payments through their own Razorpay or Cashfree account
(Stripe for Global businesses). Sign-in is by email, Google, or phone, with a
code by SMS. WhatsApp codes are off in production until Meta's sender is
ready (DEC-213).

## Built, behind a switch

Each of these waits for its own release (`runbooks/FEATURE_RELEASE.md`):

- AI apps (MCP)
- Ask AI
- Share and posts (Instagram, Facebook, Threads)
- The API and webhooks
- Google Calendar
- The new Website area (`WEBSITE_AREA`)
- The website library
- Templates choice
- Resized photos on merchant sites
- Global paid plans (`SAROH_BILLING_GLOBAL`)

## Operations

- **CI and deploys:**
    - CI is `.github/workflows/ci.yml`: sharded unit, integration and browser
      tests. CodeQL runs beside it.
    - The API deploys from `main` to a Coolify host (`deploy-api.yml`): a
      backup, then migrations, then the new image, then `/health/ready`.
    - Frontends deploy to Workers on merge (`deploy-frontends.yml`).
    - Marketing shots are retaken on every production release
      (`marketing-shots.yml`).
- **Local checks:** `pnpm prepush` runs what CI runs, and the push gate runs
  the quick part of it. See [`LOCAL_DEV.md`](./LOCAL_DEV.md) and
  `docs/patterns/devops-tooling-and-deploy.md`.
- **Errors and uptime:** PostHog, `/health/ready` and the admin console's Jobs
  and Health pages ([`ERROR_TRACKING_AND_UPTIME.md`](./ERROR_TRACKING_AND_UPTIME.md)).
- **Security:** a static security review on every PR that touches the API,
  auth, billing or public pages, and a running-app pentest before a release
  (`.agents/skills/saroh-security-review/SKILL.md`). The 28 Nov 2026 pentest
  found no critical or high issues. Its medium and low findings are fixed
  in #1528.
