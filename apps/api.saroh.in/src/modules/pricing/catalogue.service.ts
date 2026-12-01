import {
    ConflictException,
    Injectable,
    Logger,
    NotFoundException,
    Optional,
    UnprocessableEntityException,
} from "@nestjs/common";
import {
    liveCatalogueVersion,
    prisma,
    unsyncedCatalogueVersions,
} from "@saroh/database";
import type { Edition } from "@saroh/edition";
import { editionProfile } from "@saroh/edition";
import type { Catalog } from "@saroh/pricing-catalog";
import { diff, planPriceOf, validateCatalog } from "@saroh/pricing-catalog";
import { istDayOf } from "../billing/bill-dates";
import { couponMonthPaise } from "../billing/checkout-quote";
import { FeatureFlagService } from "../feature-flags/feature-flags.service";
import { FlagKey } from "../feature-flags/flags";
import { automaticOffers } from "./coupons.service";
import type { FreeStyleChoices } from "./free-style-choices";
import { freeStyleChoices } from "./free-style-choices";

import type { Impact, ModuleUsage } from "./impact";
import { moduleUsage } from "./impact";
import { ImpactService } from "./impact.service";
import { signPreviewToken, verifyPreviewToken } from "./preview-token";
import {
    pricingPreviewSecret,
    pricingPreviewSecretOrNull,
} from "./pricing-secrets";
import type { PublicPricing } from "./public-catalog";
import { publicCatalog } from "./public-catalog";

/** India's shared draft's row id (KTD-3). */
export const SHARED_DRAFT_ID = "shared";

/**
 * Each edition's one shared draft (stage 9, KTD1): India keeps the row it
 * always had; Global has its own.
 */
const DRAFT_IDS: Record<Edition, string> = {
    INDIA: SHARED_DRAFT_ID,
    GLOBAL: "global",
};

/** An edition's draft row id. */
export const draftIdOf = (edition: Edition): string => DRAFT_IDS[edition];

/** The audit action of a draft save; its rows name the draft's editors. */
export const DRAFT_SAVE_ACTION = "pricing.draft.save";

/** A member of staff as the admin shows them beside a version or a save. */
export interface StaffName {
    userId: string;
    name: string | null;
    email: string | null;
}

/**
 * Waiting: its go-live has passed but its paid plans aren't at the billing
 * provider yet, so the version before it is still live (RECOMMENDATIONS 5).
 */
export type VersionStatus = "live" | "scheduled" | "waiting" | "earlier";

/** A version's billing-provider plans, by sync state (U15 syncs them). */
export interface VersionSync {
    pending: number;
    synced: number;
    failed: number;
}

export interface AdminVersion {
    version: number;
    goLiveAt: string;
    /** Live: the newest whose go-live has passed. Scheduled: still ahead. */
    status: VersionStatus;
    policy: string;
    note: string;
    /** The change log, in words (`diff` against the version before). */
    changes: string[];
    /** Null for a version nobody published from the console (the installer). */
    publishedBy: StaffName | null;
    createdAt: string;
    /** Businesses whose subscription is on this version. */
    businesses: number;
    /** Subscriptions with a pending move to this version. */
    moving: number;
    /** Its paid plans at the billing provider; all zero for a free-only one. */
    sync: VersionSync;
    catalog: Catalog;
}

export interface AdminDraft {
    /** As saved: it may not validate while it is being edited. */
    catalog: unknown;
    revision: number;
    baseVersion: number | null;
    createdAt: string;
    updatedAt: string;
    updatedBy: StaffName | null;
    /** Everyone who has saved this draft, first save first (D-2). */
    editors: StaffName[];
    valid: boolean;
    /** What stops it being published, in the words shown beside Publish. */
    errors: string[];
    /** What it changes from the live version, in words; empty when invalid. */
    changes: string[];
}

export interface AdminPlanCount {
    planId: string;
    name: string;
    retired: boolean;
    /** Not shown or sold; businesses on it keep it (billing map U3). */
    hidden: boolean;
    businesses: number;
    /** Of those, on a catalogue version other than the live one. */
    olderVersion: number;
}

