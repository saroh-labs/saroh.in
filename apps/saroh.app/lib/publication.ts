import { cache } from "react";

import type { LookId } from "@saroh/block-contract";
import type { JournalFeed, ModulePageStates } from "@saroh/site-blocks";

import { env } from "@/env";
import { pausedOriginOf, pausedTestOrigin } from "@/lib/domain-paused";
import { journalFeed } from "@/lib/journal-feed";
import { modulePageStatesOf } from "@/lib/module-pages";
import { dontCachePage } from "@/lib/page-cache/site-rules";
import { withRelay } from "@/lib/relay-headers";
import { safeRequestPath } from "@/lib/request-path";
import type { SiteHostKind } from "@/lib/site-host-mode";
import { classifySiteHost, normaliseSiteHost } from "@/lib/site-host-mode";
import type { SiteIcon } from "@/lib/site-icon";
import { siteIconOf } from "@/lib/site-icon";
import { SITE_RELAY_HEADER } from "@/lib/site-relay";
import type { TestReleaseInfo } from "@/lib/test-release";
import { getTestRelease, rootDomain } from "@/lib/test-release";
import { trimTrailingSlashes } from "@saroh/site-blocks/url-path";
import { serverApiUrl, serverReadSignal } from "./api-url";

/**
 * Public publication client for the multi-tenant renderer (S2-006).
 *
 * This talks ONLY to the PUBLIC read API (S2-005) on api.saroh.in — no auth,
 * no cookies, no org scoping. The single thing it can ever read back is a
 * site's CURRENT immutable {@link PublicationSnapshot}; by design the API
 * returns 404 for unpublished/unknown sites and NEVER exposes drafts. So a
 * `null` here means "nothing published" → the caller renders a clean 404 and
 * there is simply no draft data reachable from this app to render instead.
 *
 * Prisma / `@saroh/database` is intentionally NOT imported here (ESLint forbids
 * it in frontends).
 *
 * The section-content types USED to be a hand-typed local replica of the
 * contract, under a note asking the next person to remember to update it when
 * the server contract changed. They live in `@saroh/block-contract` now (#252),
 * which is neither Prisma nor forbidden — so the shapes a component draws have
 * one definition instead of three. #189 is what having three cost: a
 * per-section padding the editor honoured and this app ignored.
 *
 * What remains here is what this file was always actually about — fetching a
 * snapshot from the public read API.
 */

const API_URL = serverApiUrl();

/**
 * A single section as it appears in a publication snapshot. `content` is
 * deliberately `unknown`: it arrives as JSON, so the {@link SectionRenderer}
 * narrows it per `type` at the point of use. Unknown `type`s render nothing.
 */
export interface Section {
    type: string;
    contractVersion: number;
    content: unknown;
}

/** One page of a publication snapshot. */
export interface PublicationPage {
    path: string;
    title: string | null;
    isHome: boolean;
    sections: Section[];
    /**
     * A module page's kind (G14): `BOOK`, `SHOP`, `PRICES`, `JOURNAL` or
     * `CONTACT`. Absent on a free-form page and on every page published
     * before module pages (`lib/module-pages.ts`).
     */
    kind?: string;
    /**
     * The page's own Google title, Google text, share image and "Show on
     * Google" off (KTD-7). Only those set travel; absent, the site's stand.
     */
    seoTitle?: string | null;
    seoDescription?: string | null;
    shareImageUrl?: string | null;
    noindex?: boolean;
}

/**
 * The site-level fields a snapshot carries.
 *
 * Everything but `name`/`slug` is optional because publications are immutable
 * and go back to Stage 2: a row written before #188 and #189 simply has none of
 * these, and must keep rendering exactly as it does today rather than 404ing or
 * showing the word "undefined".
 */
