import { razorpayDashboardUrl } from "@/lib/billing-action-words";

/**
 * A billing provider's id: a link into Razorpay's dashboard when it is a
 * Razorpay id (DEC-166), plain text otherwise. Opens in a new tab and
 * sends nothing of the console with it.
 */
/** "order_Pq7Lw2…a81c" (board BT8): the prefix and a little of each end. */
export function shortRazorpayId(id: string): string {
    return id.length > 18 ? `${id.slice(0, 12)}…${id.slice(-4)}` : id;
}

export function RazorpayId({
    id,
    provider = "RAZORPAY",
    className,
    short = false,
}: {
    id: string | null | undefined;
    provider?: string | null;
    className?: string;
    /** Head…tail, the whole id in its title and to a screen reader. */
    short?: boolean;
}) {
    if (!id) return null;
    const href = razorpayDashboardUrl(id, provider);
    const style =
        `${short ? "whitespace-nowrap" : "break-all"} font-mono text-[12px] ${className ?? ""}`.trim();
    const shown = short ? shortRazorpayId(id) : id;
    const whole = shown === id ? {} : { title: id, "aria-label": id };
    if (!href)
        return (
            <span className={style} {...whole}>
                {shown}
            </span>
        );
    return (
        <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={`${style} underline underline-offset-4`}
            {...whole}
        >
            {shown}
        </a>
    );
}

/** An action's or event's refs, each id beside what it is. */
export function RefList({
    refs,
    labelOf,
}: {
    refs: Record<string, string>;
    labelOf: (key: string) => string;
}) {
    const provider = "provider" in refs ? refs.provider : "RAZORPAY";
    const entries = Object.entries(refs).filter(([key]) => key !== "provider");
    if (entries.length === 0) return null;
    return (
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-[12px]">
            {entries.map(([key, value]) => (
                <div key={key} className="flex min-w-0 gap-1.5">
                    <dt className="text-muted-foreground">{labelOf(key)}</dt>
                    <dd className="min-w-0">
                        <RazorpayId id={value} provider={provider} />
                    </dd>
                </div>
            ))}
        </dl>
    );
}
