import type { PausesWords } from "./billing-emails";
import type { DomainWords } from "./domain-plan";
import type { PlanEndingStage } from "./plan-ending";
import { PLAN_ENDING_NOTICE_DAYS } from "./plan-ending";

/**
 * The token path's billing mail (billing map U8). Each names its bill,
 * token or subscription; the job re-reads it and sends nothing once the
 * moment has passed (bill paid, void or re-frozen, token replaced).
 */
export type TokenBillEmailPayload =
    | {
          kind: "BILL_TO_PAY";
          organizationId: string;
          billId: string;
          /** REMINDER: a yearly bill by link, 7 and 1 days before the year ends. */
          moment: "OPENED" | "RENEWAL_DAY" | "REMINDER";
          stage?: number;
      }
    | { kind: "PAYMENT_DUE_REMINDER"; organizationId: string; billId: string }
    | {
          kind: "CARD_EXPIRING";
          organizationId: string;
          mandateId: string;
          /** The renewal it expires before, ISO. */
          renewsAt: string;
      }
    | {
          kind: "OFFER_ENDING";
          organizationId: string;
          subscriptionId: string;
          stream: "PLAN" | "ADDONS";
          offerId: string;
      }
    | { kind: "AUTOPAY_OFF"; organizationId: string; mandateId: string }
    | { kind: "ADDONS_LAPSED"; organizationId: string; billId: string };

export const TOKEN_BILL_EMAIL_KINDS = [
    "BILL_TO_PAY",
    "PAYMENT_DUE_REMINDER",
    "CARD_EXPIRING",
    "OFFER_ENDING",
    "AUTOPAY_OFF",
    "ADDONS_LAPSED",
] as const;

export function isTokenBillEmail(
    p: BillingEmailPayload,
): p is TokenBillEmailPayload {
    return (TOKEN_BILL_EMAIL_KINDS as readonly string[]).includes(p.kind);
}

/** A token-path payload, checked; null when it isn't one. */
function tokenBillPayload(
    p: Record<string, unknown>,
): TokenBillEmailPayload | null {
    const str = (k: string) => typeof p[k] === "string";
    switch (p.kind) {
        case "BILL_TO_PAY":
            return str("billId") &&
                (p.moment === "OPENED" ||
                    p.moment === "RENEWAL_DAY" ||
                    p.moment === "REMINDER")
                ? (p as unknown as TokenBillEmailPayload)
                : null;
        case "PAYMENT_DUE_REMINDER":
        case "ADDONS_LAPSED":
            return str("billId")
                ? (p as unknown as TokenBillEmailPayload)
                : null;
        case "CARD_EXPIRING":
            return str("mandateId") && str("renewsAt")
                ? (p as unknown as TokenBillEmailPayload)
                : null;
        case "OFFER_ENDING":
            return str("subscriptionId") &&
                str("offerId") &&
                (p.stream === "PLAN" || p.stream === "ADDONS")
                ? (p as unknown as TokenBillEmailPayload)
                : null;
        case "AUTOPAY_OFF":
            return str("mandateId")
                ? (p as unknown as TokenBillEmailPayload)
                : null;
        default:
            return null;
    }
}