export interface PublicationSite {
    name: string;
    slug: string;
    /** Search appearance (#188). Absent or null means "not set". */
    seoTitle?: string | null;
    seoDescription?: string | null;
    /** The share image a link preview uses (#188). */
    socialImageUrl?: string | null;
    /**
     * The site's own icon (DEC-124). Absent when it has none, and on every
     * snapshot published before icons. Pages don't read it from here: the
     * public read resolves the icon to show (this one, else the business
     * logo) and sends it beside the snapshot ({@link ResolvedSite.icon}).
     */
    icon?: { url: string; type?: string | null } | null;
    /**
     * The path segment this site's posts live under (#232) — `/blog` unless
     * the merchant chose another word. Absent on snapshots published before
     * posts could be published at all, which is why the reader below defaults.
     */
    postsPrefix?: string | null;
    /**
     * The same picture with its measurements (#220). Present on snapshots
     * published after this shipped; older ones carry only the URL above, and
     * the renderer reads whichever it finds.
     */
    socialImage?: {
        url: string;
        width?: number | null;
        height?: number | null;
    } | null;
    /**
     * The merchant's look, already resolved into `--site-*` custom properties
     * (#189).
     *
     * RESOLVED by the publisher, not by this app. Turning "clay" into an HSL
     * triple here would mean keeping a second copy of the palette in the
     * renderer, and a copy that drifts is how a merchant styles one thing and
     * publishes another. It also keeps the snapshot honest: this is the site as
     * it was served, so retuning a swatch later does not restyle work that is
     * already published.
     */
    styleVariables?: Record<string, string> | null;
    /**
     * The site's look (DEC-172): Folio, Quiet or Live. Absent is Classic,
     * which every snapshot published before looks is, and draws exactly as
     * it always did. The publisher has already made the colours in
     * `styleVariables` safe for it.
     */
    look?: LookId;
    /**
     * What the merchant wrote at the foot of their site (#202).
     *
     * Absent or null means they wrote nothing, and nothing renders — the site
     * simply ends. An empty band in the footer colour would be the interface
     * claiming a footer that does not exist.
     *
     * `value` is already SANITIZED: publish runs it through the same allowlist
     * as `richText.value` before the immutable write, so this app never sees
     * raw author input.
     */
    footer?: { format: "html" | "markdown"; value: string } | null;
    /**
     * The site's menu (#206), already RESOLVED by the publisher to labels and
     * paths over the pages in this snapshot. Absent or empty means no menu;
     * the header then shows the site name alone, as it always has. A module
     * page's entry carries its kind (G14), so the header can drop it while
     * its module is off (G15).
     */
    navigation?: { label: string; href: string; kind?: string }[] | null;
}

/**
 * The self-contained, immutable publication snapshot — the ONLY thing the
 * renderer draws from. Drafts are never part of this by design.
 */
export interface PublicationSnapshot {
    site: PublicationSite;
    pages: PublicationPage[];
    /**
     * Old page links that forward to a page of this publication (KTD-3).
     * Absent on a site with none, and on every snapshot before them.
     */
    redirects?: { from: string; to: string }[];
    publishedAt: string;
}

/** The public API wraps the snapshot alongside its publish timestamp. */
interface PublicSiteView {
    snapshot: PublicationSnapshot;
    publishedAt: string;
    /** Present since #232; the post routes ask for posts by it. */
    siteId?: string;
    /**
     * Whether each module page shows now (G15), read live beside the
     * snapshot. Present only when the snapshot holds a module page.
     */
    modules?: unknown;
    /** The icon to show (DEC-124); absent from an API that predates it. */
    icon?: unknown;
    /** The host the site is primarily served at; absent from an older API. */
    primaryHost?: unknown;
    /** True for a showcase business's site (DEC-284); absent otherwise. */
    noindex?: unknown;
}

/**
 * A resolved site: what to render, the id its posts hang off (#232), and
 * whether each of its module pages shows now (G15; null when it has none,
 * or from an API that predates them, and every page then shows).
 */
export interface ResolvedSite {
    snapshot: PublicationSnapshot;
    siteId: string | null;
    modules: ModulePageStates | null;
    /**
     * The icon the site shows (DEC-124): its own, else the business logo.
     * Null with neither, and the site then serves its plain tile
     * (`lib/site-icon.ts`).
     */
    icon: SiteIcon | null;
    /**
     * `test` on a test release's host (DEC-071, T5): the snapshot is the
     * release's frozen one, and nothing here takes a real order.
     */
    mode: SiteHostKind;
    /** The release a test host shows; null on a live host. */
    release: TestReleaseInfo | null;
    /**
     * The host the site is primarily served at: its verified custom domain
     * when it has one, else its Saroh address. Every page names it as
     * canonical, and a QR code's short link lands on it. Null or absent
     * when the API didn't say (an older API, a test release): the host
     * the request came on then stands.
     */
    primaryHost?: string | null;
    /**
     * A showcase business's site (DEC-284): every page says noindex, so
     * the team's seeded businesses never reach a search engine.
     */
    noindex?: boolean;
}

// ---------------------------------------------------------------------------
// Host → subdomain resolution
// ---------------------------------------------------------------------------

/**
 * Resolve an incoming host header to a platform subdomain.
 *
 * `demo.saroh.app` → `demo`; in development `demo.saroh.app.localhost` →
 * `demo`, because NEXT_PUBLIC_ROOT_DOMAIN is `saroh.app.localhost` there. We
 * strip the `.<ROOT_DOMAIN>` suffix when present. Any other host under a set
 * root (a merchant's own domain, the apex) has none: `shop.client.com` is
 * never the merchant whose address is `shop`. Only with no root domain set do
 * we fall back to the first DNS label. Returns null when there is no
 * meaningful subdomain to look up.
 */
