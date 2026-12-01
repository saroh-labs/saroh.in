import type { PlanIntent } from "@saroh/pricing-catalog";

import { cleanHandoff } from "./handoff";
import type { TokenCheckoutResult } from "./plan-view";

/**
 * Where a paid plan picked on saroh.in (plan U27) is bought: Plan and
 * billing with that plan picked (owner, 1 Dec 2026). Its address moves on
 * to the Change plan screen, whose dialog asks who Saroh bills, shows the
 * offer and pays (`settings/billing/page.tsx`). Onboarding sends a new
 * business here once it is made, and someone who has one straight away.
 */
export function planChangeHref(intent: {
    plan: string;
    cycle: "month" | "year";
}): string {
    const query = new URLSearchParams({
        plan: intent.plan,
        cycle: intent.cycle,
    });
    return `/settings/billing?${query.toString()}`;
}

/** What onboarding says about the plan, or null when there is nothing to say. */
export function planIntentNote(intent: PlanIntent): string | null {
    switch (intent.kind) {
        case "paid":
            return `You picked ${intent.name}, billed ${intent.cycle === "year" ? "yearly" : "monthly"}. Once this is set up, you'll pay for it in Plan and billing. Until you do, it's on Free.${intent.yearlyDropped ? " Yearly billing isn't offered right now, so it's monthly." : ""}`;
        case "unknown":
            return "The plan in your link isn't one Saroh offers, so this starts on Free.";
        default:
            return null;
    }
}

/** The plan to take to the checkout once the business exists, if any. */
export function checkoutIntent(
    intent: PlanIntent,
): { plan: string; cycle: "month" | "year"; name: string } | null {
    if (intent.kind === "paid") {
        return { plan: intent.plan, cycle: intent.cycle, name: intent.name };
    }
    if (intent.kind === "unchecked") {
        return { plan: intent.plan, cycle: intent.cycle, name: "the plan" };
    }
    return null;
}

export function tokenCheckoutResult(answer: {
    kind?: unknown;
    billId?: unknown;
    effectiveOn?: unknown;
    handoff?: unknown;
}): TokenCheckoutResult | null {
    const handoff = cleanHandoff(answer.handoff);
    if (handoff) {
        return { kind: handoff.recurring ? "SETUP" : "PAID", handoff };
    }
    if (answer.kind === "NONE") return { kind: "UNDONE" };
    if (answer.kind === "SCHEDULED" || answer.kind === "TO_FREE") {
        return {
            kind: "SCHEDULED",
            effectiveOn:
                typeof answer.effectiveOn === "string"
                    ? answer.effectiveOn
                    : null,
        };
    }
    if (typeof answer.billId === "string") return { kind: "FREE_BILL" };
    return null;
}

/**
 * A token change refused before anything is made (409): a renewal being
 * collected (board 3), or a bill to pay that comes first. Null: any other
 * refusal, said in the API's words.
 */
export type TokenRefusal =
    | { kind: "REFUSED_COLLECTING"; error: string }
    | { kind: "REFUSED_DUE"; error: string };

export function tokenRefusal(
    reason: string | undefined,
    date: string | undefined,
    dayWords: (key: string) => string,
): TokenRefusal | null {
    if (reason === "renewal-in-flight") {
        return {
            kind: "REFUSED_COLLECTING",
            error: date
                ? `Your renewal is being collected. Try again after ${dayWords(date)}.`
                : "Your renewal is being collected. Try again once it has gone through.",
        };
    }
    if (reason === "open-bill-first") {
        return { kind: "REFUSED_DUE", error: "Pay the open bill first." };
    }
    return null;
}

/** What the page says once a token change needs no payment. */
export function tokenDoneWords(
    r: TokenCheckoutResult,
    planName: string,
    dayWords: (key: string) => string,
): string {
    switch (r.kind) {
        case "FREE_BILL":
            return `You're on ${planName}. Nothing to pay: your new cycle starts today.`;
        case "UNDONE":
            return `You stay on ${planName}. The change is called off.`;
        case "SCHEDULED":
            return r.effectiveOn
                ? `From ${dayWords(r.effectiveOn)} you're on ${planName}. Nothing is charged now.`
                : `You're on ${planName}.`;
        default:
            return `You're on ${planName}.`;
    }
}
