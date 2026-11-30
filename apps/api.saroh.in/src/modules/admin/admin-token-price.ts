/**
 * When a custom price starts for a business billed by Saroh's own bills
 * (billing map U10, R11, R28): a price no higher than what it pays now
 * from its next cycle; a higher one on the first cycle start at least
 * `PRICE_NOTICE_DAYS` away (DEC-161, owner 29 Nov README (f)), with the
 * business emailed today. A yearly plan's next cycle is its next year.
 * Read by the write (`setPrice`) and its dry run (`previewOffer`) alike.
 */
import type { Prisma } from "@saroh/database";
import { PRICE_NOTICE_DAYS } from "@saroh/pricing-catalog";

import type { IstDay } from "../billing/bill-dates";
import {
    addDays,
    cycleEndOf,
    dayOf,
    istDayOf,
    istStartOf,
} from "../billing/bill-dates";
import { periodBill } from "../billing/period-bill";
import { billInputsInTx } from "../billing/tokens/bill-inputs";
import { currentTokenInTx } from "../billing/tokens/tokens";

type Tx = Prisma.TransactionClient;

export const ENDS_BEFORE_IT_STARTS = "It would end before it starts.";
export const ABOVE_AUTOPAY_LIMIT =
    "Above their autopay limit: they'll be asked to approve a higher limit, or pay by link.";

export interface TokenPriceStart {
    startsAt: Date;
    /** Higher than now: 30 days' notice, and the business is emailed today. */
    notice: boolean;
    /** The bill from then on is above the current token's limit. */
    aboveAutopayLimit: boolean;
}

/** The first cycle start on or after `earliest`, walking from `next`. */
export function firstCycleStartFrom(
    next: IstDay,
    earliest: IstDay,
    cycle: "month" | "year",
    anchorDay: number,
): IstDay {
    let day = next;
    while (day < earliest) day = cycleEndOf(day, cycle, anchorDay);
    return day;
}

export async function tokenPriceStartInTx(
    tx: Tx,
    input: {
        organizationId: string;
        sub: {
            currentPeriodEnd: Date | null;
            billingCycle: string | null;
            anchorDay: number | null;
        };
        /** What it pays now a month: a live custom price, else its plan's. */
        nowPaise: number;
        pricePaise: number;
        now: Date;
    },
): Promise<TokenPriceStart> {
    const { sub, now } = input;
    const next = sub.currentPeriodEnd
        ? istDayOf(sub.currentPeriodEnd)
        : istDayOf(now);
    const cycle = sub.billingCycle === "year" ? "year" : "month";
    const anchorDay = sub.anchorDay ?? dayOf(next);
    const notice = input.pricePaise > input.nowPaise;
    const startsOn = notice
        ? firstCycleStartFrom(
              next,
              addDays(istDayOf(now), PRICE_NOTICE_DAYS),
              cycle,
              anchorDay,
          )
        : next;
    return {
        startsAt: istStartOf(startsOn),
        notice,
        aboveAutopayLimit: notice
            ? await aboveToken(tx, input.organizationId, input.pricePaise, now)
            : false,
    };
}

/** Whether the next renewal, priced at `pricePaise`, is above the current token's limit. */
async function aboveToken(
    tx: Tx,
    organizationId: string,
    pricePaise: number,
    now: Date,
): Promise<boolean> {
    const { current } = await currentTokenInTx(tx, organizationId);
    if (!current) return false;
    try {
        const { input } = await billInputsInTx(tx, {
            organizationId,
            kind: "RENEWAL",
            stream: "PLAN",
            now,
        });
        const pb = periodBill({ ...input, priceOverridePaise: pricePaise });
        return pb.totals.totalPaise > current.maxAmountPaise;
    } catch {
        // A catalogue that can't price it now: say nothing about the limit.
        return false;
    }
}