export function subdomainFromHost(
    host: string | null | undefined,
): string | null {
    if (!host) return null;
    // Drop any port and lowercase.
    const hostname = host.split(":")[0]?.toLowerCase().trim();
    if (!hostname) return null;

    const root = env.NEXT_PUBLIC_ROOT_DOMAIN?.toLowerCase();
    if (root && hostname.endsWith(`.${root}`)) {
        const sub = hostname.slice(0, -1 * (root.length + 1));
        // `www` is not a tenant.
        if (!sub || sub === "www") return null;
        // Only the left-most label is the tenant subdomain.
        return sub.split(".")[0] ?? null;
    }
    if (root) return null;

    // No root domain to go by: use the first label if it looks like a
    // subdomain (host has more than one label), else there is no subdomain.
    const labels = hostname.split(".");
    if (labels.length <= 1) return null;
    const first = labels[0];
    if (!first || first === "www") return null;
    return first;
}

/** Whether a host is a merchant's own domain, looked up only by hostname. */
function isCustomDomain(hostname: string): boolean {
    const root = env.NEXT_PUBLIC_ROOT_DOMAIN?.toLowerCase();
    return Boolean(root) && hostname !== root && !hostname.endsWith(`.${root}`);
}

// ---------------------------------------------------------------------------
// Public client
// ---------------------------------------------------------------------------

/**
 * Fetch a site's CURRENT publication snapshot by platform subdomain.
 * Returns the typed snapshot, or `null` when the API answers 404
 * (unpublished/unknown site) or the request otherwise fails. Server-side,
 * uncached (`no-store`) so a fresh publish is reflected immediately.
 */
export async function getPublicationBySubdomain(
    subdomain: string,
): Promise<PublicationSnapshot | null> {
    let res: Response;
    try {
        res = await fetch(
            `${API_URL}/public/sites/by-subdomain/${encodeURIComponent(subdomain)}`,
            {
                cache: "no-store",
                headers: { accept: "application/json" },
                signal: serverReadSignal(),
            },
        );
    } catch {
        // Network/DNS error — treat as "not renderable" rather than throwing a
        // 500 at an anonymous visitor.
        return null;
    }

    // 404 (or anything non-OK) → no publication to render. Drafts are never
    // reachable here, so there is no fallback content by design.
    if (!res.ok) return null;

    const body = (await res.json()) as PublicSiteView | null;
    return body?.snapshot ?? null;
}

/**
 * Convenience: resolve an incoming host to its subdomain and fetch that
 * tenant's current publication snapshot. Returns `null` for hosts without a
 * resolvable subdomain or with no publication.
 */
export async function getPublicationForHost(
    host: string | null | undefined,
): Promise<PublicationSnapshot | null> {
    // Through the one resolution every page uses, so a test host shows its
    // release here too, and never the live site (DEC-071, R12).
    return (await getSiteForPage(host))?.snapshot ?? null;
}

/** A VERIFIED custom hostname's current publication, or null. */
export async function getPublicationByHostname(
    hostname: string,
): Promise<PublicationSnapshot | null> {
    let res: Response;
    try {
        res = await fetch(
            `${API_URL}/public/sites/by-hostname/${encodeURIComponent(hostname)}`,
            {
                cache: "no-store",
                headers: { accept: "application/json" },
                signal: serverReadSignal(),
            },
        );
    } catch {
        return null;
    }
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as PublicSiteView | null;
    return body?.snapshot ?? null;
}

// ---------------------------------------------------------------------------
// Snapshot navigation helpers
// ---------------------------------------------------------------------------

/** Normalize a request path for matching against page `path`s. */
function normalizePath(path: string): string {
    if (!path || path === "/") return "/";
    // Strip a trailing slash (but keep the leading one).
    const trimmed = trimTrailingSlashes(path);
    return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/** The home page of a snapshot: the `isHome` page, else the first page. */
export function findHomePage(
    snapshot: PublicationSnapshot,
): PublicationPage | null {
    return snapshot.pages.find((p) => p.isHome) ?? snapshot.pages.at(0) ?? null;
}

/**
 * Find the page whose `path` matches `requestPath`. `/` (or empty) resolves to
 * the home page. Matching is tolerant of a leading/trailing slash mismatch.
 */
export function findPageByPath(
    snapshot: PublicationSnapshot,
    requestPath: string,
): PublicationPage | null {
    const wanted = normalizePath(requestPath);
    if (wanted === "/") return findHomePage(snapshot);
    return snapshot.pages.find((p) => normalizePath(p.path) === wanted) ?? null;
}

/**
 * Where an old page link forwards (KTD-3), or null.
 *
 * A live page at the path always wins. The target is a path on this site:
 * one that could leave it (`//evil.com`, a full URL) or points back at
 * itself is ignored, and the visitor gets the 404 they would have.
 */
export function findRedirect(
    snapshot: PublicationSnapshot,
    requestPath: string,
): string | null {
    const wanted = normalizePath(requestPath);
    if (wanted === "/" || findPageByPath(snapshot, wanted)) return null;
    const redirects = Array.isArray(snapshot.redirects)
        ? snapshot.redirects
        : [];
    const to = redirects.find(
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- a snapshot is stored JSON
        (r) => typeof r?.from === "string" && normalizePath(r.from) === wanted,
    )?.to;
    if (typeof to !== "string" || safeRequestPath(to) !== to) return null;
    return normalizePath(to) === wanted ? null : to;
}

/** `path` with the query a visitor asked with, so `?ref=ig` survives a forward. */
export function withQuery(
    path: string,
    searchParams: Record<string, string | string[] | undefined>,
): string {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(searchParams)) {
        for (const one of [value].flat()) {
            if (one !== undefined) query.append(key, one);
        }
    }
    const search = query.toString();
    return search ? `${path}?${search}` : path;
}

