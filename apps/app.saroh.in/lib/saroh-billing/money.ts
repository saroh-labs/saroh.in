import { formatMinor } from "@saroh/pricing-catalog";

import { PROFILE } from "@/lib/edition";
import { formatMoney } from "@/lib/format/money";

/**
 * Saroh's plan money as this workspace's edition prices it (stage 9,
 * KTD6c): rupees with GST in India, US dollars with no tax abroad. Never
 * the business's own currency: a business selling in pounds still sees its
 * Saroh plan in dollars. Every plan, quote, invoice and add-on amount on
 * Plan and billing is said through these.
 */
const gst = () => PROFILE.sarohPlanMoney.tax === "gst";

/** An amount in the plan currency's minor unit, for people. */
export const planMoney = (minor: number): string =>
    formatMinor(minor, PROFILE.sarohPlanMoney.currency);

/** " + GST" after a price before tax, where the plans carry GST. */
export const plusTax = (): string => (gst() ? " + GST" : "");

/** " (incl. GST)" after an amount with its tax, where there is GST. */
export const inclTax = (): string => (gst() ? " (incl. GST)" : "");

/** ", before GST" where the plans carry GST. */
export const beforeTax = (): string => (gst() ? ", before GST" : "");

/** "100 + 18 GST = 118" in the plan money, or just the total where there is no tax. */
export function taxSum(net: number, taxed: number, total: number): string {
    return gst()
        ? `${planMoney(net)} + ${planMoney(taxed)} GST = ${planMoney(total)}`
        : planMoney(total);
}

/**
 * An amount on a Saroh bill (billing map U11): always two decimals, in the
 * bill's own currency ("1,604.80" with its sign), a credit with its minus on
 * the same line. Printing only: the amount is the API's.
 */
export function billMoney(minor: number, currency: string): string {
    const said = formatMoney(Math.abs(minor), currency, { decimals: "always" });
    return minor < 0 ? `−${said}` : said;
}

/** The same amount in running text: "1,416", "−600", with the currency's sign. */
export function textMoney(minor: number, currency: string): string {
    const said = formatMinor(Math.abs(minor), currency);
    return minor < 0 ? `−${said}` : said;
}
