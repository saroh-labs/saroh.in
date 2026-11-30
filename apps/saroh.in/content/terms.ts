/**
 * The Terms of Service, as the owner agreed them (Claude Doc "Saroh Privacy
 * Policy and Terms": the 4 Oct text, with the 5 Oct changes for the 12-month
 * term, the introductory month and moving to a lower plan, and the 7 Oct
 * change to the term's end: a request to pay, not a one-tap renewal,
 * DEC-100; the 8 Oct paragraph on merchants' own trackers, DEC-108; and
 * the 9 Oct additions, rev 46: "Your customers and your business", suspending
 * at once for illegal use or fraud, "Fair use", and the line in "Liability"
 * on businesses' goods and disputes; and the 10 Oct alignment with India's
 * DPDP Act, rev 55 (and rev 68: closing an account keeps data 180 days): downloading your data in Settings, the business as Data
 * Fiduciary and Saroh as its Data Processor, and suspending at once for what
 * the law prohibits, with what is kept of a suspended account; and the
 * 14 Oct change, DEC-161, the owner's approved sentences: no term and no
 * price lock — each autopay covers 12 monthly charges and the next is
 * approved before it runs out, and a price that goes up is told at least
 * 30 days ahead by email and approved, the old price kept until then; the
 * yearly payment left out while yearly is switched off; and the 6 Nov
 * owner's change, "Saroh is in early access.", with no launch date). Published
 * VERBATIM at /terms: do not reword it here. A change comes from the owner's
 * text, and moves `publishOn` (`content/resources.ts`), which is the "Last
 * updated" date the page shows.
 *
 * Held back until they ship, in the same doc: the Referrals section (#809),
 * the Free plan's footer link (#812), cancelling in Settings and the 3-day
 * reminder before each monthly payment (#805). No price or rate is named
 * here; the repo is public, and prices live in the database.
 *
 * Written in the small Markdown of `lib/legal-markdown.ts`.
 */
import { swapPassages } from "@/lib/legal-swap";