/**
 * A page's head (KTD-7): its own Google title, text and share image, each
 * else the site's; `title` is undefined when the page wrote none, so the
 * caller keeps its own fallback. "Show on Google" off is a robots noindex.
 */
export function pageHead(page: PublicationPage, site: PublicationSite) {
    // An empty string is "not written", the same as none.
    const own = (text: string | null | undefined) =>
        text?.trim() ? text.trim() : undefined;
    const image = own(page.shareImageUrl);
    return {
        title: own(page.seoTitle),
        description: own(page.seoDescription) ?? own(site.seoDescription),
        images: image ? [image] : shareImages(site),
        robots: page.noindex ? { index: false, follow: true } : undefined,
    };
}

/** Whether a page set any head field of its own. */
export function hasOwnHead(page: PublicationPage): boolean {
    return (
        page.noindex === true ||
        [page.seoTitle, page.seoDescription, page.shareImageUrl].some((text) =>
            Boolean(text?.trim()),
        )
    );
}

// ---------------------------------------------------------------------------
// Share image
// ---------------------------------------------------------------------------

/** What Next's `openGraph.images` accepts: a bare URL, or one with its size. */
export type ShareImages = (
    string | { url: string; width: number; height: number }
)[];

/**
 * The share image as the platforms want it: with its width and height when
 * the snapshot knows them (#220). WhatsApp draws its large card only when
 * those are present; without them it shows a small square thumbnail, or
 * nothing. Older snapshots carry only `socialImageUrl`, so both are read.
 * `metadataBase` resolves a relative address against the site's own host.
 */
export function shareImages(site: {
    socialImageUrl?: string | null;
    socialImage?: {
        url: string;
        width?: number | null;
        height?: number | null;
    } | null;
}): ShareImages | undefined {
    const url = (site.socialImage?.url ?? site.socialImageUrl)?.trim();
    if (!url) return undefined;
    const { width, height } = site.socialImage ?? {};
    return width && height ? [{ url, width, height }] : [url];
}

// ---------------------------------------------------------------------------
// Draft previews (#198)
// ---------------------------------------------------------------------------

export type PreviewLookup =
    | {
          ok: true;
          snapshot: PublicationSnapshot;
          siteName: string;
          /**
           * The site's id, for the blocks that read its business's live data
           * (Visit us, G8). `null` from an API that predates it: those blocks
           * then draw nothing rather than guess.
           */
          siteId: string | null;
          /** ISO date-time after which the link stops working. */
          expiresAt: string;
          /**
           * Whether each module page shows now (G19), read live as the
           * live site reads it (G15), so the preview's menu and module
           * pages match what publishing would show. Null for a draft
           * without module pages, or from an API that predates it: every
           * page then shows, as before.
           */
          modules: ModulePageStates | null;
          /**
           * The icon publishing would show (DEC-124): the draft's own, else
           * the business logo; null for the plain tile.
           */
          icon: SiteIcon | null;
      }
    | { ok: false; reason: "expired" | "revoked" | "missing" };

/**
 * The draft behind a preview token, or why there is none.
 *
 * The api answers 410 with a `reason` once a link has expired or been taken
 * back, and the page says that in words — a reviewer who opens a dead link
 * deserves better than a 404. A token that never existed IS a 404, and the
 * two are kept apart on purpose: naming "revoked" for a guessed token would
 * confirm it once existed. Uncached, so a revoke is honoured on the very next
 * request and a fresh save is what the reviewer sees; `cache` is one answer
 * for the layout and the page within a request. A read that failed throws, to
 * the error boundary with its Try again: it never says a good link is dead.
 */
export const getPreviewByToken = cache(async function getPreviewByToken(
    token: string,
): Promise<PreviewLookup> {
    let res: Response;
    try {
        res = await fetch(
            `${API_URL}/public/sites/preview/${encodeURIComponent(token)}`,
            {
                cache: "no-store",
                headers: { accept: "application/json" },
                signal: serverReadSignal(),
            },
        );
    } catch {
        throw new Error("Preview read failed: no answer");
    }
    if (res.status === 410) {
        // The api's error envelope: { error: { message, details: { reason } } }.
        const body = (await res.json().catch(() => null)) as {
            error?: { details?: { reason?: string } };
        } | null;
        return {
            ok: false,
            reason:
                body?.error?.details?.reason === "revoked"
                    ? "revoked"
                    : "expired",
        };
    }
    if (res.status === 404) return { ok: false, reason: "missing" };
    if (!res.ok) throw new Error(`Preview read failed: ${res.status}`);
    const body = (await res.json().catch(() => null)) as {
        snapshot?: PublicationSnapshot;
        site?: { name?: string };
        siteId?: string;
        expiresAt?: string;
        modules?: unknown;
        icon?: unknown;
    } | null;
    if (!body?.snapshot || !body.expiresAt) {
        throw new Error("Preview read failed: not a preview");
    }
    return {
        ok: true,
        snapshot: body.snapshot,
        siteName: body.site?.name ?? body.snapshot.site.name,
        siteId: body.siteId ?? null,
        expiresAt: body.expiresAt,
        modules: modulePageStatesOf(body.modules),
        icon: siteIconOf(body.icon),
    };
});

