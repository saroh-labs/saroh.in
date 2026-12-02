import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
    Optional,
    ServiceUnavailableException,
} from "@nestjs/common";
import { firstPhotoOf } from "@saroh/block-contract";
import type { PageKind } from "@saroh/database";
import {
    getSectionContract,
    parseSectionContent,
    Prisma,
    prisma,
    repeatedAnchor,
} from "@saroh/database";
import type { LookId } from "@saroh/templates";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { publishCheckFlags } from "./publish-checks";

import type { OrganizationContext } from "../../common/types/organization-context";
import { ActivationEvents } from "../analytics/activation-events";
import { EntitlementService } from "../billing/entitlement.service";
import { keptPostsOnSite } from "../content/post-paused";
import { parsePostsPrefix } from "../content/posts-prefix";
import { MediaService } from "../media/media.service";
import {
    checkoutReadiness,
    readinessMessage,
} from "../orders/checkout-readiness";
import { SITE_ONLINE_ORGANIZATION } from "../organizations/organization-lifecycle.policy";
import {
    allows,
    authorize,
    ROLE_DENIED,
} from "../organizations/organization-policy";
import type { ChangeVerdict, UnitApproval } from "./change-approvals";
import {
    APPROVAL_OFF_MESSAGE,
    editorsOf,
    heldForApproval,
    namesOf,
    personName,
    readUnitVerdicts,
    recordUnitVerdicts,
    unitApprovals,
} from "./change-approvals";
import type {
    ChangeGroup,
    ChangeStamp,
    ChangeStamps,
    ChangeUnit,
} from "./change-units";
import {
    carryStamps,
    changeUnits,
    groupByPerson,
    leaveOutOf,
    readDraftEditors,
} from "./change-units";
import { domainPausedHere } from "./domain-paused";
import { stampDraftEditors } from "./draft-editors";
import type {
    CreateApprovalDto,
    CreateCommentDto,
    CreatePageDto,
    CreateSiteFromTemplateDto,
    UpdateDraftSectionsDto,
    UpdatePageDto,
    UpdateSiteSettingsDto,
} from "./dto";
import { lockSite, putLive, readReviewStanding } from "./live-pointer";
import {
    createModulePage,
    PAGE_HEAD_SELECT,
    PAGE_VIEW_SELECT,
} from "./module-page-create";
import type { PublicModulePageStates } from "./module-pages";
import {
    addableModulePageKinds,
    packsBlockOffered,
    publicModulePageStates,
} from "./module-pages";
import type { ModulePageKind } from "./page-kinds";
import { isModulePageKind, MODULE_PAGE_DEFAULTS } from "./page-kinds";
import { starterSections } from "./page-starters";
import { pageUpdatedAt, pageUpdatedSelect } from "./page-updated";
import type { SiteChangeKind } from "./pending-changes";
import {
    pageHead,
    pagePathResolver,
    pendingSiteChanges,
    toPendingPages,
    toPublishableSection,
} from "./pending-changes";
import { primaryHostOf } from "./primary-host";
import { assertGridRefsOwned, productGridFlags } from "./product-grid-checks";
import type { Renderability } from "./publication-renderability";
import { checkRenderability } from "./publication-renderability";
import {
    approvalApplies,
    approvalRequired,
    assertOverrideAllowed,
    changesAwaitApproval,
    isOwner,
    setPublishNeedsApproval,
} from "./publish-approval";
import {
    frozenPages,
    isOnFrozenPage,
    releaseUnderReview,
} from "./release-under-review";
import { queueReviewAlert } from "./review-alert-queue";
import { liveReviewSnapshot } from "./review-live";
import type { ReviewRoute } from "./review-route";
import { draftFingerprint } from "./review-route";
import { sanitizeRichHtml, sanitizeSectionContent } from "./sanitize";
import type { SellsFromView } from "./sells-from";
import {
    assertSellsFromChoice,
    commerceOpen,
    effectiveStorefront,
    isShopPath,
    sellsFromChoices,
    sellsFromView,
    shopRolloutOn,
} from "./sells-from";
import { awaitsSellsFrom, shopCouldServe } from "./sells-from-awaiting";
import {
    assertPageInSite,
    assertPathIsFree,
    assertSiteInOrg,
    getOrCreateDraftVersion,
    reviewerScope,
    suggestFreePath,
} from "./site-access";
import type { SiteDefaults } from "./site-address";
import { siteDefaults } from "./site-address";
import type { CreatedSite } from "./site-create";
import {
    newSectionKey,
    planSiteFromTemplate,
    writeSiteFromTemplate,
} from "./site-create";
import type { Flag, FlagType } from "./site-flags";
import {
    ADDRESS_MISSING_MESSAGE,
    checkAddress,
    checkShop,
    checkSite,
    FLAGS_AWAITING_NAVIGATION,
    hasOwnerNote,
    OWNER_NOTE_MESSAGE,
} from "./site-flags";
import type { SiteFooter } from "./site-footer";
import { footerAfterUpdate, parseSiteFooter } from "./site-footer";
import {
    isTestShapedHost,
    siteHostMode,
    siteRootDomain,
} from "./site-host-mode";
import type { PublicSiteIcon, SiteIconView } from "./site-icon";
import {
    DRAFT_ICON_SELECT,
    draftIcon,
    publicSiteIcon,
    siteIconView,
} from "./site-icon";
import { assertLookAllowed, looksRolloutOn, snapshotLook } from "./site-looks";
import type { SiteNavigation } from "./site-navigation";
import {
    parseSiteNavigation,
    resolveSiteNavigation,
    withInPageNavigation,
} from "./site-navigation";
import { siteCardExtras } from "./site-overview";
import { snapshotRedirects } from "./site-redirects";
import { dropRedirectsAt, followPageMove } from "./site-redirects.service";
import type { SiteStyle, SiteStyleOptions } from "./site-style";
import {
    parseSiteStyle,
    siteStyleOptions,
    siteStyleVariables,
} from "./site-style";
import type { SiteStyleAccess } from "./site-style-free";
import { assertStyleChoicesAllowed, siteStyleAccess } from "./site-style-free";
import {
    assertSiteLookOffered,
    recordedTemplate,
    templateColourways,
} from "./site-style-offer";
import type { SiteTemplateRecord } from "./site-template-record";
import {
    publicationTemplate,
    siteTemplate,
    templateFooterLine,
    templateFormerFooterLines,
} from "./site-template-record";
import { liveTeamSnapshot } from "./team-live";
import { websiteAreaOn } from "./website-area-switch";

/** A site's live posts a public read lists, newest first (02 W6). */
export const PUBLIC_POSTS_LISTED = 1000;

/**
 * Take the key a section claims, unless something earlier in the list already
 * claimed it. Keys are unique per page version, so two sections arriving with
 * the same one would fail the save outright; the duplicate gets a fresh
 * identity instead of taking down the request.
 */
function claimKey(seen: Set<string>, claimed: string | undefined): string {
    const key =
        claimed !== undefined && !seen.has(claimed) ? claimed : newSectionKey();
    seen.add(key);
    return key;
}

export type { CreatedSite };

/** A reviewer's note as the Review tab shows it. */
export interface CommentView {
    id: string;
    /** Null once the page it was left on has been deleted (#277). */
    pageId: string | null;
    pageTitle: string | null;
    /** Null on a note about a post (DEC-200 U8). */
    sectionKey: string | null;
    /** The post a note is about; null once that post is deleted. */
    postId: string | null;
    /** The post's title, live while it exists; null on a page's note. */
    postTitle: string | null;
    body: string;
    resolvedAt: Date | null;
    createdAt: Date;
    author: { id: string; name: string };
    /** The section this was about is no longer on the page. */
    orphaned: boolean;
    /**
     * The caller may still edit or delete it (R13): theirs, open, written
     * after the latest approval of its target, on a release still open.
     */
    editable: boolean;
    /** The caller wrote it (DEC-200, U4): "You", and the locked line. */
    mine: boolean;
}

/** Why a note can't be changed, worded for the person trying (R13). */
const NOTE_APPROVED_MESSAGE =
    "This was part of an approved review, so it's kept as it was.";
const NOTE_SETTLED_MESSAGE =
    "This note has been settled, so it's kept as it was.";
const NOTE_NOT_YOURS_MESSAGE =
    "Only the person who wrote a note can change or delete it.";
const NOTE_GONE_MESSAGE = "That note isn't there any more.";

/** The site's review state — the latest verdict plus what is still open. */
export interface ReviewState {
    /**
     * The test release this is the review of (T8), or null for the draft's.
     * The two are kept apart: verdicts and notes on one never read on the
     * other.
     */
    testRelease: { id: string; number: number; name: string } | null;
    openNotes: number;
    /** A review has been asked for and nobody has answered it yet (#278). */
    pending: boolean;
    /**
     * The newest approval was of a different draft than the one that would go
     * live now — someone approved, then the work carried on (#278).
     */
    approvalIsStale: boolean;
    /**
     * The latest event of any kind — a reviewer's verdict, or a BYPASSED row
     * publish wrote (#199). What the badge shows.
     */
    latestApproval: {
        outcome: string;
        at: Date;
        by: string;
        /** What a change request asked for (UX-043); null otherwise. */
        reason: string | null;
    } | null;
    /**
     * True while a reviewer's most recent VERDICT is CHANGES_REQUESTED and no
     * approval has followed it (#199). Publishing then still succeeds, and is
     * recorded as a bypass. A site nobody asked to review is not outstanding —
     * it is unreviewed, which is the normal state and must not nag.
     */
    outstanding: boolean;
    /**
     * The open request is the caller's own (UX-068): the workspace hides
     * Approve and Ask for changes from them — approving your own request is
     * not a second pair of eyes, and would not settle it anyway.
     */
    askedByYou: boolean;
    /**
     * How many of the site's pages the caller has opened since their latest
     * verdict on the draft, of how many it has now (DEC-200, U9): "You've
     * read 3 of 4 pages". Null on a test release's review.
     */
    pagesRead: { read: number; total: number } | null;
    /**
     * The newest request for a review, open or not (DEC-200, U4): who asked
     * and when, for "Asha asked you to review". Null when nobody ever has.
     */
    request: { by: string; at: Date } | null;
    /** The caller's own latest verdict on the draft; null on a release. */
    yourVerdict: { outcome: string; at: Date } | null;
    /**
     * The caller's notes settled since they last spoke (their newest note
     * or verdict), for a Reviewer coming back. Null when none, on a
     * release, or for someone who settles notes themselves.
     */
    settledForYou: { count: number; at: Date } | null;
}

/** A page as returned by the page endpoints and by getSite. */
export interface PageView {
    id: string;
    path: string;
    title: string;
    isHome: boolean;
    /** Hidden pages stay in the draft and are omitted from the snapshot. */
    hidden: boolean;
    /** FREE, or the module page this is (G14). */
    kind: PageKind;
    /** "Show in menu" (G14). */
    inMenu: boolean;
    /** The page's own head (KTD-7); null falls back to the site's. */
    seoTitle: string | null;
    seoDescription: string | null;
    shareImageMediaId: string | null;
    shareImageUrl: string | null;
    /** "Show on Google" off. */
    noindex: boolean;
}

/** A section as returned by the draft-editing endpoints. */
export interface DraftSectionView {
    id: string;
    type: string;
    contractVersion: number;
    order: number;
    content: unknown;
    /** Hidden sections stay in the draft and are omitted from the snapshot. */
    hidden: boolean;
    /**
     * Stable across saves. The editor MUST send this back for a section it did
     * not just create: it is what a reviewer's note is pinned to, and a save
     * that dropped it would silently detach every note on the page.
     */
    key: string;
}

/** A page's editable DRAFT version + its ordered sections. */
export interface PageDraftView {
    pageId: string;
    pageVersionId: string;
    status: "DRAFT";
    /**
     * Which edit of this draft these sections are (#285). The editor sends it
     * back when it saves; a save against a stale revision is a 409 rather than
     * a silent overwrite of whoever saved in between.
     */
    revision: number;
    sections: DraftSectionView[];
    /**
     * How many sections publishing the whole site would change (#190), as of
     * this save. Site-wide, not page-wide: the editor's top bar speaks for the
     * site, and a merchant who edited two pages wants one number.
     *
     * Returned from the SAVE rather than recomputed in the browser so there is
     * exactly one definition of the count. That leaves it a few seconds stale
     * while the merchant is mid-keystroke, which costs nothing: Publish is
     * disabled while the draft is dirty, so the number is only ever acted on
     * when it is current, and the autosave pill is what answers "is my work
     * safe" in the meantime.
     *
     * Null when the site has never been published — there is nothing to diff
     * against, and the button says "Publish site" rather than a count.
     */
    pendingSectionChanges: number | null;
    /**
     * Which site-level settings publishing would change (#282): search, share
     * image, style, menu, footer, page list. Null before the first publish.
     */
    pendingSiteChanges: SiteChangeKind[] | null;
    /**
     * How many things publishing would change, one per change unit (U7):
     * the number every surface shows. Null before the first publish.
     */
    pendingChanges: number | null;
}

/** What `GET …/sites/:siteId/changes` answers (change units, U7). */
/** Someone who may approve a change (DEC-226). */
export interface ChangeApprover {
    id: string;
    name: string;
    role: "REVIEWER" | "OWNER" | "ADMIN";
}

export interface SiteChangesView {
    siteId: string;
    /** When the version visitors see went live; null before the first. */
    livePublishedAt: Date | null;
    /** `units.length`; null before the first publish (nothing to diff). */
    count: number | null;
    units: (ChangeUnit & {
        /** Approved, asked about or waiting (DEC-226, U9), and by whom. */
        approval: {
            state: UnitApproval["state"];
            by?: { id: string; name: string | null };
            at?: string;
            reason?: string;
            /** An approval a later edit no longer matches. */
            voided: boolean;
            /** Who may approve it, for "Waiting for Kavya's approval". */
            approvers: ChangeApprover[];
        };
    })[];
    /**
     * "Publishing needs approval" applies (on, and the plan has it,
     * DEC-103): a teammate's change waiting goes out only once approved.
     */
    approvalRequired: boolean;
    /** By person, newest first; `userId` null is "Earlier changes". */
    groups: (ChangeGroup & { name: string | null; you: boolean })[];
    /** Posts not live yet: each has its own Publish post. */
    posts: { id: string; title: string; updatedAt: Date }[];
}

/** What a publish returns: the new immutable Publication + the live pointer. */
export interface PublishResult {
    publicationId: string;
    publishedAt: Date;
    currentPublicationId: string;
    /** True when this publish went past an outstanding change request (#199). */
    bypassed: boolean;
    /**
     * True when an owner published past "Publishing needs approval"
     * (DEC-071, KTD-11); `route` is then OVERRIDDEN.
     */
    overridden: boolean;
    /** Which route this publish took (#278). */
    route: ReviewRoute;
    /**
     * Changes left out with the ones asked because they need them (U8): a
     * new page's sections, a menu linking to a left-out page.
     */
    alsoLeftOut?: string[];
}

/**
 * What a Publication row's `snapshot` holds, and what a draft preview serves
 * (#198). Loose on purpose at this boundary: the renderer types it on its
 * side, and the shape is settled by `buildSnapshot`, not by this alias.
 */
export type SiteSnapshot = Record<string, unknown> & {
    site: Record<string, unknown> & { name: string; slug: string };
    pages: unknown[];
    publishedAt: string;
};

/** The public read contract: only the current, immutable Publication snapshot. */
export interface PublicSiteView {
    snapshot: unknown;
    publishedAt: Date;
    /**
     * The site this snapshot belongs to (#232). The renderer resolves a host
     * once and then asks for that site's posts by id, rather than every post
     * route repeating the subdomain-or-custom-hostname resolution.
     */
    siteId?: string;
    /**
     * The business the site belongs to. The site's image route
     * (`apps/saroh.app/lib/images/resize.ts`, #1043) resizes only photos
     * stored under it (`org/<organizationId>/…`), so a site's host can't
     * be used to serve another business's files. Not a secret: it is in
     * the address of every photo the site shows.
     */
    organizationId?: string;
    /**
     * Whether each module page in the snapshot shows now (G15): its module
     * on or off, read live beside the immutable snapshot. Present only when
     * the snapshot holds a module page, so a site without them reads as
     * before.
     */
    modules?: PublicModulePageStates;
    /**
     * The icon the site shows (DEC-124): its own from the snapshot, else the
     * business logo read live, else null, and the renderer draws a plain
     * tile with the site's initial. Resolved here so the renderer makes no
     * extra request.
     */
    icon?: PublicSiteIcon | null;
    /**
     * The host this site is primarily served at: its verified custom
     * domain when it has one, else its Saroh address
     * (`rye.saroh.app`). The same site answers on both; this is the one
     * the renderer names as canonical to search engines, and the one a QR
     * code's short link lands on, so a customer signed in there stays
     * signed in. Null when it has neither.
     */
    primaryHost?: string | null;
    /** A demo business (DEC-188): look, never book or pay. */
    demo?: true;
}

/**
 * Draft Site creation from a template + the org's business profile (S2-003).
 *
 * `createFromTemplate` atomically stands up a whole publishing property: the
 * {@link Site}, and for every page the template lays down, a {@link Page}, a
 * DRAFT {@link PageVersion}, and that version's ordered {@link Section} rows —
 * all inside ONE `prisma.$transaction`, so a failure anywhere leaves NO partial
 * site. Every CMS row carries `organizationId = ctx.organizationId`
 * (denormalized for tenant isolation); nothing is ever taken from a
 * client-supplied org. Section content is already contract-validated by
 * `instantiateTemplate`, so persistence is a straight write.
 */
/**
 * One past publish, as the version-history screens read it.
 *
 * `snapshot` is typed `unknown` rather than Prisma's JsonValue on purpose: the
 * inferred type cannot be named across the package boundary, and callers must
 * parse it against the section contract anyway rather than trusting its shape.
 */
/**
 * What this caller may do with this site (#275).
 *
 * Computed here with `can()`, and sent, so the app never mirrors
 * `organization-policy.ts`. A screen that decides for itself which buttons a
 * role gets is a second policy, and the two drift: today every website surface
 * renders Save, Restore, Create link and Connect to roles the API refuses, so
 * the first press is where a merchant learns they cannot.
 *
 * This is for rendering, never for enforcement — the API still authorizes every
 * call. A control that is absent because of this cannot be pressed; one that is
 * reached anyway is still refused.
 */
export interface SiteCapabilities {
    /** Load and write editable drafts: the editor's whole premise. */
    edit: boolean;
    /** Put the site, or a past version of it, in front of the public. */
    publish: boolean;
    /** Leave a note on a section. */
    comment: boolean;
    /** Record a verdict on the site. */
    approve: boolean;
    /** Change the site's name, search, style, menu and footer. */
    manageSettings: boolean;
    /** Claim or connect a domain. */
    manageDomain: boolean;
}

/**
 * A page as a REVIEWER reads it (#275): the sections, in order, with what they
 * say.
 *
 * Not the editor's draft. `getPageDraft` requires `section:write` and creates a
 * DRAFT version if the page has none — it is an authoring load, and a reviewer
 * is not authoring. This one requires `site:read`, writes nothing, and returns
 * what the sections contain so the same blocks the live site uses can draw
 * them.
 *
 * It carries each section's key because that is what a note is pinned to, and
 * a reviewer with no key has nothing to pin to.
 */
export interface ReviewablePage {
    sections: {
        key: string;
        type: string;
        contractVersion: number;
        /** A few words naming the section, for a list that has two heroes. */
        label: string | null;
        /** Hidden sections are shown, marked: they are part of the draft. */
        hidden: boolean;
        content: unknown;
    }[];
}