export const TERMS = {
    title: "Terms of Service",
    href: "/terms",
    description:
        "The agreement for using Saroh, a product of Virashi Softwares LLP: plans and billing, cancelling, your data, and what you can't do.",
    body: `## The agreement

These terms are an agreement between you and Virashi Softwares LLP ("Saroh", "we") for using Saroh. By creating an account you accept them for yourself and for the business you sign up. You must be 18 or older and able to agree on the business's behalf.

## Your account and team

Keep your sign-in safe. You're responsible for what happens in your account, including what the team members you invite do, within the roles you give them. Tell us at once at contact@saroh.in if you think someone else got in.

## Plans and billing

- Each plan's price, limits and add-ons are shown on saroh.in/pricing and in the app before you choose. Prices are shown before GST; GST is added as the law requires, and you get a tax invoice for every charge.
- A paid plan is paid monthly by UPI Autopay or card. Each autopay you approve covers 12 monthly charges; before it runs out we ask you to approve the next one, and if you don't, your plan moves to Free.
- We send a receipt with its tax invoice after every payment.
- If you start with an introductory first month, you pay the amount shown when you sign up, and your plan's full price starts on the date shown unless you cancel before then. We email you 3 days before.
- We'll give you at least 30 days' notice by email before a price you pay goes up, and ask you to approve the new amount. Until you do, you keep paying the price you have.
- When you reach a plan's limit, Saroh warns you first, then asks you to move up a plan or add an add-on. It never deletes what you already have.

## Moving to a lower plan

If your plan moves to a lower one (you cancel, don't approve the next autopay, or a payment fails), what's over the new plan's limits becomes read-only: team members beyond the limit are paused, products and posts beyond the limit are hidden from your site, and extra locations stop taking orders and bookings. We email you 7 days before it happens. Nothing is deleted, your invoices, orders and customers stay, and moving back up restores everything at once.

## Cancelling and refunds

You can cancel at any time by writing to contact@saroh.in. Payments aren't refunded, monthly or yearly: you keep your plan until the end of the period you've paid for, then it moves to Free. If you cancel during an introductory first month, nothing more is charged. Our Refund and Cancellation Policy says the same in full.

## Early access

Saroh is in early access. It works, and it may still have rough edges. We fix what you report, and we'll tell you about changes that affect you.

## Money you take

Your customers pay you through your own payment account (Razorpay or Cashfree). The money goes straight to you; Saroh never holds it. Your payment provider's own terms apply to that account. You're responsible for the prices, taxes, refunds and GST details you set for your customers.

## Your customers and your business

Saroh is software a business uses to run its shop, bookings and website. Each business sells its own goods and services, sets its own prices and policies, and deals with its own customers. Saroh isn't a party to those sales. We don't check or guarantee any business, what it sells or what it says, and we don't verify a business's identity, licences or registrations. You're responsible for your orders, bookings, refunds and complaints, and for the laws that apply to your business. We're responsible for Saroh itself.

## Your data and content

What you put into Saroh stays yours: your products, photos, bookings, customer records and website. You let us store, process and show it only to run Saroh for you. You can download your data yourself in Settings. When you close your account we remove it as the Privacy Policy says, keeping only what the law makes us keep.

For your customers' personal data, India's Digital Personal Data Protection Act, 2023 (the DPDP Act) makes your business the Data Fiduciary and Saroh your Data Processor. You decide what is collected and why; we process it only for you, on your instructions, to run Saroh. You're responsible for telling your customers what you collect, getting their consent where the Act needs it, answering their requests to see, correct or delete their data, and not collecting a child's data without a parent's verifiable consent. Saroh gives you the tools for this and helps when you ask. If we learn of a breach that affects your customers' data, we'll tell you without delay.

## What you can't do

Don't use Saroh to:

- sell anything illegal in India, or break someone else's rights;
- send spam or messages people didn't agree to receive;
- pretend to be someone else, or collect payment or sign-in details under false pretences;
- break into, overload or probe Saroh or other people's systems, including through the link preview tool;
- get around a plan's limits or someone else's access.

We may remove content or suspend an account that does these things. Where we can, we'll tell you first and give you a chance to fix it.

If we find that an account is used for something the law prohibits, we'll suspend it at once, without notice. We may also suspend or close an account, and stop the people behind it from using Saroh again, if we reasonably believe it's used for fraud or to harm customers, or if the law or a payment provider requires it. We keep a suspended account's data for as long as the law requires, or while it's needed to prevent, detect or investigate an offence, and we give it to courts, the police or other authorities when the law requires us to.

## Fair use

Plans with "no limit", or with large allowances, are for the normal running of one business. Don't resell Saroh, run several businesses' worth of traffic or storage on one account, send automated bulk messages, or use Saroh as file hosting. If an account uses far more than a typical business on its plan, or puts Saroh at risk for others, we'll contact you to agree a way forward before limiting anything, unless we need to act at once to keep Saroh running.

## Your website and domain

You're responsible for what your website says. A domain you connect stays registered to you. We can take down a page that breaks the law or these terms.

You can connect analytics and advertising tools to your website from the list Saroh offers. You're responsible for having a lawful reason and a privacy notice for what they collect, and for how you use it. You must not use them to deceive or harm visitors. Saroh may switch them off on your site, and tell you why, if they put visitors or Saroh at risk.

## The source code

Saroh's code is public under the Elastic License 2.0. That licence covers the code; these terms cover the service we run at saroh.in.

## Availability and changes

We work to keep Saroh running and your data safe, but we can't promise it will never be down, especially during early access. We'll tell you ahead of planned maintenance where we can. We may change or retire features; we'll give you notice before removing one you pay for.

## Closing an account

You can close your account at any time. We may close it if you seriously or repeatedly break these terms, or don't pay. You can download your data yourself before you close your account. After that, access ends at once; we keep the data for 180 days, as the Privacy Policy says, and you can ask us for a copy in that time, unless the law or safety requires otherwise.

## Liability

Saroh is provided as it is. To the extent the law allows, we're not liable for lost profits or indirect losses. Our total liability for any claim is limited to what you paid us in the 3 months before it arose. Nothing here limits liability that the law doesn't allow us to limit.

We're not responsible for the goods, services, conduct or content of any business that uses Saroh, or for disputes between a business and its customers.

## Changes to these terms

We'll email you at least 30 days before a change that matters takes effect. If you keep using Saroh after that, the new terms apply.

## Law and disputes

These terms are governed by the laws of India. Courts in Gurugram, Haryana, have jurisdiction. Write to contact@saroh.in first; most things are sorted out that way.`,
} as const;