/**
 * One post as a preview shows it (#236).
 *
 * A preview shows the DRAFT of every post, including ones never published, so
 * two fields differ from the live shape: `publishedAt` is null for a post that
 * has never gone live, and `live` says whether the public is being served it.
 * `content` is sanitized by the api on the way out, on the same boundary and
 * through the same allowlist publish uses.
 */
export interface PreviewPost {
    title: string;
    slug: string;
    excerpt?: string | null;
    content: string;
    image?: string | null;
    featured?: boolean;
    category?: { name: string; slug: string } | null;
    author?: string | null;
    publishedAt: string | null;
    updatedAt: string;
    live: boolean;
}

/**
 * The draft's posts behind a token, newest first, or null when the read
 * failed: "we don't know" isn't "none". One read for the menu and the page.
 */
export const getPreviewPosts = cache(async function getPreviewPosts(
    token: string,
): Promise<PreviewPost[] | null> {
    // Typed as nullable rows on purpose: this is a wire boundary, and a row
    // without a slug is dropped rather than rendered as a broken link — the
    // same rule the live index applies.
    let body: { posts?: (PreviewPost | null)[] } | null;
    try {
        body = await previewJson(token, "posts");
    } catch {
        return null;
    }
    return (body?.posts ?? []).filter((post): post is PreviewPost =>
        Boolean(post?.slug),
    );
});

/**
 * One post from the draft by slug, or null when this site has no such post. A
 * read that failed throws, to the error boundary, as the live post's does.
 */
export async function getPreviewPost(
    token: string,
    slug: string,
): Promise<PreviewPost | null> {
    const post = await previewJson<PreviewPost>(
        token,
        `posts/${encodeURIComponent(slug)}`,
    );
    return post?.slug ? post : null;
}

/**
 * One read under a preview token. Uncached, like every other preview read, so
 * a revoke is honoured on the very next request and a fresh save is what the
 * reviewer sees. A dead or unknown token yields null here; the LAYOUT is what
 * explains an expired or revoked link, and a page under it renders nothing
 * rather than a second, contradictory message. Anything else throws.
 */
async function previewJson<T>(
    token: string,
    suffix: string,
): Promise<T | null> {
    let res: Response;
    try {
        res = await fetch(
            `${API_URL}/public/sites/preview/${encodeURIComponent(token)}/${suffix}`,
            {
                cache: "no-store",
                headers: { accept: "application/json" },
                signal: serverReadSignal(),
            },
        );
    } catch {
        throw new Error("Preview read failed: no answer");
    }
    if (res.status === 404 || res.status === 410) return null;
    const body = res.ok
        ? ((await res.json().catch(() => null)) as T | null)
        : null;
    if (body === null) throw new Error(`Preview read failed: ${res.status}`);
    return body;
}

// ---------------------------------------------------------------------------
// Posts (#232)
// ---------------------------------------------------------------------------

/** What a post's publication snapshot holds. */
export interface PublishedPost {
    title: string;
    slug: string;
    excerpt?: string | null;
    /** Sanitized at publish, like richText and the footer. */
    content: string;
    image?: string | null;
    /** The cover's description (U17a); absent on posts published before. */
    imageAlt?: string | null;
    /** The post's own Google title, Google text and share image (U17a). */
    seoTitle?: string | null;
    seoDescription?: string | null;
    shareImageUrl?: string | null;
    featured?: boolean;
    category?: { name: string; slug: string } | null;
    author?: string | null;
    publishedAt: string;
}

interface PostSnapshot {
    post: PublishedPost;
    path: string;
    publishedAt: string;
}

/** Where a site's posts live. `blog` unless the merchant chose otherwise. */
export const DEFAULT_POSTS_PREFIX = "blog";

export function postsPrefix(snapshot: PublicationSnapshot): string {
    const value = snapshot.site.postsPrefix?.trim();
    // An empty string means "not chosen", same as absent — so this is not a
    // nullish fallback: "" must fall through to the default too.
    return value === undefined || value === "" ? DEFAULT_POSTS_PREFIX : value;
}

/**
 * A site's live posts, newest first, or null when the read failed: "We don't
 * know" isn't "none", and a page drawn from it is never kept.
 *
 * Reads the api's public post index, which serves each post's CURRENT
 * publication and nothing else — so a draft, an edited-but-unpublished post,
 * or one taken down is structurally unreachable here, exactly as with pages.
 * `cache` is one read for the menu and the page within a request.
 */