/** `GET /admin/pricing`. */
export interface AdminPricing {
    now: string;
    liveVersion: number | null;
    draft: AdminDraft | null;
    /** Newest first. */
    versions: AdminVersion[];
    /**
     * Counts and usage are against the catalogue being edited: the draft when
     * it validates, else the live version.
     */
    editing: "draft" | "live" | null;
    plans: AdminPlanCount[];
    /** By plan id, one entry per module in catalogue order. */
    usage: Record<string, ModuleUsage[]>;
    /** Businesses counted, and the modules whose usage is counted at all. */
    businesses: { total: number; measured: string[] };
    /**
     * The looks, typefaces and colourways that can be marked free
     * (DEC-177), as this build has them.
     */
    styles: FreeStyleChoices;
    /**
     * `SAROH_BILLING_TOKENS` is on (billing map U10): new checkouts are
     * Saroh's own bills, so a coupon needs no Razorpay Offer.
     */
    tokensOn: boolean;
}

/** `GET /admin/pricing/impact`. */
export interface AdminPricingImpact {
    /** The draft revision this was worked out for. */
    revision: number;
    liveVersion: number | null;
    impact: Impact;
}

export interface PreviewTokenResult {
    token: string;
    expiresAt: string;
    revision: number;
}

/** What `impact()` compares a first-ever draft with: nothing published. */
function nothingPublished(next: Catalog): Catalog {
    return {
        plans: [],
        groups: [],
        modules: [],
        yearly: { on: false, paid: next.yearly.paid },
        gst: next.gst,
        currency: next.currency,
        tax: next.tax,
        autopay: next.autopay,
        addons: [],
    };
}

/**
 * Reads of the pricing catalogue (plans catalogue U3): the published version
 * for saroh.in, a draft preview for a signed token, and the full picture for
 * staff. Writes — the draft, publish, schedule, roll back — are U4's.
 *
 * The live version is resolved at read time (KTD-2): the newest version
 * whose `goLiveAt` has passed. Nothing here caches across requests, so a
 * scheduled version goes live at its `goLiveAt` on the next read.
 */
@Injectable()
export class CatalogueService {
    private readonly logger = new Logger(CatalogueService.name);

    constructor(
        private readonly impactService: ImpactService,
        @Optional()
        private readonly flags: FeatureFlagService = new FeatureFlagService(),
    ) {}

    /** A stored snapshot, parsed. One that doesn't is a corrupt row: a 500. */
    private parseStored(version: number, catalog: unknown): Catalog {
        const r = validateCatalog(catalog);
        if (r.ok) return r.catalog;
        this.logger.error(
            `pricing_catalogue_version_invalid version=${version} errors=${r.errors.length}`,
        );
        throw new Error(`Catalogue version ${version} does not validate`);
    }

    /** The live version and its snapshot, or null before any is installed. */
    async live(
        edition: Edition,
        now: Date,
    ): Promise<{
        version: number;
        goLiveAt: Date;
        catalog: Catalog;
    } | null> {
        const row = await liveCatalogueVersion(prisma, edition, now);
        if (!row) return null;
        return {
            version: row.version,
            goLiveAt: row.goLiveAt,
            catalog: this.parseStored(row.version, row.catalog),
        };
    }

    /**
     * The visitor's catalogue, with the launch offer only while checkout
     * charges it: `SAROH_BILLING_TOKENS` on for everyone (the old
     * Subscriptions path charges list price) and not past its last sign-up
     * day, IST (review #1, #7).
     */
    private async visitorCatalog(c: Catalog, now: Date): Promise<Catalog> {
        const catalog = publicCatalog(c);
        if (!catalog.offer) return catalog;
        const shown =
            istDayOf(now) <= catalog.offer.lastSignupDay &&
            (await this.flags.isEnabled(FlagKey.SAROH_BILLING_TOKENS));
        if (shown) return catalog;
        const { offer: _offer, ...rest } = catalog;
        return rest;
    }