/** One site as the editor and settings screens read it. */
export interface SiteDetailView {
    /** Whether this caller may load and write editable drafts. */
    canEdit: boolean;
    /** Everything this caller may do here, decided by the policy (#275). */
    can: SiteCapabilities;
    /**
     * "Publishing needs approval" (DEC-071, R10): on, only an approved test
     * release goes live, unless an owner overrides.
     */
    publishNeedsApproval: boolean;
    /**
     * Whether this caller may go live past that setting, and turn it on or
     * off: an owner who can publish (KTD-11).
     */
    canOverride: boolean;
    id: string;
    name: string;
    slug: string;
    subdomain: string | null;
    currentPublicationId: string | null;
    seoTitle: string | null;
    seoDescription: string | null;
    socialImageUrl: string | null;
    socialImageWidth: number | null;
    socialImageHeight: number | null;
    socialImageBytes: number | null;
    /**
     * The site's own icon as saved, and the business logo that stands in
     * without one (DEC-124). Draft, like the share image.
     */
    icon: SiteIconView;
    /** Where this site's posts live (#232); null means the default. */
    postsPrefix: string | null;
    createdAt: Date;
    updatedAt: Date;
    currentPublication: { publishedAt: Date } | null;
    pages: {
        id: string;
        path: string;
        title: string;
        isHome: boolean;
        /** Hidden pages stay in the draft and never reach the snapshot (#197). */
        hidden: boolean;
        /** FREE, or the module page this is (G14). */
        kind: PageKind;
        /** "Show in menu" (G14). */
        inMenu: boolean;
        /** The page's own head (KTD-7); null falls back to the site's. */
        seoTitle: string | null;
        seoDescription: string | null;
        shareImageMediaId: string | null;
        shareImageUrl: string | null;
        noindex: boolean;
        /**
         * When the page was last changed — renamed, moved, hidden or its
         * sections saved (#908, `pageUpdatedAt`).
         */
        updatedAt: Date;
    }[];
    /**
     * The module pages this caller could add to the site now (G14): kinds
     * whose module is on and that the site doesn't have yet, in menu order.
     * Empty for a caller without `site:update`. A kind whose module isn't
     * rolled out for the business is never listed (DEC-057).
     */
    addablePageKinds: ModulePageKind[];
    /**
     * Whether Add block offers the Class packs block: Class packs rolled out
     * for the business and on. Off, the block is offered nowhere (DEC-057);
     * one already on a page stays.
     */
    packsBlockOffered: boolean;
    /**
     * How many sections publishing would change (#190). Null before the first
     * publish. See {@link SitesService.pendingSectionChanges} — every surface
     * that shows this number reads this one computation.
     */
    pendingSectionChanges: number | null;
    /**
     * Which site-level settings publishing would change (#282): search, share
     * image, style, menu, footer, page list. Null before the first publish.
     */
    pendingSiteChanges: SiteChangeKind[] | null;
    /**
     * How many things publishing would change, one per change unit (U7):
     * the number every surface shows. Null before the first publish.
     */
    pendingChanges: number | null;
    /**
     * The template the site was made from and the style chosen with it
     * (KTD-7). Null for a site made before that was recorded.
     */
    template: SiteTemplateRecord | null;
    /** Always complete — absent choices are filled from the defaults. */
    style: SiteStyle;
    /**
     * What the merchant wrote at the foot of their site (#202). Null means they
     * have written nothing, and nothing is what renders — not an empty band in
     * the footer colour.
     */
    footer: SiteFooter | null;
    /**
     * The same footer, sanitized as publish sanitizes it (#336), for the
     * editor's canvas to DRAW. `footer` is what the settings screen edits and
     * stays as written; this one is what may be rendered as markup in someone
     * else's browser. Null when there is no footer.
     */
    footerPreview: SiteFooter | null;
    /** The site's menu (#206), by page id. Null until one is built. */
    navigation: SiteNavigation | null;
    /**
     * The palette and slider bounds. Sent with the site so the editor can
     * resolve a choice locally as a slider moves, without carrying its own copy
     * of the values that could drift from the server's.
     */
    styleOptions: SiteStyleOptions;
    /**
     * The storefront this site sells from, and the ones it could (G11).
     * Null while the shop is not open for this business (the `SITE_SHOP`
     * flag, off until checkout ships): the settings show no row then.
     */
    sellsFrom: SellsFromView | null;
    /**
     * Whether this business may choose a look (`SITE_LOOKS`, DEC-172).
     * Off, Website › Style offers no look to a Classic site; a site that
     * has one keeps the row with it and Classic (plan U16).
     */
    looksAvailable: boolean;
    /**
     * Which looks, typefaces and colourways this site may choose for
     * nothing, and whether the plan opens the rest (DEC-177): the Style
     * panel marks a paid one and refuses it in place on a plan without
     * `themes`, as the save would.
     */
    styleAccess: SiteStyleAccess;
    /**
     * The look the live site is in (DEC-172, U16): null for Classic or a
     * site never published. The editor says "Not published yet" while the
     * draft's look differs, and offers it back while `looksAvailable` is
     * off.
     */
    liveLook: LookId | null;
    /**
     * The shop could serve (`SITE_SHOP`, Commerce rolled out and on) and a
     * storefront with products could be chosen, but Sells from is
     * unanswered, so `/shop` isn't live (P4). The Shop settings say so.
     * False whenever the shop isn't open for the business (DEC-057).
     */
    shopAwaitsSellsFrom: boolean;
}

/**
 * Version history means the SITE's publishes, not every row in the table.
 *
 * Publishing a blog post writes a Publication too (`postId` set, `templateId`
 * "post", a snapshot holding one post and no pages). Those rows were reaching
 * version history, where they read as ordinary site versions: an undated-looking
 * entry a merchant could restore, which would point `currentPublicationId` at a
 * snapshot with no pages and take the live site down. A post publish is not a
 * version of the site, so it is not offered as one — restoring one is a 404, not
 * a broken home page.
 *
 * A test release's frozen snapshot is a Publication too (`kind = 'TEST'`,
 * DEC-071). It has never been live, so it is not a version either: it is not
 * listed, opened or restored as one. Restoring one would put an unapproved
 * candidate live by a path that skips going live.
 */
const SITE_VERSION = { postId: null, kind: "LIVE" } as const;

export interface PublicationDetail {
    id: string;
    publishedAt: Date;
    publishedByUserId: string | null;
    /** Who published it: their name, else their email; null if unknown (#283). */
    publishedBy: string | null;
    templateId: string;
    templateVersion: number;
    snapshot: unknown;
    /** Whether this build can still draw every section it holds (#283). */
    renderability: Renderability;
    /** The test release this version went live from, if any (T12). */
    testRelease: PublicationRelease | null;
}

/** A test release, as a version it went live as names it (T12). */
export interface PublicationRelease {
    id: string;
    number: number;
    name: string;
}

/**
 * What a LIVE publication needs selected to say which test release it went
 * live from (DEC-071, T12): the release that names it as its live copy, or
 * the release whose TEST row it was copied from (KTD-2). A restore of that
 * copy is a restore, and names neither.
 */
const RELEASE_NAME = { id: true, number: true, name: true } as const;
const FROM_TEST_RELEASE = {
    wentLiveFor: { select: RELEASE_NAME },
    sourcePublication: {
        select: { kind: true, testRelease: { select: RELEASE_NAME } },
    },
} as const;

function releaseOf(p: {
    wentLiveFor: PublicationRelease | null;
    sourcePublication: {
        kind: string;
        testRelease: PublicationRelease | null;
    } | null;
}): PublicationRelease | null {
    if (p.wentLiveFor) return p.wentLiveFor;
    return p.sourcePublication?.kind === "TEST"
        ? p.sourcePublication.testRelease
        : null;
}

/**
 * Everything a snapshot is built from: the site's draft, visible pages and
 * their visible draft sections. Shared by publish and by draft previews
 * (#198), so a preview shows exactly what publish would write.
 */
const draftSiteSelect = {
    id: true,
    name: true,
    slug: true,
    postsPrefix: true,
    style: true,
    seoTitle: true,
    seoDescription: true,
    socialImageUrl: true,
    socialImageWidth: true,
    socialImageHeight: true,
    socialImageBytes: true,
    // The site's own icon and its media type (DEC-124).
    ...DRAFT_ICON_SELECT,
    footer: true,
    navigation: true,
    // Not part of the snapshot: what a Publication is stamped with (KTD-7).
    templateId: true,
    templateVersion: true,
    // Old page links that forward (KTD-3), as the next publish carries them.
    redirects: {
        where: { removedAt: null },
        select: { fromPath: true, toPath: true },
    },
    pages: {
        // A hidden page does not travel, for the same reason a
        // hidden section does not: a Publication is immutable once
        // written, so a page that leaked in could not be taken back
        // out without republishing.
        where: { hidden: false },
        orderBy: { path: "asc" },
        select: {
            id: true,
            path: true,
            title: true,
            isHome: true,
            // A module page travels with its kind (G14), and whether it
            // shows in the menu decides the resolved navigation.
            kind: true,
            inMenu: true,
            // The page's own head (KTD-7).
            seoTitle: true,
            seoDescription: true,
            shareImageUrl: true,
            noindex: true,
            versions: {
                where: { status: "DRAFT" },
                orderBy: { createdAt: "desc" },
                take: 1,
                select: {
                    // Hidden sections do not travel. The snapshot
                    // IS the published site, so filtering here —
                    // rather than in the renderer — means a parked
                    // section cannot leak through a later reader
                    // that forgets to check the flag.
                    sections: {
                        where: { hidden: false },
                        orderBy: { order: "asc" },
                        select: {
                            type: true,
                            contractVersion: true,
                            content: true,
                            // Into `snapshot.keys` (change units, U7).
                            key: true,
                        },
                    },
                },
            },
        },
    },
} satisfies Prisma.SiteSelect;

/**
 * The draft as {@link draftSiteSelect} loads it, with hidden pages and
 * sections and who changed each (change units, U7). Hidden ones are kept so
 * "Hidden" can be told from "Removed"; {@link visibleDraft} drops them again
 * before a snapshot is built.
 */
const changesSiteSelect = {
    ...draftSiteSelect,
    draftEditors: true,
    currentPublication: { select: { snapshot: true } },
    redirects: {
        where: { removedAt: null },
        select: {
            fromPath: true,
            toPath: true,
            createdByUserId: true,
            createdAt: true,
        },
    },
    pages: {
        orderBy: { path: "asc" },
        select: {
            ...draftSiteSelect.pages.select,
            hidden: true,
            settingsEditedByUserId: true,
            settingsEditedAt: true,
            versions: {
                where: { status: "DRAFT" },
                orderBy: { createdAt: "desc" },
                take: 1,
                select: {
                    sections: {
                        orderBy: { order: "asc" },
                        select: {
                            type: true,
                            contractVersion: true,
                            content: true,
                            key: true,
                            hidden: true,
                            lastEditedByUserId: true,
                            lastEditedAt: true,
                        },
                    },
                },
            },
        },
    },
} satisfies Prisma.SiteSelect;

type ChangesSite = Prisma.SiteGetPayload<{ select: typeof changesSiteSelect }>;

/** A {@link ChangesSite} as publish would see it: hidden pages and sections out. */
function visibleDraft(site: ChangesSite): DraftSite {
    return {
        ...site,
        pages: site.pages
            .filter((p) => !p.hidden)
            .map((p) => ({
                ...p,
                versions: p.versions.map((v) => ({
                    sections: v.sections.filter((x) => !x.hidden),
                })),
            })),
    };
}

/** A stamp from a user id and a time, or null when either is missing. */
function stampOf(
    userId: string | null | undefined,
    at: Date | null | undefined,
): ChangeStamp | null {
    return userId && at ? { userId, at: at.toISOString() } : null;
}

/** The setting units a settings save touches (U7). */
function settingsUnitKeys(data: Record<string, unknown>): string[] {
    const has = (...fields: string[]) =>
        fields.some((f) => data[f] !== undefined);
    return [
        has("name") ? "site:name" : null,
        has("seoTitle", "seoDescription") ? "site:search" : null,
        has(
            "socialImageUrl",
            "socialImageWidth",
            "socialImageHeight",
            "socialImageBytes",
        )
            ? "site:shareImage"
            : null,
        has("postsPrefix") ? "site:posts" : null,
    ].filter((k): k is string => k !== null);
}

/** Who added each old link, by the link it forwards from. */
function redirectStamps(
    // Defaulted for a draft loaded by an older select (spec fixtures).
    rows: ChangesSite["redirects"] = [],
): Map<string, ChangeStamp | null> {
    return new Map(
        rows.map((r) => [r.fromPath, stampOf(r.createdByUserId, r.createdAt)]),
    );
}

/** Who changed what in a draft, for {@link changeUnits}. */
function changeStamps(site: ChangesSite): ChangeStamps {
    const sections = new Map<
        string,
        { stamp: ChangeStamp | null; hidden: boolean }
    >();
    const pages = new Map<
        string,
        { stamp: ChangeStamp | null; hidden: boolean; title: string }
    >();
    for (const page of site.pages) {
        pages.set(page.id, {
            stamp: stampOf(page.settingsEditedByUserId, page.settingsEditedAt),
            hidden: page.hidden,
            title: page.title,
        });
        for (const section of page.versions[0]?.sections ?? []) {
            sections.set(`${page.id}:${section.key}`, {
                stamp: stampOf(
                    section.lastEditedByUserId,
                    section.lastEditedAt,
                ),
                hidden: section.hidden,
            });
        }
    }
    return {
        sections,
        pages,
        redirects: redirectStamps(site.redirects),
        draftEditors: readDraftEditors(site.draftEditors),
    };
}

/** A site as {@link draftSiteSelect} loads it. */
export type DraftSite = Prisma.SiteGetPayload<{
    select: typeof draftSiteSelect;
}>;

/**
 * A caller's last word before a draft is frozen (an AI app's publish code,
 * U11): run first in the write's transaction, under the site's lock, with
 * the draft about to be written. A throw refuses the write.
 */
export type ConfirmDraft = (
    tx: Prisma.TransactionClient,
    draft: DraftSite,
) => Promise<void>;

/** What publishing a site would change (#190, #282). */
interface PendingChanges {
    /**
     * How many sections would be added, removed, changed or moved: the
     * section units among `units`, so "2 blocks" and "N changes waiting"
     * are counted alike.
     */
    sections: number;
    /** Everything publishing would change, one unit each (U7). */
    units: ChangeUnit[];
    /** Which site-level settings differ from what is live. */
    site: SiteChangeKind[];
    /** The look the live site is in; null for Classic (U16). */
    liveLook: LookId | null;
}

/** A section as stored on a page's current draft. */
interface StoredSection {
    type: string;
    contractVersion: number;
    content: unknown;
}

/** The current draft's sections for `pageId`, by key (#275). */
async function storedDraftSectionsByKey(
    ctx: OrganizationContext,
    pageId: string,
): Promise<Map<string, StoredSection>> {
    // The same version getOrCreateDraftVersion writes to: the newest draft.
    const draft = await prisma.pageVersion.findFirst({
        where: {
            pageId,
            organizationId: ctx.organizationId,
            status: "DRAFT",
        },
        orderBy: { createdAt: "desc" },
        select: { id: true },
    });
    if (!draft) return new Map();
    const rows = await prisma.section.findMany({
        where: { pageVersionId: draft.id },
        select: { key: true, type: true, contractVersion: true, content: true },
    });
    const byKey = new Map<string, StoredSection>();
    for (const row of rows) {
        if (row.key) byKey.set(row.key, row);
    }
    return byKey;
}

/**
 * A footer made safe to draw (#202, #336). Runs through the sanitizer whatever
 * the format says, rather than making the safety of what is rendered depend
 * on a string the client sent. Publish and the editor's canvas both use it,
 * so what the editor draws is what publish would write.
 */
function sanitizedFooter(footer: SiteFooter | null): SiteFooter | null {
    return footer
        ? {
              format: footer.format,
              value: sanitizeRichHtml(footer.value),
              // How it is laid out travels with it; nothing to clean.
              ...(footer.layout === "left" ? { layout: footer.layout } : {}),
          }
        : null;
}

@Injectable()
export class SitesService {
    constructor(
        private readonly entitlements: EntitlementService,
        /** The activation ledger, for the first publish (DEC-125). */
        @Optional() private readonly activation?: ActivationEvents,
        /** The library photo a page's share image is chosen from (KTD-7). */
        @Optional() private readonly media?: MediaService,
    ) {}

    /**
     * Create a draft Site (pages + DRAFT versions + sections) from a template.
     *
     * Flow: authorize `site:create` → enforce the plan's `sites` limit →
     * resolve the template (latest starter by default) → load the org's name +
     * business profile into a {@link TemplateContext} → instantiate
     * (contract-validated pages) → derive + collision-check the slug → persist
     * the whole tree in one transaction.
     */
    async createFromTemplate(
        ctx: OrganizationContext,
        dto: CreateSiteFromTemplateDto,
    ): Promise<CreatedSite> {
        const plan = await planSiteFromTemplate(ctx, dto, this.entitlements);
        return prisma.$transaction((tx) =>
            writeSiteFromTemplate(tx, ctx, plan, { subdomain: dto.subdomain }),
        );
    }

    /**
     * What `/sites/new` prefills: the business's name and its address, or a
     * free one like it (DEC-069, L5) — the same start the Turn on sheet's
     * Website step has. Requires `site:create`: it is the creation form's.
     */
    async newSiteDefaults(ctx: OrganizationContext): Promise<SiteDefaults> {
        authorize(ctx, "site:create");
        return siteDefaults(prisma, ctx.organizationId);
    }

    /**
     * List the org's non-deleted sites (newest first), each with the state it is
     * actually in (#191). Requires `site:read`.
     *
     * A name and an address look the same whether a site is live, never
     * published, or waiting on a DNS record — and those are exactly the states
     * that strand a site invisibly. So the list resolves them here rather than
     * making the merchant open each site to find out.
     *
     * `pendingSectionChanges` is the real count, not a boolean — the same one
     * the editor and settings show, from the same
     * {@link pendingSectionChanges} computation. The earlier note here argued a
     * count would risk disagreeing with the editor's; the answer to that was to
     * have one count rather than to withhold it.
     */
    /**
     * Where the business's Our team section is (ER3Team T4): the first
     * draft page holding a team-look person section, for Bookings' "Change
     * in Website". Null when there is none.
     */
    async teamPage(
        ctx: OrganizationContext,
    ): Promise<{ siteId: string; pageId: string } | null> {
        authorize(ctx, "site:read");
        const found = await prisma.section.findFirst({
            where: {
                organizationId: ctx.organizationId,
                type: "person",
                content: { path: ["variant"], equals: "team" },
                pageVersion: {
                    status: "DRAFT",
                    page: { site: { deletedAt: null, ...reviewerScope(ctx) } },
                },
            },
            orderBy: { pageVersion: { page: { createdAt: "asc" } } },
            select: {
                pageVersion: {
                    select: { page: { select: { id: true, siteId: true } } },
                },
            },
        });
        const page = found?.pageVersion.page;
        return page ? { siteId: page.siteId, pageId: page.id } : null;
    }

