"use client";

import { setShowcaseAction } from "@/lib/business-actions";

import { OperatorDialog } from "../operator-dialog";

/**
 * Mark a business a showcase, or clear the mark (DEC-284), from ⋯ More
 * actions. Says what changes, asks for a reason for the ledger. The API
 * takes it with `organization:lifecycle:write`.
 */
export function ShowcaseDialog({
    organizationId,
    name,
    marked,
    onOpenChange,
}: {
    organizationId: string;
    name: string;
    /** It is a showcase business now: the dialog clears the mark. */
    marked: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    return (
        <OperatorDialog
            open
            onOpenChange={onOpenChange}
            title={
                marked
                    ? `Clear the showcase mark on ${name}`
                    : `Mark ${name} as a showcase business`
            }
            effect={
                marked ? (
                    <p>
                        It counts as a real business again: in Home and the
                        dashboard, the product milestones and the inactivity
                        flags, and in Businesses under Real. Search engines may
                        index its site again.
                    </p>
                ) : (
                    <p>
                        It works exactly as now: its people sign in and work in
                        it. It leaves Home&rsquo;s and the dashboard&rsquo;s
                        numbers, the product milestones and the inactivity
                        flags, and Businesses lists it under Demo. Its site
                        tells search engines not to index it.
                    </p>
                )
            }
            submitLabel={marked ? "Clear showcase mark" : "Mark as showcase"}
            onSubmit={({ reason, idempotencyKey }) =>
                setShowcaseAction(organizationId, {
                    reason,
                    idempotencyKey,
                    showcase: !marked,
                })
            }
        />
    );
}
