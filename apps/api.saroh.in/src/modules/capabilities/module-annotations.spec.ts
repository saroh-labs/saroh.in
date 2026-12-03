import { REQUIRE_MODULE_KEY } from "./require-module.decorator";

/**
 * The enforcement rollout, pinned (#117).
 *
 * `ModuleEnforcementGuard` is dark by default, so an annotation is a no-op
 * until `MODULE_ENFORCEMENT` is set. That makes the rollout uniquely easy to
 * get wrong in a way nothing notices: a missing annotation reads exactly like a
 * correct one until the day the flag flips, and a WRONG one — on a route that
 * must survive a module being switched off — is invisible until a merchant
 * cannot refund an order.
 *
 * So this spec asserts the two halves of the runbook's rule as source facts:
 * what carries the decorator, and what must never carry it.
 *
 * A source scan rather than a DI import on purpose. The question is "which
 * routes did we decide to gate", which is a property of the code as written;
 * importing thirty controllers to ask it would drag in every service and
 * Prisma with them, and would fail for reasons that have nothing to do with the
 * rule being tested.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { MODULE_KEYS } from "./module-registry";

const MODULES_DIR = join(__dirname, "..");

function source(relative: string): string {
    return readFileSync(join(MODULES_DIR, relative), "utf8");
}

/** Controllers gated wholesale, and the module each one belongs to. */
const CLASS_LEVEL: Record<string, string> = {
    "leads/leads.controller.ts": "CRM",
    "contacts/contacts.controller.ts": "CRM",
    "pipelines/pipelines.controller.ts": "CRM",
    // A12: a class's waitlist, for the team.
    "bookings/waitlist.controller.ts": "APPOINTMENTS",
    // Staff, their hours and the booking rules (U3) — both controllers.
    "staff/staff.controller.ts": "APPOINTMENTS",
    // E3: business closures and the time-off preview.
    "staff/closures.controller.ts": "APPOINTMENTS",
    // Each person's own booking rules and their requests (#1038).
    "staff/staff-rules.controller.ts": "APPOINTMENTS",
    "sites/sites.controller.ts": "WEBSITE",
    // An AI app's publish request, answered by a person (DEC-215).
    "mcp/publish-requests.controller.ts": "WEBSITE",
    // "Your booking page" in Bookings (DEC-175): published from Bookings.
    "sites/booking-page.controller.ts": "APPOINTMENTS",
    // DEC-071 T2: a site's test releases and their links.
    "sites/test-releases.controller.ts": "WEBSITE",
    // A site's Search and tracking section (DEC-108).
    "sites/site-tracking.controller.ts": "WEBSITE",
    // A site's own icon (DEC-124).
    "sites/site-icon.controller.ts": "WEBSITE",
    // A site's QR codes (Settings › Share).
    "sites/qr-codes.controller.ts": "WEBSITE",
    // Old page links that forward (KTD-3).
    "sites/site-redirects.controller.ts": "WEBSITE",
    // A site's Overview (website area U4).
    "sites/site-overview.controller.ts": "WEBSITE",
    // The editor's page results, service uses and Undo one change (U47a).
    "sites/page-results.controller.ts": "WEBSITE",
    "sites/service-uses.controller.ts": "WEBSITE",
    "sites/change-revert.controller.ts": "WEBSITE",
    // Restore a version as the draft (owner, 20 Nov 2026).
    "sites/version-restore.controller.ts": "WEBSITE",
    "share-posts/share-posts.controller.ts": "WEBSITE",
    // The booking page's card with the sheet's headline (#1375).
    "share-posts/share-cards.controller.ts": "WEBSITE",
    // A look's starter content copied into the draft, and its Undo (DEC-182).
    "sites/starter-content.controller.ts": "WEBSITE",
    "forms/forms.controller.ts": "WEBSITE",
    "domains/domains.controller.ts": "WEBSITE",
    "content/posts.controller.ts": "WEBSITE",
    "content/post-categories.controller.ts": "WEBSITE",
    "automations/automations.controller.ts": "AUTOMATIONS",
    "categories/categories.controller.ts": "COMMERCE",
    // #529: the business's catalogue settings, and the old per-storefront
    // addresses kept for one release.
    "catalogue/catalogue.controller.ts": "COMMERCE",
    "catalogue/store-catalogue.controller.ts": "COMMERCE",
    // The storefronts.
    "stores/storefronts.controller.ts": "COMMERCE",
    "discounts/discounts.controller.ts": "COMMERCE",
    "product-reviews/product-reviews.controller.ts": "COMMERCE",
    "products/products.controller.ts": "COMMERCE",
    "products/product-details.controller.ts": "COMMERCE",
    // #531: the business's products and where each is sold.
    "products/organization-products.controller.ts": "COMMERCE",
    "products/listings.controller.ts": "COMMERCE",
    // #516: collections, and one product's collections.
    "collections/collections.controller.ts": "COMMERCE",
    // #514: stock levels, the log, counts, moves and checks.
    "stock/stock.controller.ts": "COMMERCE",
    // U23: who waits for a product to be back, for the workspace.
    "stock/stock-watches.controller.ts": "COMMERCE",
    "imports/imports.controller.ts": "COMMERCE",
};

