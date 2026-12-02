/**
 * The Refund and Cancellation Policy, as the owner agreed it (Claude Doc
 * "Saroh Privacy Policy and Terms", 5 Oct 2026). Published VERBATIM at
 * /refunds: do not reword it here. A change comes from the owner's text, and
 * moves `publishOn` (`content/resources.ts`). It says the same as the Terms'
 * "Cancelling and refunds"; change both together.
 *
 * Written in the small Markdown of `lib/legal-markdown.ts`.
 */
import { swapPassages } from "@/lib/legal-swap";

export const REFUNDS = {
    title: "Refund and Cancellation Policy",
    href: "/refunds",
    description:
        "How cancelling a Saroh plan works, why payments aren't refunded, and what happens if we charge you by mistake.",
    body: `Saroh is a product of Virashi Softwares LLP, Unit 309, 3rd Floor, Tower-A, SAS Tower, Support Area, Medicity, Sector-38, Gurgaon, Haryana 122001, India. Write to us at contact@saroh.in.

## Cancelling

You can cancel your Saroh plan at any time by writing to contact@saroh.in. Your plan stays until the end of the period you've paid for, then moves to Free. Nothing you've made is deleted.

## Refunds

Payments for Saroh plans aren't refunded, whether monthly or yearly, including a period that's partly used.

## Introductory first month

If you cancel before your introductory month ends, nothing more is charged.

## Charged by mistake

If we charged you twice, or the wrong amount, because of an error on our side, write to us within 30 days and we'll refund the difference to the way you paid, within 7 working days of confirming it.

## Your customers' payments

Money your customers pay you goes to your own Razorpay or Cashfree account, never through Saroh. Refunds for what you sell are yours to set and make.

## Nothing is shipped

Saroh is an online service. There are no physical goods and no delivery.

## Questions or complaints

Write to contact@saroh.in, or to our grievance officer, Mohit Mehta, at the address above. We reply within 30 days.`,
} as const;

/**
 * The policy with the owner's accepted billing changes (Claude Doc "Saroh
 * terms: billing changes (draft)", accepted 29 Nov 2026): cancelling in
 * Settings, credit never paid out, and no introductory month. Drawn at
 * /refunds only while the `token-billing` claim switch is on. VERBATIM.
 */
export const REFUNDS_TOKEN_BILLING = {
    ...REFUNDS,
    body: swapPassages(REFUNDS.body, [
        [
            "You can cancel your Saroh plan at any time by writing to contact@saroh.in. Your plan stays until the end of the period you've paid for, then moves to Free. Nothing you've made is deleted.",
            "You can cancel your Saroh plan at any time in Settings › Plan, or by writing to contact@saroh.in. Your plan stays until the end of the cycle you've paid for, autopay stops at once, then it moves to Free. Nothing you've made is deleted.",
        ],
        [
            "Payments for Saroh plans aren't refunded, whether monthly or yearly, including a period that's partly used.\n\n## Introductory first month\n\nIf you cancel before your introductory month ends, nothing more is charged.",
            "Payments for Saroh plans aren't refunded, whether monthly or yearly, including a period that's partly used. When you change your plan or packs, the unused days of your paid cycle are credited on your next invoice; that credit is never paid out.",
        ],
    ]),
} as const;