export const readPublishedPosts = cache(async function readPublishedPosts(
    siteId: string,
): Promise<PublishedPost[] | null> {
    let res: Response;
    try {
        res = await fetch(`${API_URL}/public/sites/${siteId}/posts`, {
            cache: "no-store",
            // The API limits each visitor (02 W6): name them, not this server.
            headers: await withRelay({ accept: "application/json" }),
            signal: serverReadSignal(),
        });
    } catch {
        dontCachePage("posts unavailable");
        return null;
    }
    const body = res.ok
        ? ((await res.json().catch(() => null)) as {
              posts?: PostSnapshot[];
          } | null)
        : null;
    if (!Array.isArray(body?.posts)) {
        dontCachePage("posts unavailable");
        return null;
    }
    // The api is typed, but this is a wire boundary: a row without a post, or
    // a post without a slug, is dropped rather than rendered as a broken link.
    return body.posts
        .map((row) => (row as Partial<PostSnapshot> | null)?.post)
        .filter((post): post is PublishedPost => Boolean(post?.slug));
});

/** The same where a failed read may read as none: the sitemap. */
export async function getPublishedPosts(
    siteId: string,
): Promise<PublishedPost[]> {
    return (await readPublishedPosts(siteId)) ?? [];
}

/**
 * The Journal block's posts for a live page (G10), or undefined when the page
 * has no Journal. The same read as the posts index above, linked under the
 * same prefix; with no site id there are no posts, and the block draws none.
 */
export function getJournalFeed(
    sections: readonly { type: string }[],
    snapshot: PublicationSnapshot,
    siteId: string | null,
): Promise<JournalFeed | undefined> {
    return journalFeed(sections, `/${postsPrefix(snapshot)}`, () =>
        siteId ? readPublishedPosts(siteId) : Promise.resolve([]),
    );
}

/**
 * The same behind a preview token: the draft's posts, drafts included, as the
 * preview's own index shows them (#236), linked inside the preview.
 */
export function getPreviewJournalFeed(
    sections: readonly { type: string }[],
    snapshot: PublicationSnapshot,
    token: string,
): Promise<JournalFeed | undefined> {
    return journalFeed(
        sections,
        `/preview/${encodeURIComponent(token)}/${postsPrefix(snapshot)}`,
        () => getPreviewPosts(token),
    );
}

/**
 * One live post by slug, or null when it is not live. A read that failed
 * throws, to the site's error boundary with its Try again: "not found" would
 * tell a reader, and a crawler, that a live post has gone. `cache` is one read
 * for the page and its metadata within a request.
 */
export const getPublishedPost = cache(async function getPublishedPost(
    siteId: string,
    slug: string,
): Promise<PublishedPost | null> {
    const failed = (why: string): Error => {
        dontCachePage("post unavailable");
        return new Error(`Post read failed: ${why}`);
    };
    let res: Response;
    try {
        res = await fetch(
            `${API_URL}/public/sites/${siteId}/posts/${encodeURIComponent(slug)}`,
            {
                cache: "no-store",
                headers: await withRelay({ accept: "application/json" }),
                signal: serverReadSignal(),
            },
        );
    } catch {
        throw failed("no answer");
    }
    if (res.status === 404) return null;
    if (!res.ok) throw failed(String(res.status));
    const body = (await res.json().catch(() => null)) as {
        snapshot?: PostSnapshot;
    } | null;
    // A 200 with no post is a bad answer, not a post that has gone.
    if (!body?.snapshot?.post) throw failed("not a post");
    return body.snapshot.post;
});

/**
 * A host resolved to its snapshot AND its site id (#232).
 *
 * `getPublicationForHost` answers "what do I render", which is all a page
 * needs. A post route needs one thing more — which site's posts to ask for —
 * and repeating the subdomain-or-custom-hostname resolution in every post
 * route to get it would be three copies of the rule that decides what a host
 * means.
 *
 * One request, one answer: the layout, the page and their metadata share one
 * read through `cache`, whichever spelling of the host each has. A signal on a
 * `fetch` turns off Next's dedupe, so without this a blip could answer one and
 * not the other.
 */
export async function getSiteForHost(
    host: string | null | undefined,
): Promise<ResolvedSite | null> {
    const hostname = normaliseSiteHost(host ?? "");
    return hostname ? siteForHostname(hostname) : null;
}

