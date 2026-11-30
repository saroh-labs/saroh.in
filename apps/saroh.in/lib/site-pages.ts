import { ABOUT, UPDATED as ABOUT_UPDATED } from "@/content/about";
import {
    CHANGELOG_ENTRIES,
    UPDATED as CHANGELOG_UPDATED,
    changelogHref,
    liveEntries,
} from "@/content/changelog";
import {
    CONTACT_PAGE,
    UPDATED as CONTACT_UPDATED,
} from "@/content/contact-page";
import { UPDATED as CUSTOMERS_UPDATED } from "@/content/customers";
import {
    DEVELOPERS_PATH,
    UPDATED as DEVELOPERS_UPDATED,
} from "@/content/developers";
import {
    featureHref,
    featureList,
    UPDATED as FEATURES_UPDATED,
} from "@/content/features";
import {
    HELP_PATH,
    UPDATED as HELP_UPDATED,
    helpHref,
    liveArticles,
    summarise,
} from "@/content/help";
import { UPDATED as HOME_UPDATED } from "@/content/home";
import {
    HOW_IT_WORKS,
    UPDATED as HOW_IT_WORKS_UPDATED,
} from "@/content/how-it-works";
import {
    INTEGRATION_SLUGS,
    integrationHref,
    INTEGRATIONS_PATH,
    UPDATED as INTEGRATIONS_UPDATED,
} from "@/content/integrations";
import { UPDATED as LINK_PREVIEW_UPDATED } from "@/content/link-preview";
import { UPDATED as QR_CODE_MAKER_UPDATED } from "@/content/qr-code-maker";
import type { PublishContext } from "@/content/resources";
import {
    isPublished,
    LEGAL_PAGES,
    legalUpdatedOn,
    resourcePaths,
    routeExists,
} from "@/content/resources";
import {
    solutionHref,
    UPDATED as SOLUTIONS_UPDATED,
} from "@/content/solutions";
import {
    galleryTemplates,
    templateHref,
    TEMPLATES_PATH,
    UPDATED as TEMPLATES_UPDATED,
} from "@/content/templates";
import { SOLUTION_SLUGS } from "@/content/types";
import { UPDATED as WAITLIST_UPDATED } from "@/content/waitlist";
import {
    LIBRARY_PATH,
    UPDATED as LIBRARY_UPDATED,
} from "@/content/website-library";
import { docPages } from "@/lib/docs-pages";
import { claimOn } from "@/lib/feature-switches";
import { helpArticles } from "@/lib/help-docs";
import { integrationMeta } from "@/lib/integration-docs";
import type { LaunchMode } from "@/lib/links";
import { llmsText } from "@/lib/llms";
import { resourcesContext } from "@/lib/resources-context";
import { newestUpdated } from "@/lib/search-page-route";
import type { PublishList } from "@/lib/search-pages";
import {
    FOR_HUB,
    liveSearchPages,
    liveTools,
    publishList,
    searchPages,
    TOOLS_HUB,
} from "@/lib/search-pages";
import { DOC_KINDS, docKindOf } from "@saroh/search-pages/kinds";

/**
 * The site's indexable pages, one list for the sitemap and the redirect test
 * (plan U26): Home, Pricing, the eight features, the three solutions, the
 * waitlist while it is the site's ask (`launchMode=waitlist`, KTD-16),
 * About and Contact (DEC-137), and /customers, for customers of a business
 * on Saroh (Terms rev 46).
 * `/pricing` only once the launch switch is open: before that it redirects
 * to the waitlist (`redirects.js`), and a sitemap never lists a redirect.
 *
 * Given a publish context (plan U1), the Resources and legal pages that are
 * published and built, the changelog's live entries, Help's live
 * articles and the gallery's templates, follow. Without
 * one, only the fixed pages: what a redirect may always land on.
 *
 * With it too, the live /for/ pages and their hub (DEC-193): never a draft,
 * and a /solutions/ page no longer once its /for/ page is live (it then
 * redirects there, `redirects.js`).
 */