    /** `GET /public/pricing`: the live catalogue as a visitor sees it. */
    async publicPricing(edition: Edition, now: Date): Promise<PublicPricing> {
        const live = await this.live(edition, now);
        if (!live) throw new NotFoundException("No pricing is published yet");
        const catalog = await this.visitorCatalog(live.catalog, now);
        const monthly = new Map(
            catalog.plans
                .filter((p) => p.pricePaise > 0)
                .map((p) => [p.id, p.pricePaise]),
        );
        return {
            version: live.version,
            goLiveAt: live.goLiveAt.toISOString(),
            preview: false,
            catalog,
            // A percent coupon is said with what it takes off each plan, as
            // checkout works it out.
            offers: (await automaticOffers(edition, now)).flatMap((o) => {
                const price = monthly.get(o.planId);
                return price === undefined
                    ? []
                    : [{ ...o, discountPaise: couponMonthPaise(o, price) }];
            }),
            ...(editionProfile(edition).sarohBilling
                ? {}
                : {
                      offered:
                          catalog.plans.some((p) => p.pricePaise > 0) &&
                          (await this.flags.isEnabled(
                              FlagKey.SAROH_BILLING_GLOBAL,
                          )),
                      cardOnline: await this.flags.isEnabled(
                          FlagKey.STRIPE_PAYMENTS,
                      ),
                  }),
        };
    }

    /**
     * `GET /public/pricing?preview=`: the draft, as a visitor would see it,
     * for a token that checks and still names the draft's current revision.
     * Everything else — a forged, expired or over-long token, a newer save,
     * a draft that was published or discarded — is the same 404, so a caller
     * learns nothing about the draft.
     */
    async previewPricing(
        edition: Edition,
        token: string,
        now: Date,
    ): Promise<PublicPricing> {
        const gone = () => new NotFoundException("Nothing to preview");
        const secret = pricingPreviewSecretOrNull();
        if (!secret) {
            this.logger.error("pricing_preview_secret_missing");
            throw gone();
        }
        const claim = verifyPreviewToken(secret, token, now);
        if (!claim) throw gone();
        const draft = await prisma.pricingCatalogDraft.findUnique({
            where: { id: draftIdOf(edition) },
        });
        if (
            draft?.revision !== claim.revision ||
            draft.createdAt.getTime() !== claim.draftEpoch
        ) {
            throw gone();
        }
        const r = validateCatalog(draft.catalog);
        if (!r.ok) throw gone();
        return {
            version: null,
            goLiveAt: null,
            preview: true,
            catalog: await this.visitorCatalog(r.catalog, now),
            offers: [],
        };
    }

    /**
     * `POST /admin/pricing/preview-token`: a token for the draft revision the
     * staff member is looking at. Refused when the draft has moved on (409,
     * naming the revision now saved) or doesn't validate (422, with why).
     */
    async mintPreviewToken(
        edition: Edition,
        revision: number,
        now: Date,
    ): Promise<PreviewTokenResult> {
        const draft = await prisma.pricingCatalogDraft.findUnique({
            where: { id: draftIdOf(edition) },
        });
        if (!draft) throw new NotFoundException("There's no draft to preview");
        if (draft.revision !== revision) {
            throw new ConflictException({
                message:
                    "The draft has been saved since. Reload to preview the latest.",
                details: { revision: draft.revision },
            });
        }
        const r = validateCatalog(draft.catalog);
        if (!r.ok) {
            throw new UnprocessableEntityException({
                message: "Fix the draft before previewing it.",
                details: { errors: r.errors },
            });
        }
        const { token, expiresAt } = signPreviewToken(
            pricingPreviewSecret(),
            { revision: draft.revision, draftEpoch: draft.createdAt.getTime() },
            now,
        );
        return {
            token,
            expiresAt: expiresAt.toISOString(),
            revision: draft.revision,
        };
    }