/** What a `billing.email` job carries (`billing-email.job.ts`). */
export type BillingEmailPayload =
    | { kind: "INVOICE"; organizationId: string; invoiceId: string }
    | {
          kind: "PAYMENT_FAILED";
          organizationId: string;
          subscriptionId: string;
          /** The provider event that said so: one email per event. */
          eventKey: string;
          /** The provider gave up and the business is on Free. */
          final: boolean;
          /**
           * A month paid once is over and the next is due (stage 9, KTD5b):
           * nothing failed. Absent: a charge that failed.
           */
          monthDue?: boolean;
      }
    | {
          /** A double charge given back in full (DEC-164). */
          kind: "DOUBLE_CHARGE_REFUNDED";
          organizationId: string;
          /** The payment refunded: one email per payment. */
          providerPaymentId: string;
          /** What was refunded, in paise, when the provider said. */
          amountPaise: number | null;
          /** Which words (billing map U9); absent: charged twice for one period. */
          customerReason?: "SAME_PERIOD" | "BILL_REPLACED" | "BILL_ENDED";
      }
    | {
          /**
           * Saroh support ended the business's autopay (DEC-166): it keeps
           * its plan to the end of what is paid, then moves to Free.
           */
          kind: "AUTOPAY_ENDED";
          organizationId: string;
          subscriptionId: string;
          planName: string;
          /** When the plan moves to Free, ISO: one email per end. */
          endsAt: string;
          /** U10 on the token path: the plan continues, by bill to pay. */
          collection?: "TOKENS";
      }
    | {
          kind: "TRIAL_ENDING";
          organizationId: string;
          subscriptionId: string;
          /** When the trial ends, ISO: one email per trial end. */
          endsAt: string;
      }
    | {
          kind: "RENEWAL";
          organizationId: string;
          subscriptionId: string;
          /** The period end it renews at, ISO: one email per renewal. */
          renewsAt: string;
          /** The token path's frozen renewal bill (billing map U8). */
          billId?: string;
      }
    | TokenBillEmailPayload
    | {
          kind: "PLAN_ENDING";
          organizationId: string;
          /** The `plan` override that ends. */
          overrideId: string;
          /** Its end, ISO: one email per end and stage. */
          endsAt: string;
          stage: PlanEndingStage;
          planName: string;
          nextPlanName: string;
          /** The end in the business's words ("16 Nov 2026"). */
          endsOn: string;
          /** What pauses then (#801), as the sweep told it; none: nothing. */
          pauses?: PausesWords | null;
          /** The business's own domain, when this end stops it (DEC-139). */
          domain?: DomainWords | null;
      }
    | {
          kind: "TERM_ENDING";
          organizationId: string;
          subscriptionId: string;
          /** Where the autopay (or year paid) ends, ISO: one email per end and stage. */
          endsAt: string;
          stage: PlanEndingStage;
          /** What pauses on Free (#801), as the sweep told it. */
          pauses?: PausesWords | null;
          /** The business's own domain, when this end stops it (DEC-139). */
          domain?: DomainWords | null;
      }
    | {
          /**
           * A price change ahead (DEC-161): a "move them" to a version where
           * the plan costs another amount, told at least 30 days ahead.
           * Re-read when sent: a move cancelled, replaced or approved since
           * says nothing.
           */
          kind: "PRICE_CHANGE";
          organizationId: string;
          subscriptionId: string;
          pendingPlanId: string;
          /** The move's date, ISO: one email per move. */
          pendingFrom: string;
      }
    | {
          /**
           * A custom price Saroh agreed with a business on tokens rises
           * (billing map U10, DEC-161): told today, at least 30 days ahead.
           * Re-read when sent: an override revoked or replaced since says
           * nothing.
           */
          kind: "PRICE_CHANGE";
          variant: "custom";
          organizationId: string;
          subscriptionId: string;
          overrideId: string;
          /** When it starts, ISO: one email per override. */
          startsAt: string;
          /** The bill from then is above the current autopay limit. */
          aboveToken: boolean;
      }
    | {
          kind: "MOVE_DOWN";
          organizationId: string;
          /** The inbox notice's once-only key: one email per notice. */
          eventKey: string;
          /** The grace claim it started (`moveDownClaimKey`): gone, say nothing. */
          graceKey: string;
          mode: "scheduled" | "now";
          planName: string;
          nextPlanName: string | null;
          movesOn: string | null;
          pausesOn: string;
          lines: string[];
          /** The business's own domain, when this move stops it (DEC-139). */
          domain?: DomainWords | null;
      }
    | {
          /**
           * The domain's own notice (DEC-139), where no notice of the plan's
           * end carried the line: `ending` ahead of a known end, `ended`
           * once a plan stopped including a domain at once, `paused` when
           * the 3 days are up.
           */
          kind: "DOMAIN";
          organizationId: string;
          /** The notice's once-only key: one email per notice. */
          eventKey: string;
          mode: "ending" | "ended" | "paused";
          hostnames: string[];
          stopsOn: string;
          address: string | null;
      };

function isPausesWords(v: unknown): v is PausesWords {
    if (!v || typeof v !== "object") return false;
    const w = v as Record<string, unknown>;
    return (
        typeof w.pausesOn === "string" &&
        Array.isArray(w.lines) &&
        w.lines.every((l) => typeof l === "string")
    );
}

/** A payload's `pauses`, checked: anything malformed reads as none. */
function pausesOf(p: Record<string, unknown>): PausesWords | null {
    return isPausesWords(p.pauses) ? p.pauses : null;
}

function isDomainWords(v: unknown): v is DomainWords {
    if (!v || typeof v !== "object") return false;
    const w = v as Record<string, unknown>;
    return (
        Array.isArray(w.hostnames) &&
        w.hostnames.length > 0 &&
        w.hostnames.every((h) => typeof h === "string") &&
        typeof w.stopsOn === "string" &&
        nullableString(w.address)
    );
}