    async listSites(ctx: OrganizationContext) {
        authorize(ctx, "site:read");
        const sites = await prisma.site.findMany({
            where: {
                organizationId: ctx.organizationId,
                deletedAt: null,
                // A reviewer's list holds only the sites they were invited to
                // (#276) — not "every site, greyed out".
                ...reviewerScope(ctx),
            },
            orderBy: { createdAt: "desc" },
            select: {
                id: true,
                name: true,
                slug: true,
                subdomain: true,
                currentPublicationId: true,
                createdAt: true,
                updatedAt: true,
                currentPublication: {
                    select: { publishedAt: true, publishedByUserId: true },
                },
                // A claim that is not VERIFIED is the case worth surfacing: the
                // merchant thinks they have connected a domain and nothing
                // routes to it yet.
                claimedDomains: { select: { hostname: true, status: true } },
            },
        });

        /*
         * The list is where a merchant decides which site needs them (#191), so
         * it carries the same count the editor and settings show rather than a
         * bare "has changes". One extra query for the whole page — sites per org
         * are a handful, not a feed.
         */
        const [pending, extras] = await Promise.all([
            this.pendingSectionChanges(sites.map((s) => s.id)),
            // All sites' visits and last edit or publish (website area U4).
            siteCardExtras(ctx, sites),
        ]);

        return sites.map(({ claimedDomains, currentPublication, ...site }) => {
            /*
             * Null before the first publish: unpublished work only means
             * something once there is something to compare against, and until
             * then the site's state is "never published", which says more.
             */
            const changes = pending.get(site.id) ?? null;
            const pendingSectionChanges = changes?.sections ?? null;
            const pendingSiteChanges = changes?.site ?? null;
            return {
                ...site,
                currentPublication: currentPublication
                    ? { publishedAt: currentPublication.publishedAt }
                    : null,
                visitsLast7Days: extras.get(site.id)?.visitsLast7Days ?? null,
                lastActivity: extras.get(site.id)?.lastActivity ?? null,
                pendingSectionChanges,
                pendingSiteChanges,
                pendingChanges: changes?.units.length ?? null,
                /*
                 * Derived from the diff, not from a timestamp.
                 *
                 * This used to compare the latest DRAFT `PageVersion.updatedAt`
                 * against `publishedAt`, which never fired: saving a draft
                 * replaces the page's Section rows and does not touch the
                 * PageVersion row, so its `updatedAt` sat at whenever the
                 * version was created. A merchant with a week of unpublished
                 * work saw a list that said "Live" — the exact over-claim #191
                 * exists to remove.
                 */
                hasUnpublishedChanges:
                    (pendingSectionChanges ?? 0) > 0 ||
                    (pendingSiteChanges?.length ?? 0) > 0,
                pendingDomain:
                    claimedDomains.find((d) => d.status !== "VERIFIED")
                        ?.hostname ?? null,
            };
        });
    }

    /**
     * What publishing would change, per site (#190, #191, #282): how many
     * sections, and which site-level settings.
     *
     * `null` for a site that has never published: there is no baseline to diff
     * against, and "never published" is a stronger thing to say than any number
     * — that site does not exist to the public at all.
     *
     * The query mirrors {@link publishSite}'s exactly — latest DRAFT version by
     * `createdAt`, visible sections only, in `order` — because the count is a
     * diff against the snapshot publish would write. Any divergence here shows
     * up as a number the merchant cannot reconcile with what publishing does.
     */
    private async pendingSectionChanges(
        siteIds: string[],
        /** The version to diff against instead of each site's live one. */
        against?: { snapshot: unknown },
    ): Promise<Map<string, PendingChanges | null>> {
        const byId = new Map<string, PendingChanges | null>();
        if (siteIds.length === 0) return byId;

        const sites = await prisma.site.findMany({
            where: { id: { in: siteIds } },
            /*
             * Exactly what publish loads (#282), plus hidden pages and
             * sections and who changed what (U7). The site block is then
             * built by the same code publish runs, so this diff compares the
             * bytes publishing would actually write, sections and settings
             * alike.
             */
            select: changesSiteSelect,
        });

        for (const site of sites) {
            const live = against?.snapshot ?? site.currentPublication?.snapshot;
            if (live === undefined || live === null) {
                byId.set(site.id, null);
                continue;
            }
            const visible = visibleDraft(site);
            const pages = toPendingPages(visible.pages);
            // Lenient: counting is a read, and one stale section must not
            // make the sites list throw.
            const draft = this.buildSnapshot(visible, new Date(0), {
                lenient: true,
            });
            const units = changeUnits(draft, live, changeStamps(site));
            byId.set(site.id, {
                sections: units.filter((u) => u.kind === "section").length,
                units,
                site: pendingSiteChanges(
                    draft.site,
                    pages,
                    live,
                    (draft.redirects as unknown[] | undefined) ?? [],
                ),
                liveLook: snapshotLook(live) ?? null,
            });
        }
        return byId;
    }

    /**
     * The change units of `draft` against `live`, with who changed each read
     * of `tx`: what a publish names when it decides what needs approval
     * (U9). Fingerprints are of the snapshot being published.
     */
    private async unitsInTx(
        tx: Prisma.TransactionClient,
        siteId: string,
        draft: SiteSnapshot,
        live: unknown,
    ): Promise<ChangeUnit[]> {
        const site = await tx.site.findUniqueOrThrow({
            where: { id: siteId },
            select: changesSiteSelect,
        });
        return changeUnits(draft, live, changeStamps(site));
    }

    /**
     * Who may approve a change on the site (DEC-226): its reviewers, the
     * business's admins and owners.
     */
    private async approversOf(
        ctx: OrganizationContext,
        siteId: string,
    ): Promise<ChangeApprover[]> {
        const { organizationId } = ctx;
        const [reviewers, leads] = await Promise.all([
            prisma.siteReviewer.findMany({
                where: { organizationId, siteId },
                orderBy: { createdAt: "asc" },
                select: {
                    user: { select: { id: true, name: true, email: true } },
                },
            }),
            prisma.membership.findMany({
                where: { organizationId, role: { in: ["OWNER", "ADMIN"] } },
                orderBy: { createdAt: "asc" },
                select: {
                    role: true,
                    user: { select: { id: true, name: true, email: true } },
                },
            }),
        ]);
        const out = new Map<string, ChangeApprover>();
        for (const r of reviewers) {
            out.set(r.user.id, {
                id: r.user.id,
                name: personName(ctx, r.user),
                role: "REVIEWER",
            });
        }
        for (const m of leads) {
            out.set(m.user.id, {
                id: m.user.id,
                name: personName(ctx, m.user),
                role: m.role as "OWNER" | "ADMIN",
            });
        }
        return [...out.values()];
    }

    /**
     * The units waiting on a site the caller may see (reviewer-scoped, 404
     * otherwise), for a verdict on them (U9).
     */
    private async waitingUnits(
        ctx: OrganizationContext,
        siteId: string,
    ): Promise<ChangeUnit[]> {
        await assertSiteInOrg(ctx, siteId);
        return (
            (await this.pendingSectionChanges([siteId])).get(siteId)?.units ??
            []
        );
    }

    /**
     * Approve, or ask for changes on, waiting changes (DEC-226, U9).
     * `site:approve`: a reviewer of this site, an admin or the owner; never
     * on a change the caller made last (403). A reason is required to ask
     * (the DTO). Asking tells whoever made each change.
     */
    async recordChangeVerdict(
        ctx: OrganizationContext,
        siteId: string,
        input: { units: string[]; outcome: ChangeVerdict; reason?: string },
    ): Promise<{ recorded: number }> {
        authorize(ctx, "site:approve");
        const units = await this.waitingUnits(ctx, siteId);
        // R5: a verdict only where approval applies, as a post's (409).
        const site = await prisma.site.findFirstOrThrow({
            where: { id: siteId, organizationId: ctx.organizationId },
            select: { publishNeedsApproval: true },
        });
        if (
            !(await approvalApplies(
                ctx.organizationId,
                site.publishNeedsApproval,
            ))
        ) {
            throw new ConflictException({
                message: APPROVAL_OFF_MESSAGE,
                details: { reason: "approvalOff" },
            });
        }
        return prisma.$transaction((tx) =>
            recordUnitVerdicts(tx, ctx, {
                siteId,
                units,
                keys: input.units,
                outcome: input.outcome,
                reason: input.reason,
            }),
        );
    }

    /**
     * What publishing would change, one unit at a time, who changed each and
     * the posts that go live on their own (change units, U7). Every count of
     * "changes waiting" is this list's length. `site:read`; a reviewer sees
     * only a site they review.
     */
    async getChanges(
        ctx: OrganizationContext,
        siteId: string,
        /**
         * A past version to diff the draft against instead of the live one
         * (History's Compare, website editor plan U47a). Not this site's: 404.
         */
        against?: string,
    ): Promise<SiteChangesView> {
        authorize(ctx, "site:read");
        const site = await prisma.site.findFirst({
            where: {
                id: siteId,
                organizationId: ctx.organizationId,
                deletedAt: null,
                ...reviewerScope(ctx),
            },
            select: {
                id: true,
                publishNeedsApproval: true,
                currentPublication: { select: { publishedAt: true } },
            },
        });
        if (!site) throw new NotFoundException(`Site "${siteId}" not found`);
        let version: { snapshot: unknown } | undefined;
        if (against !== undefined) {
            const found = await prisma.publication.findFirst({
                where: {
                    id: against,
                    siteId,
                    organizationId: ctx.organizationId,
                    ...SITE_VERSION,
                },
                select: { snapshot: true },
            });
            if (!found) {
                throw new NotFoundException(
                    `Publication "${against}" not found`,
                );
            }
            version = found;
        }

        const [pending, posts, approvalRequired, approvers] = await Promise.all(
            [
                this.pendingSectionChanges([siteId], version),
                // Posts publish on their own (not units): those not live yet.
                // shortcut: a live post edited since is not listed; add it when
                // posts get draft-vs-live state (batch 3).
                prisma.post.findMany({
                    where: {
                        siteId,
                        currentPublicationId: null,
                        status: { not: "ARCHIVED" },
                    },
                    orderBy: { updatedAt: "desc" },
                    take: 20,
                    select: { id: true, title: true, updatedAt: true },
                }),
                approvalApplies(ctx.organizationId, site.publishNeedsApproval),
                this.approversOf(ctx, siteId),
            ],
        );
        const units = pending.get(siteId)?.units ?? null;
        const groups = groupByPerson(units ?? []);
        // Each unit's approval (DEC-226, U9), whether or not it applies.
        const { rows, leads } = await readUnitVerdicts(prisma, {
            organizationId: ctx.organizationId,
            siteId,
            editors: editorsOf(units ?? []),
            unitKeys: (units ?? []).map((u) => u.key),
        });
        const approvals = unitApprovals(units ?? [], rows, leads);
        const people = [
            ...groups.map((g) => g.userId),
            ...[...approvals.values()].map((a) => a.byUserId),
        ].filter((id): id is string => id !== null);
        const users =
            people.length > 0
                ? await prisma.user.findMany({
                      where: { id: { in: people } },
                      select: { id: true, name: true, email: true },
                  })
                : [];
        const names = namesOf(ctx, users);
        return {
            siteId,
            livePublishedAt: site.currentPublication?.publishedAt ?? null,
            count: units?.length ?? null,
            units: (units ?? []).map((u) => {
                const a = approvals.get(u.key) ?? {
                    state: "waiting" as const,
                    byUserId: null,
                    reason: null,
                    at: null,
                    voided: false,
                };
                return {
                    ...u,
                    approval: {
                        state: a.state,
                        ...(a.byUserId
                            ? {
                                  by: {
                                      id: a.byUserId,
                                      name: names.get(a.byUserId) ?? null,
                                  },
                              }
                            : {}),
                        ...(a.at ? { at: a.at } : {}),
                        ...(a.reason ? { reason: a.reason } : {}),
                        voided: a.voided,
                        // Who may approve it: never its last editor.
                        approvers: approvers.filter((p) => p.id !== u.editedBy),
                    },
                };
            }),
            approvalRequired,
            groups: groups.map((g) => ({
                ...g,
                name: g.userId ? (names.get(g.userId) ?? null) : null,
                you: g.userId === ctx.userId,
            })),
            posts,
        };
    }

    /**
     * Fetch one of the org's sites with its pages. 404 if it does not exist or
     * belongs to another org (cross-tenant reads are indistinguishable from
     * "not found"). Requires `site:read`.
     */
    async getSite(
        ctx: OrganizationContext,
        siteId: string,
    ): Promise<SiteDetailView> {
        authorize(ctx, "site:read");
        const site = await prisma.site.findFirst({
            where: {
                id: siteId,
                organizationId: ctx.organizationId,
                deletedAt: null,
                // A reviewer sees the sites they were invited to (#276).
                ...reviewerScope(ctx),
            },
            select: {
                id: true,
                name: true,
                slug: true,
                subdomain: true,
                currentPublicationId: true,
                // The site's look (#189) and its search + social (#188).
                style: true,
                seoTitle: true,
                seoDescription: true,
                socialImageUrl: true,
                socialImageWidth: true,
                socialImageHeight: true,
                socialImageBytes: true,
                iconUrl: true,
                iconMediaId: true,
                postsPrefix: true,
                footer: true,
                navigation: true,
                storefrontId: true,
                publishNeedsApproval: true,
                templateId: true,
                templateVersion: true,
                templateStyleId: true,
                createdAt: true,
                updatedAt: true,
                // When the site last went live. Read through the current
                // publication rather than stamped on the Site, so it cannot
                // drift from the publication history it describes.
                currentPublication: { select: { publishedAt: true } },
                pages: {
                    // Not filtered: this is the EDITOR's list, and a merchant
                    // cannot unhide a page they cannot see.
                    orderBy: { path: "asc" },
                    select: {
                        id: true,
                        path: true,
                        title: true,
                        isHome: true,
                        hidden: true,
                        kind: true,
                        inMenu: true,
                        ...PAGE_HEAD_SELECT,
                        // The Pages tab's Updated column (#908).
                        ...pageUpdatedSelect,
                        // And the editor's page rows' first photo.
                        versions: {
                            ...pageUpdatedSelect.versions,
                            select: {
                                updatedAt: true,
                                sections: {
                                    where: { hidden: false },
                                    orderBy: { order: "asc" as const },
                                    select: { content: true },
                                },
                            },
                        },
                    },
                },
            },
        });
        if (!site) {
            throw new NotFoundException(`Site "${siteId}" not found`);
        }
        // Normalize the look on the way out (#189): the editor should never
        // have to decide what a half-written or absent style means, and a
        // client filling gaps itself is how the preview and the published site
        // drift apart. The footer is normalized here for the same reason — the
        // editor reads back exactly what publish would write.
        const {
            style,
            footer,
            navigation,
            storefrontId,
            templateId,
            templateVersion,
            templateStyleId,
            pages,
            iconUrl,
            iconMediaId,
            ...rest
        } = site;
        const pending = await this.pendingSectionChanges([site.id]);
        const sellsFrom = (await shopRolloutOn(ctx.organizationId))
            ? await sellsFromView(prisma, {
                  organizationId: ctx.organizationId,
                  storefrontId,
              })
            : null;
        return {
            ...rest,
            pages: pages.map(({ versions, ...page }) => ({
                ...page,
                updatedAt: pageUpdatedAt({
                    updatedAt: page.updatedAt,
                    versions,
                }),
                firstPhoto: firstPhotoOf(
                    (versions[0]?.sections ?? []).map((s) => s.content),
                ),
            })),
            // As it applies now (DEC-103): switched on under a plan without
            // the approval row, it reads as off, as publishing treats it.
            publishNeedsApproval: await approvalApplies(
                ctx.organizationId,
                rest.publishNeedsApproval,
            ),
            canEdit: allows(ctx, "section:write"),
            // Only an owner goes live past "Publishing needs approval", and
            // only an owner changes it (DEC-071, KTD-11).
            canOverride: isOwner(ctx) && allows(ctx, "site:publish"),
            can: {
                edit: allows(ctx, "section:write"),
                publish: allows(ctx, "site:publish"),
                comment: allows(ctx, "site:comment"),
                approve: allows(ctx, "site:approve"),
                manageSettings: allows(ctx, "site:update"),
                manageDomain: allows(ctx, "domain:manage"),
            },
            /*
             * What publishing would change (#190). The editor's top bar and the
             * settings screen both render this, so neither computes its own —
             * the whole point of the number is that a merchant can read it in
             * two places and get the same answer.
             */
            pendingSectionChanges: pending.get(site.id)?.sections ?? null,
            // The settings that travel into the snapshot too (#282).
            pendingSiteChanges: pending.get(site.id)?.site ?? null,
            pendingChanges: pending.get(site.id)?.units.length ?? null,
            icon: await siteIconView(ctx.organizationId, {
                iconUrl,
                iconMediaId,
            }),
            template: siteTemplate({
                templateId,
                templateVersion,
                templateStyleId,
            }),
            style: parseSiteStyle(style),
            // The template's colourways join the choices (DEC-090).
            styleOptions: siteStyleOptions(
                templateColourways(
                    recordedTemplate({ templateId, templateVersion }),
                ),
                templateStyleId,
            ),
            footer: parseSiteFooter(footer),
            footerPreview: sanitizedFooter(parseSiteFooter(footer)),
            navigation: parseSiteNavigation(navigation),
            sellsFrom,
            looksAvailable: await looksRolloutOn(ctx.organizationId),
            styleAccess: await siteStyleAccess(ctx.organizationId, {
                templateId,
                templateVersion,
                templateStyleId,
            }),
            liveLook: pending.get(site.id)?.liveLook ?? null,
            // Asked only when it could be true: Commerce's gate is a read.
            shopAwaitsSellsFrom:
                sellsFrom !== null &&
                awaitsSellsFrom(sellsFrom) &&
                (await shopCouldServe(ctx.organizationId)),
            addablePageKinds: allows(ctx, "site:update")
                ? await addableModulePageKinds(
                      ctx.organizationId,
                      site.pages.map((p) => p.kind),
                  )
                : [],
            packsBlockOffered: await packsBlockOffered(ctx.organizationId),
        };
    }

    /**
     * Update a site's name (G6) and its search and social settings (#188).
     *
     * ABSENT and NULL are deliberately different: a field the caller omitted is
     * left alone, a field sent as null is cleared. A settings form that PATCHes
     * only what changed must not wipe what it did not send, and a merchant
     * removing a share image must be able to actually remove it.
     *
     * Requires `site:update` — the same gate as renaming a site, because this is
     * what the public sees. Writing here does NOT publish: these values reach
     * the live site only through the next publish, exactly like a section edit.
     *
     * `publishNeedsApproval` is the exception to both: it is an owner's
     * alone (403 for anyone else), and it takes effect at once.
     */
    async updateSettings(
        ctx: OrganizationContext,
        siteId: string,
        dto: UpdateSiteSettingsDto,
    ) {
        authorize(ctx, "site:update");
        await assertSiteInOrg(ctx, siteId);

        const data: {
            name?: string;
            seoTitle?: string | null;
            seoDescription?: string | null;
            socialImageUrl?: string | null;
            socialImageWidth?: number | null;
            socialImageHeight?: number | null;
            socialImageBytes?: number | null;
            postsPrefix?: string | null;
            storefrontId?: string | null;
        } = {};
        // The header's name, edited in the site editor's inspector (G6). The
        // slug stays: it is the address, and renaming must not move the site.
        if (dto.name !== undefined) data.name = dto.name;
        if (dto.seoTitle !== undefined) data.seoTitle = dto.seoTitle;
        if (dto.seoDescription !== undefined)
            data.seoDescription = dto.seoDescription;
        if (dto.socialImageUrl !== undefined)
            data.socialImageUrl = dto.socialImageUrl;
        if (dto.socialImageWidth !== undefined)
            data.socialImageWidth = dto.socialImageWidth;
        if (dto.socialImageHeight !== undefined)
            data.socialImageHeight = dto.socialImageHeight;
        if (dto.socialImageBytes !== undefined)
            data.socialImageBytes = dto.socialImageBytes;
        if (dto.postsPrefix !== undefined) {
            // Checked against this site's own pages: a prefix matching a page
            // path would make one of the two unreachable, and which one won
            // would depend on route order rather than on anything the merchant
            // could see.
            const pages = await prisma.page.findMany({
                where: { siteId },
                select: { path: true },
            });
            data.postsPrefix = parsePostsPrefix(
                dto.postsPrefix,
                pages.map((p) => p.path),
            );
        }

        // Where the site sells from (G11). Unlike the rest, not draft state:
        // the shop reads it live. Another business's storefront, or a closed
        // one, is refused.
        if (dto.storefrontId !== undefined) {
            if (dto.storefrontId !== null) {
                await assertSellsFromChoice(
                    prisma,
                    ctx.organizationId,
                    dto.storefrontId,
                );
            }
            data.storefrontId = dto.storefrontId;
        }

        /*
         * "Publishing needs approval" (DEC-071, R10): owner only, recorded
         * as an audit event, and in its own transaction with that record.
         * Saved first, so an admin's 403 leaves the rest of the form unsaved
         * rather than half of it written.
         */
        const needsApproval = dto.publishNeedsApproval;
        if (needsApproval !== undefined) {
            await prisma.$transaction((tx) =>
                setPublishNeedsApproval(tx, ctx, siteId, needsApproval),
            );
        }

        const site = await prisma.site.update({
            where: { id: siteId },
            data,
            select: {
                id: true,
                name: true,
                storefrontId: true,
                publishNeedsApproval: true,
                seoTitle: true,
                seoDescription: true,
                socialImageUrl: true,
                socialImageWidth: true,
                socialImageHeight: true,
                socialImageBytes: true,
                postsPrefix: true,
            },
        });
        // Who changed which setting, for the Publish sheet (U7).
        await stampDraftEditors(
            prisma,
            siteId,
            ctx.userId,
            settingsUnitKeys(data),
        );
        return {
            ...site,
            publishNeedsApproval: await approvalApplies(
                ctx.organizationId,
                site.publishNeedsApproval,
            ),
        };
    }

