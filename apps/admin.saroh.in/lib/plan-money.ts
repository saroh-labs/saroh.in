import { formatMinor, indiaOnlyWord } from "@saroh/pricing-catalog";
import { moneySign } from "@saroh/ui/lib/money";

import { currencyWord } from "@/lib/billing-words";
import { PROFILE } from "@/lib/edition";

/**
 * The money this console's catalogue is priced in (stage 9, U8): rupees
 * with GST on India's console, US dollars with no tax on Global's. Every
 * price the Plans screens draw or take is in it. It is the catalogue's own
 * money (`catalogMoney`) too: the API edits only this console's edition's
 * catalogue and refuses to publish one in another edition's money
 * (`catalogue-writes.service.ts`). A business's or a bill's money is never
 * this: it comes from the API with the row.
 */
export const planMoney = (minor: number): string =>
    formatMinor(minor, PROFILE.sarohPlanMoney.currency);

/** The sign inside a price box, from the catalogue's currency. */
export const planCurrencySign = (): string =>
    moneySign(PROFILE.sarohPlanMoney.currency);

/** Whether this console's plans carry GST (India's), so its controls show. */
export const planTaxed = (): boolean => PROFILE.sarohPlanMoney.tax === "gst";

/** ", before GST" after a plan price where the plans carry GST; else nothing. */
export const planBeforeTax = (): string => (planTaxed() ? ", before GST" : "");

/** What a plan price is typed in: "rupees" or "US dollars". */
export const planCurrencyWord = (): string =>
    currencyWord(PROFILE.sarohPlanMoney.currency);

/**
 * A warning for words only India's catalogue means (owner, 8 Nov 2026:
 * "filter and flag"), on a console whose plans carry no GST: saroh.tech
 * leaves such a row or line out, so the draft says so. Never blocks a save
 * or a publish. Null on India's console, or when there is none.
 */
export const indiaOnlyNote = (text: string): string | null => {
    const word = planTaxed() ? null : indiaOnlyWord(text);
    return word
        ? `"${word}" only means something in India. The pricing page leaves this out.`
        : null;
};
