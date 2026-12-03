import { Logger } from "@nestjs/common";
import { prisma } from "@saroh/database";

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

/** Who joined, as the alert says it. */
type Joined = { name: string | null; email: string | null } | null;

/** A detail as the alert says it; an empty one is "not given". */
const given = (value: string | null | undefined): string => {
    const text = value?.trim();
    return text === undefined || text === "" ? "not given" : text;
};

const whoJoined = (userId: string): Promise<Joined> =>
    prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
    });

/**
 * Tells Saroh's own inboxes that someone made an account: one plain email
 * to each address in `SAROH_SIGNUP_ALERT_EMAILS`, and nowhere else. It says
 * the person's name and email (owner, 3 Dec 2026), the account's id and a
 * link to it in the admin console. No phone, and nothing they typed since.
 * Unset: nothing is read and nothing is sent. Never throws and is never
 * awaited by a sign-up: an alert that can't be sent is logged by outcome,
 * never with an address in the log.
 */
export async function alertSignup(
    userId: string,
    recipients: string[] = signupAlertRecipients(),
    mail: typeof sendBillingAlertEmail = sendBillingAlertEmail,
    find: (userId: string) => Promise<Joined> = whoJoined,
): Promise<number> {
    let sent = 0;
    try {
        if (recipients.length === 0) return 0;
        const who = await find(userId);
        const lines = [
            "A new account was made.",
            `Name: ${given(who?.name)}`,
            `Email: ${given(who?.email)}`,
            `Account: ${userId}`,
        ];
        for (const [i, address] of recipients.entries()) {
            const outcome = await mail(address, {
                subject: "Someone joined Saroh",
                lines,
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
