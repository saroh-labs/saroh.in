import { cn } from "@saroh/ui/lib/utils";
import { Notice } from "@saroh/ui/notice";
import { ArrowUp, Info, RefreshCw } from "lucide-react";

import type { TokenQuoteSummary } from "@/lib/saroh-billing/quote-words-tokens";

const MARKS = { continues: RefreshCw, raises: ArrowUp, info: Info };

/**
 * A token-path checkout's body as boards 2, 12 and 13 draw it: the bill
 * line by line with its Total, the plain notes (offer, post-offer amount),
 * "Next bill · ‹day›" in its own box, how the months after are paid in a
 * muted line with its mark, and what pauses on the day of a move.
 */
export function TokenQuoteBody({ summary }: { summary: TokenQuoteSummary }) {
    const Mark = summary.autopay ? MARKS[summary.autopay.mark] : null;
    // Nothing to draw (a move with nothing pausing): no empty block between the lead and the buttons.
    if (
        !summary.lines.length &&
        !summary.notes.length &&
        !summary.next &&
        !summary.autopay &&
        !summary.notice &&
        !summary.pauses
    ) {
        return null;
    }
    return (
        <div className="grid gap-3">
            {summary.lines.length > 0 ? (
                <dl className="m-0 overflow-hidden rounded-lg border border-border text-[13px]">
                    {summary.lines.map((l, i) => {
                        const total = i === summary.lines.length - 1;
                        return (
                            // The label keeps its words' width; the amount wraps beside it at 320.
                            <div
                                key={l.label}
                                className={cn(
                                    "grid grid-cols-[minmax(0,1fr)_auto] gap-4 px-3.5 py-2.5",
                                    i > 0 && "border-t border-border/70",
                                    total && "bg-muted font-semibold",
                                )}
                            >
                                <dt
                                    className={cn(
                                        "min-w-0 text-pretty",
                                        !total && "text-foreground/80",
                                    )}
                                >
                                    {l.label}
                                </dt>
                                <dd className="m-0 whitespace-nowrap text-right font-medium tabular-nums">
                                    {l.value}
                                </dd>
                            </div>
                        );
                    })}
                </dl>
            ) : null}
            {summary.notes.map((n) => (
                <p
                    key={n}
                    role="note"
                    className="m-0 text-pretty text-[12.5px] text-foreground/80"
                >
                    {n}
                </p>
            ))}
            {summary.next ? (
                <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-4 rounded-lg border border-border px-3.5 py-2.5 text-[13px]">
                    <span className="text-foreground/80">
                        {summary.next.label}
                    </span>
                    <span className="font-medium tabular-nums">
                        {summary.next.value}
                    </span>
                </div>
            ) : null}
            {summary.autopay && Mark ? (
                <Notice tone="neutral" role="note" icon={<Mark />}>
                    <p className="text-pretty text-[13px]">
                        {summary.autopay.text}
                    </p>
                </Notice>
            ) : null}
            {summary.notice ? (
                <p
                    role="note"
                    className="m-0 text-pretty text-[13px] text-foreground/80"
                >
                    {summary.notice}
                </p>
            ) : null}
            {summary.pauses ? (
                <div className="rounded-lg bg-muted px-3.5 py-3 text-[13px]">
                    <p className="m-0 font-semibold">
                        These pause on {summary.pauses.on}:
                    </p>
                    <ul className="m-0 mt-1 list-disc pl-5">
                        {summary.pauses.items.map((item) => (
                            <li key={item}>{item}</li>
                        ))}
                    </ul>
                </div>
            ) : null}
        </div>
    );
}
