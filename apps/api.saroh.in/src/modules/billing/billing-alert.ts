import { Logger } from "@nestjs/common";

import { sendBillingAlertEmail } from "../../common/email";
import { env } from "../../env";
import type { HealthStore } from "../messaging/whatsapp-signin-health";
import { billingHealthStore } from "./billing-webhook-health";

/** One alert as emailed: Saroh's words, counts and ids, never a business's details. */
export interface BillingAlert {
    /** What it is about (a Health row's key, a log code); one email per code and window. */
    code: string;
    /** Claimed instead of `code` when set, so one email per subject (a bill) and window. */
    key?: string;
    subject: string;
    lines: string[];
    /** The admin console page the email links to. */
    path?: string;
}

const HOUR_MS = 60 * 60 * 1000;

/** The addresses in `SAROH_BILLING_ALERT_EMAILS`, trimmed, empties dropped. */
export function billingAlertRecipients(
    raw: string | undefined = env.SAROH_BILLING_ALERT_EMAILS,
): string[] {
    return (raw ?? "")
        .split(",")
        .map((a) => a.trim())
        .filter(Boolean);
}

/**
 * Saroh billing's alarms by email (billing map U14), the shape of Ask AI's
 * `OwnerAlertSender`: sent to every address in `SAROH_BILLING_ALERT_EMAILS`
 * and nowhere else, at most once per code in its window (claimed in the
 * billing health store: Redis `SET NX PX`, this process's memory without
 * Redis, so replicas send one). Unset env: no email and a WARN. Never
 * throws: an alert that can't be sent is logged by outcome only.
 */
export class BillingAlertSender {
    private readonly logger = new Logger(BillingAlertSender.name);

    constructor(
        private readonly store: HealthStore = billingHealthStore(),
        private readonly recipients: () => string[] = () =>
            billingAlertRecipients(),
        private readonly mail: typeof sendBillingAlertEmail = sendBillingAlertEmail,
    ) {}

    /** Emails the alert unless its code was sent in the last `windowMs`; how many went. */
    async send(
        alert: BillingAlert,
        _now: Date = new Date(),
        windowMs: number = HOUR_MS,
    ): Promise<number> {
        let sent = 0;
        let claimKey: string | undefined;
        try {
            const to = this.recipients();
            if (to.length === 0) {
                this.logger.warn(
                    `billing_alert_no_recipients code=${alert.code}`,
                );
                return 0;
            }
            claimKey = `billing-alert:${alert.key ?? alert.code}`;
            if (!(await this.store.claim(claimKey, windowMs))) return 0;
            for (const [i, address] of to.entries()) {
                const outcome = await this.mail(address, alert);
                if (outcome === "sent") sent += 1;
                else {
                    this.logger.warn(
                        `billing_alert email ${outcome} code=${alert.code} recipient=${i + 1}`,
                    );
                }
            }
            // Nothing went: free the window so the next try can send.
            if (sent === 0) await this.store.take(claimKey);
        } catch (error) {
            if (claimKey && sent === 0)
                await this.store.take(claimKey).catch(() => false);
            this.logger.error(
                `billing_alert failed code=${alert.code}: ${error instanceof Error ? error.name : "unknown"}`,
            );
        }
        return sent;
    }
}

let shared: BillingAlertSender | undefined;
/** The process's sender (no DI: the webhook path and the hourly check share it). */
export function billingAlerts(): BillingAlertSender {
    shared ??= new BillingAlertSender();
    return shared;
}