/**
 * The Terms with the owner's accepted billing changes (Claude Doc "Saroh
 * terms: billing changes (draft)", accepted 29 Nov 2026, DEC-283): prepaid
 * cycles, credit on a change, autopay up to a limit, pay by link, the
 * launch offer, unpaid bills, and cancelling in Settings. Drawn at /terms
 * only while the `token-billing` claim switch is on, from the day token
 * billing switches on in production, never before. VERBATIM: do not reword.
 */
export const TERMS_TOKEN_BILLING = {
    ...TERMS,
    body: swapPassages(TERMS.body, [
        [
            `- Each plan's price, limits and add-ons are shown on saroh.in/pricing and in the app before you choose. Prices are shown before GST; GST is added as the law requires, and you get a tax invoice for every charge.
- A paid plan is paid monthly by UPI Autopay or card. Each autopay you approve covers 12 monthly charges; before it runs out we ask you to approve the next one, and if you don't, your plan moves to Free.
- We send a receipt with its tax invoice after every payment.
- If you start with an introductory first month, you pay the amount shown when you sign up, and your plan's full price starts on the date shown unless you cancel before then. We email you 3 days before.
- We'll give you at least 30 days' notice by email before a price you pay goes up, and ask you to approve the new amount. Until you do, you keep paying the price you have.
- When you reach a plan's limit, Saroh warns you first, then asks you to move up a plan or add an add-on. It never deletes what you already have.`,
            `- Each plan's price, limits and add-ons are shown on saroh.in/pricing and in the app before you choose. Prices are shown before GST; GST is added as the law requires, and you get a tax invoice for every payment.
- You pay each cycle at its start, monthly or yearly. A monthly cycle renews on the same day next month, or on the month's last day when it is shorter. We email a receipt with its tax invoice after every payment.
- Monthly plans in India are paid by UPI Autopay or card. You approve autopay once, up to a monthly limit shown before you approve, and we only ever charge your bill. If a bill needs a higher limit, we ask you to approve one, or you pay that bill by link. Above the RBI limit for automatic debits there is no autopay: we email you a bill to pay each month.
- Yearly plans, plans outside India, and any bill when autopay is off or paused are paid by a link we email you. Anyone with the link can pay that one bill without signing in; it shows the amount and your business's name, nothing else, and stops working when the bill lapses.
- Adding packs or seats, or moving to a dearer plan, is paid when you make the change. You're credited for the unused days of the cycle you'd paid, on the new invoice, and a new cycle starts that day. On a yearly plan, packs and seats have their own monthly cycle and the year doesn't restart. Removing packs or moving to a cheaper plan applies at the end of the cycle.
- A launch offer, when one runs, is shown before you pay, with how long it lasts and what follows. It applies to cycles that start while it lasts, it is fixed when you first pay, and it is given once per person and per GSTIN. We email you before your first full-price cycle.
- We'll give you at least 30 days' notice by email before a price you pay goes up. If your new bill fits your autopay limit, autopay pays it with no new approval; otherwise you approve a higher limit or pay by link. A custom price agreed with you follows the same notice.
- When you reach a plan's limit, Saroh warns you first, then asks you to move up a plan or add an add-on. It never deletes what you already have.`,
        ],
        [
            "If your plan moves to a lower one (you cancel, don't approve the next autopay, or a payment fails), what's over",
            "If your plan moves to a lower one (you cancel or move down, or a bill isn't paid in time), what's over",
        ],
        [
            "moving back up restores everything at once.\n\n## Cancelling and refunds\n\nYou can cancel at any time by writing to contact@saroh.in. Payments aren't refunded, monthly or yearly: you keep your plan until the end of the period you've paid for, then it moves to Free. If you cancel during an introductory first month, nothing more is charged. Our Refund and Cancellation Policy says the same in full.",
            "moving back up restores everything at once.\n\n## Unpaid bills\n\nIf a bill isn't paid by its date, or autopay fails, you have 7 days to pay; after that your plan moves to Free, as above.\n\n## Cancelling and refunds\n\nYou can cancel at any time in Settings › Plan, or by writing to contact@saroh.in. Your plan stays until the end of the cycle you've paid for, autopay stops at once, and packs end with the plan; then it moves to Free. Closing your business does the same. Payments aren't refunded, monthly or yearly. Credit for unused days applies only when you change plans or packs, never as a refund. Our Refund and Cancellation Policy says the same in full.",
        ],
    ]),
} as const;
