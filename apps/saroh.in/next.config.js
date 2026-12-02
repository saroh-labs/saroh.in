const { pageSecurityHeaders } = require("@saroh/auth/security-headers");
const {
    REDIRECTS,
    temporary,
    launched,
    searchRedirects,
} = require("./redirects");
const {
    docExists,
    familyOf,
    loadPublishList,
    toolExists,
} = require("./search-pages.config");
const { builtRoutes } = require("./routes.config");

// A production deployment without API_URL drops every waitlist join, and
// nothing on the page shows it: refuse to build instead (it went unseen for
// two days after Gate W, DEV_LEARNINGS). Without SITE_RELAY_SECRET joins go
// through but the API rate-limits every visitor as one. Other previews and
// local builds may go without; the waitlist says so there.
const REQUIRED_IN_PRODUCTION = ["API_URL", "SITE_RELAY_SECRET"];

// The `development` branch's deployments are the dev environment (saroh.io).
// They need everything production does, or they would quietly talk to
// production, plus the key that keeps them private.
const REQUIRED_IN_DEVELOPMENT = [
    ...REQUIRED_IN_PRODUCTION,
    "DEV_ACCESS_KEY",
    "DEV_ACCESS_COOKIE_DOMAIN",
    "DEV_REDIRECT_ORIGIN",
];
const required =
    process.env.VERCEL_ENV === "production"
        ? REQUIRED_IN_PRODUCTION
        : process.env.VERCEL_GIT_COMMIT_REF === "development"
          ? REQUIRED_IN_DEVELOPMENT
          : [];
const missing = required.filter((key) => !process.env[key]);
if (missing.length > 0) {
    throw new Error(
        `saroh.in: ${missing.join(", ")} must be set for a ${process.env.VERCEL_ENV === "production" ? "production" : "development"} deployment (the waitlist relays to the API).`,
    );
}

// Which /for/ pages and free tools are live, as `search-pages.config.js` read them just
// before this build (null under `next dev` or a test: nothing live).
const searchPages = loadPublishList();

// Every response: HTTPS only from the first visit on, never shown inside
// another site's frame (so a sign-in or a button can't be dressed up and
// clicked through from elsewhere), and no guessing a file's type. The app's
// own previews are same-origin, so 'self' may still frame it.
const SECURITY_HEADERS = [
    {
        key: "Strict-Transport-Security",
        value: "max-age=31536000; includeSubDomains",
    },
    { key: "X-Frame-Options", value: "SAMEORIGIN" },
    { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
    { key: "X-Content-Type-Options", value: "nosniff" },
];

// The page policies (pentest, 29 Oct 2026): a report-only CSP naming what
// this app's pages load, and the browser features they never use switched
// off (@saroh/auth/security-headers). A rule of their own: a policy governs
// a page, not the files and redirects SECURITY_HEADERS also reaches.
const PAGE_POLICIES = pageSecurityHeaders({
    // The header asks the API who is signed in (lib/browser/session.ts).
    origins: [process.env.API_URL],
    uses: ["google", "meta", "turnstile"],
    posthogHost: process.env.NEXT_PUBLIC_POSTHOG_HOST,
    dev: process.env.NODE_ENV === "development",
});

/** @type {import('next').NextConfig} */
const nextConfig = {
    // The browser stack's open copy builds and starts from `.next-open`
    // (`build:open`, CI's browser shards), beside the waitlist build's `.next`.
    distDir: process.env.NEXT_DIST_DIR || ".next",
    // @saroh/ui ships its entries as source, so Next must compile it.
    transpilePackages: [
        "@saroh/ui",
        "@saroh/marketing",
        "@saroh/search-pages",
        "@saroh/site-blocks",
    ],

    // No database here — saroh.in is the public marketing site (single backend
    // lives at api.saroh.in).
    reactStrictMode: false,

    // `*.dev.tsx` routes (the kit sheet, /dev/kit) exist only under `next dev`,
    // as saroh.tech's: a build never has them (DEC-221).
    pageExtensions:
        process.env.NODE_ENV === "development"
            ? ["dev.tsx", "tsx", "ts", "jsx", "js"]
            : ["tsx", "ts", "jsx", "js"],

    /**
     * The pages this build has, read from `app/` as it is built
     * (`routes.config.js`). The Resources list (`content/resources.ts`) shows a
     * page in the nav, footer and sitemap only once its route is here, so a
     * page listed ahead of its route never links to a 404.
     */
    env: {
        SAROH_BUILT_ROUTES: JSON.stringify(builtRoutes()),
        // When this build was made. Every page is drawn then, so what runs
        // per request and must agree with the pages (proxy.ts sending
        // help.saroh.in on) asks "was Help shown when this was built?",
        // not "is it shown now?" (`builtContext`, lib/resources-context.ts).
        SAROH_BUILT_AT: new Date().toISOString(),
        // The /for/ publish list (DEC-193, `lib/search-pages.ts`); empty
        // when none was read, which a production build refuses.
        SAROH_SEARCH_PAGES: searchPages ? JSON.stringify(searchPages) : "",
        // The API's address, for the header's "who is signed in?" check
        // (lib/browser/session.ts). Not a secret; empty skips the check.
        SAROH_API_URL: process.env.API_URL ?? "",
    },

    // No `X-Powered-By: Next.js`: it only tells scanners what to try.
    poweredByHeader: false,

    // Each route group is its own root layout (plan 2026-11-18-001 KD11), so
    // an address no route answers gets `app/global-not-found.tsx`.
    experimental: { globalNotFound: true },

    /*
     * Every response gets SECURITY_HEADERS. A pricing draft preview (plans
     * catalogue U24, KTD-10) is never cached, indexed or passed on as a
     * referrer, whatever the page itself sends.
     */
    async headers() {
        const preview = [
            { key: "Cache-Control", value: "no-store" },
            { key: "X-Robots-Tag", value: "noindex, nofollow" },
            { key: "Referrer-Policy", value: "no-referrer" },
        ];
        return [
            { source: "/:path*", headers: SECURITY_HEADERS },
            { source: "/:path*", headers: PAGE_POLICIES },
            { source: "/pricing/draft", headers: preview },
            { source: "/pricing/preview", headers: preview },
            // The website library's block previews: a merchant's page in a
            // frame, never a page of its own in search.
            {
                source: "/library-preview/:path*",
                headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
            },
        ];
    },

    /**
     * Old addresses to their V2 pages, one hop each; before launch, Pricing
     * to the waitlist; after it, the waitlist to sign-up (`redirects.js`).
     */
    async redirects() {
        return [
            ...REDIRECTS,
            ...searchRedirects(searchPages, familyOf, toolExists, docExists),
            ...temporary(process.env.NEXT_PUBLIC_LAUNCH_MODE),
            ...launched(
                process.env.NEXT_PUBLIC_LAUNCH_MODE,
                process.env.NEXT_PUBLIC_ACCOUNTS_URL,
            ),
        ];
    },

    images: {
        domains: [
            "res.cloudinary.com",
            "abs.twimg.com",
            "pbs.twimg.com",
            "avatars.githubusercontent.com",
            "www.google.com",
            "flag.vercel.app",
            "illustrations.popsy.co",
            "lh3.googleusercontent.com",
        ],
    },
};

module.exports = nextConfig;
