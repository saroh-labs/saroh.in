/**
 * The words of Saroh's own billing mail to a business (pricing catalogue
 * U17): the invoice for a charge, a payment that failed, a first month
 * (DEC-093) or a free trial about to end, a plan about to renew (#804), a plan that ends on a date
 * (#805), an autopay about to run out (DEC-100, DEC-161), a price change
 * ahead (DEC-161), what a move to a
 * lower plan pauses (#801), and what happens to the business's own domain
 * when its plan stops including one (DEC-139). Pure; every value is
 * escaped, since a business's name is text its owner typed. Merchant
 * voice: say what happened and what happens next.
 */

import type { DomainWords } from "./domain-plan";
import {
    domainEndedLine,
    domainEndingLine,
    domainNotice,
    domainPausedLine,
} from "./domain-plan";
import { KEEP_EVERYTHING } from "./over-limit";

export interface RenderedEmail {
    subject: string;
    html: string;
}

function esc(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/** A link the email asks the reader to follow. */
interface EmailAction {
    label: string;
    href: string;
}

function wrap(
    heading: string,
    paragraphs: string[],
    action?: EmailAction,
): string {
    return wrapEmail(heading, paragraphs, action ? [action] : []);
}

/** The billing mail's frame: a heading, paragraphs and each action as a button. */
export function wrapEmail(
    heading: string,
    paragraphs: string[],
    actions: EmailAction[] = [],
    /** A small line under the buttons (the pay link's "Anyone with this link…"). */
    note?: string,
): string {
    const small = "color:#666;font-size:12px";
    const button = actions
        .map(
            (action) =>
                `  <p><a href="${esc(action.href)}" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;border-radius:6px;text-decoration:none">${esc(action.label)}</a></p>\n`,
        )
        .join("");
    return `<div style="font-family:sans-serif;max-width:480px;margin:0 auto">
  <h2>${esc(heading)}</h2>
${paragraphs.map((p) => `  <p>${esc(p)}</p>`).join("\n")}
${button}${note ? `  <p style="${small}">${esc(note)}</p>\n` : ""}  <p style="${small}">You're getting this because you look after billing for your business on Saroh.</p>
</div>`;
}

/**
 * What pauses when a move to a lower plan takes effect (#801): the date,
 * then one line per kind of thing (`pauseLines`), in the order a notice
 * lists them. Given only when something pauses.
 */
export interface PausesWords {
    /** When it pauses, in the business's words ("16 Nov 2026"). */
    pausesOn: string;
    /** `pauseLines(summary)`: never empty when given. */
    lines: string[];
}

/**
 * Whose limits a notice means: `new` while the move is still ahead (the
 * plan the business moves to), `yours` once it has happened (a move made
 * now: the plan it is already on).
 */
export type PausesPlan = "new" | "yours";

/** The paragraphs a notice adds for what pauses; none when nothing does. */
export function pausesParagraphs(
    pauses?: PausesWords | null,
    plan: PausesPlan = "new",
): string[] {
    if (!pauses || pauses.lines.length === 0) return [];
    const whose = plan === "yours" ? "your plan's" : "the new plan's";
    return [
        `On ${pauses.pausesOn}, what's over ${whose} limits becomes read-only:`,
        ...pauses.lines,
    ];
}

/** The same, run together for an inbox notice's body. */
export function pausesSentence(
    pauses?: PausesWords | null,
    plan: PausesPlan = "new",
): string {
    const p = pausesParagraphs(pauses, plan);
    return p.length ? ` ${p.join(" ")}` : "";
}

/**
 * The paragraph a notice of a plan's end adds for the business's own domain
 * (DEC-139); none when the end doesn't stop one. `ended`: the plan has
 * already stopped including a domain (a move made now).
 */
export function domainParagraphs(
    domain?: DomainWords | null,
    ended = false,
): string[] {
    if (!domain || domain.hostnames.length === 0) return [];
    return [ended ? domainEndedLine(domain) : domainEndingLine(domain)];
}

/** The same, run on for an inbox notice's body. */
export function domainSentence(
    domain?: DomainWords | null,
    ended = false,
): string {
    const p = domainParagraphs(domain, ended);
    return p.length ? ` ${p.join(" ")}` : "";
}

/**
 * The invoice for a charge, with its PDF attached. A first month's charge
 * says so: the amount is the first month's, not the plan's price.
 */
export function invoiceEmail(input: {
    businessName: string;
    number: string;
    planName: string;
    total: string;
    period: string | null;
    firstMonth?: boolean;
    /** A messaging top-up (#1241): no plan, the balance it adds. */
    topup?: boolean;
}): RenderedEmail {
    const what = input.topup
        ? `${input.businessName}'s messaging balance`
        : input.firstMonth
          ? `the first month of ${input.businessName}'s ${input.planName} plan`
          : `${input.businessName}'s ${input.planName} plan`;
    return {
        subject: `Your Saroh invoice ${input.number}`,
        html: wrap(`Invoice ${input.number}`, [
            `We've charged ${input.total} for ${what}${input.period ? `, ${input.period}` : ""}.`,
            "Your invoice is attached. You'll also find it in Settings › Plan and billing.",
        ]),
    };
}

/**
 * A payment for the plan didn't go through. `final`: the provider stopped
 * retrying and the business is now on Free; otherwise it is being retried.
 */
export function paymentFailedEmail(input: {
    businessName: string;
    planName: string;
    final: boolean;
    /** The day the plan is kept to (DEC-210), in words. */
    dueBy?: string | null;
    /** Plan and billing, where the payment is made. */
    payUrl?: string | null;
    /** A month paid once is over and the next is due (stage 9): nothing failed. */
    monthDue?: boolean;
}): RenderedEmail {
    if (input.monthDue && !input.final) {
        return {
            subject: `${input.businessName}'s next month of ${input.planName} is due`,
            html: wrap(
                "Your next month is due",
                [
                    `${input.businessName}'s month of ${input.planName} has ended, and the next month is due.`,
                    input.dueBy
                        ? `Pay by ${input.dueBy} to keep ${input.planName}. If it isn't paid by then, ${input.businessName} moves to the Free plan. Nothing you made is lost.`
                        : `Pay to keep ${input.planName}. If it isn't paid, ${input.businessName} moves to the Free plan. Nothing you made is lost.`,
                ],
                input.payUrl
                    ? { label: "Pay now", href: input.payUrl }
                    : undefined,
            ),
        };
    }
    if (input.final) {
        return {
            subject: `${input.businessName} is now on the Free plan`,
            html: wrap(
                "Your payment wasn't made",
                [
                    `The payment for ${input.businessName}'s ${input.planName} plan wasn't made${input.dueBy ? ` by ${input.dueBy}` : ""}, so ${input.businessName} is now on the Free plan.`,
                    "Everything you made is kept. Choose a plan again in Settings › Plan and billing whenever you're ready.",
                ],
                input.payUrl
                    ? { label: "Open Plan and billing", href: input.payUrl }
                    : undefined,
            ),
        };
    }
    return {
        subject: `Payment for ${input.businessName}'s plan didn't go through`,
        html: wrap(
            "Your payment didn't go through",
            [
                `The payment for ${input.businessName}'s ${input.planName} plan didn't go through, and the card or autopay it was paid with may not work again.`,
                input.dueBy
                    ? `Pay by ${input.dueBy} to keep ${input.planName}. You can pay with another card or UPI, or set up a new autopay. If it isn't paid by then, ${input.businessName} moves to the Free plan. Nothing you made is lost.`
                    : `Pay to keep ${input.planName}. You can pay with another card or UPI, or set up a new autopay. If it isn't paid, ${input.businessName} moves to the Free plan. Nothing you made is lost.`,
            ],
            input.payUrl ? { label: "Pay now", href: input.payUrl } : undefined,
        ),
    };
}

/**
 * A payment that charged the business twice for one period, given back in
 * full (DEC-164, owner 17 Oct 2026). Sent once Razorpay took the refund;
 * the money reaches the account it came from, usually in 5 to 7 working
 * days (Razorpay's normal refund).
 */
export function doubleChargeRefundedEmail(input: {
    businessName: string;
    amount: string | null;
    /** A Saroh bill paid after it was replaced or closed (billing map U9). */
    reason?: "SAME_PERIOD" | "BILL_REPLACED" | "BILL_ENDED";
}): RenderedEmail {
    const what = input.amount ? `the ${input.amount}` : "the payment";
    const amount = input.amount ?? "the payment";
    const first =
        input.reason === "BILL_REPLACED"
            ? `${input.businessName} paid a bill that had already been replaced by your plan change, so we've refunded ${amount} in full. Your plan is as you changed it.`
            : input.reason === "BILL_ENDED"
              ? `${input.businessName} paid a bill after it had closed, so we've refunded ${amount} in full. Nothing else changes.`
              : `${input.businessName} was charged twice for the same period of its Saroh plan, so we've refunded ${what} in full. Nothing else changes: your plan stays as it is.`;
    return {
        subject: `We've refunded a payment for ${input.businessName}`,
        html: wrap("We've refunded a payment", [
            first,
            "The money goes back to the card, bank account or UPI app it came from, usually within 5 to 7 working days. If it hasn't arrived by then, reply to this email and we'll look into it.",
        ]),
    };
}

/**
 * Saroh support ended the business's autopay (DEC-166, owner 17 Oct 2026:
 * a cancel keeps the plan to the end of the paid period). Nothing more is
 * charged; the plan runs to `endsOn`, then the business is on Free.
 */
export function autopayEndedEmail(input: {
    businessName: string;
    planName: string;
    endsOn: string;
}): RenderedEmail {
    return {
        subject: `We've stopped autopay for ${input.businessName}`,
        html: wrap("Your autopay has been stopped", [
            `We've stopped the autopay for ${input.businessName}'s ${input.planName} plan. Nothing more will be charged.`,
            `${input.businessName} keeps ${input.planName} until ${input.endsOn}, which is already paid for, and then moves to the Free plan. Everything you made is kept.`,
            "If you didn't ask for this, reply to this email. You can choose a plan again in Settings › Plan and billing whenever you're ready.",
        ]),
    };
}

/**
 * A free trial ends soon and the first charge follows (U16 queues it).
 * Only a trial that cost nothing: a paid first month says so instead
 * ({@link firstMonthEndingEmail}).
 */
export function trialEndingEmail(input: {
    businessName: string;
    planName: string;
    endsOn: string;
    total: string;
}): RenderedEmail {
    return {
        subject: `${input.businessName}'s ${input.planName} trial ends on ${input.endsOn}`,
        html: wrap("Your trial is ending", [
            `${input.businessName}'s ${input.planName} trial ends on ${input.endsOn}. We'll charge ${input.total} then, and you'll get an invoice.`,
            "To stay on Free instead, change your plan in Settings › Plan and billing before then.",
        ]),
    };
}

/**
 * The nominal first month (DEC-093) ends soon, and the plan's monthly
 * autopay charges start. `total` is the monthly charge with GST.
 */
export function firstMonthEndingEmail(input: {
    businessName: string;
    planName: string;
    endsOn: string;
    total: string;
}): RenderedEmail {
    return {
        subject: `${input.businessName}'s first month on ${input.planName} ends on ${input.endsOn}`,
        html: wrap("Your first month is ending", [
            `${input.businessName}'s first month on the ${input.planName} plan ends on ${input.endsOn}. From then, your autopay pays ${input.total} a month, GST included, and you'll get an invoice for each payment.`,
            "To move to Free instead, change your plan in Settings › Plan and billing before then. Nothing more is charged.",
        ]),
    };
}

/**
 * An autopay charge 3 days ahead (#804, the Terms' promise). `total` is
 * the charge with GST, add-ons included; `renewsOn` in the business's zone.
 */
export function renewalReminderEmail(input: {
    businessName: string;
    planName: string;
    renewsOn: string;
    total: string;
    cycle: "month" | "year";
    withAddons: boolean;
    url: string;
}): RenderedEmail {
    const what = `${input.businessName}'s ${input.planName} plan${input.withAddons ? " and its add-ons" : ""}`;
    return {
        subject: `${input.businessName}'s ${input.planName} plan renews on ${input.renewsOn}`,
        html: wrap(
            `Your ${input.planName} plan renews on ${input.renewsOn}`,
            [
                `On ${input.renewsOn}, your autopay pays ${input.total}, GST included, for another ${input.cycle} of ${what}. You'll get an invoice once it's paid.`,
                `Nothing to do if you're staying on ${input.planName}. To change your plan, or move to Free so nothing more is charged, open Plan and billing before then.`,
            ],
            { label: "Open Plan and billing", href: input.url },
        ),
    };
}

/**
 * A plan that ends on a date (#805: the launch offer, or one Saroh set) and
 * moves the business to a cheaper one. Sent 30, 7 and 1 days ahead.
 */
export function planEndingEmail(input: {
    businessName: string;
    planName: string;
    nextPlanName: string;
    endsOn: string;
    /** What pauses then (#801), when anything does. */
    pauses?: PausesWords | null;
    /** Its own domain, when this end stops it (DEC-139). */
    domain?: DomainWords | null;
}): RenderedEmail {
    return {
        subject: `${input.businessName}'s ${input.planName} plan ends on ${input.endsOn}`,
        html: wrap(`Your ${input.planName} plan ends on ${input.endsOn}`, [
            `${input.businessName} is on the ${input.planName} plan until ${input.endsOn}. After that it moves to the ${input.nextPlanName} plan.`,
            ...pausesParagraphs(input.pauses),
            ...domainParagraphs(input.domain),
            `Everything you made is kept. To stay on ${input.planName}, choose a plan in Settings › Plan and billing before then.`,
        ]),
    };
}

/** The same notice in the business's inbox (`plan.ending`). */
export function planEndingNotice(input: {
    planName: string;
    nextPlanName: string;
    endsOn: string;
    pauses?: PausesWords | null;
    domain?: DomainWords | null;
}): { title: string; body: string } {
    return {
        title: `Your ${input.planName} plan ends on ${input.endsOn}`,
        body: `After that, your business moves to the ${input.nextPlanName} plan.${pausesSentence(input.pauses)}${domainSentence(input.domain)} Everything you made is kept. To stay on ${input.planName}, choose a plan in Settings › Plan and billing.`,
    };
}

/** How a term was paid: monthly autopay, or once for the year. */
export type TermPayment = "AUTOPAY" | "ONE_TIME";

/**
 * An autopay runs out soon (DEC-100, DEC-161): the monthly charges one
 * approval covers (`charges`, 12 today) are done, or the year paid for is
 * ending. Asks the business to approve the next autopay (or pay for the
 * next year) at the price now; without it, the plan moves to Free at the
 * end. Sent 30, 7 and 1 days ahead. `price` is the plan's live price before
 * GST, worded ("₹999"), or null when the live catalogue no longer has the
 * plan. Never "term": it is not a price promise.
 */
export function termEndingEmail(input: {
    businessName: string;
    planName: string;
    endsOn: string;
    payment: TermPayment;
    /** Monthly charges the autopay covers (AUTOPAY only). */
    charges?: number;
    price: string | null;
    payUrl: string;
    /** The owner chose Free for the end: say so, ask nothing. */
    chosenFree?: boolean;
    /** What pauses on Free (#801), when anything does. */
    pauses?: PausesWords | null;
    /** Its own domain, when Free stops it (DEC-139). */
    domain?: DomainWords | null;
}): RenderedEmail {
    if (input.chosenFree) return freeChosenEmail(input);
    if (input.payment === "ONE_TIME") {
        const price = input.price
            ? ` The price now is ${input.price} for the year plus GST.`
            : "";
        return {
            subject: `Pay for ${input.businessName}'s next ${input.planName} year by ${input.endsOn}`,
            html: wrap(
                `Your ${input.planName} year ends on ${input.endsOn}`,
                [
                    `The year ${input.businessName} paid for on the ${input.planName} plan ends on ${input.endsOn}.`,
                    `To keep ${input.planName}, pay for the next year in Plan and billing. It starts when this one ends.${price}`,
                    `If you don't pay, ${input.businessName} moves to the Free plan on ${input.endsOn}. Everything you made is kept.`,
                    ...pausesParagraphs(input.pauses),
                    ...domainParagraphs(input.domain),
                ],
                { label: "Pay for the next year", href: input.payUrl },
            ),
        };
    }
    const price = input.price
        ? ` The price now is ${input.price} a month plus GST.`
        : "";
    return {
        subject: `Approve ${input.businessName}'s next ${input.planName} autopay by ${input.endsOn}`,
        html: wrap(
            `Your ${input.planName} autopay runs out on ${input.endsOn}`,
            [
                `The autopay you approved for ${input.businessName}'s ${input.planName} plan covers ${input.charges ?? 12} monthly charges, and it runs out on ${input.endsOn}.`,
                `To keep ${input.planName}, approve the next autopay in Plan and billing. It's one confirmation, and it starts when this one runs out.${price}`,
                `If you don't, ${input.businessName} moves to the Free plan on ${input.endsOn}. Everything you made is kept.`,
                ...pausesParagraphs(input.pauses),
                ...domainParagraphs(input.domain),
            ],
            { label: "Approve the next autopay", href: input.payUrl },
        ),
    };
}

/**
 * The term ends and the owner chose Free for then (DEC-100): no request to
 * pay, only what happens, and how to change their mind.
 */
export function freeChosenEmail(input: {
    businessName: string;
    planName: string;
    endsOn: string;
    payUrl: string;
    pauses?: PausesWords | null;
    domain?: DomainWords | null;
}): RenderedEmail {
    return {
        subject: `${input.businessName} moves to the Free plan on ${input.endsOn}`,
        html: wrap(
            `Your plan moves to Free on ${input.endsOn}, as you chose`,
            [
                `${input.businessName}'s ${input.planName} plan ends on ${input.endsOn}, and the business moves to the Free plan, as you chose. Everything you made is kept.`,
                ...pausesParagraphs(input.pauses),
                ...domainParagraphs(input.domain),
                `Changed your mind? Choose ${input.planName} again in Plan and billing before then.`,
            ],
            { label: "Open Plan and billing", href: input.payUrl },
        ),
    };
}

/** The same in the business's inbox (`plan.ending`). */
export function freeChosenNotice(input: {
    planName: string;
    endsOn: string;
    pauses?: PausesWords | null;
    domain?: DomainWords | null;
}): {
    title: string;
    body: string;
} {
    return {
        title: `Your plan moves to Free on ${input.endsOn}, as you chose`,
        body: `Your ${input.planName} plan ends then.${pausesSentence(input.pauses)}${domainSentence(input.domain)} Everything you made is kept. To keep ${input.planName}, choose it again in Plan and billing.`,
    };
}

/** The same request in the business's inbox (`plan.ending`). */
export function termEndingNotice(input: {
    planName: string;
    endsOn: string;
    /** Monthly autopay (the default), or a year paid once. */
    payment?: TermPayment;
    pauses?: PausesWords | null;
    domain?: DomainWords | null;
}): {
    title: string;
    body: string;
} {
    const after = `If you don't, your business moves to Free on ${input.endsOn}.${pausesSentence(input.pauses)}${domainSentence(input.domain)} Everything you made is kept.`;
    if (input.payment === "ONE_TIME") {
        return {
            title: `Your ${input.planName} year ends on ${input.endsOn}`,
            body: `To keep ${input.planName}, pay for the next year in Plan and billing. ${after}`,
        };
    }
    return {
        title: `Your ${input.planName} autopay runs out on ${input.endsOn}`,
        body: `To keep ${input.planName}, approve the next autopay in Plan and billing. ${after}`,
    };
}

/**
 * A price change ahead (DEC-161): a new catalogue version changes what the
 * business pays for its plan, from `from` (at least 30 days after this
 * notice). The business approves the new amount; until it does, it keeps
 * paying the price it has. `now` and `next` are worded with their cycle
 * and "plus GST" ("₹999 a month plus GST").
 */
export interface PriceChangeWords {
    businessName: string;
    planName: string;
    changesOn: string;
    now: string;
    next: string;
    url: string;
}

export function priceChangeEmail(input: PriceChangeWords): RenderedEmail {
    return {
        subject: `${input.businessName}'s ${input.planName} price changes on ${input.changesOn}`,
        html: wrap(
            `Your ${input.planName} price changes on ${input.changesOn}`,
            [
                `From ${input.changesOn}, the ${input.planName} plan is ${input.next}. ${input.businessName} pays ${input.now} now.`,
                `Your autopay never changes its amount by itself, so we ask you to approve the new one in Plan and billing. It's one confirmation.`,
                `Until you approve it, you keep paying ${input.now}, and everything stays as it is. To change your plan or move to Free instead, open Plan and billing.`,
            ],
            { label: "Approve the new amount", href: input.url },
        ),
    };
}

/**
 * A custom price agreed with Saroh rises, for a business on Saroh's own
 * bills (billing map U10): told at least 30 days ahead. `price` is the
 * monthly amount in words ("₹1,800 + GST", "$18").
 */
export function customPriceChangeEmail(input: {
    planName: string;
    changesOn: string;
    price: string;
    aboveToken: boolean;
}): RenderedEmail {
    const lead = `From ${input.changesOn} your ${input.planName} plan is ${input.price} a month, as agreed with Saroh.`;
    const then = input.aboveToken
        ? "This is above your autopay limit, so we'll ask you to approve a higher limit, or you can pay each bill by link."
        : "Autopay pays it as usual.";
    return {
        subject: `Your Saroh price changes on ${input.changesOn}`,
        html: wrap(`Your Saroh price changes on ${input.changesOn}`, [
            `${lead} ${then}`,
        ]),
    };
}

/** The same in the business's inbox (`plan.move`). */
export function priceChangeNotice(
    input: Omit<PriceChangeWords, "businessName" | "url">,
): { title: string; body: string } {
    return {
        title: `Your ${input.planName} price changes on ${input.changesOn}`,
        body: `From ${input.changesOn}, ${input.planName} is ${input.next} (now ${input.now}). Approve the new amount in Plan and billing. Until you do, you keep paying ${input.now}.`,
    };
}

/**
 * A move to a lower plan that pauses things (#801): one the business chose
 * for its period's end (`scheduled`: a cheaper plan, or Free), or one that
 * already happened (`now`: a payment that failed for good, a cancel now, a
 * limit Saroh lowered). Either way the pause waits at least 7 days from
 * this notice. Lists exactly what pauses, and how to keep everything.
 */
export interface MoveDownWords {
    businessName: string;
    mode: "scheduled" | "now";
    /** The plan it is on now (`now`), or moves from (`scheduled`). */
    planName: string;
    /** The plan it moves to (`scheduled`). */
    nextPlanName: string | null;
    /** When the move takes effect (`scheduled`). */
    movesOn: string | null;
    pausesOn: string;
    lines: string[];
    /** Its own domain, when this move stops it (DEC-139). */
    domain?: DomainWords | null;
    url: string;
}

/** A move made now is already on the lower plan: "your plan's limits". */
function pausesPlanOf(mode: MoveDownWords["mode"]): PausesPlan {
    return mode === "now" ? "yours" : "new";
}

function moveDownLead(w: MoveDownWords): string {
    return w.mode === "scheduled"
        ? `${w.businessName} moves from the ${w.planName} plan to the ${w.nextPlanName ?? "Free"} plan on ${w.movesOn ?? w.pausesOn}.`
        : `${w.businessName} is now on the ${w.planName} plan, and has more than the plan includes.`;
}

/** The email for {@link MoveDownWords}. */
export function moveDownEmail(w: MoveDownWords): RenderedEmail {
    return {
        subject: `What pauses at ${w.businessName} on ${w.pausesOn}`,
        html: wrap(
            `Some things pause on ${w.pausesOn}`,
            [
                moveDownLead(w),
                ...pausesParagraphs(
                    { pausesOn: w.pausesOn, lines: w.lines },
                    pausesPlanOf(w.mode),
                ),
                ...domainParagraphs(w.domain, w.mode === "now"),
                KEEP_EVERYTHING,
            ],
            { label: "Open Plan and billing", href: w.url },
        ),
    };
}

/** The same in the business's inbox (`plan.ending`). */
export function moveDownNotice(
    w: Omit<MoveDownWords, "businessName" | "url">,
): {
    title: string;
    body: string;
} {
    const lead =
        w.mode === "scheduled"
            ? `Your plan moves to ${w.nextPlanName ?? "Free"} on ${w.movesOn ?? w.pausesOn}.`
            : `Your business is now on the ${w.planName} plan, and has more than it includes.`;
    return {
        title: `Some things pause on ${w.pausesOn}`,
        body: `${lead}${pausesSentence({ pausesOn: w.pausesOn, lines: w.lines }, pausesPlanOf(w.mode))}${domainSentence(w.domain, w.mode === "now")} ${KEEP_EVERYTHING}`,
    };
}

/**
 * The domain's own email (DEC-139), sent where no notice of the plan's end
 * carried the line: ahead of a known end, once a plan stopped including a
 * domain at once, and when the 3 days are up and the domain is paused.
 */
export function domainEmail(input: {
    businessName: string;
    mode: "ending" | "ended" | "paused";
    domain: DomainWords;
    url: string;
}): RenderedEmail {
    const { title } = domainNotice(input.mode, input.domain);
    const many = input.domain.hostnames.length > 1;
    const subject =
        input.mode === "paused"
            ? `${input.businessName}'s ${many ? "domains are" : "domain is"} paused`
            : `${input.businessName}'s ${many ? "domains stop" : "domain stops"} showing its site on ${input.domain.stopsOn}`;
    const line =
        input.mode === "paused"
            ? domainPausedLine(input.domain)
            : input.mode === "ended"
              ? domainEndedLine(input.domain)
              : domainEndingLine(input.domain);
    return {
        subject,
        html: wrap(
            title,
            [
                line,
                "Your website, and everything else you made, is kept. To keep your domain showing your site, choose a plan with your own domain in Plan and billing.",
            ],
            { label: "Open Plan and billing", href: input.url },
        ),
    };
}
