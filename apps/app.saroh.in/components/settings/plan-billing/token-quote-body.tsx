import { cn } from "@saroh/ui/lib/utils";
import { Notice } from "@saroh/ui/notice";
import { ArrowUp, CreditCard, Info, RefreshCw } from "lucide-react";

import type { TokenQuoteSummary } from "@/lib/saroh-billing/quote-words-tokens";

const MARKS = {
    continues: RefreshCw,
    raises: ArrowUp,
    info: Info,
    above: Info,
};

/**
 * A token-path checkout's body as boards 2, 5, 12, 13, 14 and 15 draw it:
 * the offer refused (R36) above the bill, the bill line by line with its
 * Total, the offer's bold line (board 5, 14), the plain notes (offer,
 * post-offer amount), "Next bill · ‹day›" in its own box, "How you pay"
 * (board 5), how the months after are paid in a line with its mark, and
 * what pauses on the day of a move.
 */
export function TokenQuoteBody({ summary }: { summary: TokenQuoteSummary }) {
    const Mark = summary.autopay ? MARKS[summary.autopay.mark] : null;
    // Nothing to draw (a move with nothing pausing): no empty block between the lead and the buttons.
    if (
        !summary.lines.length &&
        !summary.notes.length &&
        !summary.offerRefused &&
        !summary.strong &&
        !summary.payBy &&
        !summary.next &&
        !summary.autopay &&
        !summary.notice &&
        !summary.pauses
    ) {
        return null;
    }
    return (
        <div className="grid gap-3">
            {summary.offerRefused ? (
                <Notice tone="neutral" role="note">
                    <p className="text-pretty text-[13px] font-medium">
                        {summary.offerRefused}
                    </p>
                </Notice>
            ) : null}
            {summary.lines.length > 0 ? (
                <dl className="m-0 overflow-hidden rounded-lg border border-border text-[13px]">
                    {summary.lines.map((l, i) => {
                        const total = i === summary.lines.length - 1;
                        return (
                            // The label keeps its words' width; the amount wraps beside it at 320.
                            <div
                                // Two lines may say the same words (a discount on each of two items).
                                key={`${i}:${l.label}`}
                                className={cn(
                                    // A phone keeps the whole bill, the choices and Pay on one screen (board CKB, frame 4).
                                    "grid grid-cols-[minmax(0,1fr)_auto] gap-4 px-3.5 py-2.5 max-sm:py-2",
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
                                    {l.was ? (
                                        <s className="mr-1.5 font-normal text-muted-foreground">
                                            <span
                                                data-ph-unmask=""
                                                className="sr-only"
                                            >
                                                Regular price{" "}
                                            </span>
                                            {l.was}
                                        </s>
                                    ) : null}
                                    {l.value}
                                </dd>
                            </div>
                        );
                    })}
                </dl>
            ) : null}
            {summary.strong ? (
                <p
                    role="note"
                    className="m-0 text-pretty text-[13px] font-semibold"
                >
                    {summary.strong}
                </p>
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
                <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-4 rounded-lg border border-border px-3.5 py-2.5 text-[13px] max-sm:py-2">
                    <span className="text-foreground/80">
                        {summary.next.label}
                    </span>
                    <span className="font-medium tabular-nums">
                        {summary.next.value}
                    </span>
                </div>
            ) : null}
            {summary.payBy ? (
                <>
                    <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-4 rounded-lg border border-border px-3.5 py-2.5 text-[13px] max-sm:py-2">
                        <span className="text-foreground/80">
                            {summary.payBy.label}
                        </span>
                        <span className="inline-flex items-center gap-1.5 font-medium">
                            <CreditCard aria-hidden className="size-4" />
                            {summary.payBy.value}
                        </span>
                    </div>
                    {summary.payBy.note ? (
                        <p
                            role="note"
                            className="m-0 text-pretty text-[13px] text-foreground/80"
                        >
                            {summary.payBy.note}
                        </p>
                    ) : null}
                </>
            ) : null}
            {summary.autopay && Mark ? (
                <Notice
                    tone={summary.autopay.mark === "above" ? "info" : "neutral"}
                    role="note"
                    icon={<Mark />}
                >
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