/**
 * Controllers where only SOME handlers are gated, because the rest must keep
 * working after the module is switched off.
 */
const METHOD_LEVEL: Record<string, string> = {
    "payments/payments.controller.ts": "PAYMENTS",
    // DEC-070: invoicing needs no module; only the pay link is Payments'.
    "invoices/invoices.controller.ts": "PAYMENTS",
    "communications/communications.controller.ts": "COMMUNICATIONS",
    // #117: history reads stay open when the module is off; every write and
    // operational route is gated. `history-reads.gate.spec.ts` pins which.
    "orders/orders.controller.ts": "COMMERCE",
    "orders/organization-orders.controller.ts": "COMMERCE",
    "customers/customers.controller.ts": "COMMERCE",
    "bookings/bookings.controller.ts": "APPOINTMENTS",
    // #117 (owner, 9 Oct): plans, subscriptions, packs and courses keep their
    // history readable too, and cancelling a subscription or an enrolment is
    // wind-down, allowed with the module off.
    "subscriptions/subscriptions.controller.ts": "PAYMENTS",
    "class-packs/class-packs.controller.ts": "CLASS_PACKS",
    "courses/courses.controller.ts": "COURSES",
    // Plan 2026-11-10-001 U8: `/v1` gates what the app's own routes gate
    // (catalogue and services, making and moving a booking, taking and
    // moving an order); history reads and a booking's cancel stay open.
    // The catalogue file gates services on APPOINTMENTS too.
    "public-api/catalogue.v1.controller.ts": "COMMERCE",
    "public-api/bookings.v1.controller.ts": "APPOINTMENTS",
    "public-api/orders.v1.controller.ts": "COMMERCE",
};

/**
 * A METHOD_LEVEL file may hold a second controller that is wholly a write and
 * gated at the class: named here, so no other one is.
 */
const CLASS_LEVEL_WITHIN: Record<string, string[]> = {
    // Using a pack on a booking, or taking it off (E12).
    "class-packs/class-packs.controller.ts": ["BookingClassPackController"],
};

/**
 * Must NEVER be gated. Each entry is a decision with a reason, and the reason
 * is the point — a future change that gates one of these would look like
 * finishing the rollout and would in fact break the thing the runbook protects.
 */