    /** `GET /admin/pricing`: live, draft, versions, counts and usage. */
    async adminPricing(edition: Edition, now: Date): Promise<AdminPricing> {
        const [rows, draftRow, held, providerRows] = await Promise.all([
            prisma.pricingCatalogVersion.findMany({
                where: { edition },
                orderBy: { version: "desc" },
            }),
            prisma.pricingCatalogDraft.findUnique({
                where: { id: draftIdOf(edition) },
            }),
            unsyncedCatalogueVersions(prisma),
            prisma.pricingProviderPlan.findMany({
                where: { plan: { key: { startsWith: "catalog." } } },
                select: { status: true, plan: { select: { version: true } } },
            }),
        ]);
        const heldSet = new Set(held);
        const syncOf = new Map<number, VersionSync>();
        for (const r of providerRows) {
            const s = syncOf.get(r.plan.version) ?? {
                pending: 0,
                synced: 0,
                failed: 0,
            };
            if (r.status === "SYNCED") s.synced += 1;
            else if (r.status === "FAILED") s.failed += 1;
            else s.pending += 1;
            syncOf.set(r.plan.version, s);
        }
        const versions = rows.map((r) => ({
            row: r,
            catalog: this.parseStored(r.version, r.catalog),
        }));
        // The newest by number whose go-live has passed and whose paid plans
        // are at the provider, as liveCatalogueVersion.
        const live =
            versions.find(
                (v) =>
                    v.row.goLiveAt.getTime() <= now.getTime() &&
                    !heldSet.has(v.row.version),
            ) ?? null;

        const draftCheck = draftRow ? validateCatalog(draftRow.catalog) : null;
        const draftCatalog = draftCheck?.ok ? draftCheck.catalog : null;
        const editingCatalog = draftCatalog ?? live?.catalog ?? null;

        const known = new Set<string>();
        for (const v of versions)
            for (const p of v.catalog.plans) known.add(p.id);
        for (const p of draftCatalog?.plans ?? []) known.add(p.id);
        const { businesses, measured, movingTo } =
            await this.impactService.read(
                edition,
                known,
                now,
                editingCatalog ? planPriceOf(editingCatalog) : undefined,
            );

        const staffIds = new Set<string>();
        for (const v of versions) {
            if (v.row.publishedByUserId) staffIds.add(v.row.publishedByUserId);
        }
        if (draftRow?.updatedByUserId) staffIds.add(draftRow.updatedByUserId);
        const editorIds = draftRow
            ? await this.draftEditorIds(draftIdOf(edition), draftRow.createdAt)
            : [];
        for (const id of editorIds) staffIds.add(id);
        const staff = await this.staffNames([...staffIds]);
        const nameOf = (id: string | null) =>
            id
                ? (staff.get(id) ?? { userId: id, name: null, email: null })
                : null;

        const onVersion = new Map<number, number>();
        for (const b of businesses) {
            if (b.version === null) continue;
            onVersion.set(b.version, (onVersion.get(b.version) ?? 0) + 1);
        }

        const adminVersions: AdminVersion[] = versions.map(
            ({ row, catalog }) => ({
                version: row.version,
                goLiveAt: row.goLiveAt.toISOString(),
                status:
                    row.goLiveAt.getTime() > now.getTime()
                        ? "scheduled"
                        : row.version === live?.row.version
                          ? "live"
                          : heldSet.has(row.version) &&
                              row.version > (live?.row.version ?? 0)
                            ? "waiting"
                            : "earlier",
                policy: row.policy,
                note: row.note,
                changes: Array.isArray(row.changes)
                    ? row.changes.filter(
                          (c): c is string => typeof c === "string",
                      )
                    : [],
                publishedBy: nameOf(row.publishedByUserId),
                createdAt: row.createdAt.toISOString(),
                businesses: onVersion.get(row.version) ?? 0,
                moving: movingTo.get(row.version) ?? 0,
                sync: syncOf.get(row.version) ?? {
                    pending: 0,
                    synced: 0,
                    failed: 0,
                },
                catalog,
            }),
        );

        const draft: AdminDraft | null = draftRow
            ? {
                  catalog: draftRow.catalog,
                  revision: draftRow.revision,
                  baseVersion: draftRow.baseVersion,
                  createdAt: draftRow.createdAt.toISOString(),
                  updatedAt: draftRow.updatedAt.toISOString(),
                  updatedBy: nameOf(draftRow.updatedByUserId),
                  editors: editorIds.flatMap((id) => {
                      const n = nameOf(id);
                      return n ? [n] : [];
                  }),
                  valid: draftCheck?.ok ?? false,
                  errors: draftCheck && !draftCheck.ok ? draftCheck.errors : [],
                  changes:
                      draftCatalog && live
                          ? diff(live.catalog, draftCatalog)
                          : [],
              }
            : null;

        const plans: AdminPlanCount[] = (editingCatalog?.plans ?? []).map(
            (p) => {
                const list = businesses.filter((b) => b.planId === p.id);
                return {
                    planId: p.id,
                    name: p.name,
                    retired: p.retired,
                    hidden: p.hidden,
                    businesses: list.length,
                    olderVersion: list.filter(
                        (b) =>
                            b.version !== null &&
                            b.version !== live?.row.version,
                    ).length,
                };
            },
        );
        const usage: Record<string, ModuleUsage[]> = {};
        if (editingCatalog) {
            for (const p of editingCatalog.plans) {
                usage[p.id] = editingCatalog.modules.map((m) =>
                    moduleUsage(
                        editingCatalog,
                        p.id,
                        m.id,
                        businesses,
                        measured,
                    ),
                );
            }
        }

        return {
            now: now.toISOString(),
            liveVersion: live?.row.version ?? null,
            draft,
            versions: adminVersions,
            editing: draftCatalog ? "draft" : live ? "live" : null,
            plans,
            usage,
            businesses: { total: businesses.length, measured: [...measured] },
            styles: freeStyleChoices(),
            tokensOn: await this.flags.isEnabled(FlagKey.SAROH_BILLING_TOKENS),
        };
    }