    /**
     * Set a site's look (#189).
     *
     * Replaces rather than merges: the Style panel edits a whole look at once
     * and always sends a complete one, and a partial merge would let two open
     * tabs produce a palette neither person chose.
     *
     * Requires `site:update` — this is what the public sees. Like the search
     * settings, it is draft state: it reaches the live site on the next publish.
     */
    async updateStyle(
        ctx: OrganizationContext,
        siteId: string,
        input: unknown,
    ): Promise<{ id: string; style: SiteStyle }> {
        authorize(ctx, "site:update");
        await assertSiteInOrg(ctx, siteId);

        // Validate BEFORE writing: an unknown colour key or a non-numeric
        // slider must be a 400, not a site that renders wrong later.
        const style = parseSiteStyle(input);
        // A palette or type scale only as one of the template's colourways
        // (DEC-090): never colours a merchant typed.
        await assertSiteLookOffered(ctx.organizationId, siteId, style);
        // Setting or changing a look needs `SITE_LOOKS` (DEC-172); keeping
        // the one the draft has, or going back to Classic, never does.
        await assertLookAllowed(ctx.organizationId, siteId, style);
        // A paid look, typeface or colourway needs the plan's `themes` row
        // (DEC-177); free ones, and what the site already has, never do.
        await assertStyleChoicesAllowed(ctx.organizationId, siteId, style);

        await prisma.site.update({
            where: { id: siteId },
            data: { style: style as unknown as Prisma.InputJsonValue },
            select: { id: true },
        });
        await stampDraftEditors(prisma, siteId, ctx.userId, ["site:style"]);
        return { id: siteId, style };
    }

    /**
     * Set a site's footer (#202).
     *
     * Replaces rather than merges, like the style it sits beside: there is one
     * footer and the form always sends the whole of it.
     *
     * Clearing the field IS the delete. `parseSiteFooter` collapses an empty or
     * whitespace-only value to null, so a merchant who empties the box gets no
     * footer element at all rather than an empty coloured band — there is no
     * separate remove action to find.
     *
     * Requires `site:update` — this is what the public sees. Draft state like
     * everything else here: it reaches the live site on the next publish.
     */
    async updateFooter(
        ctx: OrganizationContext,
        siteId: string,
        input: unknown,
    ): Promise<{ id: string; footer: SiteFooter | null }> {
        authorize(ctx, "site:update");
        await assertSiteInOrg(ctx, siteId);

        // Validate BEFORE writing, for the same reason style does: a malformed
        // body is a 400 now rather than a footer that fails to render later.
        // An update that sends only the line keeps the stored layout (a
        // template's left-hand row), so it is read first.
        parseSiteFooter(input);
        const stored = await prisma.site.findFirst({
            where: { id: siteId, organizationId: ctx.organizationId },
            select: { footer: true },
        });
        const parsed = footerAfterUpdate(input, stored?.footer ?? null);
        // Sanitized on the way IN as well as at publish (#280). Publish is not
        // the only reader of what is stored here, and "safe because publish
        // cleans it" left every other reader trusting HTML nobody had cleaned.
        const footer: SiteFooter | null = sanitizedFooter(parsed);

        await prisma.site.update({
            where: { id: siteId },
            data: {
                footer:
                    footer === null
                        ? Prisma.DbNull
                        : (footer as unknown as Prisma.InputJsonValue),
            },
            select: { id: true },
        });
        await stampDraftEditors(prisma, siteId, ctx.userId, ["site:footer"]);
        return { id: siteId, footer };
    }

    /**
     * Set the site's menu (#206). Replaces rather than merges, like style and
     * the footer; an empty list clears it. Requires `site:update`. Draft
     * state: it reaches the live site on the next publish.
     */
    async updateNavigation(
        ctx: OrganizationContext,
        siteId: string,
        input: unknown,
    ): Promise<{ id: string; navigation: SiteNavigation | null }> {
        authorize(ctx, "site:update");
        await assertSiteInOrg(ctx, siteId);
        const navigation = parseSiteNavigation(input);
        await prisma.site.update({
            where: { id: siteId },
            data: {
                navigation:
                    navigation === null
                        ? Prisma.DbNull
                        : (navigation as unknown as Prisma.InputJsonValue),
            },
            select: { id: true },
        });
        await stampDraftEditors(prisma, siteId, ctx.userId, ["site:menu"]);
        return { id: siteId, navigation };
    }

    // -----------------------------------------------------------------------
    // Version history (#194) — every publish is already kept
    // -----------------------------------------------------------------------

    /**
     * Every publish of a site, newest first.
     *
     * `Publication` has been immutable and append-only since Stage 2 —
     * republishing inserts a row, never updates one — so this history already
     * existed and simply had no surface. Requires `site:read`.
     *
     * The snapshot itself is deliberately NOT selected: these rows are whole
     * rendered sites, and a list of ten would be megabytes for a screen that
     * shows dates.
     */
    async listPublications(ctx: OrganizationContext, siteId: string) {
        authorize(ctx, "site:read");
        const site = await assertSiteInOrg(ctx, siteId);

        const publications = await prisma.publication.findMany({
            where: {
                siteId,
                organizationId: ctx.organizationId,
                ...SITE_VERSION,
            },
            orderBy: { publishedAt: "desc" },
            select: {
                id: true,
                publishedAt: true,
                publishedByUserId: true,
                templateId: true,
                templateVersion: true,
                // Which of the three routes this publish took (#278). Null on
                // rows published before it was recorded.
                reviewRoute: true,
                // Whether this publish went past an outstanding change
                // request (#199), or an owner went live past "Publishing
                // needs approval" (DEC-071, T9): each record names its
                // publication.
                approvals: {
                    where: { outcome: { in: ["BYPASSED", "OVERRIDDEN"] } },
                    orderBy: { createdAt: "asc" },
                    select: {
                        outcome: true,
                        createdAt: true,
                        by: { select: { name: true, email: true } },
                    },
                },
                // The test release this version went live from (T12).
                ...FROM_TEST_RELEASE,
            },
        });

        // Names, not ids (#283). "Who put this live" is a question the list
        // exists to answer, and a Publication records only the user id.
        const publishers = await this.userNames(
            ctx,
            publications.map((p) => p.publishedByUserId),
        );

        const record = (
            approvals: (typeof publications)[number]["approvals"],
            outcome: "BYPASSED" | "OVERRIDDEN",
        ) => {
            const row = approvals.find((a) => a.outcome === outcome);
            return row
                ? { at: row.createdAt, by: personName(ctx, row.by) }
                : null;
        };

        return publications.map(
            ({ approvals, wentLiveFor, sourcePublication, ...p }) => ({
                ...p,
                publishedBy: p.publishedByUserId
                    ? (publishers.get(p.publishedByUserId) ?? null)
                    : null,
                bypass: record(approvals, "BYPASSED"),
                // Who went live past the setting, beside a bypass rather than
                // in place of one (T12).
                override: record(approvals, "OVERRIDDEN"),
                testRelease: releaseOf({ wentLiveFor, sourcePublication }),
                // Which one the public is actually being served. Marked rather than
                // implied by position: after a restore the live version is NOT the
                // newest by content, only by publish time.
                isCurrent: p.id === site.currentPublicationId,
            }),
        );
    }

    /** One past publish, with its snapshot, for previewing. Requires `site:read`. */
    async getPublication(
        ctx: OrganizationContext,
        siteId: string,
        publicationId: string,
    ): Promise<PublicationDetail> {
        authorize(ctx, "site:read");
        await assertSiteInOrg(ctx, siteId);

        const publication = await prisma.publication.findFirst({
            where: {
                id: publicationId,
                siteId,
                organizationId: ctx.organizationId,
                ...SITE_VERSION,
            },
            select: {
                id: true,
                publishedAt: true,
                publishedByUserId: true,
                templateId: true,
                templateVersion: true,
                snapshot: true,
                ...FROM_TEST_RELEASE,
            },
        });
        if (!publication) {
            throw new NotFoundException(
                `Publication "${publicationId}" not found`,
            );
        }
        const { wentLiveFor, sourcePublication, ...row } = publication;
        const publishers = await this.userNames(ctx, [
            publication.publishedByUserId,
        ]);
        return {
            ...row,
            publishedBy: row.publishedByUserId
                ? (publishers.get(row.publishedByUserId) ?? null)
                : null,
            renderability: checkRenderability(row.snapshot),
            testRelease: releaseOf({ wentLiveFor, sourcePublication }),
        };
    }

    /**
     * Display names for user ids (#283): a name, else the email every user has.
     * One query for every distinct id, however many versions share a publisher.
     */
    private async userNames(
        ctx: OrganizationContext,
        ids: (string | null)[],
    ): Promise<Map<string, string>> {
        const unique = [
            ...new Set(ids.filter((id): id is string => id !== null)),
        ];
        if (unique.length === 0) return new Map();
        const users = await prisma.user.findMany({
            where: { id: { in: unique } },
            select: { id: true, name: true, email: true },
        });
        return namesOf(ctx, users);
    }

    /**
     * Put a past version back (#194).
     *
     * APPENDS rather than reverts: a new Publication is inserted carrying the
     * chosen snapshot, and the site points at it. Nothing is deleted, so the
     * history stays complete and a restore can itself be restored — which is the
     * property that makes rolling back safe to try.
     *
     * The DRAFT is untouched. A merchant restoring last week's site may have
     * unrelated work in progress, and silently overwriting it would trade one
     * lost publish for another.
     *
     * Requires `site:publish`: this changes what the public sees, which is the
     * same act as publishing. For the same reason, going live past an
     * outstanding change request is recorded as a bypass, exactly as
     * `publishSite` records it (#279).
     */
    async restorePublication(
        ctx: OrganizationContext,
        siteId: string,
        publicationId: string,
        /**
         * An owner restoring past "Publishing needs approval" (DEC-071, Q3):
         * with the setting on, a restore is refused (409) unless an owner
         * overrides, and the override is recorded. 403 from anyone else.
         */
        options: { override?: boolean } = {},
    ) {
        authorize(ctx, "site:publish");
        assertOverrideAllowed(ctx, options.override);
        await assertSiteInOrg(ctx, siteId);

        const source = await prisma.publication.findFirst({
            where: {
                id: publicationId,
                siteId,
                organizationId: ctx.organizationId,
                ...SITE_VERSION,
            },
            select: {
                snapshot: true,
                templateId: true,
                templateVersion: true,
                pageId: true,
                path: true,
            },
        });
        if (!source) {
            throw new NotFoundException(
                `Publication "${publicationId}" not found`,
            );
        }

        /*
         * A restore puts a version live, so it is a publish. A publish past an
         * outstanding review is RECORDED, not prevented (#199, #278). This
         * path used to skip the check, so rolling back while a reviewer had
         * asked for changes went live with nothing anywhere saying so (#279).
         *
         * The fingerprint is of the version being restored, because that is
         * what goes live: an approval counts only if a reviewer approved this
         * exact content, which a draft approval almost never is.
         */
        const fingerprint = draftFingerprint(source.snapshot);

        return prisma.$transaction((tx) =>
            // A restore is a publish, and goes through the one path that
            // repoints the live site (KTD-3): it says which route it took
            // (#278) and records a bypass (#279) like any other.
            putLive(tx, {
                site: { id: siteId, organizationId: ctx.organizationId },
                snapshot: source.snapshot,
                source: "restore",
                actor: { userId: ctx.userId, owner: isOwner(ctx) },
                override: options.override,
                fingerprint,
                template: {
                    id: source.templateId,
                    version: source.templateVersion,
                },
                pageId: source.pageId,
                path: source.path,
            }).then(
                ({
                    publicationId,
                    publishedAt,
                    bypassed,
                    overridden,
                    route,
                }) => ({
                    publicationId,
                    publishedAt,
                    bypassed,
                    overridden,
                    route,
                }),
            ),
        );
    }

    // -----------------------------------------------------------------------
    // Draft section editing (S2-005) — authorize `section:write`
    // -----------------------------------------------------------------------

    /**
     * Return a page's editable DRAFT PageVersion + its ordered sections,
     * creating an empty DRAFT if the page has none yet. Requires `section:write`
     * (this is the editor's load path). The site and page are proven to belong
     * to `ctx.organizationId` first, so a cross-tenant id is a 404.
     */
    async getPageDraft(
        ctx: OrganizationContext,
        siteId: string,
        pageId: string,
    ): Promise<PageDraftView> {
        authorize(ctx, "section:write");
        await assertSiteInOrg(ctx, siteId);
        await assertPageInSite(ctx, siteId, pageId);

        const version = await getOrCreateDraftVersion(prisma, ctx, pageId);
        const sections = await prisma.section.findMany({
            where: { pageVersionId: version.id },
            orderBy: { order: "asc" },
            select: {
                id: true,
                type: true,
                contractVersion: true,
                order: true,
                content: true,
                hidden: true,
                key: true,
            },
        });
        const pending = await this.pendingSectionChanges([siteId]);
        return {
            pageId,
            pageVersionId: version.id,
            status: "DRAFT",
            // What the editor has to send back when it saves (#285).
            revision: version.revision,
            /*
             * Sanitized on the way OUT as well (#280). The editor's preview
             * renders rich fields as HTML, and a row saved before sanitize-on-
             * write existed, or written by any other path, must not reach it
             * raw. It also cleans the row for good: the editor saves back what
             * it was given.
             */
            sections: sections.map((section) => ({
                ...section,
                content: sanitizeSectionContent(
                    section.content,
                    getSectionContract(section.type, section.contractVersion)
                        ?.sanitizedFields ?? [],
                ) as typeof section.content,
            })),
            // The editor's first read of the count, before any autosave.
            pendingSectionChanges: pending.get(siteId)?.sections ?? null,
            pendingSiteChanges: pending.get(siteId)?.site ?? null,
            pendingChanges: pending.get(siteId)?.units.length ?? null,
        };
    }