const NEVER: Record<string, string> = {
    "sites/website-area.controller.ts":
        "the deployment's one Website area switch (DEC-240), read by every signed-in app before any business is open",
    "messaging/messaging.controller.ts":
        "Saroh-sent codes are paid from the wallet with their own per-module switch, not a plan module",
    "product-reviews/public-product-reviews.controller.ts":
        "the customer review page — no session, hangs on its token",
    "capabilities/capabilities.controller.ts":
        "gating this locks a merchant out of turning the module back on",
    "home/home.controller.ts":
        "Home is the recovery surface, and already filters by availability itself",
    "audit/audit.controller.ts": "historical reads must survive a disable",
    "provider-health/provider-health.controller.ts":
        "diagnosing an unhealthy provider must work when the module is off",
    "search/search.controller.ts": "spans modules; it should degrade, not 403",
    // The GST rates still to choose: a service's and a product's alike,
    // each read and saved with its own permission.
    "invoices/gst-rates.controller.ts":
        "spans Bookings' services and Sell's products; invoicing needs no module (DEC-070)",
    "saved-views/saved-views.controller.ts": "spans modules",
    "calendar/calendar.controller.ts":
        "spans every dated module, and drops a layer whose module is off itself",
    "customer-workspace/customer-workspace.controller.ts":
        "spans CRM, Commerce and Appointments at once",
    // DEC-172: a customer's "Ask to remove my data", acted on with the
    // customer removal, which is no module's.
    "customer-workspace/data-requests.controller.ts":
        "a customer's data removal request: the law's, whichever modules are on",
    "contacts/contact-search.controller.ts":
        "the customer picker in New booking and New order (B13) works whichever of CRM, Appointments and Commerce is on",
    // #1047: a person's own Google connection. The service asks the
    // GOOGLE_CALENDAR flag, the plan's integrations row and
    // calendar:connect-own; disconnecting must work whatever is on.
    "calendar-sync/calendar-connect.controller.ts":
        "a person's own Google Calendar connection, not a capability module",
    // Google's own caller, with no session: the GOOGLE_CALENDAR_PUSH flag
    // is asked for the business the channel belongs to.
    "calendar-sync/calendar-notify.controller.ts":
        "where Google posts when a watched calendar changes, not a capability module",
    "notifications/notifications.controller.ts": "cross-cutting",
    // F14: a person's own alert choices; the rows follow their role and
    // the modules on, read by the service.
    "notifications/notification-preferences.controller.ts": "cross-cutting",
    // DEC-125: a person's own "Help improve Saroh" choice, kept on their
    // user row; it belongs to no module.
    "notifications/usage-sharing.controller.ts":
        "the person's own choice, not a capability",
    "media/media.controller.ts": "shared by more than one module",
    "organizations/organizations.controller.ts": "tenancy, not a capability",
    // DEC-069 (L2): the web address is the business's whichever modules
    // are on, and share buttons across modules read its links.
    "organizations/web-address.controller.ts": "tenancy, not a capability",
    // Wave G: which moments a business has seen, whichever modules are on.
    "organizations/moments.controller.ts": "tenancy, not a capability",
    "organizations/organization-roles.controller.ts":
        "roles decide who may switch modules; a module switch must never lock the owner out of roles",
    "projects/projects.controller.ts": "tenancy",
    "projects/teams.controller.ts": "tenancy",
    "members/members.controller.ts": "tenancy",
    "stores/stores.controller.ts": "tenancy",
    "billing/billing.controller.ts": "billing is not a capability module",
    "billing/billing-profiles.controller.ts":
        "the caller's own billing profiles, no business (DEC-167)",
    "billing/business-billing-profile.controller.ts":
        "who Saroh bills for the business: billing, not a capability module",
    // Billing map U8: Saroh's own next bill, its bills, Pay now and autopay.
    "billing/tokens/bills.controller.ts":
        "Saroh's own bills to the business: billing, not a capability module",
    "waitlist/launch-offer.controller.ts":
        "taking an opening-day invite's plan offer at onboarding — billing, not a capability module",
    "waitlist/paid-plans.controller.ts":
        "Tell me when paid plans open, on an edition with no Saroh billing — billing, not a capability module",
    "admin/admin.controller.ts": "staff control plane, not a tenant surface",
    "admin/admin-machinery.controller.ts":
        "staff control plane, not a tenant surface",
    "admin/admin-organizations.controller.ts":
        "staff control plane, not a tenant surface",
    "admin/admin-organization-overview.controller.ts":
        "staff control plane, not a tenant surface",
    "admin/admin-people.controller.ts":
        "staff control plane, not a tenant surface",
    "admin/admin-staff.controller.ts":
        "staff control plane, not a tenant surface",
    "admin/admin-waitlist.controller.ts":
        "staff control plane, not a tenant surface",
    "admin/admin-deployments.controller.ts":
        "staff control plane, not a tenant surface",
    "admin/admin-usage.controller.ts":
        "staff control plane, not a tenant surface",
    "admin/admin-console.controller.ts":
        "staff control plane, not a tenant surface",
    "admin/admin-account-managers.controller.ts":
        "staff control plane, not a tenant surface",
    "admin/admin-commission.controller.ts":
        "staff control plane, not a tenant surface",
    "organizations/organization-members.controller.ts": "tenancy",
    "health/health.controller.ts": "liveness",
    "self-test/self-test.controller.ts": "diagnostics",
    // Public surfaces. A visitor has no organization context, so the guard
    // would answer them 401/403, and a merchant switching a module off must not
    // take down a checkout, a published site, or a provider's webhook. Where a
    // public route must still honour a module, the service decides from the
    // resource: public booking answers 410 when the organization switched
    // Appointments off (`bookings/appointments-open.ts`).
    "payments/public-payments.controller.ts": "public checkout",
    "payments/public-invoices.controller.ts":
        "a customer's invoice link — no session",
    "payments/public-order-pay.controller.ts":
        "a customer's order pay link — no session (B11)",
    "bookings/public-bookings.controller.ts": "public booking",
    // Also the place a site's Visit us block and booking page show (G8): a
    // shop's address and hours stay true whichever modules are on.
    "sites/public-sites.controller.ts":
        "published sites, and the business's place and hours",
    // A QR code's short link, relayed by the site's server. It forwards
    // to a page that answers for its own module, so it carries none.
    // DEC-216: the Turn on sheet previews a template with the business's
    // own details before Website is on.
    "sites/template-preview.controller.ts":
        "previews a template before Website is on, to turn it on",
    "sites/public-qr.controller.ts":
        "a scan of a QR code's short link on a published site — no organization context",
    // A customer signs in on a merchant's site (ADR-011): sign-in is always
    // on, so it must not vanish with a module switch.
    "site-accounts/sign-in.controller.ts":
        "customer sign-in on a published site — no organization context",
    "site-accounts/sessions.controller.ts":
        "a signed-in customer's session on a published site",
    // A9: booking signed in. Appointments being off is checked per service
    // (`appointmentsOpen`), as on the anonymous route.
    "site-accounts/account-bookings.controller.ts":
        "a signed-in customer booking on a published site — Appointments checked per service",
    // A12: joining a full class's waitlist from the booking page, checked
    // per service like booking (`loadBookableService`).
    // DEC-172: "Ask to remove my data" in the account's Your details.
    "site-accounts/account-data-request.controller.ts":
        "a signed-in customer asking to remove their own data — no module may hide it",
    // U18 (#1149): a waitlist offer's claim link, read with no session;
    // Appointments off reads as "This spot has gone".
    "site-accounts/waitlist-claim.controller.ts":
        "a waitlist offer's claim link on a published site — Appointments checked by the read",
    "site-accounts/account-waitlist.controller.ts":
        "a signed-in customer joining a class's waitlist on a published site — Appointments checked per service",
    // A5: the customer's account area. It lists only the modules the
    // business has rolled out and on (`account-home.service.ts`), and must
    // stay reachable whichever are off: Me, receipts and sign-out.
    "site-accounts/account.controller.ts":
        "a signed-in customer's own account on a published site — modules checked per tab",
    // A6, A7, A8: the account's Bookings, Orders and Plan tabs. Each shows
    // only the customer's own records, which stay theirs to read whichever
    // modules are off; the tab bar hides a tab whose module is off
    // (`account-home.service.ts`). Dark with the account area.
    "site-accounts/account-bookings-tab.controller.ts":
        "a signed-in customer's own bookings — the tab follows Appointments, dark with the account area",
    "site-accounts/account-orders.controller.ts":
        "a signed-in customer's own orders — the tab follows Commerce, dark with the account area",
    "site-accounts/account-plan.controller.ts":
        "a signed-in customer's own plans and packs — the tab follows what's on sale, dark with the account area",
    // DEC-142: the rest of what a customer sees of their own record. Their
    // open invoices, their places in a class's line, their courses and
    // their email choice stay theirs to read whichever modules are off;
    // "Pay now" answers 409 when Payments can't take it online.
    "site-accounts/account-details.controller.ts":
        "a signed-in customer's own waitlist places, courses and email choice — dark with the account area",
    "site-accounts/account-invoices.controller.ts":
        "a signed-in customer's own open invoices — Payments checked by the service, dark with the account area",
    // A11: buying a class pack from the account. The service answers 404
    // unless Class packs is rolled out and switched on (DEC-057, E12).
    "class-packs/account-packs.controller.ts":
        "a signed-in customer buying a pack — Class packs checked by the service, dark with the account area",
    // G20: the Prices page's Class packs section. Class packs being off is
    // checked by the service (`packsOffered`), which answers 404, as a
    // site with no packs.
    "class-packs/public-packs.controller.ts":
        "a published site's Class packs section — Class packs checked by the service",
    // G20: joining a plan from the site. Payments being off is checked by
    // the service (`paymentsOffered`), which answers 404.
    "subscriptions/account-plan-join.controller.ts":
        "a signed-in customer joining a plan — Payments checked by the service, dark with the account area",
    // D12: autopay on the customer's own plan. Payments being off, or a
    // provider without autopay, is checked by the service (409).
    "subscriptions/account-autopay.controller.ts":
        "a signed-in customer's own autopay — Payments and the provider checked by the service, dark with the account area",
    // A13: the customer's message thread. Every business can be written
    // to; it ships dark with the account area (SITE_ACCOUNT_AREA), not with
    // a module, on both sides.
    "site-accounts/account-messages.controller.ts":
        "a signed-in customer's own thread with the business — dark with the account area, not a module",
    "customer-workspace/threads.controller.ts":
        "the team's side of a customer's thread — message:read / message:write, dark with the account area",
    // G11: a site's shop. Commerce being off is checked by the service
    // (`commerceOpen`), which answers 404, as a site with no shop does.
    "products/public-catalogue.controller.ts":
        "a published site's shop and product pages — Commerce checked by the service",
    // #1375: a published site's share picture. Each kind is read through
    // its own public read (the shop, the booking page), which answers 404
    // when its module is off.
    "share-posts/public-share.controller.ts":
        "a published site's share picture — each kind's own read checks its module",
    // W2: a post's Offer card on a published site. The site's own page, not
    // a share picture, so it shows on every site; an ended offer is a 404.
    "share-posts/public-site-offer.controller.ts":
        "a published site's Offer card in a post — an ended or another business's offer is a 404",
    // U23: "Tell me when it's back" and its stop page on a published site.
    "stock/stock-watch.controller.ts":
        "a published site's back-in-stock sign-up and stop page — Commerce checked by the service",
    // G13: a site's bag and checkout. Never module-gated off mid-payment;
    // the service asks `commerceOpen` before it starts a checkout, and a
    // payment already made still lands through the webhook.
    "orders/public-checkout.controller.ts":
        "a published site's bag and checkout — Commerce checked by the service",
    // P4: a site order's confirmation page. Never module-gated: an order
    // already paid is shown to whoever placed it, Commerce on or off.
    "orders/checkout-confirmation.controller.ts":
        "a placed site order's confirmation — shown to its customer only",
    // The bag's "deliver to your last address". Never module-gated: it
    // reads the signed-in customer's own last order and writes nothing.
    "orders/checkout-saved-address.controller.ts":
        "a customer's own last delivery address, for the site's bag",
    // G9: a site's Plans block. Payments being off is checked by the
    // service (`paymentsOffered`), which answers 404, as a site with no plans.
    "subscriptions/public-plans.controller.ts":
        "a published site's Plans block — Payments checked by the service",
    "enquiry/enquiry.controller.ts": "public forms",
    "organizations/public-invitations.controller.ts":
        "someone reads an invitation before they have an account, let alone a module",
    "sign-in-options/sign-in-options.controller.ts":
        "the sign-in pages ask which providers to draw before anyone is signed in",
    // DEC-196: a Saroh account's own phone and phone sign-in; a person, not a business.
    "account-phone/account-phone.controller.ts":
        "signing in to Saroh and a person's own phone, before or across any business",
    "webhooks/webhooks.controller.ts": "provider webhook inbox",
    "messaging/msg91-webhook.controller.ts":
        "Saroh's own MSG91 delivery reports, across businesses",
    "messaging/meta-webhook.controller.ts":
        "Saroh's own WhatsApp delivery reports from Meta, across businesses",
    // P1: the buyer's browser reports a payment the moment the provider's
    // window closes. Never module-gated: a payment already taken is settled
    // whatever the business has switched off since.
    "webhooks/checkout-return.controller.ts":
        "a buyer's checkout return — settles a payment already taken",
    // U7: Stripe's hosted Checkout return reads and its Back link, about a
    // payment already started; never module-gated, as the return above.
    "webhooks/checkout-session.controller.ts":
        "a buyer's return from Stripe Checkout — reads or closes a payment already started",
    "billing/billing-webhook.controller.ts": "billing webhook inbox",
    "waitlist/waitlist.controller.ts": "public waitlist",
    "waitlist/public-offer.controller.ts":
        "the launch offer saroh.in's waitlist page shows, not a tenant surface",
    "pricing/public-pricing.controller.ts":
        "Saroh's own price list for saroh.in, not a tenant surface",
    "pricing/admin-pricing.controller.ts":
        "staff control plane (Plans & modules), not a tenant surface",
    // Resources plan U2: saroh.in's free link preview tool, used before any
    // account or business exists. Behind the signed visitor relay instead.
    "link-preview/link-preview.controller.ts":
        "saroh.in's public link preview tool, not a tenant surface",
    // QR codes plan U9: the free QR code maker's email gate, the same way.
    "tools/qr-maker.controller.ts":
        "saroh.in's public QR code maker's email gate, not a tenant surface",
    // Plan 2026-10-31-002 U9: the free downloads' email-or-WhatsApp gate.
    "tools/download-gate.controller.ts":
        "saroh.in's public free downloads' gate, not a tenant surface",
    // Terms rev 46 (9 Oct): a customer reports a business at
    // saroh.in/customers, with no account and whatever it has switched on.
    "business-reports/public-business-reports.controller.ts":
        "saroh.in's report-a-business form, not a tenant surface",
    "admin/admin-business-reports.controller.ts":
        "staff control plane (customers' reports), not a tenant surface",
    // DEC-137: a message from saroh.in/contact, with no account and no
    // business; staff read the list.
    "contact-messages/public-contact-messages.controller.ts":
        "saroh.in's contact form, not a tenant surface",
    "admin/admin-contact-messages.controller.ts":
        "staff control plane (messages from saroh.in/contact), not a tenant surface",
    // DEC-179, DEC-166: Saroh's own invoices, subscriptions and the billing
    // queue and controls, across businesses.
    "admin/admin-billing.controller.ts":
        "staff control plane (Saroh's own billing), not a tenant surface",
    "admin/admin-billing-controls.controller.ts":
        "staff control plane (Saroh's billing queue and controls), not a tenant surface",
    // Billing map U13: admin's "Run renewal now (dev)", never in production.
    "admin/dev-renewal.controller.ts":
        "staff control plane (a dev renewal run), not a tenant surface",
    // Billing map U8, R35: a Saroh bill's public pay link, paid by anyone
    // holding it, with no account and whatever the business has switched on.
    "billing/tokens/public-pay.controller.ts":
        "a Saroh bill's public payment link, not a tenant surface",
    // Admin plan U24: a staff invite's preview and accept, for someone who
    // is not staff yet and may belong to no business.
    "staff-invites/staff-invites.controller.ts":
        "joining Saroh's own team, not a tenant surface",
    // DEC-169, U20: Saroh's own sales leads, which belong to no business.
    "saroh-leads/saroh-leads.controller.ts":
        "staff control plane (Saroh's own sales leads), not a tenant surface",
    // DEC-120: an owner takes the business's data whatever it has switched
    // off, and while it is closing or suspended.
    // DEC-187: Saroh's own sign-up count and the owner's upgrade prompts,
    // which belong to no module.
    "analytics/signup-funnel.controller.ts":
        "Saroh's anonymous sign-up page count, not a tenant surface",
    "billing/upgrade-prompts.controller.ts":
        "Saroh's own plan prompts to the owner — no module holds them",
    "data-export/data-export.controller.ts":
        "the owner's download of the business's own data — no module holds it",
    // DEC-193: which of Saroh's own /for/ pages are live on saroh.in.
    "search-pages/search-pages.controller.ts":
        "staff control plane (Saroh's own search pages), not a tenant surface",
    "search-pages/public-search-pages.controller.ts":
        "saroh.in's build reads Saroh's own live page list, not a tenant surface",
    // Messaging core: Saroh's own sender's monthly counts, no business.
    "messaging/admin-messaging-usage.controller.ts":
        "staff control plane (Saroh's own sender's usage), not a tenant surface",
    // Plan 2026-11-10-001 U5: the owner's API keys, gated by the API's own
    // kill switches and plan rows, not by a module.
    "api-keys/api-keys.controller.ts":
        "the owner's API keys — the API's own flags and plan rows gate them, no module holds them",
    // U14: this minute's calls and the caps, for Settings › API and AI apps › Usage.
    "api-keys/api-usage.controller.ts":
        "the API's usage read — gated by the API's own flags and plan rows, no module holds it",
    // Plan 2026-11-10-001 U13: webhook endpoints, gated like the keys.
    "outbound-webhooks/endpoints.controller.ts":
        "webhook endpoints — the API_WEBHOOKS flag and the webhooks plan row gate them, no module holds them",
    // Plan 2026-11-10-001 U7: the storefront API calls the same services
    // as `/public/*`, which close with their module (a shop off is a 404).
    "public-api/storefront.controller.ts":
        "the storefront API — its services close with their module, as /public/* does",
    // Plan 2026-11-10-001 U8: as the app's customers and enquiry reads.
    "public-api/customers.v1.controller.ts":
        "customers on /v1 — the app's customer workspace is never gated",
    "public-api/enquiries.v1.controller.ts":
        "enquiries and form entries on /v1 — read-only history",
    // Plan 2026-11-10-001 U9: AI apps' sign-in and connections, gated by
    // the API_MCP switch, not by a module.
    "mcp/ai-connections.controller.ts":
        "a person's AI app connections — the API_MCP switch gates them, no module holds them",
    "mcp/oauth-flow.controller.ts":
        "the accounts pages' half of an AI app's sign-in, before any business is in context",
    "mcp/well-known.controller.ts":
        "Saroh's OAuth discovery documents, not a tenant surface",
    // U10: `/mcp` — each tool is authorized by its own capability.
    "mcp/mcp.controller.ts":
        "the MCP endpoint — the API_MCP switch gates it, each tool checks its own capability",
    // Plan 2026-11-13-001 U5: Ask AI's Confirm, Undo and Draft again.
    "ai/drafts/drafts.controller.ts":
        "Ask AI's drafts — the ASK_AI switch gates them, each draft's tool checks its own module",
    // U9: the panel — a question, Stop, a person's own history and language,
    // and the business's switch. History stays readable with anything off.
    "ai/ask-ai.controller.ts":
        "Ask AI's panel — the ASK_AI switch, the plan's Ask AI row and ai:use gate a question, history stays readable",
    // U7: Request more — the plan's Ask AI row and ASK_AI gate it, no module holds it.
    "ai/requests/ai-requests.controller.ts":
        "Ask AI's Request more — the ASK_AI switch and the plan gate it, no module holds it",
    // U8: Report this answer — a person's own history, readable with anything off.
    "ai/reports/ai-reports.controller.ts":
        "Ask AI's Report this answer — the asker's own history, no module holds it",
    "ai/ops/ai-admin.controller.ts":
        "staff control plane (Ask AI's settings, halt, requests and reports), not a tenant surface",
    // Saroh Social (plan saroh-social 2026-11-18-001): not a registry module.
    "social/channels/channels.controller.ts":
        "Saroh Social's access, Channels and Meta's return — MODULE_SOCIAL, the plan's social row and social:* gate them in SocialAccess; disconnecting stays open",
    "social/posts/posts.controller.ts":
        "Saroh Social's posts — MODULE_SOCIAL, the plan's social row and social:* gate them in SocialAccess; cancelling and deleting stay open",
    "social/meta/meta-callbacks.controller.ts":
        "Meta's deauthorize and data deletion callbacks and the deletion status: signed by Meta, never a business's surface",
};

