/**
 * U16's pieces of the token quote (billing map U16): a coupon typed on a
 * change, and the year-end merged bill Y4 quotes. `token-quote.ts` builds the view.
 */
import { prisma } from "@saroh/database";

import { addDays } from "../bill-dates";
import type { PeriodBill } from "../period-bill";
import { periodBill } from "../period-bill";
import { billInputsInTx } from "./bill-inputs";
import type { TokenQuoteView } from "./token-checkout-rules";
import { priced } from "./token-checkout-rules";

/**
 * A typed coupon on a change counts only when it is the one already
 * stamped on the business (U7 edge case): then it is the stamped one, read
 * as if not typed. Returns the code to pass on, and whether it is refused.
 */
export async function typedCoupon(
    organizationId: string,
    coupon: string | null | undefined,
    kind: "FIRST" | "CHANGE",
): Promise<{ code: string | undefined; refused: boolean }> {
    const typed = coupon?.trim() ? coupon.trim() : undefined;
    if (!typed || kind === "FIRST") return { code: typed, refused: false };
    const stamped = await prisma.pricingCouponRedemption.findFirst({
        where: { organizationId, endsAt: { not: null } },
        orderBy: { createdAt: "desc" },
        select: { coupon: { select: { code: true } } },
    });
    const same = stamped?.coupon.code.toUpperCase() === typed.toUpperCase();
    return { code: undefined, refused: !same };
}

/** A frozen or quoted bill as the checkout shows it. */
export function billView(pb: PeriodBill): NonNullable<TokenQuoteView["bill"]> {
    return {
        // The plan line's regular price and discount draw the picker's strike (U11).
        lines: pb.lines.map((l) => ({
            kind: l.kind,
            ref: l.ref,
            description: l.description,
            quantity: l.quantity,
            unitPaise: l.unitPaise,
            discountPaise: l.discountPaise,
            taxablePaise: l.taxablePaise,
            gstRateBps: l.gstRateBps,
            amountPaise: l.amountPaise,
        })),
        totals: pb.totals,
        cycleStart: pb.period.cycleStart,
        cycleLast: addDays(pb.period.cycleEnd, -1),
    };
}

/** Y4's merged monthly bill at the year's end, as if the move were already pending. */
export function yearEndBill(
    organizationId: string,
    pendingPlanId: string,
    now: Date,
): Promise<PeriodBill> {
    return prisma.$transaction(async (tx) => {
        const { input } = await billInputsInTx(tx, {
            organizationId,
            kind: "RENEWAL",
            stream: "PLAN",
            pendingPlanId,
            now,
        });
        return priced(() => periodBill(input));
    });
}