    /**
     * Replace a page's DRAFT sections with an ordered list. Requires
     * `section:write`. EVERY incoming section is validated through the section
     * contract (`parseSectionContent`) BEFORE any write; the first failure
     * rejects the whole request with a `400` naming the offending index and
     * reason (nothing is written). On success, in ONE transaction the draft's
     * existing Section rows are deleted and replaced with new rows whose
     * `order = array index` (a whole-list replace keeps ordering gap-free and
     * the write atomic). The persisted `content` is the contract-NORMALIZED
     * value (defaults applied), with the contract's rich fields SANITIZED. Publish
     * sanitizes again, but the editor preview renders what is stored here, so
     * cleaning only at publish left it rendering raw HTML (#280).
     */
    async replaceDraftSections(
        ctx: OrganizationContext,
        siteId: string,
        pageId: string,
        dto: UpdateDraftSectionsDto,
    ): Promise<PageDraftView> {
        authorize(ctx, "section:write");
        await assertSiteInOrg(ctx, siteId);
        await assertPageInSite(ctx, siteId, pageId);

        // Validate the entire list up front — reject before touching the DB.
        const parsed = dto.sections.map((section) =>
            parseSectionContent(
                section.type,
                section.contractVersion,
                section.content,
            ),
        );
        /*
         * A section this request does not CHANGE is not re-validated (#275,
         * review of #328). One stored before its contract tightened fails
         * validation for ever, and since every save sends the whole list, it
         * used to make every save of its page fail too: nothing on that page
         * could be saved until someone found and rewrote it. A section equal
         * to the stored one under the same key (type, version and content;
         * key order ignored, since jsonb reorders keys) is carried through as
         * stored. Anything new or changed is validated as before, so nothing
         * invalid can be ADDED this way. Read only when something fails, so
         * an ordinary save costs nothing extra.
         */
        const stored = parsed.some((r) => !r.success)
            ? await storedDraftSectionsByKey(ctx, pageId)
            : new Map<string, StoredSection>();
        const seenKeys = new Set<string>();
        const validated = dto.sections.map((section, index) => {
            const result = parsed[index];
            if (!result.success) {
                const unchanged = section.key
                    ? stored.get(section.key)
                    : undefined;
                if (
                    unchanged?.type === section.type &&
                    unchanged.contractVersion === section.contractVersion &&
                    isDeepStrictEqual(unchanged.content, section.content)
                ) {
                    return {
                        type: section.type,
                        contractVersion: section.contractVersion,
                        order: index,
                        // Already sanitized when it was first stored.
                        content: unchanged.content,
                        // Hiding is not content: a stored-invalid section can
                        // still be hidden or shown.
                        hidden: section.hidden ?? false,
                        key: claimKey(seenKeys, section.key),
                    };
                }
                // `details` is what the exception filter forwards: the
                // editor points at the section by its index.
                throw new BadRequestException({
                    message: `Section at index ${index} is invalid: ${result.error.message}`,
                    details: {
                        index,
                        section: {
                            type: section.type,
                            contractVersion: section.contractVersion,
                        },
                    },
                });
            }
            return {
                type: section.type,
                contractVersion: section.contractVersion,
                order: index,
                content: sanitizeSectionContent(
                    result.data,
                    result.contract.sanitizedFields,
                ),
                // Absent means visible — see DraftSectionInputDto.hidden.
                hidden: section.hidden ?? false,
                /*
                 * An absent key means a section the editor has just added, so
                 * one is minted. A present key is carried through untouched:
                 * that is the whole point — this row is about to be deleted and
                 * recreated, and the key is what survives it.
                 *
                 * A REPEATED key is minted afresh. Keys are unique per page
                 * version, so a duplicate would fail the whole save at the
                 * database — and the case that produces one (duplicating a
                 * section) should give the copy its own identity anyway, not
                 * inherit the original's notes.
                 */
                key: claimKey(seenKeys, section.key),
            };
        });

        // A section's anchor is an element id on its page, so a page holds
        // each one once (`section-frame.ts`). Refused with the second use's
        // index, so the editor points at the block that repeats it.
        const repeated = repeatedAnchor(validated);
        if (repeated) {
            throw new BadRequestException({
                message: `Section at index ${repeated.index} is invalid: another section on this page already uses the link name "${repeated.anchor}"`,
                details: { index: repeated.index, field: "anchor" },
            });
        }

        // A Product grid names only this business's collection and products
        // (G12). An id its stored self already named passes, so a deleted
        // product never blocks the page's later saves; the flag says so.
        await assertGridRefsOwned(ctx.organizationId, validated, () =>
            storedDraftSectionsByKey(ctx, pageId),
        );

        const draft = await prisma.$transaction(async (tx) => {
            const version = await getOrCreateDraftVersion(tx, ctx, pageId);

            /*
             * Optimistic concurrency (#285).
             *
             * This method DELETES every section on the page and recreates the
             * list the client sent, so two tabs — or two people — on one page
             * each save their whole list and the last write wins. The loser's
             * work vanishes with no conflict, no error and no trace, and any
             * note pinned to a section only they had is orphaned with it.
             *
             * A client that sends the revision it was given gets a 409 when the
             * draft has moved on. One that sends none is trusted, because a
             * caller that never read the draft cannot be clobbering an edit it
             * saw — and requiring it would break every existing client the day
             * this shipped.
             */
            if (
                dto.revision !== undefined &&
                dto.revision !== version.revision
            ) {
                /*
                 * Who saved it since (C12): whoever last edited a section
                 * of this draft. Said by name, never as presence; when it
                 * was this person, from another tab or window, `you`
                 * says so (editor audit, 21 Nov), never "someone else".
                 */
                const edits = await tx.section.findMany({
                    where: {
                        pageVersionId: version.id,
                        lastEditedByUserId: { not: null },
                    },
                    orderBy: { lastEditedAt: "desc" },
                    take: 1,
                    select: { lastEditedByUserId: true },
                });
                const byId =
                    edits.length > 0 ? edits[0].lastEditedByUserId : null;
                const you = byId === ctx.userId;
                const users =
                    byId && !you
                        ? await prisma.user.findMany({
                              where: { id: byId },
                              select: { name: true, email: true },
                          })
                        : [];
                const by =
                    users.length > 0 ? (users[0].name ?? users[0].email) : null;
                throw new ConflictException({
                    message: you
                        ? "You saved this page in another tab or window while editing here. Reload to see that version."
                        : "Someone else saved this page while you were editing. Reload to see their version.",
                    code: "DRAFT_REVISION_MISMATCH",
                    yours: dto.revision,
                    current: version.revision,
                    by,
                    you,
                    // Only `details` reaches the client past the error
                    // filter: who it was travels there.
                    details: { by, you },
                });
            }

            /*
             * Who changed what (change units, U7): read before the rows go,
             * so a section this save leaves as it was keeps its stamp and
             * only what changed is stamped with this person.
             */
            const previous = await tx.section.findMany({
                where: { pageVersionId: version.id },
                select: {
                    key: true,
                    type: true,
                    contractVersion: true,
                    content: true,
                    hidden: true,
                    lastEditedByUserId: true,
                    lastEditedAt: true,
                },
            });
            const carried = carryStamps(previous, validated, {
                userId: ctx.userId,
                at: new Date(),
            });

            await tx.section.deleteMany({
                where: { pageVersionId: version.id },
            });
            if (validated.length > 0) {
                await tx.section.createMany({
                    data: validated.map((s, i) => ({
                        pageVersionId: version.id,
                        organizationId: ctx.organizationId,
                        type: s.type,
                        contractVersion: s.contractVersion,
                        order: s.order,
                        content: s.content as Prisma.InputJsonValue,
                        hidden: s.hidden,
                        key: s.key,
                        ...carried.stamps[i],
                    })),
                });
            }
            // A removed section has no row left to say who removed it.
            await stampDraftEditors(
                tx,
                siteId,
                ctx.userId,
                carried.removed.map((key) => `section:${pageId}:${key}`),
            );
            const sections = await tx.section.findMany({
                where: { pageVersionId: version.id },
                orderBy: { order: "asc" },
                select: {
                    id: true,
                    type: true,
                    contractVersion: true,
                    order: true,
                    content: true,
                    hidden: true,
                    key: true,
                },
            });
            // Bumped in the same transaction as the write it describes, so a
            // reader can never see the new sections at the old revision.
            const bumped = await tx.pageVersion.update({
                where: { id: version.id },
                data: { revision: { increment: 1 } },
                select: { revision: true },
            });

            return {
                pageId,
                pageVersionId: version.id,
                status: "DRAFT" as const,
                revision: bumped.revision,
                sections,
            };
        });

        /*
         * Recount AFTER the transaction commits — this reads through `prisma`,
         * not `tx`, so inside it the sections it is counting would not exist
         * yet. The editor's top bar reads this, which is how the number stays
         * true across a session without the browser ever computing its own.
         */
        const pending = await this.pendingSectionChanges([siteId]);
        return {
            ...draft,
            pendingSectionChanges: pending.get(siteId)?.sections ?? null,
            pendingSiteChanges: pending.get(siteId)?.site ?? null,
            pendingChanges: pending.get(siteId)?.units.length ?? null,
        };
    }

    // -----------------------------------------------------------------------
    // Immutable publish (S2-005) — authorize `site:publish`
    // -----------------------------------------------------------------------

    /**
     * The draft as a snapshot would see it, or null when the site does not
     * match `where`. Shared by publish and by draft previews (#198). `db`
     * is a transaction when the read must see what its lock holder sees.
     */
    async loadDraftSite(
        where: Prisma.SiteWhereInput,
        db: Pick<Prisma.TransactionClient, "site"> = prisma,
    ): Promise<DraftSite | null> {
        return db.site.findFirst({ where, select: draftSiteSelect });
    }

    /**
     * Build the self-contained, SANITIZED snapshot of a draft. Pure: reads
     * nothing, writes nothing, throws on a section that fails its contract.
     *
     * ONE builder for publish and for preview (#198). A preview built any
     * other way would eventually show a reviewer something publish does not
     * write — a resolved menu, a sanitized footer, a hidden section — and
     * their notes would be about a site that never goes live.
     */
    buildSnapshot(
        site: DraftSite,
        publishedAt: Date,
        /**
         * `lenient` keeps a section that fails its contract instead of
         * throwing (#282). The pending-change count is a read and must not
         * fail; publish is not lenient.
         *
         * `invalid` is lenient too, and gathers each kept section with the
         * reason it can't publish: publish then refuses only one that is
         * still in what goes live (a left-out one stays in the draft, U8).
         */
        options: { lenient?: boolean; invalid?: Map<unknown, string> } = {},
    ): SiteSnapshot {
        // v2 buttons name a page by id; the snapshot needs its path (#207).
        // Built from the pages this publish will write, so a hidden page
        // resolves to nothing rather than to a path the live site 404s.
        const resolvePage = pagePathResolver(site.pages);
        const pages = site.pages.map((page) => {
            // `versions` holds the page's latest DRAFT (query `take: 1`) or is
            // empty when the page has none; flatMap yields that draft's ordered
            // sections, or [] — no draft, no sections.
            const sections = page.versions.flatMap((version) =>
                version.sections.map((section) => {
                    /*
                     * Defensive: a draft section should already be
                     * contract-valid, but publish is the last gate before an
                     * immutable write.
                     *
                     * Parsing and SANITIZING the contract-flagged rich fields
                     * (e.g. richText.value) happens in `toPublishableSection`,
                     * which the pending-change count also calls. That shared
                     * call is deliberate: the count is a diff against this
                     * snapshot, so it has to be computed over the same bytes
                     * this writes, not over the raw draft.
                     */
                    const result = toPublishableSection(section, resolvePage);
                    if (result.ok) return result.section;
                    const message = `Cannot publish: page "${page.path}" has an invalid "${section.type}" section (${result.error})`;
                    if (options.lenient || options.invalid) {
                        const kept = {
                            type: section.type,
                            contractVersion: section.contractVersion,
                            content: section.content,
                        };
                        options.invalid?.set(kept, message);
                        return kept;
                    }
                    throw new BadRequestException(message);
                }),
            );
            return {
                path: page.path,
                title: page.title,
                isHome: page.isHome,
                // A module page says what it is (G14), so the site can draw
                // it at its route. A free-form page carries nothing new, so
                // every snapshot of a site without module pages is byte for
                // byte what it was.
                ...(isModulePageKind(page.kind) ? { kind: page.kind } : {}),
                // The page's own Google title, text, share image and "Show
                // on Google" (KTD-7), only those set.
                ...pageHead(page),
                sections,
            };
        });
        /*
         * Old page links that forward (KTD-3), only to a page this publish
         * serves. Only when there are some: a site without keeps a snapshot
         * byte for byte what it was.
         */
        const redirects = snapshotRedirects(
            site.redirects,
            new Set(pages.map((p) => p.path)),
        );

        const publishedStyle = parseSiteStyle(site.style);
        const draftFooter = parseSiteFooter(site.footer);
        /*
         * The footer travels SANITIZED (#202).
         *
         * Same boundary as `richText.value`: authorable HTML is cleaned here,
         * before the immutable write, so the renderer only ever reads content
         * that is already safe and never sanitizes at read time. It runs
         * through the sanitizer whatever the format says, rather than making
         * the safety of a permanent write depend on a string the client sent.
         */
        const publishedFooter = sanitizedFooter(draftFooter);
        const icon = draftIcon(site);
        const snapshot: SiteSnapshot = {
            site: {
                name: site.name,
                slug: site.slug,
                // Search + social travel INTO the snapshot (#188). The public
                // renderer reads only this table, so a title left behind here
                // would never reach a search engine no matter how many times
                // the merchant saved it.
                seoTitle: site.seoTitle,
                seoDescription: site.seoDescription,
                socialImageUrl: site.socialImageUrl,
                // Where this site's posts live (#232). In the snapshot because
                // the renderer routes on it, and a snapshot is the site as it
                // was served: moving the prefix later must not retarget links
                // inside pages already published.
                postsPrefix: site.postsPrefix,
                // The picture with its measurements (#220). WhatsApp draws the
                // large card only when og:image:width/height are present, so
                // a URL alone was a smaller card than the merchant had chosen.
                // `socialImageUrl` stays beside it for snapshots read by an
                // older renderer.
                socialImage: site.socialImageUrl
                    ? {
                          url: site.socialImageUrl,
                          width: site.socialImageWidth,
                          height: site.socialImageHeight,
                      }
                    : null,
                // The site's own icon (DEC-124), only when it has one: a
                // site without keeps a snapshot byte for byte what it was,
                // so an approval given before icons still covers its draft.
                // The logo that stands in is the business's and is read
                // live, never copied here.
                ...(icon ? { icon } : {}),
                /*
                 * The look travels with the content (#189). Normalized here so
                 * a snapshot is always complete, never half-styled by whatever
                 * the draft happened to hold.
                 *
                 * `style` is the merchant's CHOICES — palette keys and slider
                 * numbers. Kept for provenance and for anything that wants to
                 * know what was picked.
                 */
                style: publishedStyle,
                /*
                 * `styleVariables` is those choices already RESOLVED into the
                 * `--site-*` custom properties the renderer reads.
                 *
                 * Resolved here rather than in the renderer for two reasons.
                 * A Publication is meant to be self-contained, and a renderer
                 * that had to turn "clay" into an HSL triple would need its own
                 * copy of the palette — the exact drift `siteStyleOptions`
                 * exists to prevent, one app further out. And a snapshot is the
                 * site AS IT WAS SERVED: retuning a swatch later should not
                 * silently restyle everything anyone has already published.
                 */
                styleVariables: siteStyleVariables(publishedStyle),
                /*
                 * The look (DEC-172, KD1), beside the variables it already
                 * shaped (its safe colours), for the renderer's tokens and
                 * block defaults. Only when the site has one: a Classic
                 * site's snapshot is byte for byte what it was.
                 */
                ...(publishedStyle.look ? { look: publishedStyle.look } : {}),
                footer: publishedFooter,
                /*
                 * The menu, RESOLVED (#206): page ids become paths and default
                 * labels, over the pages this publish writes — so a hidden
                 * page's entry is simply absent. Same reason style and button
                 * actions resolve here: the snapshot is the site as served.
                 */
                navigation: withInPageNavigation(
                    resolveSiteNavigation(
                        parseSiteNavigation(site.navigation),
                        site.pages,
                    ),
                    // The home page's own sections, as this publish writes
                    // them: each one with a menu label leads the menu.
                    pages.find((p) => p.isHome)?.sections ?? [],
                ),
            },
            pages,
            ...(redirects.length > 0 ? { redirects } : {}),
            /*
             * Each page's id and its sections' keys, by link (change units,
             * U7): what lets the next draft be diffed section by section and
             * a change be left out (U8). Not content: left out of the draft
             * fingerprint, so an approval still covers the same work.
             */
            keys: Object.fromEntries(
                site.pages.map((page) => [
                    page.path,
                    {
                        id: page.id,
                        sections: page.versions.flatMap((v) =>
                            v.sections.map((x) => x.key),
                        ),
                    },
                ]),
            ),
            publishedAt: publishedAt.toISOString(),
        };
        return snapshot;
    }

    /**
     * Publish the site: build a self-contained, SANITIZED snapshot of every
     * page from its current DRAFT version, then — in ONE transaction — append a
     * new immutable {@link Publication} and repoint `Site.currentPublicationId`
     * at it. Requires `site:publish`. The site must belong to
     * `ctx.organizationId` (else 404).
     *
     * Immutability: a Publication is NEVER updated. Republishing inserts a NEW
     * row and repoints the live pointer; rollback is simply repointing to an
     * older row. Rich fields the contract flags (`richText.value`) are sanitized
     * on the way IN, so the snapshot the public renderer reads is already safe.
     *
     * The DRAFT PageVersions are intentionally left DRAFT (not flipped to
     * PUBLISHED): the draft stays the durable working copy for the next edit,
     * and the immutable Publication is the published artifact. Republish just
     * re-snapshots the current drafts.
     */
    async publishSite(
        ctx: OrganizationContext,
        siteId: string,
        /**
         * An owner publishing past "Publishing needs approval" (DEC-071,
         * R10): with the setting on, a direct publish is refused (409)
         * unless an owner overrides, and the override is recorded. 403
         * from anyone else.
         */
        options: {
            override?: boolean;
            confirm?: ConfirmDraft;
            /**
             * Change units that stay in the draft and go out as they are
             * live (U8, KTD-5): `leaveOutOf`.
             */
            leaveOut?: readonly string[];
        } = {},
    ): Promise<PublishResult> {
        authorize(ctx, "site:publish");
        assertOverrideAllowed(ctx, options.override);

        const site = await this.loadDraftSite({
            id: siteId,
            organizationId: ctx.organizationId,
            deletedAt: null,
        });
        if (!site) {
            throw new NotFoundException(`Site "${siteId}" not found`);
        }

        const publishedAt = new Date();
        /*
         * Lenient here, with what can't publish gathered: a broken section
         * that is left out stays in the draft and blocks nothing (U8). One
         * still in what goes live is refused below, in the same words.
         */
        const invalid = new Map<unknown, string>();
        const draftSnapshot = this.buildSnapshot(site, publishedAt, {
            invalid,
        });
        /*
         * Leave out and per-change approval (DEC-226) belong to the Website
         * area: with it off, a publish takes the whole draft and "Publishing
         * needs approval" refuses it whole, as before (DEC-071, owner 21 Nov).
         */
        const area = websiteAreaOn();
        const asked = area ? (options.leaveOut ?? []) : [];

        const published = await prisma.$transaction(async (tx) => {
            await lockSite(tx, site.id);
            if (options.confirm) await options.confirm(tx, site);
            /*
             * Leave out (U8) and per-change approval (U9): composed against
             * the live version under the lock, so a publish that lands
             * meanwhile is what left-out changes keep.
             */
            const current = await tx.site.findUniqueOrThrow({
                where: { id: site.id },
                select: {
                    publishNeedsApproval: true,
                    currentPublication: { select: { snapshot: true } },
                },
            });
            const liveSnapshot = current.currentPublication?.snapshot ?? null;
            const leaveOut = [...asked];
            /*
             * "Publishing needs approval" (DEC-226, KTD-6): a teammate's
             * change nobody approved is left out and stays waiting; an
             * owner's override takes everything, recorded by `putLive`. A
             * first publish has no changes to name, and goes as before.
             */
            const gated =
                area &&
                liveSnapshot !== null &&
                options.override !== true &&
                (await approvalApplies(
                    ctx.organizationId,
                    current.publishNeedsApproval,
                ));
            if (gated) {
                const units = await this.unitsInTx(
                    tx,
                    site.id,
                    draftSnapshot,
                    liveSnapshot,
                );
                const held = await heldForApproval(tx, {
                    organizationId: ctx.organizationId,
                    siteId: site.id,
                    userId: ctx.userId,
                    units,
                });
                const out = new Set([...leaveOut, ...held]);
                // Nothing approved would go out: refused, as before U9.
                if (units.every((u) => out.has(u.key))) {
                    throw held.length > 0
                        ? changesAwaitApproval(held)
                        : approvalRequired();
                }
                leaveOut.push(...held.filter((k) => !asked.includes(k)));
            }
            let snapshot = draftSnapshot;
            let leftOut: string[] = [];
            if (leaveOut.length > 0) {
                const composed = leaveOutOf(
                    draftSnapshot,
                    liveSnapshot,
                    leaveOut,
                );
                snapshot = composed.snapshot as unknown as SiteSnapshot;
                leftOut = composed.leftOut;
            }
            const alsoLeftOut = leftOut.filter((k) => !asked.includes(k));
            for (const page of snapshot.pages as { sections: unknown[] }[]) {
                for (const section of page.sections) {
                    const message = invalid.get(section);
                    if (message) throw new BadRequestException(message);
                }
            }
            /*
             * A template's note to the owner never goes live (DEC-141): the
             * first starters put "Say what you do and where, in one line."
             * under every headline, and customers read it. Refused in the
             * words the pre-publish check uses, which names the block.
             */
            if (hasOwnerNote(snapshot.pages)) {
                throw new ConflictException({
                    message: OWNER_NOTE_MESSAGE,
                    details: { reason: "ownerNote" },
                });
            }
            /*
             * Approval gates nothing, and says so (#199, #278). The epic's
             * rule: if a review was asked for and has not been answered for
             * THIS draft, publishing is RECORDED as a bypass, not prevented.
             *
             * The fingerprint is of the snapshot about to be written, so an
             * approval of an earlier draft does not cover this one.
             */
            const fingerprint = draftFingerprint(snapshot);
            /*
             * No web address, no publish (DEC-069, L5): the one pre-publish
             * flag that blocks (`checkAddress`). Asked here, beside the
             * write, so an address removed mid-publish is not missed.
             */
            const addressed = await tx.site.findUniqueOrThrow({
                where: { id: site.id },
                select: { subdomain: true },
            });
            if (!addressed.subdomain) {
                throw new ConflictException({
                    message: ADDRESS_MISSING_MESSAGE,
                    details: { field: "subdomain", reason: "addressMissing" },
                });
            }

            /*
             * Through the one path that repoints the live site (KTD-3). It
             * asks the review standing INSIDE this transaction (#278): a
             * verdict posted while a publish is in flight is not missed.
             *
             * The Publication's required template stamp is the site's own
             * template (KTD-7); a site made before that was recorded
             * stamps the starter, as every publish did until then.
             */
            const live = await putLive(tx, {
                site: { id: site.id, organizationId: ctx.organizationId },
                snapshot,
                source: "publish",
                actor: { userId: ctx.userId, owner: isOwner(ctx) },
                override: options.override,
                fingerprint,
                template: publicationTemplate(site),
                publishedAt,
                leftOut,
                unitsApproved: gated,
            });
            return {
                publicationId: live.publicationId,
                publishedAt: live.publishedAt,
                currentPublicationId: live.publicationId,
                bypassed: live.bypassed,
                overridden: live.overridden,
                route: live.route,
                alsoLeftOut,
            };
        });
        // The first time one of the business's websites went live
        // (DEC-125). After the commit; stored once by the ledger, and it
        // swallows its own errors.
        await this.activation?.firstSitePublished(ctx.organizationId, site.id);
        return published;
    }

