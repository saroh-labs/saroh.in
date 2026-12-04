/**
 * The Privacy Policy, as the owner agreed it (Claude Doc "Saroh Privacy
 * Policy and Terms", settled 4 Oct 2026, rev 32; email provider rev 42, 6 Oct;
 * merchants' own trackers, owner's wording 8 Oct, rev 44; Vercel removed,
 * 9 Oct, rev 45; aligned with India's DPDP Act, 10 Oct, rev 55 (rev 68: a business's duty for a child's data, under Age; rev 69: PostHog, for errors and setup steps; rev 72: recordings of use): Data
 * Fiduciary and Data Processor named, security logs kept 1 year, 180 days
 * after closing, suspended accounts, and "If there's a breach"; the QR code
 * maker's email, 10 Oct, is NOT YET in the owner's doc: a minimal factual
 * addition for the owner to review; the referral code cookie, 13 Oct
 * (DEC-156), the owner's agreed sentence, rev 74; page visits, 14 Oct
 * (DEC-160), the owner's agreed wording; Razorpay registers each business
 * at sign-up, 17 Oct (DEC-165), the owner's agreed wording; the account
 * manager's link cookie, 19 Oct (DEC-169), the owner agreed it in chat;
 * Saroh's own cookieless visit counting on customers' sites, 21 Oct
 * (DEC-181), the owner's agreed wording; the free tools' emails, 26 Oct
 * (DEC-194), the owner agreed it in chat; the free downloads' email or
 * WhatsApp number, 31 Oct (plan 2026-10-31-002 U9), NOT YET in the owner's
 * doc: a minimal factual addition for the owner to review; how fast pages
 * load, 6 Nov (DEC-160), NOT YET in the owner's doc: a minimal factual
 * addition for the owner to review; every sub-processor named, Google's
 * Limited Use statement and Meta's data deletion steps, 20 Nov (review
 * 2026-11-20 04 H5, M1), NOT YET in the owner's doc: for the owner to
 * review; a disconnected Google Calendar kept 30 days, 20 Nov (DEC-233),
 * the owner asked for it, NOT YET in the owner's doc; the page a booking
 * was started or a question sent from, 20 Nov (DEC-235), NOT YET in the
 * owner's doc: a minimal factual addition for the owner to review; what
 * Saroh reads from Google Calendar said exactly (other events' start and
 * end, never titles or guests), encrypted access and what a disconnect
 * deletes, 4 Dec, the owner asked for it for Google's OAuth review, NOT
 * YET in the owner's doc; Anthropic keeps Ask AI questions under its own
 * retention policy and does not train on them, 4 Dec, DEC-287, the owner chose it, NOT YET
 * in the owner's doc).
 * Published VERBATIM at
 * /privacy: do not reword it here. A change comes from the owner's text,
 * and moves `publishOn`, which is the "Last updated" date the page shows.
 *
 * The page is listed (footer, sitemap) and served only from `publishOn`
 * (plan KTD-2). The Terms (`content/terms.ts`) and the Refund and
 * Cancellation Policy (`content/refunds.ts`) sit beside it.
 *
 * Written in a small Markdown (`lib/legal-markdown.ts`): `##` headings,
 * paragraphs, `- ` lists, pipe tables and `**bold**`.
 */
import { swapPassages } from "@/lib/legal-swap";

