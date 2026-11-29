import { authClient } from "@saroh/auth/client";
import { showError, showInfo } from "@saroh/ui/toast";

import { PROFILE } from "@/lib/edition";
import { startWithGoalAction } from "@/lib/modules/first-goal-actions";
import { GOAL_LATER } from "@/lib/modules/goals";
import { createOrganization } from "@/lib/organizations/actions";
import type { BillingField } from "@/lib/organizations/setup-billing";
import { billingFieldOf, billingSent } from "@/lib/organizations/setup-billing";
import type { SetupValues } from "@/lib/organizations/setup-steps";
import {
    tradeOtherStored,
    tradeSent,
    tradeStored,
} from "@/lib/organizations/setup-steps";
import { browserZone } from "@/lib/organizations/time-zones";
import { invalidateOrganizations } from "@/lib/query/invalidate";
import {
    startCheckoutAfterOnboarding,
    takeLaunchOfferAfterOnboarding,
} from "@/lib/saroh-billing/checkout-actions";

/** What setup's last button came to. */
export type SetupOutcome =
    /** Made: go here. Anything that went half-wrong has been said. */
    | { made: true; href: string }
    /** Not made, and it is this field's problem: say it under the field. */
    | {
          made: false;
          field: "yourName" | "name" | "address" | BillingField;
          message: string;
      }
    /** Not made, and it has been said. */
    | { made: false; field?: undefined };

/**
 * Setup's create (DEC-130): the business from the three steps' answers,
 * then its first goal turned on with the defaults, then the plan or the
 * invite picked on saroh.in. One press, no second sheet.
 *
 * Nothing here knows about steps. It answers with what happened, and the
 * form shows a field's problem on that field's own step.
 */
export async function createFromSetup(
    values: SetupValues,
    {
        needsName,
        checkout,
        invite,
        startTemplate,
        billing = false,
        onMade,
    }: {
        /** The gallery template carried through sign-up (DEC-216). */
        startTemplate?: string;
        /** The account has no name yet: it is saved first. */
        needsName: boolean;
        /** Who Saroh bills was asked (DEC-167): the answer is sent. */
        billing?: boolean;
        checkout?: {
            plan: string;
            cycle: "month" | "year";
            name: string;
        } | null;
        invite?: string | null;
        /** The business exists, whatever happens next. */
        onMade: () => void;
    },
): Promise<SetupOutcome> {
    const businessName = values.name.trim();
    // The account's own name first: the business's team, its invoices
    // and its welcome email all say who made it.
    if (needsName) {
        const saved = await authClient
            .updateUser({ name: (values.yourName ?? "").trim() })
            .then(
                (res) => !res.error,
                () => false,
            );
        if (!saved) {
            return {
                made: false,
                field: "yourName",
                message: "Couldn't save your name. Try again.",
            };
        }
    }
    // The zone asked of a country that keeps several; else the browser's,
    // which the API keeps only when it is the country's (KTD-C).
    const asked = values.timezone ?? "";
    const zone = asked === "" ? browserZone() : asked;
    const res = await createOrganization({
        name: businessName,
        kind: values.kind,
        // The kind of place (DEC-216), and the gallery's template.
        ...(tradeStored(values) ? { trade: tradeStored(values) } : {}),
        ...(tradeOtherStored(values)
            ? { tradeOther: tradeOtherStored(values) }
            : {}),
        ...(startTemplate ? { startTemplate } : {}),
        address: values.address,
        // What they chose to do first: the welcome email leads with it.
        ...(values.goal === GOAL_LATER ? {} : { goal: values.goal }),
        ...(billing ? billingSent(values) : {}),
        // A Saroh teammate's code, when one was typed (DEC-169).
        ...(values.managerCode?.trim()
            ? { managerCode: values.managerCode }
            : {}),
        ...(values.currency ? { currency: values.currency } : {}),
        profile: {
            country: values.country,
            ...(zone ? { timezone: zone } : {}),
        },
    });
    if (!res.ok) {
        if (res.field === "name" || res.field === "address") {
            return { made: false, field: res.field, message: res.error };
        }
        // Who Saroh bills, refused: said on its own step, when it was asked.
        const onStep = billing ? billingFieldOf(res.field) : null;
        if (onStep) return { made: false, field: onStep, message: res.error };
        showError(res.error);
        return { made: false };
    }
    onMade();
    // A new business in the list (DEC-259).
    invalidateOrganizations();
    // Turn its first goal on with the defaults and learn where to land. A
    // goal that can't be turned on lands on Home with the reason: the
    // business is set up either way.
    // Bookings' trade (DEC-189), read from the stored one (DEC-216): Salon
    // or Gym writes its samples. Without one, the call is as it always was.
    const trade = tradeSent(values);
    const start = await (
        trade
            ? startWithGoalAction(values.goal, values.kind, trade)
            : startWithGoalAction(values.goal, values.kind)
    ).catch(() => ({
        href: "/",
        said: `${businessName} is set up. Pick what to do first from Home.`,
    }));
    if (invite) {
        // Where the waitlist entry is marked joined and the offer starts;
        // the API checks the invite against this account.
        const taken = await takeLaunchOfferAfterOnboarding(invite);
        // Global's invite carries no offer (DEC-211): nothing to say.
        if (!taken.ok && PROFILE.sarohBilling) {
            showError(
                `${businessName} is set up, but the launch offer isn't applied yet.`,
                taken.error,
            );
        }
    } else if (checkout) {
        const started = await startCheckoutAfterOnboarding({
            plan: checkout.plan,
            cycle: checkout.cycle,
        });
        if (started.kind === "authorise") {
            // The provider's page, given once (U15). Leaving the app, so
            // the button stays "Setting up…" until the page goes.
            window.location.assign(started.url);
            return new Promise<never>(() => undefined);
        }
        if (started.kind === "window") {
            // Settings › Plan opens the waiting payment's window (U7).
            return { made: true, href: "/settings/billing" };
        }
        if (started.kind === "failed") {
            showError(
                `${businessName} is set up, but ${checkout.name} isn't started yet.`,
                started.error,
            );
        }
    }
    if (start.said) showInfo(start.said);
    return { made: true, href: start.href };
}