    // -----------------------------------------------------------------------
    // Public read (S2-005) — NO auth; only the current immutable Publication
    // -----------------------------------------------------------------------

    /**
     * Public: resolve a site by its platform subdomain to its CURRENT
     * publication snapshot. Returns 404 if the subdomain is unknown, the site is
     * soft-deleted, or the site has never published. DRAFTS ARE NEVER RETURNED —
     * only `currentPublication.snapshot` is read.
     */
    async getPublicationBySubdomain(
        subdomain: string,
    ): Promise<PublicSiteView> {
        // A test host's label is never a live address (DEC-071, KTD-7), even
        // if a site somehow held one: refused before anything is read.
        const root = siteRootDomain();
        if (isTestShapedHost(`${subdomain}.${root}`, root)) {
            throw new NotFoundException(
                `No published site found for subdomain "${subdomain}"`,
            );
        }
        return this.resolveCurrentPublication(
            { subdomain, deletedAt: null },
            `subdomain "${subdomain}"`,
        );
    }

    /**
     * Public: resolve a VERIFIED custom hostname to its site's CURRENT
     * publication (#200). Ownership was proven by DNS before the row reached
     * VERIFIED, and only a VERIFIED row routes — a PENDING claim on someone
     * else's hostname resolves nothing. Same read guarantees as
     * {@link getPublicationBySubdomain}.
     *
     * A domain its plan has paused (DEC-139) shows nothing either: the 404
     * says so and names the site's Saroh address (`domain-paused.ts`), and
     * the renderer sends the visitor there.
     */
    async getPublicationByHostname(hostname: string): Promise<PublicSiteView> {
        // A test host is never served the live site (DEC-071, KTD-7).
        if ((await siteHostMode(hostname)).mode === "test") {
            throw new NotFoundException(
                `No published site found for hostname "${hostname}"`,
            );
        }
        const domain = await prisma.domain.findUnique({
            where: { hostname: hostname.trim().toLowerCase() },
            select: { status: true, siteId: true, organizationId: true },
        });
        if (domain?.status !== "VERIFIED" || !domain.siteId) {
            throw new NotFoundException(
                `No published site found for hostname "${hostname}"`,
            );
        }
        const paused = await domainPausedHere({
            organizationId: domain.organizationId,
            siteId: domain.siteId,
        });
        if (paused) throw paused;
        return this.resolveCurrentPublication(
            { id: domain.siteId, deletedAt: null },
            `hostname "${hostname}"`,
        );
    }

    /**
     * PUBLIC: a site's live posts, newest first (#232).
     *
     * Reads each post's CURRENT publication and nothing else, so an unpublished
     * or taken-down post is structurally unreachable — the same guarantee the
     * page reads give. The snapshot each row carries is what publish wrote.
     */
    async getPublicPosts(siteId: string): Promise<{ posts: unknown[] }> {
        // A post a move to a lower plan paused is hidden (#800).
        const kept = await keptPostsOnSite(siteId);
        const posts = await prisma.post.findMany({
            where: {
                siteId,
                currentPublicationId: { not: null },
                // Offline with its business (#921).
                site: {
                    deletedAt: null,
                    organization: SITE_ONLINE_ORGANIZATION,
                },
                AND: [kept],
            },
            orderBy: { publishedAt: "desc" },
            // Bounded (02 W6): every public posts read pays for the list.
            take: PUBLIC_POSTS_LISTED,
            select: { currentPublication: { select: { snapshot: true } } },
        });
        return {
            posts: posts
                .map((p) => p.currentPublication?.snapshot)
                .filter((s) => s !== undefined),
        };
    }

    /**
     * PUBLIC: one live post by its slug (#232). 404 when the post does not
     * exist, is not live, or belongs to another site.
     */
    async getPublicPost(siteId: string, slug: string): Promise<PublicSiteView> {
        const kept = await keptPostsOnSite(siteId);
        const post = await prisma.post.findFirst({
            where: {
                siteId,
                // The link it is LIVE at (U17a): a draft's new link isn't
                // served until it is published, and the live one keeps
                // working until then.
                currentPublication: {
                    snapshot: { path: ["post", "slug"], equals: slug },
                },
                currentPublicationId: { not: null },
                // Offline with its business (#921).
                site: {
                    deletedAt: null,
                    organization: SITE_ONLINE_ORGANIZATION,
                },
                AND: [kept],
            },
            select: {
                currentPublication: {
                    select: { snapshot: true, publishedAt: true },
                },
            },
        });
        if (!post?.currentPublication) {
            throw new NotFoundException(`No published post at "${slug}"`);
        }
        return {
            snapshot: post.currentPublication.snapshot,
            publishedAt: post.currentPublication.publishedAt,
        };
    }

    /**
     * Public: resolve a site by id to its CURRENT publication snapshot. Same
     * guarantees as {@link getPublicationBySubdomain}: only the immutable
     * current Publication is ever exposed; drafts are never reachable here.
     */
    async getPublicationBySiteId(siteId: string): Promise<PublicSiteView> {
        return this.resolveCurrentPublication(
            { id: siteId, deletedAt: null },
            `site "${siteId}"`,
        );
    }

    /**
     * Shared public resolver: load ONLY `currentPublication.snapshot` for the
     * matched site. Because the query selects nothing but the current
     * Publication, there is no path by which a draft or another org's content
     * could be returned. 404 when the site is missing or unpublished.
     */
    private async resolveCurrentPublication(
        where: Prisma.SiteWhereInput,
        label: string,
    ): Promise<PublicSiteView> {
        const site = await prisma.site.findFirst({
            // A second lock (DEC-071, KTD-2): the live pointer only ever names
            // a LIVE row, and a real host is never served anything else.
            // A deleted business's site is offline (#921): it reads as never
            // published, from every address.
            where: {
                AND: [
                    where,
                    { currentPublication: { kind: "LIVE" } },
                    { organization: SITE_ONLINE_ORGANIZATION },
                ],
            },
            select: {
                id: true,
                organizationId: true,
                subdomain: true,
                currentPublication: {
                    select: { snapshot: true, publishedAt: true },
                },
                organization: { select: { isDemo: true, isShowcase: true } },
            },
        });
        if (!site?.currentPublication) {
            throw new NotFoundException(`No published site found for ${label}`);
        }
        const { snapshot, publishedAt } = site.currentPublication;
        // Module pages show only while their module is on (G15); the
        // organization comes from the Site, never from the caller.
        const modules = await publicModulePageStates(
            snapshot,
            site.organizationId,
        );
        return {
            // Our team's bound people, checked live (team-live.ts).
            // Copied product reviews, kept only while still published.
            snapshot: (await liveReviewSnapshot(
                await liveTeamSnapshot(
                    snapshot,
                    site.organizationId,
                    this.media,
                ),
                site.organizationId,
            )) as typeof snapshot,
            publishedAt,
            siteId: site.id,
            organizationId: site.organizationId,
            ...(modules ? { modules } : {}),
            icon: await publicSiteIcon(snapshot, site.organizationId),
            primaryHost: await primaryHostOf(site),
            // A demo business (DEC-188): its pages say "This is a demo"
            // where Book and Pay would be. Absent otherwise.
            ...(site.organization.isDemo ? { demo: true as const } : {}),
            // A showcase business (DEC-284): its pages say noindex.
            ...(site.organization.isShowcase ? { noindex: true as const } : {}),
        };
    }

    // -----------------------------------------------------------------------
    // Shared tenant-scoping + draft helpers
    // -----------------------------------------------------------------------

    /** Prove `siteId` is a live site in the ctx org, or 404. */
    // -----------------------------------------------------------------------
    // Review — notes pinned to sections, and one approval (#193)
    // -----------------------------------------------------------------------

    /**
     * Every note on a site, newest first, with the section each is about
     * resolved against the CURRENT draft.
     *
     * A note whose section is gone comes back with `orphaned: true` rather than
     * being filtered out. Someone wrote it, nobody acted on it, and the section
     * it was about was deleted — dropping it would lose exactly the feedback
     * that most needs seeing.
     */
    async listComments(
        ctx: OrganizationContext,
        siteId: string,
        /**
         * A test release's notes instead of the draft's (T8), each resolved
         * against the release's frozen pages rather than the draft.
         */
        testReleaseId?: string,
    ): Promise<CommentView[]> {
        authorize(ctx, "site:read");
        await assertSiteInOrg(ctx, siteId);
        const release = testReleaseId
            ? await releaseUnderReview(ctx, siteId, testReleaseId, {
                  open: false,
              })
            : null;
        const frozen = release
            ? await frozenPages(ctx.organizationId, release.id)
            : null;

        const [comments, pages, approvedAt] = await Promise.all([
            prisma.siteComment.findMany({
                where: {
                    siteId,
                    organizationId: ctx.organizationId,
                    // The draft's notes and a release's are kept apart: a
                    // note on a release is about bytes the draft may no
                    // longer hold.
                    testReleaseId: release?.id ?? null,
                },
                orderBy: { createdAt: "desc" },
                select: {
                    id: true,
                    pageId: true,
                    pageTitle: true,
                    sectionKey: true,
                    postId: true,
                    postTitle: true,
                    // The live title while the post exists (DEC-200 U8).
                    post: { select: { title: true } },
                    body: true,
                    quote: true,
                    resolvedAt: true,
                    createdAt: true,
                    author: { select: { id: true, name: true, email: true } },
                },
            }),
            prisma.page.findMany({
                where: { siteId, organizationId: ctx.organizationId },
                select: {
                    id: true,
                    title: true,
                    path: true,
                    versions: {
                        where: { status: "DRAFT" },
                        orderBy: { createdAt: "desc" },
                        take: 1,
                        select: { sections: { select: { key: true } } },
                    },
                },
            }),
            this.lastApprovalAt(ctx, siteId, release?.id ?? null),
        ]);
        const mayChange =
            allows(ctx, "site:comment") && (release?.isOpen ?? true);

        // Which section keys still exist, per page.
        const live = new Map<string, Set<string>>(
            pages.map((page) => [
                page.id,
                new Set(
                    page.versions.flatMap((v) => v.sections.map((x) => x.key)),
                ),
            ]),
        );
        const titles = new Map(pages.map((p) => [p.id, p.title]));
        const paths = new Map(pages.map((p) => [p.id, p.path]));
        const attached = (pageId: string, sectionKey: string): boolean =>
            frozen
                ? // A release's page never changes; its path is how the
                  // frozen snapshot names it.
                  isOnFrozenPage(frozen, paths.get(pageId), sectionKey)
                : (live.get(pageId)?.has(sectionKey) ?? false);

        return comments.map((c) => ({
            id: c.id,
            pageId: c.pageId,
            // The live title while the page exists; the one stored with the
            // note once it does not (#277).
            pageTitle:
                (c.pageId === null ? null : titles.get(c.pageId)) ??
                c.pageTitle,
            sectionKey: c.sectionKey,
            postId: c.postId,
            postTitle: c.post?.title ?? c.postTitle ?? null,
            body: c.body,
            quote: c.quote,
            resolvedAt: c.resolvedAt,
            createdAt: c.createdAt,
            author: {
                id: c.author.id,
                name: personName(ctx, c.author),
            },
            // A note whose page (or post) is gone is orphaned by definition.
            orphaned:
                c.sectionKey === null
                    ? c.postId === null
                    : c.pageId === null || !attached(c.pageId, c.sectionKey),
            editable:
                mayChange &&
                c.author.id === ctx.userId &&
                c.resolvedAt === null &&
                (!approvedAt || c.createdAt > approvedAt),
            mine: c.author.id === ctx.userId,
        }));
    }

    /**
     * When the latest APPROVED verdict on a note's target was recorded: the
     * draft's (no release) or that test release's. Notes written before it
     * are history (R13, owner 29 Oct).
     */
    private async lastApprovalAt(
        ctx: OrganizationContext,
        siteId: string,
        testReleaseId: string | null,
    ): Promise<Date | null> {
        const row = await prisma.siteApproval.findFirst({
            where: {
                siteId,
                organizationId: ctx.organizationId,
                outcome: "APPROVED",
                testReleaseId,
            },
            orderBy: { createdAt: "desc" },
            select: { createdAt: true },
        });
        return row?.createdAt ?? null;
    }

    /**
     * The one where-clause that finds AND changes the caller's own note
     * (R13): theirs, open, written after the latest approval of its target.
     * Refuses up front, in words, what it can already see is not allowed;
     * a settle or an approval that lands between this read and the write is
     * caught by the clause itself (`noteRaceRefusal`).
     */
    private async ownOpenNote(
        ctx: OrganizationContext,
        siteId: string,
        commentId: string,
    ): Promise<Prisma.SiteCommentWhereInput> {
        authorize(ctx, "site:comment");
        await assertSiteInOrg(ctx, siteId);
        const scope = {
            id: commentId,
            siteId,
            organizationId: ctx.organizationId,
        };
        const note = await prisma.siteComment.findFirst({
            where: scope,
            select: {
                authorUserId: true,
                resolvedAt: true,
                testReleaseId: true,
                createdAt: true,
            },
        });
        if (!note) throw new NotFoundException(NOTE_GONE_MESSAGE);
        if (note.authorUserId !== ctx.userId) {
            throw new ForbiddenException({
                message: NOTE_NOT_YOURS_MESSAGE,
                details: { code: ROLE_DENIED, action: "site:comment" },
            });
        }
        // A note on a release changes only while the release takes notes:
        // 404 with test releases off, 409 once discarded or live.
        if (note.testReleaseId) {
            await releaseUnderReview(ctx, siteId, note.testReleaseId, {
                open: true,
            });
        }
        if (note.resolvedAt) {
            throw new ConflictException(NOTE_SETTLED_MESSAGE);
        }
        const approvedAt = await this.lastApprovalAt(
            ctx,
            siteId,
            note.testReleaseId,
        );
        if (approvedAt && note.createdAt <= approvedAt) {
            throw new ConflictException(NOTE_APPROVED_MESSAGE);
        }
        return {
            ...scope,
            authorUserId: ctx.userId,
            resolvedAt: null,
            testReleaseId: note.testReleaseId,
            ...(approvedAt ? { createdAt: { gt: approvedAt } } : {}),
        };
    }

    /** The guarded write changed nothing: say what got there first. */
    private async noteRaceRefusal(
        ctx: OrganizationContext,
        siteId: string,
        commentId: string,
    ): Promise<Error> {
        const note = await prisma.siteComment.findFirst({
            where: {
                id: commentId,
                siteId,
                organizationId: ctx.organizationId,
            },
            select: { resolvedAt: true },
        });
        if (!note) return new NotFoundException(NOTE_GONE_MESSAGE);
        return new ConflictException(
            note.resolvedAt ? NOTE_SETTLED_MESSAGE : NOTE_APPROVED_MESSAGE,
        );
    }

    /**
     * Rewrite your own open note (R4, R13). Requires `site:comment`, and the
     * note must be yours: nobody edits someone else's words.
     */
    async updateCommentBody(
        ctx: OrganizationContext,
        siteId: string,
        commentId: string,
        body: string,
    ): Promise<{ id: string; body: string; updatedAt: Date }> {
        const where = await this.ownOpenNote(ctx, siteId, commentId);
        const { count } = await prisma.siteComment.updateMany({
            where,
            data: { body },
        });
        if (count === 0) {
            throw await this.noteRaceRefusal(ctx, siteId, commentId);
        }
        return prisma.siteComment.findFirstOrThrow({
            where: { id: commentId, organizationId: ctx.organizationId },
            select: { id: true, body: true, updatedAt: true },
        });
    }

    /**
     * Take back your own open note (R4, R13). It leaves the open-note count
     * and the Ask-for-changes list with it.
     */
    async deleteComment(
        ctx: OrganizationContext,
        siteId: string,
        commentId: string,
    ): Promise<{ id: string }> {
        const where = await this.ownOpenNote(ctx, siteId, commentId);
        const { count } = await prisma.siteComment.deleteMany({ where });
        if (count === 0) {
            throw await this.noteRaceRefusal(ctx, siteId, commentId);
        }
        return { id: commentId };
    }

    /**
     * Leave a note. Requires `site:comment` — the action a REVIEWER has and a
     * MEMBER does not, because leaving a note is not a read.
     */
    /**
     * A page's draft as a REVIEWER may see it: which sections are on it, in
     * order, and what each one is (#277).
     *
     * Section keys reached the client only through `getPageDraft`, which needs
     * `section:write` — a role a reviewer does not have and must not be given.
     * So a reviewer had no way to learn the key of the section they were
     * looking at, which made "pin a note to a section" impossible for exactly
     * the person the feature was built for.
     *
     * Keys, types and a short label only. Not the content: this is the outline
     * a note is attached to, and the content is already on the page they are
     * reading through the share link.
     */
    async getPageForReview(
        ctx: OrganizationContext,
        siteId: string,
        pageId: string,
    ): Promise<ReviewablePage> {
        authorize(ctx, "site:read");
        await assertSiteInOrg(ctx, siteId);
        await assertPageInSite(ctx, siteId, pageId);

        const version = await prisma.pageVersion.findFirst({
            where: {
                pageId,
                organizationId: ctx.organizationId,
                status: "DRAFT",
            },
            orderBy: { createdAt: "desc" },
            select: {
                sections: {
                    orderBy: { order: "asc" },
                    select: {
                        key: true,
                        type: true,
                        contractVersion: true,
                        content: true,
                        hidden: true,
                    },
                },
            },
        });

        return {
            sections: (version?.sections ?? []).map((section) => ({
                key: section.key,
                type: section.type,
                contractVersion: section.contractVersion,
                label: sectionLabel(section.content),
                hidden: section.hidden,
                // Sanitized on the way out, for the same reason the editor's
                // draft is (#280): this content is rendered as HTML, and a row
                // written before sanitize-on-write must not reach a reader raw.
                content: sanitizeSectionContent(
                    section.content,
                    getSectionContract(section.type, section.contractVersion)
                        ?.sanitizedFields ?? [],
                ),
            })),
        };
    }