export const PRIVACY = {
    title: "Privacy Policy",
    href: "/privacy",
    description:
        "How Saroh, a product of Virashi Softwares LLP, collects and uses personal data, who it is shared with, how long it is kept and what you can ask for.",
    body: `## Who we are

Saroh is a product of Virashi Softwares LLP, Unit 309, 3rd Floor, Tower-A, SAS Tower, Support Area, Medicity, Sector-38, Gurgaon, Haryana 122001, India. Write to us at contact@saroh.in. Our grievance officer is Mohit Mehta, at the same address and at contact@saroh.in.

This policy covers saroh.in, app.saroh.in, accounts.saroh.in and the emails we send. It explains what we collect, why, who we share it with and what you can ask us to do.

## Two kinds of data

- **Yours, as a Saroh user.** Your account, your business details and how you pay us. For this, we decide how it is used: under India's Digital Personal Data Protection Act, 2023 (the DPDP Act), we are the Data Fiduciary.
- **Your customers', inside Saroh.** The bookings, orders, contacts and invoices your business keeps in Saroh, and the people who use your website on saroh.app or your own domain. **Your business decides how this is used; we only process it for you, on your instructions, as your Data Processor under the DPDP Act; your business is the Data Fiduciary.** We never use it for our own marketing and never sell it. If one of your customers writes to us, we pass the request to you.

If your website uses analytics or advertising tools that you connect (such as Google Analytics, Meta Pixel or Microsoft Clarity), they run on your site on your behalf. Your business chose them and decides how what they collect is used. Saroh asks your visitors before any of them sets cookies, never loads them on checkout, payment or account pages, and stores only the tools' public IDs.

Sites on Saroh also count visits for your business without cookies or personal data: which pages were opened, which page a booking was started or a question sent from, and where visits came from (Instagram, Google, WhatsApp, a link you made in Saroh, or typed in), kept only as totals. Nothing that identifies a visitor is stored, and nothing is counted when a browser asks not to be tracked.

## What we collect

| What | Examples | Why |
| --- | --- | --- |
| Account | Name, email, phone, password (stored hashed), your role | To sign you in and run your account |
| Business | Business name, address, GSTIN, locations, team members | To run Saroh for your business and put the right details on invoices |
| Billing | Your plan, invoices from Saroh, payment status | To bill you. Card and UPI details are handled by Razorpay; we never see or store full card numbers |
| Waitlist and tool emails | Email, kind of business, where you heard of us, your country (worked out from your connection, never asked); for the link preview tool, the link you checked | To send what you asked for: the launch invite, the link report, or the link back to the free tool you used |
| Free downloads | Your email or WhatsApp number | Only to give you the file you asked for, and to email you its link if you gave an email. Never for marketing, and we never message the number. Deleted after 12 months |
| Messages | What you write to contact@saroh.in | To help you |
| Security logs | IP address, browser, sign-in times, errors | To keep accounts safe and fix problems. Kept 1 year |
| Website visits | Pages visited on saroh.in, rough location, device, through Google Analytics cookies | To learn which pages help people. Only on saroh.in. Your customers' sites set no tracking cookies of their own: they count visits only as totals, and run other tools only if you connect them. |
| Product usage | Which setup steps your business has completed (a first product, a first order), and errors that happen while you use Saroh. Never your customers' details | To fix problems and make Saroh easier to use |
| Recordings of use and page visits | On saroh.in, only if you accept the cookie notice: what you click, scroll and open, which pages are opened, for how long and how fast they load. In the workspace: how signed-in people use the screens, which pages are opened, for how long and how fast they load, kept against an internal id, not your name or email. Saroh's own buttons, menus and labels show; your customers' details, your figures and anything you type are hidden, and pictures are left out | To find what is confusing or broken, and to make Saroh easier. You can turn this off for the workspace in Settings › Your profile |

## Why we're allowed to

We use your data to give you the service you signed up for, to meet the law (tax invoices, for one), and, for anything else, with your consent. You can withdraw consent at any time, for example by unsubscribing from news; it doesn't undo what was done before.

## Who we share it with

Only the companies that help us run Saroh, each for its own job, and only what that job needs. The full list is under Sub-processors below. We don't sell personal data. We share it with authorities only when the law requires it.

## Sub-processors

Every company that receives personal data from Saroh, what it gets and why. A row that says "when you turn it on" receives nothing until your business switches that part on or connects that account.

| Company | What it gets | Why |
| --- | --- | --- |
| Razorpay | Your business and billing name, owner's email, phone, GSTIN and billing address | Billing you for Saroh: we register your business with Razorpay when you sign up and keep it up to date, and Razorpay takes your payments to Saroh. Your own Razorpay or Cashfree account takes your customers' payments to you |
| Cashfree | Your customers' payment details | Your customers' payments, when you connect it |
| Amazon Web Services (SES) | Email addresses and the emails Saroh sends | Sending the emails Saroh sends, from India |
| MSG91 | Phone numbers and one-time codes | Sending sign-in codes by SMS or WhatsApp, when someone signs in with a phone number |
| Meta (WhatsApp Cloud API) | Phone numbers, one-time codes and the message sent | Sending sign-in codes and notices on WhatsApp from Saroh's own number |
| Meta (Facebook, Instagram) and Threads | The posts you schedule, and your Page's or profile's name and access | Posting for your business, when you turn on Saroh Social and connect those accounts |
| Anthropic | The question you type in Ask AI and the business records needed to answer it. Processed outside India. Anthropic keeps it under its own data retention policy and does not use it to train its models (privacy.anthropic.com) | Answering Ask AI questions, when your business turns it on |
| Google (sign-in) | Your name, email and Google account ID | Signing you in with Google, when you choose it |
| Google (Calendar and Meet) | The bookings Saroh adds to your calendar, your calendars' busy times and Meet link settings | Putting bookings on your calendar, keeping busy times free and adding Meet links, when you connect Google Calendar |
| GitHub | Your name, email and GitHub account ID | Signing you in with GitHub, when you choose it |
| Google (Workspace) | What you write to us | Our mailboxes, when you write to us |
| Hostinger | Everything stored in Saroh | Running our servers and database, in India |
| Cloudflare | Photos and files you upload; visitors' IP addresses and browser details | Serving our websites and apps, storing uploaded files, network security and speed, and Turnstile, which checks a form is filled in by a person and not a bot |
| Google Analytics | Pages visited on saroh.in, rough location and device | Visits to saroh.in |
| PostHog | Errors, setup steps and recordings of use, as under What we collect | Finding and fixing errors in Saroh, seeing which setup steps businesses complete, and keeping the recordings of use. Stored in the EU |

Some of these you connect yourself, with your own account: your Razorpay or Cashfree account, your own email provider (Resend) and your own WhatsApp Business number on Meta. What they receive is your customers' data, sent for your business, under that company's terms with you.

## Google user data

When you connect Google Calendar, Saroh asks for the list of your calendars, so you can choose the calendar your bookings go on and the calendars to check for busy times. It adds, changes and removes only the calendar events it makes for your bookings, and uses Meet settings only for the links it adds.

To keep your busy times free, Saroh reads when your other events on the calendars you chose start and end, and whether you made or accepted them. It does not ask Google for their titles, descriptions, locations or guests. It keeps only the start and end of each busy time, and shows it to your team as “Busy”. If Google tells Saroh that a calendar changed, the notice says only that it changed.

The access Google gives Saroh is stored encrypted. Disconnect Google Calendar at any time, or remove Saroh in your Google account's settings, and we stop using it: Saroh deletes that access, your calendar choices and the busy times it kept.

Saroh's use and transfer of information received from Google APIs adheres to the Google API Services User Data Policy (developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements. We don't use it for advertising, don't sell it, don't let people read it unless you ask us to for support or the law requires it, and don't use it to train AI models.

## Deleting data a Meta app connected

If you connected Facebook, Instagram or Threads to Saroh, you can have us delete what we hold from them in any of these ways:

- In Saroh, open Social and disconnect the account.
- In Facebook, Instagram or Threads, open Settings › Apps and websites, remove Saroh and ask for your data to be deleted. Meta tells us, we delete it, and you get a confirmation code. The page at app.saroh.in/social/deletion/‹your code› shows what was deleted and when.
- Write to contact@saroh.in.

## Where it's stored

Our servers and database are in **India**. Some providers above may process data outside India, as Indian law allows.

## How long we keep it

| Data | Kept for |
| --- | --- |
| Your account and your business's data | While your account is open |
| After you close your account | Access ends at once. We keep the account's data for 180 days, as Indian law requires, then remove it from live systems; backups roll off within 30 days more |
| Invoices | 8 years, as Indian tax law requires |
| Waitlist entries | 12 months after the launch invite, unless you sign up; at once if you ask |
| A link-preview report | With the email it was sent to, 12 months |
| An email given to a free tool | 12 months after you last used it |
| An email or WhatsApp number given for a free download | 12 months after you last asked for it |
| Security logs | 1 year |
| A suspended account under investigation | As long as the law requires, or while it's needed to prevent, detect or investigate an offence, even if deletion was requested |
| Recordings of use | 30 days |
| A Google Calendar you disconnect | Its Google address and the record of the bookings left in that calendar, so connecting it again picks them back up: 30 days after you disconnect it |

## Your rights

Under India's Digital Personal Data Protection Act, 2023 you can ask us to:

- show you the personal data we hold about you and who we've shared it with;
- correct it, complete it or delete it;
- stop using it for anything you consented to;
- name someone to act for you if you can't.

Write to contact@saroh.in. We reply within 30 days. If you're not satisfied, you can write to our grievance officer, and then complain to the Data Protection Board of India.

## If there's a breach

If a breach affects your personal data, we'll tell you and the Data Protection Board of India without delay, as the DPDP Act requires. If it affects your customers' data, we'll tell you without delay, so you can tell them.

## Cookies

Saroh's apps use only the cookies that keep you signed in. saroh.in also uses Google Analytics cookies to count visits and, if you accept the cookie notice, records how the site is used, including which pages are opened and for how long; this sets no cookie and stores nothing in your browser. With your consent, it also measures how fast pages load, how far down a page people scroll and what they click. Refuse, and neither runs and the site works the same. You can change your answer at any time with "Cookie choices" at the foot of every page. We don't count or record a browser that sends Do Not Track or Global Privacy Control.

If you reach saroh.in from a link on a business's site, saroh.in keeps that business's referral code in a cookie for 90 days, so that if you start a business on Saroh we can record which business referred you. It holds nothing about you and is not shared with anyone.

If you reach saroh.in from a Saroh team member's link, saroh.in keeps their code in a cookie for 90 days, so that if you start a business on Saroh we know who helped you set it up. It holds nothing about you and is not shared with anyone.

## How we protect it

Everything travels encrypted. Each business's data is kept apart from every other's: every read and write is limited to the business it belongs to. Payment keys you connect are stored encrypted, and only people who need access have it.

## Age

Saroh is for people aged 18 or older. We don't knowingly collect children's data for our own use. A business that uses Saroh is responsible for any child's data it collects from its own customers, and for a parent's verifiable consent where the DPDP Act needs it.

## Changes

We'll email you before any change that matters takes effect, and the date at the top of this page always shows the latest version.`,
} as const;

/**
 * The policy with the owner's accepted billing changes (Claude Doc "Saroh
 * terms: billing changes (draft)", accepted 29 Nov 2026): the autopay
 * token Razorpay keeps, and what Saroh keeps of it. Drawn at /privacy only
 * while the `token-billing` claim switch is on. VERBATIM.
 */
export const PRIVACY_TOKEN_BILLING = {
    ...PRIVACY,
    body: swapPassages(PRIVACY.body, [
        [
            "To bill you. Card and UPI details are handled by Razorpay; we never see or store full card numbers |",
            "To bill you. Card and UPI details are handled by Razorpay; we never see or store full card numbers. For autopay, Razorpay keeps a payment token for your UPI or card; we keep only its status, limit and a masked hint (the last four digits, or a masked UPI handle). |",
        ],
        [
            "and Razorpay takes your payments to Saroh. Your own Razorpay",
            "and Razorpay takes your payments to Saroh and to collect autopay and pay-link payments; Razorpay stores the payment token. Your own Razorpay",
        ],
    ]),
} as const;