const siteForHostname = cache(async function siteForHostname(
    hostname: string,
): Promise<ResolvedSite | null> {
    /*
     * A test release's host (DEC-071, T5) shows that release, read with the
     * token its link left, and nothing else: never the live site, whatever
     * the lookup answers (R12). The live reads below are never asked about
     * a test host.
     */
    const shaped = classifySiteHost(hostname, rootDomain());
    if (shaped.mode === "test") {
        const found = await getTestRelease(shaped.host);
        if (!found.ok) return null;
        return {
            snapshot: found.snapshot as PublicationSnapshot,
            siteId: found.siteId,
            modules: found.modules,
            icon: found.icon,
            mode: "test",
            release: found.release,
        };
    }

    if (isCustomDomain(hostname)) {
        const found = await fetchHostnameView(hostname);
        // Nothing here, a domain its plan has paused (DEC-139) and a failed
        // read all show no site: never that of whoever holds its first label
        // as an address.
        return found && "site" in found ? found.site : null;
    }
    const subdomain = subdomainFromHost(hostname);
    if (!subdomain) return null;
    return fetchSiteView(`by-subdomain/${encodeURIComponent(subdomain)}`);
});

/** Whether a site read in this request has failed. One box per request. */
const siteReads = cache(() => ({ failed: false }));

/**
 * Whether a host with no live site got there because a read failed rather
 * than because the API said nothing is here. Asked only on that miss, as
 * `getMovedTo` is: the layout then throws to the site's error page with its
 * Try again, not "there's no website at this address", to a visitor or a
 * crawler, for what was an API restart. Never asked for a test host, whose
 * release says why itself.
 */
export async function siteReadFailed(
    host: string | null | undefined,
): Promise<boolean> {
    // `getSiteForHost` has already seen this request's read fail: don't wait
    // on two more to be told.
    if (siteReads().failed) return true;
    const hostname = normaliseSiteHost(host ?? "");
    if (!hostname) return false;
    const subdomain = subdomainFromHost(hostname);
    const read = isCustomDomain(hostname)
        ? `by-hostname/${encodeURIComponent(hostname)}`
        : subdomain && `by-subdomain/${encodeURIComponent(subdomain)}`;
    if (!read) return false;
    try {
        const res = await fetch(`${API_URL}/public/sites/${read}`, {
            cache: "no-store",
            headers: { accept: "application/json" },
            signal: serverReadSignal(),
        });
        return res.status !== 404;
    } catch {
        return true;
    }
}

/**
 * The site a page draws: {@link getSiteForHost}, where null is only ever the
 * API saying nothing is here. A failed read throws, to the site's error page
 * with its Try again, so a page's `notFound()` is never a 404 for a live site
 * on an API blip. The layout's own check doesn't cover this: moving between
 * pages renders the page without its layout. Not for a test host, whose
 * release says why itself.
 */
export async function getSiteForPage(
    host: string | null | undefined,
): Promise<ResolvedSite | null> {
    const site = await getSiteForHost(host);
    if (
        !site &&
        classifySiteHost(host ?? "", rootDomain()).mode !== "test" &&
        (await siteReadFailed(host))
    ) {
        throw new Error("Site read failed");
    }
    return site;
}

/** One public site read, returning the snapshot and the site id together. */
async function fetchSiteView(suffix: string): Promise<ResolvedSite | null> {
    let res: Response;
    try {
        res = await fetch(`${API_URL}/public/sites/${suffix}`, {
            cache: "no-store",
            headers: { accept: "application/json" },
            signal: serverReadSignal(),
        });
    } catch {
        siteReads().failed = true;
        return null;
    }
    if (res.status === 404) return null;
    const site = res.ok ? siteViewOf(await res.json().catch(() => null)) : null;
    if (!site) siteReads().failed = true;
    return site;
}

/**
 * What a custom hostname's read answered: its site, where a paused domain
 * sends visitors, or nothing.
 *
 *   GET /public/sites/by-hostname/:hostname
 *     200 → the site's current publication
 *     404 → nothing here; with `details.reason: "domain-paused"` and
 *           `details.to`, the site's Saroh address (DEC-139)
 *
 * `cache`: the site read and the layout's paused check are one answer.
 */
const fetchHostnameView = cache(async function fetchHostnameView(
    hostname: string,
): Promise<{ site: ResolvedSite } | { pausedTo: string } | null> {
    let res: Response;
    try {
        res = await fetch(
            `${API_URL}/public/sites/by-hostname/${encodeURIComponent(hostname)}`,
            {
                cache: "no-store",
                headers: { accept: "application/json" },
                signal: serverReadSignal(),
            },
        );
    } catch {
        siteReads().failed = true;
        return null;
    }
    if (res.status === 404) {
        const to = pausedOriginOf(
            await res.json().catch(() => null),
            hostname,
            rootDomain(),
        );
        return to ? { pausedTo: to } : null;
    }
    const site = res.ok ? siteViewOf(await res.json().catch(() => null)) : null;
    if (!site) siteReads().failed = true;
    return site ? { site } : null;
});

/** A public site read's body as a resolved site, or null when it isn't one. */
function siteViewOf(raw: unknown): ResolvedSite | null {
    const body = raw as PublicSiteView | null;
    if (!body?.snapshot) return null;
    return {
        snapshot: body.snapshot,
        siteId: body.siteId ?? null,
        modules: modulePageStatesOf(body.modules),
        icon: siteIconOf(body.icon),
        mode: "live",
        release: null,
        primaryHost: hostOrNull(body.primaryHost),
        noindex: body.noindex === true,
    };
}