    async createComment(
        ctx: OrganizationContext,
        siteId: string,
        dto: CreateCommentDto,
    ): Promise<{ id: string }> {
        authorize(ctx, "site:comment");
        await assertSiteInOrg(ctx, siteId);
        if (dto.postId !== undefined) {
            return this.createPostComment(ctx, siteId, dto);
        }
        if (dto.pageId === undefined || dto.sectionKey === undefined) {
            throw new BadRequestException(
                "Say which section of which page the note is about.",
            );
        }
        const target = { pageId: dto.pageId, sectionKey: dto.sectionKey };
        // A note on a release is about what it froze (T8), and a release
        // that is gone or live takes no more notes.
        const release = dto.testReleaseId
            ? await releaseUnderReview(ctx, siteId, dto.testReleaseId, {
                  open: true,
              })
            : null;
        await assertPageInSite(ctx, siteId, target.pageId);

        /*
         * The key must name a section that is actually on the page's draft
         * (#277). It used to accept any string, so a note pinned from a stale
         * screen — or a typo — was stored and then read as orphaned for ever:
         * the reviewer saw it saved, the owner saw a note about nothing, and
         * no error was ever raised. A 400 is the honest answer.
         *
         * On a release, the same check is made of the release's frozen page
         * instead, whatever the draft holds now.
         */
        const page = await prisma.page.findFirst({
            where: {
                id: target.pageId,
                siteId,
                organizationId: ctx.organizationId,
            },
            select: {
                title: true,
                path: true,
                versions: {
                    where: { status: "DRAFT" },
                    orderBy: { createdAt: "desc" },
                    take: 1,
                    select: { sections: { select: { key: true } } },
                },
            },
        });
        if (release) {
            const frozen = await frozenPages(ctx.organizationId, release.id);
            if (!isOnFrozenPage(frozen, page?.path, target.sectionKey)) {
                throw new BadRequestException(
                    "That section isn't on this page of the test release. Reload it and try again.",
                );
            }
        } else {
            const keys = new Set(
                page?.versions.flatMap((v) => v.sections.map((x) => x.key)) ??
                    [],
            );
            if (!keys.has(target.sectionKey)) {
                throw new BadRequestException(
                    "That section is no longer on the page. Reload the draft and try again.",
                );
            }
        }

        return this.insertComment(ctx, {
            siteId,
            pageId: target.pageId,
            // Where the note was, for when the page itself is gone (#277).
            pageTitle: page?.title ?? null,
            organizationId: ctx.organizationId,
            sectionKey: target.sectionKey,
            authorUserId: ctx.userId,
            body: dto.body,
            quote: dto.quote ?? null,
            ...(release ? { testReleaseId: release.id } : {}),
        });
    }

    /**
     * A note on a post (DEC-200 U8): the post must be one of this site's,
     * and the note is about the draft. A test release freezes pages, not
     * posts, so a post note on one is refused.
     */
    private async createPostComment(
        ctx: OrganizationContext,
        siteId: string,
        dto: CreateCommentDto,
    ): Promise<{ id: string }> {
        if (dto.pageId !== undefined || dto.sectionKey !== undefined) {
            throw new BadRequestException(
                "A note is about a section of a page or a post, not both.",
            );
        }
        if (dto.testReleaseId !== undefined) {
            throw new BadRequestException(
                "A test release has no posts to leave a note on.",
            );
        }
        const post = await prisma.post.findFirst({
            where: { id: dto.postId, siteId },
            select: { id: true, title: true },
        });
        if (!post) throw new NotFoundException("Post not found");
        return this.insertComment(ctx, {
            siteId,
            organizationId: ctx.organizationId,
            postId: post.id,
            // Which post it was, for when the post is gone (as pages, #277).
            postTitle: post.title,
            authorUserId: ctx.userId,
            body: dto.body,
            quote: dto.quote ?? null,
        });
    }

    /** Store a note, and tell the people who publish when a reviewer wrote it. */
    private insertComment(
        ctx: OrganizationContext,
        data: Prisma.SiteCommentUncheckedCreateInput,
    ): Promise<{ id: string }> {
        return prisma.$transaction(async (tx) => {
            const comment = await tx.siteComment.create({
                data,
                select: { id: true },
            });
            // A reviewer's note tells the people who publish (UX-043); one
            // by them is the team talking to itself.
            if (!allows(ctx, "site:publish")) {
                await queueReviewAlert(tx, ctx.organizationId, {
                    event: "review",
                    about: "note",
                    commentId: comment.id,
                });
            }
            return comment;
        });
    }

    /**
     * Mark a note settled, or reopen it. Requires `section:write` — resolving
     * is the OWNER's call, not the reviewer's: the spec has the owner confirm
     * a note is addressed after editing the section it was about.
     *
     * Idempotent in both directions, so a double click does not toggle a note
     * the merchant meant to close back open.
     */
    async setCommentResolved(
        ctx: OrganizationContext,
        siteId: string,
        commentId: string,
        resolved: boolean,
    ): Promise<{ id: string; resolvedAt: Date | null }> {
        authorize(ctx, "section:write");
        await assertSiteInOrg(ctx, siteId);

        const existing = await prisma.siteComment.findFirst({
            where: {
                id: commentId,
                siteId,
                organizationId: ctx.organizationId,
            },
            select: { id: true },
        });
        if (!existing) {
            throw new NotFoundException(`Note "${commentId}" not found`);
        }

        return prisma.siteComment.update({
            where: { id: commentId },
            data: {
                resolvedAt: resolved ? new Date() : null,
                resolvedByUserId: resolved ? ctx.userId : null,
            },
            select: { id: true, resolvedAt: true },
        });
    }

    /**
     * Record a reviewer's verdict. Requires `site:approve`.
     *
     * Appended, never updated: "approved, then changes requested, then approved
     * again" is a history worth being able to read, and a single row that
     * flipped would erase it.
     */
    async createApproval(
        ctx: OrganizationContext,
        siteId: string,
        dto: CreateApprovalDto,
    ): Promise<{ id: string }> {
        authorize(ctx, "site:approve");
        await assertSiteInOrg(ctx, siteId);

        if (dto.testReleaseId) {
            // A verdict on a release is about its frozen bytes, whatever
            // the draft does next (KTD-10). Both outcomes carry them: a
            // change request on release 2 is not about release 3.
            const release = await releaseUnderReview(
                ctx,
                siteId,
                dto.testReleaseId,
                { open: true },
            );
            return this.approvalWithAlert(ctx, {
                siteId,
                organizationId: ctx.organizationId,
                byUserId: ctx.userId,
                outcome: dto.outcome,
                reason: reasonOf(dto),
                draftFingerprint: release.fingerprint,
                testReleaseId: release.id,
            });
        }

        // The verdict covers each change waiting now that the caller didn't
        // make (DEC-226, U9): what Approve in the review approves. Only
        // where approval applies, as a verdict on one change (R5): off, or
        // on a plan without review, the whole review stays advisory and
        // answers no change (21 Nov review).
        const site = await prisma.site.findFirstOrThrow({
            where: { id: siteId, organizationId: ctx.organizationId },
            select: { publishNeedsApproval: true },
        });
        // With the Website area off, as before DEC-226: no per-change rows.
        const units =
            websiteAreaOn() &&
            (await approvalApplies(
                ctx.organizationId,
                site.publishNeedsApproval,
            ))
                ? (await this.waitingUnits(ctx, siteId)).filter(
                      (u) => u.editedBy !== ctx.userId,
                  )
                : [];
        return this.approvalWithAlert(
            ctx,
            {
                siteId,
                organizationId: ctx.organizationId,
                byUserId: ctx.userId,
                outcome: dto.outcome,
                reason: reasonOf(dto),
                // An approval names the draft it approved (#278), so later
                // edits do not inherit it. A change request does not: it is
                // about the work as a whole and stands until it is answered.
                draftFingerprint:
                    dto.outcome === "APPROVED"
                        ? await this.currentDraftFingerprint(ctx, siteId)
                        : null,
            },
            units,
        );
    }

    /**
     * Write a review row and, on its transaction, tell the other side
     * (UX-043): a request goes to the site's reviewers, a verdict to the
     * people who publish (`notifications/review-alerts.ts`).
     */
    private approvalWithAlert(
        ctx: OrganizationContext,
        data: Prisma.SiteApprovalUncheckedCreateInput,
        /** Changes the draft's verdict also answers (U9). */
        units: ChangeUnit[] = [],
    ): Promise<{ id: string }> {
        return prisma.$transaction(async (tx) => {
            const approval = await tx.siteApproval.create({
                data,
                select: { id: true },
            });
            if (
                units.length > 0 &&
                (data.outcome === "APPROVED" ||
                    data.outcome === "CHANGES_REQUESTED")
            ) {
                // The same rules as one change's verdict: the site's lock,
                // and a repeat of the newest verdict isn't written again.
                // The draft's own alert already tells the team.
                await recordUnitVerdicts(tx, ctx, {
                    siteId: data.siteId,
                    units,
                    keys: units.map((u) => u.key),
                    outcome: data.outcome,
                    reason: data.reason,
                    quiet: true,
                });
            }
            await queueReviewAlert(
                tx,
                ctx.organizationId,
                { event: "review", about: "approval", approvalId: approval.id },
                data.outcome === "REQUESTED" ? data.siteId : undefined,
            );
            return approval;
        });
    }

    /**
     * The site's review state: the latest verdict and how many notes are still
     * open. Together these are the spec's "approved with notes" — one badge
     * carrying both, rather than a third outcome.
     */
    async getReviewState(
        ctx: OrganizationContext,
        siteId: string,
        /**
         * A test release's review instead of the draft's (T8): its verdicts,
         * bound to its fingerprint, and its own notes. The two never mix, so
         * approving a release leaves the draft's review as it was.
         */
        testReleaseId?: string,
    ): Promise<ReviewState> {
        authorize(ctx, "site:read");
        await assertSiteInOrg(ctx, siteId);
        const release = testReleaseId
            ? await releaseUnderReview(ctx, siteId, testReleaseId, {
                  open: false,
              })
            : null;

        // A release's verdicts (by fingerprint, as the standing reads them)
        // and its go-live's own record; or the draft's.
        const scope = release
            ? {
                  OR: [
                      {
                          testReleaseId: { not: null },
                          draftFingerprint: release.fingerprint,
                      },
                      { testReleaseId: release.id },
                  ],
              }
            : { testReleaseId: null };
        /*
         * Whose own approval can't settle the review: the caller's, when they
         * could publish (no approving your own work). A reader who can't
         * publish (a Reviewer) is never the publisher, so their approval
         * counts here as it does for the owner who will publish (DEC-200).
         */
        const publisherUserId = allows(ctx, "site:publish") ? ctx.userId : null;
        const [latest, standing, openNotes, newestAsk, reader] =
            await Promise.all([
                prisma.siteApproval.findFirst({
                    where: {
                        siteId,
                        organizationId: ctx.organizationId,
                        ...scope,
                    },
                    // Two reviews can share a millisecond; the id (a cuid, which grows)
                    // keeps "newest" deterministic.
                    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                    select: {
                        outcome: true,
                        reason: true,
                        createdAt: true,
                        by: { select: { name: true, email: true } },
                    },
                }),
                // Asked as "what would happen if THIS caller published now",
                // because that is the question the editor's bar is answering.
                // A release asks it of its own bytes.
                release
                    ? readReviewStanding(prisma, {
                          siteId,
                          organizationId: ctx.organizationId,
                          fingerprint: release.fingerprint,
                          publisherUserId,
                          scope: "release",
                      })
                    : this.currentDraftFingerprint(ctx, siteId).then(
                          (fingerprint) =>
                              this.reviewStandingFor(
                                  prisma,
                                  siteId,
                                  ctx.organizationId,
                                  fingerprint,
                                  publisherUserId,
                              ),
                      ),
                prisma.siteComment.count({
                    where: {
                        siteId,
                        organizationId: ctx.organizationId,
                        resolvedAt: null,
                        testReleaseId: release?.id ?? null,
                    },
                }),
                prisma.siteApproval.findFirst({
                    where: {
                        siteId,
                        organizationId: ctx.organizationId,
                        outcome: "REQUESTED",
                        ...scope,
                    },
                    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                    select: {
                        byUserId: true,
                        createdAt: true,
                        by: { select: { name: true, email: true } },
                    },
                }),
                // Last, so the reads above keep their order.
                release ? null : this.readerState(ctx, siteId),
            ]);
        const pending =
            standing.outstanding && latest?.outcome !== "CHANGES_REQUESTED";

        return {
            testRelease: release
                ? { id: release.id, number: release.number, name: release.name }
                : null,
            openNotes,
            outstanding: standing.outstanding,
            // "In review" is the state a REQUESTED row creates and a
            // verdict, a withdrawal or going live clears (#278, UX-068).
            pending,
            askedByYou: pending && newestAsk?.byUserId === ctx.userId,
            approvalIsStale: standing.approvalIsStale,
            pagesRead: reader?.pagesRead ?? null,
            request: newestAsk
                ? {
                      by: newestAsk.by.name ?? newestAsk.by.email,
                      at: newestAsk.createdAt,
                  }
                : null,
            yourVerdict: reader?.yourVerdict ?? null,
            settledForYou: reader?.settledForYou ?? null,
            latestApproval:
                latest === null
                    ? null
                    : {
                          outcome: latest.outcome,
                          at: latest.createdAt,
                          by: personName(ctx, latest.by),
                          reason: latest.reason ?? null,
                      },
        };
    }

    /**
     * The caller as a reader of the draft (DEC-200, U9, U4). Pages read: pages
     * they opened after their own latest verdict, against the pages the site
     * has now; a deleted page takes its views with it, so it drops out of
     * both numbers. Their latest verdict. And, for someone who doesn't settle
     * notes, how many of theirs were settled after they last spoke (their
     * newest note or verdict).
     */
    private async readerState(
        ctx: OrganizationContext,
        siteId: string,
    ): Promise<{
        pagesRead: { read: number; total: number };
        yourVerdict: { outcome: string; at: Date } | null;
        settledForYou: { count: number; at: Date } | null;
    }> {
        const scope = { siteId, organizationId: ctx.organizationId };
        // A publish closes the round (owner, 30 Oct): a verdict and pages read
        // from before it were about the version that went live, so the next
        // draft starts with neither.
        const live = await prisma.site.findFirst({
            where: { id: siteId, organizationId: ctx.organizationId },
            select: { currentPublication: { select: { publishedAt: true } } },
        });
        const since = live?.currentPublication?.publishedAt ?? null;
        const [verdict, total, lastNote] = await Promise.all([
            prisma.siteApproval.findFirst({
                where: {
                    ...scope,
                    byUserId: ctx.userId,
                    testReleaseId: null,
                    outcome: { in: ["APPROVED", "CHANGES_REQUESTED"] },
                    ...(since ? { createdAt: { gt: since } } : {}),
                },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                select: { outcome: true, createdAt: true },
            }),
            prisma.page.count({ where: scope }),
            allows(ctx, "section:write")
                ? null
                : prisma.siteComment.findFirst({
                      where: {
                          ...scope,
                          authorUserId: ctx.userId,
                          testReleaseId: null,
                      },
                      orderBy: { createdAt: "desc" },
                      select: { createdAt: true },
                  }),
        ]);
        // Pages read count from the later of their verdict and the publish.
        const readFrom = verdict?.createdAt ?? since;
        const [read, settled] = await Promise.all([
            prisma.siteReviewPageView.count({
                where: {
                    ...scope,
                    userId: ctx.userId,
                    ...(readFrom ? { viewedAt: { gt: readFrom } } : {}),
                },
            }),
            lastNote
                ? prisma.siteComment.findMany({
                      where: {
                          ...scope,
                          authorUserId: ctx.userId,
                          testReleaseId: null,
                          resolvedAt: {
                              gt:
                                  verdict &&
                                  verdict.createdAt > lastNote.createdAt
                                      ? verdict.createdAt
                                      : lastNote.createdAt,
                          },
                      },
                      orderBy: { resolvedAt: "desc" },
                      select: { resolvedAt: true },
                  })
                : [],
        ]);
        const newest = settled[0]?.resolvedAt;
        return {
            pagesRead: { read, total },
            yourVerdict: verdict
                ? { outcome: verdict.outcome, at: verdict.createdAt }
                : null,
            settledForYou: newest
                ? { count: settled.length, at: newest }
                : null,
        };
    }

    /**
     * A reviewer opened a page in the editor (DEC-200, U9): what "You've read
     * 3 of 4 pages" counts. Once per person per page; opening it again moves
     * the time on. Requires `site:read`. Anyone who can edit records nothing:
     * the count is a reviewer's, and the owner's editor is not reading.
     */
    async recordPageView(
        ctx: OrganizationContext,
        siteId: string,
        pageId: string,
    ): Promise<{ recorded: boolean }> {
        authorize(ctx, "site:read");
        await assertSiteInOrg(ctx, siteId);
        await assertPageInSite(ctx, siteId, pageId);
        if (allows(ctx, "section:write")) return { recorded: false };
        const viewedAt = new Date();
        await prisma.siteReviewPageView.upsert({
            where: {
                siteId_userId_pageId: { siteId, userId: ctx.userId, pageId },
            },
            create: {
                siteId,
                pageId,
                userId: ctx.userId,
                organizationId: ctx.organizationId,
                viewedAt,
            },
            update: { viewedAt },
        });
        return { recorded: true };
    }

    /**
     * Ask for a review (#278, #193).
     *
     * The act the model was missing. "Outstanding" used to mean only "the
     * latest verdict is CHANGES_REQUESTED", so a review nobody had answered
     * yet could not exist: asking someone to look and their not having looked
     * was indistinguishable from never having asked.
     *
     * Requires `site:update` — this is the person whose work it is saying they
     * are ready for eyes, not a reviewer's action. It blocks nothing:
     * publishing while it stands still succeeds, and records a bypass.
     */
    async requestReview(
        ctx: OrganizationContext,
        siteId: string,
        /** Put a test release up for review instead of the draft (T8). */
        testReleaseId?: string,
    ): Promise<{ id: string }> {
        authorize(ctx, "site:update");
        await assertSiteInOrg(ctx, siteId);

        if (testReleaseId) {
            // Bound to the release's bytes, so an approval of them is what
            // settles it (KTD-10).
            const release = await releaseUnderReview(
                ctx,
                siteId,
                testReleaseId,
                { open: true },
            );
            return this.approvalWithAlert(ctx, {
                siteId,
                organizationId: ctx.organizationId,
                byUserId: ctx.userId,
                outcome: "REQUESTED",
                draftFingerprint: release.fingerprint,
                testReleaseId: release.id,
            });
        }

        return this.approvalWithAlert(ctx, {
            siteId,
            organizationId: ctx.organizationId,
            byUserId: ctx.userId,
            outcome: "REQUESTED",
            // Which draft is being put up for review, so "approved" can
            // later be checked against the same work.
            draftFingerprint: await this.currentDraftFingerprint(ctx, siteId),
        });
    }

    /**
     * Take back the draft's open review request (UX-068): `site:update`,
     * like asking. Refused with 409 when nothing is open. Writes WITHDRAWN,
     * which closes the request (`CLOSING_OUTCOMES`); asking again opens a
     * new one.
     */
    async withdrawReview(
        ctx: OrganizationContext,
        siteId: string,
    ): Promise<{ id: string }> {
        authorize(ctx, "site:update");
        await assertSiteInOrg(ctx, siteId);
        const standing = await this.reviewStandingFor(
            prisma,
            siteId,
            ctx.organizationId,
            await this.currentDraftFingerprint(ctx, siteId),
            ctx.userId,
        );
        if (!standing.outstanding) {
            throw new ConflictException({
                code: "NO_OPEN_REVIEW",
                message: "There's no open review request to withdraw.",
            });
        }
        return prisma.siteApproval.create({
            data: {
                siteId,
                organizationId: ctx.organizationId,
                byUserId: ctx.userId,
                outcome: "WITHDRAWN",
            },
            select: { id: true },
        });
    }

    /**
     * A hash of the draft as publishing would write it, for binding an
     * approval to the work it approved (#278). Test releases compare theirs
     * against it to say "Your draft has changed since" (DEC-071).
     */
    async currentDraftFingerprint(
        ctx: OrganizationContext,
        siteId: string,
    ): Promise<string> {
        const site = await this.loadDraftSite({
            id: siteId,
            organizationId: ctx.organizationId,
            deletedAt: null,
        });
        if (!site) {
            throw new NotFoundException(`Site "${siteId}" not found`);
        }
        /*
         * The canonical snapshot, which is what an approval is really about:
         * the thing that would go live. The date passed is arbitrary because
         * the fingerprint excludes it.
         *
         * A draft mid-edit can hold a section that fails its contract, and
         * `buildSnapshot` throws on one — correct for publishing, wrong here,
         * where the question is only "is this the same draft as before". The
         * fallback hashes the draft rows instead: a different answer for the
         * same work, but a stable one, and a draft that cannot build cannot be
         * published either, so no approval can be carried across the switch.
         */
        try {
            return draftFingerprint(this.buildSnapshot(site, new Date(0)));
        } catch {
            return draftFingerprint({ unbuildableDraft: site });
        }
    }

