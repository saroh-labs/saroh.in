import { Badge } from "@saroh/ui/badge";

import type { AttentionReason, LifecycleStatus } from "@/lib/businesses";
import { SIGNAL_LABEL } from "@/lib/team-member-words";

const LIFECYCLE: Record<
    LifecycleStatus,
    { label: string; variant: "success" | "warning" | "error" | "neutral" }
> = {
    ACTIVE: { label: "Active", variant: "success" },
    SUSPENDED: { label: "Suspended", variant: "warning" },
    PENDING_DELETION: { label: "Deletion scheduled", variant: "error" },
    DELETED_RETAINED: { label: "Deleted", variant: "neutral" },
};

/** A business's state, in words, as a status pill. */
export function LifecycleBadge({ status }: { status: LifecycleStatus }) {
    // A state this console does not know yet still shows, in its own words.
    const entry = (LIFECYCLE as Partial<typeof LIFECYCLE>)[status] ?? {
        label: status,
        variant: "neutral" as const,
    };
    return <Badge variant={entry.variant}>{entry.label}</Badge>;
}

/**
 * A demo (DEC-284): a showcase business the team works in, or a public
 * demo (DEC-188). Shown wherever a business is listed or opened, so its
 * numbers are never read as a real business's.
 */
export function DemoBadge({ kind }: { kind: "showcase" | "public" }) {
    return (
        <Badge variant="info" title={DEMO_WORDS[kind]}>
            Demo
        </Badge>
    );
}

/** Which demo it is, in words. */
export const DEMO_WORDS: Record<"showcase" | "public", string> = {
    showcase: "Showcase business",
    public: "Public demo",
};

/**
 * On legal hold (DEC-122): shown beside the state wherever a business is
 * listed or opened, so nobody acts on one without seeing it.
 */
export function LegalHoldBadge() {
    return <Badge variant="error">Legal hold</Badge>;
}

export const ATTENTION_LABEL: Record<AttentionReason, string> = {
    PAST_DUE: "Payment overdue",
    FAILED_JOBS: "Jobs failing",
    FAILED_WEBHOOKS: "Webhooks failing",
    // Its billing, domains, files or keys may still be there; Jobs says which.
    DELETION_CLEANUP: "Deletion clean-up unfinished",
    // Past its window; the business page lists the refunds (#921).
    DELETION_WAITING_REFUNDS: "Deletion waiting on refunds",
    // An open row in Billing › Needs action (DEC-166).
    BILLING_ACTION: "Billing needs action",
    // Inactivity signals the daily sweep keeps (#1199).
    ...SIGNAL_LABEL,
};

/**
 * An attention reason in words. "No team activity in 7 days" beside "last
 * active Never" reads as two facts; a business nobody has ever used says
 * "Never active" (admin audit F9).
 */
export function attentionLabel(
    reason: AttentionReason,
    lastActiveAt: string | null | undefined,
): string {
    return reason === "NO_ACTIVITY" && !lastActiveAt
        ? "Never active"
        : ATTENTION_LABEL[reason];
}
