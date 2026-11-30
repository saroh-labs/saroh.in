import { Badge } from "@saroh/ui/badge";
import { PageHeader } from "@saroh/ui/page-header";
import Link from "next/link";

import type { BusinessRow, LegalHoldFacts } from "@/lib/businesses";
import { formatRelative, plural } from "@/lib/format";
import { planLine } from "@/lib/plan-words";

import type { BusinessTab, BusinessTabBadge } from "./business-tabs";
import { BusinessTabs } from "./business-tabs";
import { CloseAccess } from "./close-access";
import { GiveOffer } from "./give-offer";
import { LegalHoldNotice } from "./legal-hold-notice";
import {
    attentionLabel,
    DEMO_WORDS,
    DemoBadge,
    LegalHoldBadge,
    LifecycleBadge,
} from "./lifecycle-badge";
import { MoreActions } from "./more-actions";
import { ViewAsBusiness } from "./open-access";

/**
 * The top of a business's page, over every tab (admin plan U2, R1): its
 * name, its state and what needs attention, one summary line, View as the
 * business… (or Close support access while a session is open), ⋯ More
 * actions, the legal-hold notice when there is one (DEC-122: before
 * anything else the operator might act on), and the tabs.
 *
 * It stands on the directory row alone, so it draws without a support
 * session. Give a custom offer… (U5) shows to an operator who may give
 * one (`pricing:override` or `subscription:override`); Take away a
 * module… sits under ⋯ for a Platform owner.
 */
export function BusinessHeader({
    summary,
    hold = null,
    session,
    sessionUntil = null,
    canViewAs,
    canLifecycle,
    canLiftHold,
    canOffer = false,
    canTakeAway = false,
    badges,
}: {
    summary: BusinessRow;
    /** Who placed the hold, when and why: read inside a support session. */
    hold?: LegalHoldFacts | null;
    /** The operator's support session on this business. */
    session: "open" | "closed";
    /** When an open session lapses, for "Open until hh:mm". */
    sessionUntil?: string | null;
    /** Holds `organization:view-as`. */
    canViewAs: boolean;
    /** Holds `organization:lifecycle:write`. */
    canLifecycle: boolean;
    /** Holds `organization:legal-hold:lift`. */
    canLiftHold: boolean;
    /** Holds `pricing:override` or `subscription:override` (U5). */
    canOffer?: boolean;
    /** A Platform owner: Take away a module… (U5). */
    canTakeAway?: boolean;
    /** Each tab's count or "needs you" (U3); none until then. */
    badges?: Partial<Record<BusinessTab, BusinessTabBadge>>;
}) {
    const held = hold !== null || summary.legalHold === true;
    // A deleted business takes no offer; the API refuses one too.
    const deleted = summary.lifecycleStatus === "DELETED_RETAINED";
    return (
        <>
            <PageHeader
                className="mb-5"
                breadcrumb={[
                    <Link key="list" href="/businesses">
                        Businesses
                    </Link>,
                    summary.name,
                ]}
                title={summary.name}
                badge={
                    <div className="flex flex-wrap items-center gap-2">
                        <LifecycleBadge status={summary.lifecycleStatus} />
                        {held && <LegalHoldBadge />}
                        {summary.demo && <DemoBadge kind={summary.demo} />}
                        {summary.attention.map((reason) => (
                            <Badge key={reason} variant="warning">
                                {attentionLabel(reason, summary.lastActiveAt)}
                            </Badge>
                        ))}
                    </div>
                }
                description={summaryLine(summary)}
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        {canViewAs &&
                            (session === "open" ? (
                                <CloseAccess
                                    organizationId={summary.id}
                                    until={sessionUntil}
                                />
                            ) : (
                                <ViewAsBusiness organizationId={summary.id} />
                            ))}
                        {canOffer && !deleted && (
                            <GiveOffer
                                organizationId={summary.id}
                                businessName={summary.name}
                            />
                        )}
                        <MoreActions
                            organizationId={summary.id}
                            name={summary.name}
                            status={summary.lifecycleStatus}
                            held={held}
                            demo={summary.demo ?? null}
                            canLifecycle={canLifecycle}
                            canLiftHold={canLiftHold}
                            canTakeAway={canTakeAway && !deleted}
                        />
                    </div>
                }
            />
            {hold && (
                <div className="mb-5">
                    <LegalHoldNotice hold={hold} />
                </div>
            )}
            <BusinessTabs organizationId={summary.id} badges={badges} />
        </>
    );
}

/**
 * Its plan, its people and when it was last active, in one line; first,
 * which demo it is, when it is one (DEC-284).
 */
export function summaryLine(summary: BusinessRow): string {
    const demo = summary.demo ? `${DEMO_WORDS[summary.demo]} · ` : "";
    return `${demo}${planLine(summary.effectivePlan ?? null, summary.plan?.name)} · ${plural(summary.members, "person", "people")} · last active ${formatRelative(summary.lastActiveAt)}`;
}