    /**
     * Where the draft stands with its reviewers, as `reviewStanding`
     * decides it. The query is `readReviewStanding` in `live-pointer.ts`, the
     * same one `putLive` asks of its own transaction; the rule lives in
     * `review-route.ts`. A test release's verdicts are not the draft's (T8).
     */
    private async reviewStandingFor(
        client: Pick<typeof prisma, "siteApproval">,
        siteId: string,
        organizationId: string,
        currentFingerprint: string,
        publisherUserId: string | null,
    ) {
        return readReviewStanding(client, {
            siteId,
            organizationId,
            fingerprint: currentFingerprint,
            publisherUserId,
            scope: "draft",
        });
    }

    // -----------------------------------------------------------------------
    // Flags — the pre-publish check (advisory, never blocking)
    // -----------------------------------------------------------------------

    /**
     * Every flag on a site. Requires `site:read` — this reports, it does not
     * change anything, and a MEMBER who can see the site can see what is wrong
     * with it.
     *
     * Computed across EVERY page, not just the one the editor has open: the
     * pre-publish check groups flags by page, and "is this site ready" is not a
     * question one page can answer.
     */
    async getSiteFlags(
        ctx: OrganizationContext,
        siteId: string,
    ): Promise<{ flags: Flag[]; awaitingNavigation: readonly FlagType[] }> {
        authorize(ctx, "site:read");

        const site = await prisma.site.findFirst({
            where: {
                id: siteId,
                organizationId: ctx.organizationId,
                deletedAt: null,
                ...reviewerScope(ctx),
            },
            select: {
                seoDescription: true,
                currentPublicationId: true,
                currentPublication: { select: { publishedAt: true } },
                navigation: true,
                storefrontId: true,
                subdomain: true,
                footer: true,
                templateId: true,
                templateVersion: true,
                pages: {
                    select: {
                        id: true,
                        path: true,
                        title: true,
                        hidden: true,
                        kind: true,
                        inMenu: true,
                        updatedAt: true,
                        versions: {
                            where: { status: "DRAFT" },
                            orderBy: { createdAt: "desc" },
                            take: 1,
                            select: {
                                sections: {
                                    orderBy: { order: "asc" },
                                    select: {
                                        type: true,
                                        content: true,
                                        hidden: true,
                                    },
                                },
                            },
                        },
                    },
                },
            },
        });
        if (!site) {
            throw new NotFoundException(`Site "${siteId}" not found`);
        }

        const publishedAt = site.currentPublication?.publishedAt ?? null;
        /*
         * From the same diff the editor bar, settings and the sites list read
         * (#282), not from timestamps.
         *
         * Timestamps missed two whole categories. Everything that lives on the
         * Site row — search, share image, style, menu, footer — has no page to
         * date. And a section edit leaves no timestamp to compare at all:
         * saving a draft deletes and recreates the page's Section rows without
         * touching `PageVersion.updatedAt`, so that comparison sat at whenever
         * the version was created and never fired for the edit merchants make
         * most (#191).
         *
         * The diff also covers what the page's own timestamp used to catch —
         * hiding a page (#197), renaming one, moving one — because a page's
         * title, path and presence all travel in the snapshot, and `pages` is
         * one of the kinds it compares.
         *
         * Skipped before the first publish: there is nothing to diff against.
         */
        const pending =
            publishedAt === null
                ? undefined
                : (await this.pendingSectionChanges([siteId])).get(siteId);
        const hasUnpublishedChanges =
            publishedAt !== null &&
            !!pending &&
            (pending.sections > 0 || pending.site.length > 0);

        const flags = checkSite({
            navigation: parseSiteNavigation(site.navigation),
            seoDescription: site.seoDescription,
            published: site.currentPublicationId !== null,
            hasUnpublishedChanges,
            // The footer still in its template's words (round 2).
            footer: parseSiteFooter(site.footer),
            templateFooterLine: templateFooterLine(site),
            formerTemplateFooterLines: templateFormerFooterLines(site),
            pages: site.pages.map((page) => ({
                id: page.id,
                path: page.path,
                title: page.title,
                hidden: page.hidden,
                kind: page.kind,
                inMenu: page.inMenu,
                // `versions` is the latest draft or empty; a page with no draft
                // has no sections to check rather than being an error.
                sections: page.versions.flatMap((v) => v.sections),
            })),
        });

        // The shop's questions (G11), only while it is open for the business
        // and Commerce is on: before that there is no shop to ask about.
        if (
            (await shopRolloutOn(ctx.organizationId)) &&
            (await commerceOpen(prisma, ctx.organizationId))
        ) {
            const sellsFrom = {
                organizationId: ctx.organizationId,
                storefrontId: site.storefrontId,
            };
            const [chosen, choices] = await Promise.all([
                effectiveStorefront(prisma, sellsFrom),
                sellsFromChoices(prisma, ctx.organizationId),
            ]);
            // Whether that storefront can take an online order (G13): the
            // same question the site's checkout asks.
            const ready = chosen
                ? await checkoutReadiness(prisma, ctx.organizationId, chosen.id)
                : null;
            // The Product grids (G12): what each names that isn't on sale
            // at the storefront. Asked only once one is chosen; until then
            // the question above covers every grid.
            if (chosen) {
                flags.push(
                    ...(await productGridFlags(
                        ctx.organizationId,
                        chosen,
                        site.pages.map((page) => ({
                            id: page.id,
                            hidden: page.hidden,
                            sections: page.versions.flatMap((v) => v.sections),
                        })),
                    )),
                );
            }
            flags.unshift(
                ...checkShop({
                    storefrontChosen: chosen !== null,
                    candidates: choices.length,
                    pages: site.pages,
                    isShopPath,
                    cantTakeOrders:
                        ready && !ready.ok
                            ? {
                                  reason: ready.reason,
                                  message: readinessMessage(ready.reason),
                              }
                            : null,
                }),
            );
        }

        // No web address (L5): the one flag that blocks, so it comes first.
        flags.unshift(...checkAddress(site.subdomain));
        // Checks before publish (U10): advice only, after the site is read and authorized.
        flags.push(...(await publishCheckFlags(ctx.organizationId, siteId)));

        // The two unimplementable types travel with the result so the editor
        // can say what is NOT being checked rather than implying nine.
        return { flags, awaitingNavigation: FLAGS_AWAITING_NAVIGATION };
    }

    // -----------------------------------------------------------------------
    // Pages — a site is more than its home page
    // -----------------------------------------------------------------------

    /**
     * Add a page to a site. Requires `site:update` — adding a page changes what
     * the site IS, which is an owner/admin decision, not a content edit.
     *
     * The new page starts with no sections at all rather than a copied
     * template. A page pre-filled with someone else's hero is a page the
     * merchant has to empty before they can start.
     */
    async createPage(
        ctx: OrganizationContext,
        siteId: string,
        dto: CreatePageDto,
    ): Promise<PageView> {
        authorize(ctx, "site:update");
        await assertSiteInOrg(ctx, siteId);

        // "/" is the home page's path and the home page already exists. Caught
        // here so the merchant is told what is wrong rather than being handed
        // a unique-constraint violation.
        if (dto.path === "/") {
            throw new BadRequestException(
                "The path / already belongs to this site's home page. Choose another, for example /about.",
            );
        }

        // A module page (G14) starts with its kind's sections.
        if (isModulePageKind(dto.kind)) {
            const site = await prisma.site.findFirst({
                where: { id: siteId, organizationId: ctx.organizationId },
                select: { id: true, name: true },
            });
            if (!site)
                throw new NotFoundException(`Site "${siteId}" not found`);
            const made = await createModulePage(ctx, site, dto.kind, dto);
            // A page now has this link: it wins over an old link's forward.
            await dropRedirectsAt(prisma, siteId, made.path);
            return made;
        }

        // The DTO requires both for a free-form page; checked again so the
        // service never trusts that it ran.
        if (dto.path === undefined || dto.title === undefined) {
            throw new BadRequestException(
                "A page needs a title and an address.",
            );
        }
        // A new page type (A7) is the Website area's (DEC-240).
        if (dto.starter !== undefined && !websiteAreaOn()) {
            throw new BadRequestException(
                "This page type isn't available yet.",
            );
        }
        await assertPathIsFree(siteId, dto.path, { title: dto.title });

        const path = dto.path;
        const title = dto.title;
        const starter = dto.starter;
        return prisma.$transaction(async (tx) => {
            // A page now has this link: it wins over an old link's forward.
            await dropRedirectsAt(tx, siteId, path);
            const sections = starter
                ? await starterSections(tx, {
                      organizationId: ctx.organizationId,
                      siteId,
                      title,
                      starter,
                  })
                : null;
            // A site with no pages yet: its first page is its home (owner, 22 Nov 2026).
            const firstPage =
                (await tx.page.count({ where: { siteId } })) === 0;
            return tx.page.create({
                data: {
                    siteId,
                    organizationId: ctx.organizationId,
                    path,
                    title,
                    isHome: firstPage,
                    ...(dto.inMenu === undefined ? {} : { inMenu: dto.inMenu }),
                    settingsEditedByUserId: ctx.userId,
                    settingsEditedAt: new Date(),
                    // Its draft, filled from the business (A7), as a
                    // module page's is.
                    ...(sections
                        ? {
                              versions: {
                                  create: {
                                      organizationId: ctx.organizationId,
                                      status: "DRAFT",
                                      createdByUserId: ctx.userId,
                                      sections: {
                                          create: sections.map((s, order) => ({
                                              organizationId:
                                                  ctx.organizationId,
                                              key: randomUUID(),
                                              type: s.type,
                                              contractVersion:
                                                  s.contractVersion,
                                              order,
                                              content:
                                                  s.content as Prisma.InputJsonValue,
                                          })),
                                      },
                                  },
                              },
                          }
                        : {}),
                },
                select: PAGE_VIEW_SELECT,
            });
        });
    }

    /**
     * Rename a page, move it, or both. Requires `site:update`.
     *
     * The home page can be renamed but NOT moved: "/" is where visitors land,
     * and a home page at /welcome is a site with no front door.
     */
    async updatePage(
        ctx: OrganizationContext,
        siteId: string,
        pageId: string,
        dto: UpdatePageDto,
    ): Promise<PageView> {
        authorize(ctx, "site:update");
        await assertSiteInOrg(ctx, siteId);

        const page = await prisma.page.findFirst({
            where: { id: pageId, siteId, organizationId: ctx.organizationId },
            select: {
                id: true,
                path: true,
                isHome: true,
                title: true,
                kind: true,
            },
        });
        if (!page) {
            throw new NotFoundException(`Page "${pageId}" not found`);
        }

        if (dto.path !== undefined && dto.path !== page.path) {
            if (page.isHome) {
                throw new BadRequestException(
                    "The home page has to stay at /. Rename it if you want it called something else.",
                );
            }
            // A Book or Shop page is its route's (G14): its title and menu
            // name change, its address never does.
            if (
                isModulePageKind(page.kind) &&
                MODULE_PAGE_DEFAULTS[page.kind].fixedPath
            ) {
                throw new BadRequestException({
                    message: `This page is always at ${page.path}. You can change its title.`,
                    details: { field: "path", reason: "fixed" },
                });
            }
            if (dto.path === "/") {
                throw new BadRequestException(
                    "The path / already belongs to this site's home page.",
                );
            }
            await assertPathIsFree(siteId, dto.path, {
                kind: page.kind,
                title: dto.title ?? page.title,
            });
        }

        if (dto.hidden === true && page.isHome) {
            throw new BadRequestException(
                "The home page is what your site's address serves, so it cannot be hidden.",
            );
        }

        const shareImage = await this.pageShareImage(ctx, dto);
        const moved =
            dto.path !== undefined && dto.path !== page.path ? dto.path : null;

        return prisma.$transaction(async (tx) => {
            /*
             * A link change keeps the old link forwarding once published
             * (KTD-3), in the same transaction as the move, so a page never
             * moves without its forward.
             */
            if (moved) {
                await followPageMove(tx, {
                    organizationId: ctx.organizationId,
                    siteId,
                    oldPath: page.path,
                    newPath: moved,
                    userId: ctx.userId,
                });
            }
            return tx.page.update({
                where: { id: pageId },
                data: {
                    // ABSENT means leave alone, so each field is set only when sent.
                    ...(dto.title === undefined ? {} : { title: dto.title }),
                    ...(dto.path === undefined ? {} : { path: dto.path }),
                    ...(dto.hidden === undefined ? {} : { hidden: dto.hidden }),
                    ...(dto.inMenu === undefined ? {} : { inMenu: dto.inMenu }),
                    ...(dto.seoTitle === undefined
                        ? {}
                        : { seoTitle: dto.seoTitle }),
                    ...(dto.seoDescription === undefined
                        ? {}
                        : { seoDescription: dto.seoDescription }),
                    ...shareImage,
                    ...(dto.noindex === undefined
                        ? {}
                        : { noindex: dto.noindex }),
                    // Who changed the page's settings, for the Publish
                    // sheet's "changed by" (KTD-4).
                    settingsEditedByUserId: ctx.userId,
                    settingsEditedAt: new Date(),
                },
                select: PAGE_VIEW_SELECT,
            });
        });
    }

    /**
     * Copy a page (plan 2026-11-18-001 U5): its draft sections, under a new
     * link `<link>-copy` (the next free one), hidden and out of the menu so
     * nothing new shows until the merchant opens it and publishes. The copy
     * is always a free-form page: a second Shop or Book page would answer
     * no route. Requires `site:update`.
     */
    async duplicatePage(
        ctx: OrganizationContext,
        siteId: string,
        pageId: string,
    ): Promise<PageView> {
        authorize(ctx, "site:update");
        await assertSiteInOrg(ctx, siteId);
        const page = await prisma.page.findFirst({
            where: { id: pageId, siteId, organizationId: ctx.organizationId },
            select: {
                title: true,
                path: true,
                versions: {
                    where: { status: "DRAFT" },
                    orderBy: { createdAt: "desc" },
                    take: 1,
                    select: {
                        sections: {
                            orderBy: { order: "asc" },
                            select: {
                                type: true,
                                contractVersion: true,
                                content: true,
                                hidden: true,
                            },
                        },
                    },
                },
            },
        });
        if (!page) {
            throw new NotFoundException(`Page "${pageId}" not found`);
        }
        const base = page.path === "/" ? "/home" : page.path;
        const path = await suggestFreePath(siteId, [`${base}-copy`]);
        const sections = page.versions[0]?.sections ?? [];
        return prisma.$transaction(async (tx) => {
            // A page now has this link: it wins over an old link's forward.
            await dropRedirectsAt(tx, siteId, path);
            return tx.page.create({
                data: {
                    siteId,
                    organizationId: ctx.organizationId,
                    path,
                    title: `${page.title} (copy)`.slice(0, 200),
                    isHome: false,
                    hidden: true,
                    inMenu: false,
                    settingsEditedByUserId: ctx.userId,
                    settingsEditedAt: new Date(),
                    versions: {
                        create: {
                            organizationId: ctx.organizationId,
                            status: "DRAFT",
                            createdByUserId: ctx.userId,
                            sections: {
                                create: sections.map((section, order) => ({
                                    organizationId: ctx.organizationId,
                                    // New keys: notes stay on the original.
                                    key: randomUUID(),
                                    type: section.type,
                                    contractVersion: section.contractVersion,
                                    order,
                                    content:
                                        section.content as Prisma.InputJsonValue,
                                    hidden: section.hidden,
                                })),
                            },
                        },
                    },
                },
                select: PAGE_VIEW_SELECT,
            });
        });
    }

    /**
     * The share image fields a page update writes: a library photo (READY,
     * this business's, a picture a share card can show) with its address
     * taken now, a pasted address, or null for neither. Empty when the
     * update leaves the share image alone.
     */
    private async pageShareImage(
        ctx: OrganizationContext,
        dto: UpdatePageDto,
    ): Promise<{
        shareImageMediaId?: string | null;
        shareImageUrl?: string | null;
    }> {
        if (typeof dto.shareImageMediaId === "string") {
            if (!this.media) {
                throw new ServiceUnavailableException(
                    "Photos can't be chosen right now. Try again in a moment.",
                );
            }
            const media = await this.media.readyObject(
                ctx.organizationId,
                dto.shareImageMediaId,
            );
            if (!SHARE_IMAGE_TYPES.has(media.contentType) || !media.url) {
                throw new BadRequestException({
                    message:
                        "Pick a JPG, PNG or WebP photo for the share image.",
                    details: { field: "shareImageMediaId" },
                });
            }
            return { shareImageMediaId: media.id, shareImageUrl: media.url };
        }
        if (dto.shareImageMediaId === null || dto.shareImageUrl !== undefined) {
            return {
                shareImageMediaId: null,
                shareImageUrl: dto.shareImageUrl ?? null,
            };
        }
        return {};
    }

    /**
     * Delete a page and everything under it. Requires `site:update`.
     *
     * The home page cannot be deleted: a site with no home page has nothing to
     * serve at its own address, and the editor picks the home page to open.
     *
     * This cascades to the page's versions and their sections (schema
     * `onDelete: Cascade`), so it destroys authored content. It does NOT touch
     * publications: a page already published stays in every existing immutable
     * snapshot and only disappears from the live site at the next publish,
     * which is what makes the change reviewable before it ships.
     */
    async deletePage(
        ctx: OrganizationContext,
        siteId: string,
        pageId: string,
    ): Promise<{ deleted: true }> {
        authorize(ctx, "site:update");
        await assertSiteInOrg(ctx, siteId);

        const page = await prisma.page.findFirst({
            where: { id: pageId, siteId, organizationId: ctx.organizationId },
            select: { id: true, isHome: true },
        });
        if (!page) {
            throw new NotFoundException(`Page "${pageId}" not found`);
        }
        if (page.isHome) {
            throw new BadRequestException(
                "The home page can't be deleted. It is what this site's address serves.",
            );
        }

        await prisma.page.delete({ where: { id: pageId } });
        // The page row is gone; who removed it is kept on the site (U7).
        await stampDraftEditors(prisma, siteId, ctx.userId, [`page:${pageId}`]);
        return { deleted: true };
    }
}

/** What WhatsApp, Facebook and Google draw as a share card. */
const SHARE_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

/**
 * A few words naming a section, for a list that has to distinguish two heroes
 * (#277). Whatever the block calls its most prominent line — every one of them
 * has one under a different name — trimmed to something that fits a rail.
 */
function sectionLabel(content: unknown): string | null {
    if (content === null || typeof content !== "object") return null;
    const c = content as Record<string, unknown>;
    for (const field of [
        "heading",
        "title",
        "label",
        "eyebrow",
        "subheading",
    ]) {
        const value = c[field];
        if (typeof value === "string" && value.trim().length > 0) {
            const text = value.trim();
            return text.length > 60 ? `${text.slice(0, 57)}…` : text;
        }
    }
    return null;
}

/** A change request's reason (UX-043); nothing on an approval. */
function reasonOf(dto: CreateApprovalDto): string | null {
    return dto.outcome === "CHANGES_REQUESTED" ? (dto.reason ?? null) : null;
}