export function indexedPaths(
    mode: LaunchMode,
    ctx?: PublishContext,
    list: PublishList = publishList(),
): string[] {
    const forPages: string[] = ctx
        ? liveSearchPages(list).map((p) => p.path)
        : [];
    // The package's live tools (#1253; the app's two are Resources pages,
    // in `resources`) and their hub, once any tool is live.
    const tools = ctx ? liveTools(list) : [];
    const toolPages = tools
        .filter((t) => !t.inApp && routeExists(t.path, ctx?.routes ?? null))
        .map((t) => t.path);
    const toolsHub =
        tools.length > 0 && routeExists(TOOLS_HUB.path, ctx?.routes ?? null)
            ? [TOOLS_HUB.path]
            : [];
    const resources = ctx ? resourcePaths(ctx) : [];
    const entries =
        ctx && resources.includes("/changelog")
            ? liveEntries(ctx)
                  .map((e) => changelogHref(e.slug))
                  .filter((path) => routeExists(path, ctx.routes))
            : [];
    const help =
        ctx && resources.includes("/help")
            ? liveArticles(helpArticles().map(summarise), ctx)
                  .map((a) => helpHref(a.slug))
                  .filter((path) => routeExists(path, ctx.routes))
            : [];
    const templates =
        ctx && resources.includes("/templates")
            ? galleryTemplates()
                  .map((t) => templateHref(t.slug))
                  .filter((path) => routeExists(path, ctx.routes))
            : [];
    return [
        "/",
        ...(mode === "open" ? ["/pricing", "/pricing.md"] : []),
        // How it works, and each shown feature (DEC-221).
        HOW_IT_WORKS.href,
        ...featureList.map((f) => featureHref(f.slug)),
        ...SOLUTION_SLUGS.map(solutionHref).filter(
            (path) =>
                !forPages.includes(path.replace(/^\/solutions\//, "/for/")),
        ),
        ...(forPages.length > 0 ? [FOR_HUB.path, ...forPages] : []),
        ...(mode === "waitlist" ? ["/waitlist"] : []),
        // Who makes Saroh and how to write to it (DEC-137): pages in
        // either launch mode, with no publish date.
        ABOUT.href,
        CONTACT_PAGE.href,
        // For customers of a business on Saroh (Terms rev 46): every
        // merchant site's footer links here, whatever the launch mode.
        "/customers",
        // For language models (#1187): served in either launch mode.
        "/llms.txt",
        ...resources,
        ...toolsHub,
        ...toolPages,
        ...entries,
        ...help,
        ...templates,
    ];
}

/** The start of a day in India, as a sitemap writes a date. */
const dayInIndia = (day: string) => `${day}T00:00:00+05:30`;

/** The day in India a moment falls on (YYYY-MM-DD). */
const indiaDayOf = (iso: string) =>
    new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(0, 10);

/** Each page's content module's `UPDATED`: the day its words last changed. */
const PAGE_DAYS: Readonly<Record<string, string>> = {
    "/": HOME_UPDATED,
    [HOW_IT_WORKS.href]: HOW_IT_WORKS_UPDATED,
    ...Object.fromEntries(
        featureList.map((f) => [featureHref(f.slug), FEATURES_UPDATED]),
    ),
    ...Object.fromEntries(
        SOLUTION_SLUGS.map((s) => [solutionHref(s), SOLUTIONS_UPDATED]),
    ),
    "/waitlist": WAITLIST_UPDATED,
    [ABOUT.href]: ABOUT_UPDATED,
    [CONTACT_PAGE.href]: CONTACT_UPDATED,
    "/customers": CUSTOMERS_UPDATED,
    [HELP_PATH]: HELP_UPDATED,
    [INTEGRATIONS_PATH]: INTEGRATIONS_UPDATED,
    "/changelog": CHANGELOG_UPDATED,
    [TEMPLATES_PATH]: TEMPLATES_UPDATED,
    [DEVELOPERS_PATH]: DEVELOPERS_UPDATED,
    [LIBRARY_PATH]: LIBRARY_UPDATED,
    "/tools/link-preview": LINK_PREVIEW_UPDATED,
    "/tools/qr-code-maker": QR_CODE_MAKER_UPDATED,
};

/**
 * The day a page's words last changed, for the sitemap's `lastmod` (R3),
 * always a date its content holds: a legal page's `publishOn` (its "Last
 * updated"), a Help article's or a provider page's `updated`, a changelog
 * entry's `publishOn`, and for every other page its content module's
 * `UPDATED`. /pricing is the live catalogue version's go-live day
 * (`pricingLiveAt`, from `GET /public/pricing`), and has none when no
 * catalogue is live. Never the build's day: a made-up date teaches a search
 * engine to ignore the real ones. /pricing.md is dated as /pricing, and
 * /llms.txt by the newest date among the pages it links.
 */
export function lastModified(
    path: string,
    pricingLiveAt: string | null = null,
    now: Date = new Date(),
    list: PublishList = publishList(),
): string | undefined {
    if (path === "/pricing" || path === "/pricing.md") {
        return pricingLiveAt
            ? dayInIndia(indiaDayOf(pricingLiveAt))
            : undefined;
    }
    if (path === "/llms.txt") {
        const articles = helpArticles().map((fm) => ({
            ...summarise(fm),
            description: fm.description,
        }));
        const text = llmsText(
            "",
            resourcesContext(now),
            articles,
            undefined,
            undefined,
            undefined,
            list,
        );
        const days = Array.from(text.matchAll(/\]\((\/[^)]*)\)/g))
            .map((m) => lastModified(m[1], pricingLiveAt, now, list))
            .filter((d): d is string => d !== undefined);
        return days.sort().at(-1);
    }
    const legal = LEGAL_PAGES.find((p) => p.href === path);
    if (legal)
        return dayInIndia(legalUpdatedOn(legal, claimOn("token-billing")));
    const entry = CHANGELOG_ENTRIES.find((e) => changelogHref(e.slug) === path);
    if (entry) return dayInIndia(entry.publishOn);
    const article = helpArticles().find((a) => helpHref(a.slug) === path);
    if (article) return dayInIndia(article.updated);
    const provider = INTEGRATION_SLUGS.find((s) => integrationHref(s) === path);
    if (provider) return dayInIndia(integrationMeta(provider).updated);
    // A /for/ page or a package tool: its own `updated`; a hub, its newest
    // live page's. The app's two tools keep their content modules' days.
    const forPage = searchPages
        .listSearchPages()
        .find((p) => p.path === path && !(p.kind === "tools" && p.inApp));
    if (forPage) return dayInIndia(forPage.updated);
    if (path === TOOLS_HUB.path) {
        const day = liveTools()
            .map((p) => p.updated)
            .sort()
            .at(-1);
        return day ? dayInIndia(day) : undefined;
    }
    if (path === FOR_HUB.path) {
        const day = liveSearchPages()
            .map((p) => p.updated)
            .sort()
            .at(-1);
        return day ? dayInIndia(day) : undefined;
    }
    // A GST page, guide or download: its own `updated`; a hub, its newest
    // live page's.
    const docHub = DOC_KINDS.find((k) => k.hub === path);
    if (docHub) {
        const day = newestUpdated(docHub.id, list);
        return day ? dayInIndia(day) : undefined;
    }
    const docKind = docKindOf(path);
    if (docKind) {
        const page = docPages.load(
            docKind.id,
            path.slice(docKind.prefix.length),
        );
        return page ? dayInIndia(page.updated) : undefined;
    }
    if (path.startsWith(`${TEMPLATES_PATH}/`)) {
        return dayInIndia(TEMPLATES_UPDATED);
    }
    const day = PAGE_DAYS[path];
    if (!day) return undefined;
    // A hub changes when an entry under it goes live, not only its own words.
    const under =
        path === "/changelog"
            ? CHANGELOG_ENTRIES.filter((e) =>
                  isPublished(e.publishOn, now),
              ).map((e) => e.publishOn)
            : path === HELP_PATH
              ? helpArticles()
                    // An article waiting on a switch that is off isn't there.
                    .filter(
                        (a) =>
                            !a.feature ||
                            !resourcesContext(now).off?.includes(a.feature),
                    )
                    .map((a) => a.updated)
              : [];
    return dayInIndia([day, ...under].sort().at(-1) ?? day);
}

/** Every page the site serves, whatever the mode: a redirect may land on any. */
export const SERVED_PATHS: readonly string[] = indexedPaths("waitlist");

/**
 * What robots.txt keeps crawlers out of: the pricing draft and the link that
 * opens it (staff-only; noindex by header and meta too) and the site's own
 * API routes.
 *
 * Not the sign-up hand-off (`/welcome`): it says `noindex` itself, and a
 * crawler that is kept out never reads that, so the address could still be
 * listed bare from a link to it. Left open, the page is read and dropped.
 */
export const CRAWL_DISALLOWED = [
    "/api/",
    "/pricing/draft",
    "/pricing/preview",
    // The last build's snapshot of what it read (build-state.config.js).
    "/_build/",
];