    /** `GET /admin/pricing/impact`: what publishing the draft would do. */
    async adminImpact(
        edition: Edition,
        now: Date,
    ): Promise<AdminPricingImpact> {
        const draft = await prisma.pricingCatalogDraft.findUnique({
            where: { id: draftIdOf(edition) },
        });
        if (!draft) throw new NotFoundException("There's no draft to check");
        const r = validateCatalog(draft.catalog);
        if (!r.ok) {
            throw new UnprocessableEntityException({
                message: "Fix the draft before checking what it changes.",
                details: { errors: r.errors },
            });
        }
        const live = await this.live(edition, now);
        const impact = await this.impactService.impactOf(
            edition,
            live?.catalog ?? nothingPublished(r.catalog),
            r.catalog,
            now,
        );
        return {
            revision: draft.revision,
            liveVersion: live?.version ?? null,
            impact,
        };
    }

    /**
     * Who has saved the current draft, in the order they first did: the
     * audit rows of draft saves since it was started (`createdAt`).
     */
    private async draftEditorIds(
        draftId: string,
        since: Date,
    ): Promise<string[]> {
        const rows = await prisma.adminAuditEvent.findMany({
            where: {
                action: DRAFT_SAVE_ACTION,
                targetId: draftId,
                outcome: "SUCCESS",
                createdAt: { gte: since },
            },
            orderBy: { createdAt: "asc" },
            select: { actorUserId: true },
            take: 2000,
        });
        return [...new Set(rows.map((r) => r.actorUserId))];
    }

    private async staffNames(ids: string[]): Promise<Map<string, StaffName>> {
        if (!ids.length) return new Map();
        const users = await prisma.user.findMany({
            where: { id: { in: ids } },
            select: { id: true, name: true, email: true },
        });
        return new Map(
            users.map((u) => [
                u.id,
                { userId: u.id, name: u.name, email: u.email },
            ]),
        );
    }
}
