import { cn } from "@saroh/ui/lib/utils";
import type { ReactNode } from "react";

import { card, cardHead } from "@/components/settings/plan-billing/styles";
import type { BillBlock, BillRow } from "@/lib/saroh-billing/token-view";

/**
 * A bill, line by line (billing map U11, board 1, 2 and 6): each line as
 * the API froze or previewed it, an offer struck, a credit with its minus,
 * GST and the total. The words wrap under; an amount never does, and a
 * minus stays on the amount's line (320 wide).
 */
export function BillRows({ rows }: { rows: readonly BillRow[] }) {
    return (
        <dl className="m-0 text-[13px]">
            {rows.map((r, i) => (
                <div
                    key={`${r.description}${i}`}
                    className={cn(
                        "grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 px-[18px] py-2.5 max-sm:px-3.5",
                        i > 0 && "border-t border-border/70",
                        r.total && "font-semibold",
                    )}
                >
                    <dt
                        className={cn(
                            "min-w-0 text-pretty",
                            r.total ? "text-foreground" : "text-foreground/80",
                        )}
                    >
                        {r.description}
                    </dt>
                    <dd className="m-0 whitespace-nowrap text-right tabular-nums">
                        {r.was ? (
                            <s className="mr-1.5 font-normal text-muted-foreground">
                                <span data-ph-unmask="" className="sr-only">
                                    Regular price{" "}
                                </span>
                                {r.was}
                            </s>
                        ) : null}
                        {r.amount}
                    </dd>
                    {r.under ? (
                        <p className="col-span-2 m-0 text-pretty text-[12.5px] font-semibold text-foreground/80">
                            {r.under}
                        </p>
                    ) : null}
                </div>
            ))}
        </dl>
    );
}

/** One next-bill block: its head, its rows, and how it will be paid. */
export function NextBillCard({
    block,
    action,
}: {
    block: BillBlock;
    /** Pay now, when this bill is open to pay. */
    action?: ReactNode;
}) {
    return (
        <section aria-label={block.label} className={card}>
            <h3 data-ph-unmask="" className={cardHead}>
                {block.head}
            </h3>
            <BillRows rows={block.rows} />
            {block.foot || action ? (
                <div className="flex flex-wrap items-center gap-3 border-t border-border/70 px-[18px] py-3 text-[13px] text-foreground/80 max-sm:px-3.5">
                    {block.foot ? (
                        <span className="min-w-0 flex-[1_1_240px] text-pretty">
                            {block.foot}
                        </span>
                    ) : null}
                    {action ? (
                        <span className="ml-auto max-sm:w-full">{action}</span>
                    ) : null}
                </div>
            ) : null}
        </section>
    );
}