/** A payload's `domain`, checked: anything malformed reads as none. */
function domainOf(p: Record<string, unknown>): DomainWords | null {
    return isDomainWords(p.domain) ? p.domain : null;
}

function nullableString(v: unknown): v is string | null {
    return v === null || typeof v === "string";
}

/** A job's payload, checked; null when it isn't one we send. */
export function parseBillingEmailPayload(
    payload: unknown,
): BillingEmailPayload | null {
    if (!payload || typeof payload !== "object") return null;
    const p = payload as Record<string, unknown>;
    if (typeof p.organizationId !== "string") return null;
    if ((TOKEN_BILL_EMAIL_KINDS as readonly unknown[]).includes(p.kind)) {
        return tokenBillPayload(p);
    }
    if (p.kind === "INVOICE" && typeof p.invoiceId === "string") {
        return p as unknown as BillingEmailPayload;
    }
    if (
        p.kind === "PAYMENT_FAILED" &&
        typeof p.subscriptionId === "string" &&
        typeof p.eventKey === "string"
    ) {
        return {
            ...(p as object),
            final: p.final === true,
            monthDue: p.monthDue === true,
        } as never;
    }
    if (
        p.kind === "DOUBLE_CHARGE_REFUNDED" &&
        typeof p.providerPaymentId === "string"
    ) {
        return {
            ...(p as object),
            amountPaise:
                typeof p.amountPaise === "number" ? p.amountPaise : null,
            customerReason:
                p.customerReason === "BILL_REPLACED" ||
                p.customerReason === "BILL_ENDED"
                    ? p.customerReason
                    : undefined,
        } as never;
    }
    if (
        p.kind === "AUTOPAY_ENDED" &&
        typeof p.subscriptionId === "string" &&
        typeof p.planName === "string" &&
        typeof p.endsAt === "string"
    ) {
        return p as unknown as BillingEmailPayload;
    }
    if (
        p.kind === "TRIAL_ENDING" &&
        typeof p.subscriptionId === "string" &&
        typeof p.endsAt === "string"
    ) {
        return p as unknown as BillingEmailPayload;
    }
    if (
        p.kind === "RENEWAL" &&
        typeof p.subscriptionId === "string" &&
        typeof p.renewsAt === "string"
    ) {
        return p as unknown as BillingEmailPayload;
    }
    if (
        p.kind === "PLAN_ENDING" &&
        typeof p.overrideId === "string" &&
        typeof p.endsAt === "string" &&
        PLAN_ENDING_NOTICE_DAYS.includes(p.stage as PlanEndingStage) &&
        typeof p.planName === "string" &&
        typeof p.nextPlanName === "string" &&
        typeof p.endsOn === "string"
    ) {
        return {
            ...(p as object),
            pauses: pausesOf(p),
            domain: domainOf(p),
        } as never;
    }
    if (
        p.kind === "TERM_ENDING" &&
        typeof p.subscriptionId === "string" &&
        typeof p.endsAt === "string" &&
        PLAN_ENDING_NOTICE_DAYS.includes(p.stage as PlanEndingStage)
    ) {
        return {
            ...(p as object),
            pauses: pausesOf(p),
            domain: domainOf(p),
        } as never;
    }
    if (
        p.kind === "PRICE_CHANGE" &&
        p.variant === "custom" &&
        typeof p.subscriptionId === "string" &&
        typeof p.overrideId === "string" &&
        typeof p.startsAt === "string"
    ) {
        return { ...(p as object), aboveToken: p.aboveToken === true } as never;
    }
    if (
        p.kind === "PRICE_CHANGE" &&
        typeof p.subscriptionId === "string" &&
        typeof p.pendingPlanId === "string" &&
        typeof p.pendingFrom === "string"
    ) {
        return p as unknown as BillingEmailPayload;
    }
    if (
        p.kind === "MOVE_DOWN" &&
        typeof p.eventKey === "string" &&
        typeof p.graceKey === "string" &&
        (p.mode === "scheduled" || p.mode === "now") &&
        typeof p.planName === "string" &&
        nullableString(p.nextPlanName) &&
        nullableString(p.movesOn) &&
        isPausesWords({ pausesOn: p.pausesOn, lines: p.lines })
    ) {
        return { ...(p as object), domain: domainOf(p) } as never;
    }
    if (
        p.kind === "DOMAIN" &&
        typeof p.eventKey === "string" &&
        (p.mode === "ending" || p.mode === "ended" || p.mode === "paused") &&
        isDomainWords(p)
    ) {
        return p as unknown as BillingEmailPayload;
    }
    return null;
}
