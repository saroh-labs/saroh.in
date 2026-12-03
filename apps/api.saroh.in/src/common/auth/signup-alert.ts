import { Logger } from "@nestjs/common";

import { env } from "../../env";
import { sendBillingAlertEmail } from "../email";

const logger = new Logger("SignupAlert");

/** The addresses in `SAROH_SIGNUP_ALERT_EMAILS`, trimmed, empties dropped. */
export function signupAlertRecipients(
    raw: string | undefined = env.SAROH_SIGNUP_ALERT_EMAILS,
): string[] {
    return (raw ?? "")
        .split(",")
        .map((a) => a.trim())
        .filter(Boolean);
}

/**
 * Tells Saroh's own inboxes that someone made an account: one plain email
 * to each address in `SAROH_SIGNUP_ALERT_EMAILS`, and nowhere else. It
 * carries the account's id and a link to it in the admin console, never the
 * person's name, email or phone: who they are is read in the console, by
 * someone allowed to. Unset: nothing is sent. Never throws and is never
 * awaited by a sign-up: an alert that can't be sent is logged by outcome.
 */
export async function alertSignup(
    userId: string,
    recipients: string[] = signupAlertRecipients(),
    mail: typeof sendBillingAlertEmail = sendBillingAlertEmail,
): Promise<number> {
    let sent = 0;
    try {
        for (const [i, address] of recipients.entries()) {
            const outcome = await mail(address, {
                subject: "Someone joined Saroh",
                lines: [
                    "A new account was made.",
                    `Account: ${userId}`,
                    "Open it in the console to see who it is:",
                ],
                path: `/users/${userId}`,
            });
            if (outcome === "sent") sent += 1;
            else
                logger.warn(`signup_alert email ${outcome} recipient=${i + 1}`);
        }
    } catch (error) {
        logger.error(
            `signup_alert failed: ${error instanceof Error ? error.name : "unknown"}`,
        );
    }
    return sent;
}