/** A bare host name ("ryeandco.example"), lower-cased, or null. */
export function hostOrNull(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const host = value.trim().toLowerCase();
    return /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(
        host,
    )
        ? host
        : null;
}

/**
 * The origin a site's pages belong to: its primary host over https, else
 * the host the request came on. Local development serves plain names under
 * `.localhost` over https too (portless).
 */
export function siteOriginFor(
    site: Pick<ResolvedSite, "primaryHost"> | null | undefined,
    requestHost: string,
): string {
    return `https://${site?.primaryHost ?? requestHost}`;
}

// ---------------------------------------------------------------------------
// A domain its plan has paused (DEC-139)
// ---------------------------------------------------------------------------

/**
 * Where a paused domain sends its visitors, as an origin
 * (`https://yourshop.saroh.app`), or null when `host` isn't one.
 *
 * A business's own domain stops showing its site 3 days after its plan
 * stopped including one, and the API then names the site's Saroh address
 * (`lib/domain-paused.ts`). The domain stays connected, so the same read
 * serves the site again the moment the plan includes a domain.
 *
 * Asked only when a host shows nothing, as `getMovedTo` is, so a live site
 * never pays for it. Only a custom hostname can be paused: a Saroh address
 * is never asked about. The domain's test host (`test.<domain>`) follows
 * it, to the Saroh address's own test host.
 */
export async function getDomainPausedTo(
    host: string | null | undefined,
): Promise<string | null> {
    const hostname = host?.split(":")[0]?.toLowerCase().trim();
    if (!hostname) return null;
    const root = rootDomain();
    const shaped = classifySiteHost(hostname, root);
    if (shaped.lookup?.by !== "hostname") return null;
    const found = await fetchHostnameView(shaped.lookup.hostname);
    if (!found || !("pausedTo" in found)) return null;
    return shaped.mode === "test"
        ? pausedTestOrigin(found.pausedTo, root)
        : found.pausedTo;
}

// ---------------------------------------------------------------------------
// An old address that forwards (DEC-069, plan L3)
// ---------------------------------------------------------------------------

/**
 * The platform address a host names, when it can be an old one: the single
 * label before `.<ROOT_DOMAIN>` (`rye` in `rye.saroh.app`). Null for the
 * apex, `www`, a deeper name and every custom hostname: only a platform
 * address is ever changed and held (a custom domain is the merchant's own,
 * and nothing forwards from one).
 *
 * Null for a test host too (DEC-071): `test--rye` names a release of the
 * site at `rye`, never an old address, so it is never asked about.
 */
export function movedAddressOf(host: string | null | undefined): string | null {
    const hostname = host?.split(":")[0]?.toLowerCase().trim();
    const root = env.NEXT_PUBLIC_ROOT_DOMAIN?.toLowerCase();
    if (!hostname || !root || !hostname.endsWith(`.${root}`)) return null;
    if (classifySiteHost(hostname, root).mode === "test") return null;
    const address = hostname.slice(0, -1 * (root.length + 1));
    if (!address || address === "www" || address.includes(".")) return null;
    return address;
}

/**
 * Where an old web address forwards now, as an origin
 * (`https://rye-bakery.saroh.app`), or null.
 *
 *   GET /public/sites/moved/:address   → { to }
 *
 * Asked only when a host has no live site (KTD-5), so a live site never pays
 * for it. The API answers while the address's 90 days of forwarding last and
 * 404s otherwise. Null on that 404, on any other failure, and for an answer
 * that isn't an http(s) origin on another host: the page then 404s as it
 * always did, and never throws at a visitor.
 *
 * `relay` is the signed visitor relay (ADR-011, `lib/site-relay.ts`), so the
 * API's per-visitor limit counts the visitor rather than this server;
 * without one the read goes unsigned.
 */
export const getMovedTo = cache(async function getMovedTo(
    host: string | null | undefined,
    relay?: string | null,
): Promise<string | null> {
    const address = movedAddressOf(host);
    if (!address) return null;
    const sent: Record<string, string> = { accept: "application/json" };
    if (relay) sent[SITE_RELAY_HEADER] = relay;
    try {
        const res = await fetch(
            `${API_URL}/public/sites/moved/${encodeURIComponent(address)}`,
            { cache: "no-store", headers: sent, signal: serverReadSignal() },
        );
        if (!res.ok) return null;
        const body = (await res.json().catch(() => null)) as {
            to?: unknown;
        } | null;
        if (typeof body?.to !== "string") return null;
        const to = new URL(body.to);
        if (to.protocol !== "https:" && to.protocol !== "http:") return null;
        // Never forward a host to itself.
        if (to.hostname === host?.split(":")[0]?.toLowerCase().trim()) {
            return null;
        }
        return to.origin;
    } catch {
        return null;
    }
});
