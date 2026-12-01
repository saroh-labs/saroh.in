import { PlanLine } from "@saroh/marketing/kit/plan-line";
import { PricingSection as Section } from "@saroh/marketing/pricing-section";

/**
 * A solution page's "Pricing for shops": its title, then the plans in one
 * sentence and "Compare plans" to /pricing (owner, 16 Nov and 1 Dec 2026:
 * no plan grid off /pricing). `className` carries the page's own top space
 * (DEC-195, A9).
 */
export function PricingSection({
    id,
    className,
    title,
    line,
}: {
    id?: string;
    className?: string;
    title: string;
    /** The plans in one sentence (`plansLine`). */
    line: string;
}) {
    return (
        <Section id={id} className={className} title={title}>
            <PlanLine compare={{ label: "Compare plans", href: "/pricing" }}>
                {line}
            </PlanLine>
        </Section>
    );
}