/** Controllers with a test of their own below, not a row above. */
const OWN_TEST = ["analytics/analytics.controller.ts"];

/** Every controller file under src/modules, as `<module>/<file>`. */
function controllers(): string[] {
    return readdirSync(MODULES_DIR, { recursive: true, encoding: "utf8" })
        .map((f) => f.split("\\").join("/"))
        .filter((f) => f.endsWith(".controller.ts"))
        .sort();
}

describe("module enforcement rollout (#117)", () => {
    // A controller in none of the lists is one nobody decided about: add it
    // to CLASS_LEVEL, METHOD_LEVEL or NEVER (with the reason).
    it("names every controller under src/modules in one of the lists", () => {
        const named = new Set([
            ...Object.keys(CLASS_LEVEL),
            ...Object.keys(METHOD_LEVEL),
            ...Object.keys(NEVER),
            ...OWN_TEST,
        ]);
        expect(controllers().filter((f) => !named.has(f))).toEqual([]);
        // And every one named still exists.
        const found = new Set(controllers());
        expect(Array.from(named).filter((f) => !found.has(f))).toEqual([]);
    });

    it.each(Object.entries(CLASS_LEVEL))(
        "%s gates the whole controller on %s",
        (file, moduleKey) => {
            expect(source(file)).toContain(`@RequireModule("${moduleKey}")`);
        },
    );

    it.each(Object.entries(METHOD_LEVEL))(
        "%s gates individual handlers on %s",
        (file, moduleKey) => {
            const text = source(file);
            expect(text).toContain(`@RequireModule("${moduleKey}")`);

            // If it ever moves to the class, the exempt handlers below it stop
            // being exempt — which is the mistake this file exists to catch.
            const classLevel = new RegExp(
                `@RequireModule\\("${moduleKey}"\\)\\s*\\n(?:@IgnoreModuleReadiness\\(\\)\\s*\\n)?export class (\\w+)`,
                "g",
            );
            const gatedWhole = Array.from(
                text.matchAll(classLevel),
                (m) => m[1],
            );
            expect(gatedWhole).toEqual(CLASS_LEVEL_WITHIN[file] ?? []);
        },
    );

    // The half that matters most: these are the routes that must keep working
    // when a merchant switches a capability off.
    /*
     * Invoice pay links and subscriptions sit under Payments but need no
     * provider to reach: an invoice paid in cash is recorded by hand
     * (ADR-007), and the pay link's service says what it needs. Without the
     * opt-out, switching enforcement on would refuse every business that
     * never connected one.
     */
    it.each([
        "invoices/invoices.controller.ts",
        "subscriptions/subscriptions.controller.ts",
    ])("%s works while Payments has no provider connected", (file) => {
        const text = source(file);
        const gated = text.match(/@RequireModule\("PAYMENTS"\)/g) ?? [];
        const optedOut = text.match(/@IgnoreModuleReadiness\(\)/g) ?? [];
        // Every controller in the file that is gated also opts out.
        expect(optedOut.length).toBe(gated.length);
    });

    it.each(Object.entries(NEVER))("%s is never gated — %s", (file) => {
        expect(source(file)).not.toContain("@RequireModule(");
    });

    /*
     * analytics.controller.ts holds TWO controllers: the public event intake
     * and the Organization's own read. Only the second is gated — a site that
     * is published must keep reporting views after Insights is switched off, or
     * the merchant loses the history rather than the feature.
     */
    it("gates the Organization analytics read but not the public intake", () => {
        const text = source("analytics/analytics.controller.ts");

        const publicPart = text.slice(
            text.indexOf('@Controller("public/sites")'),
            text.indexOf(
                '@Controller("organizations/:organizationId/analytics")',
            ),
        );
        expect(publicPart).not.toContain("@RequireModule(");

        const orgPart = text.slice(
            text.indexOf(
                '@Controller("organizations/:organizationId/analytics")',
            ),
        );
        expect(orgPart).toContain('@RequireModule("INSIGHTS")');
        // Insights is set up once something is counted; a business with no
        // sales and no visits yet reads its empty takings, not a refusal
        // (DEC-075).
        expect(orgPart).toContain("@IgnoreModuleReadiness()");
    });

    /*
     * DEC-070: a business invoices with Payments off — create, issue, send,
     * void, credit, record paid, download. Only the pay link, a way to take
     * money online, stays under Payments, and it alone carries the gate.
     */
    it("gates only the invoice pay link on Payments (DEC-070)", () => {
        const text = source("invoices/invoices.controller.ts");
        expect(text.match(/@RequireModule\(/g)).toHaveLength(1);
        const payLink = text.slice(
            text.indexOf('@Post(":invoiceId/pay-link")'),
        );
        const handler = payLink.slice(0, payLink.indexOf("async payLink("));
        expect(handler).toContain('@RequireModule("PAYMENTS")');
        expect(handler).toContain("@IgnoreModuleReadiness()");
    });

    it("refunds and payment status stay reachable with Payments off", () => {
        const text = source("payments/payments.controller.ts");
        const refund = text.slice(
            text.indexOf('@Post("orders/:orderId/refund")'),
        );
        // Nothing between the refund route and its handler may gate it.
        expect(refund.slice(0, 200)).not.toContain("@RequireModule(");
    });

    it("withdrawing consent stays reachable with Communications off", () => {
        const text = source("communications/communications.controller.ts");
        const consent = text.slice(text.indexOf('@Post("consents")'));
        expect(consent.slice(0, 200)).not.toContain("@RequireModule(");
    });

    it("only names modules the registry actually declares", () => {
        const declared = new Set<string>(MODULE_KEYS);
        for (const key of [
            ...Object.values(CLASS_LEVEL),
            ...Object.values(METHOD_LEVEL),
        ]) {
            expect(declared.has(key)).toBe(true);
        }
    });

    it("gates Class packs on CLASS_PACKS, not Appointments (E12)", () => {
        const text = source("class-packs/class-packs.controller.ts");
        expect(text).toContain('@RequireModule("CLASS_PACKS")');
        expect(text).not.toContain('@RequireModule("APPOINTMENTS")');
    });

    it("exports the metadata key the guard reads", () => {
        expect(REQUIRE_MODULE_KEY).toBe("saroh:requireModule");
    });
});
