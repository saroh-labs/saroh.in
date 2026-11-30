/**
 * Saroh billing's rows on the admin Health board (billing map U14), and
 * the hourly check that emails `SAROH_BILLING_ALERT_EMAILS` when one has
 * failed. Each row reads real data and says what it can't measure; the
 * admin board puts each through its own `safe()`, so one that throws never
 * blanks the rest. Counts and ids only: never a key, an amount or a VPA.
 */
import { Logger } from "@nestjs/common";
import { prisma } from "@saroh/database";
import { editionProfile } from "@saroh/edition";

import { env } from "../../env";
import type { FeatureFlagService } from "../feature-flags/feature-flags.service";
import { FlagKey } from "../feature-flags/flags";
import { istDayOf, istStartOf } from "./bill-dates";
import type { BillingActionCode } from "./billing-actions";
import { billingAlerts } from "./billing-alert";
import { BILLING_RECONCILE_TYPE } from "./billing-reconcile.job";
import { signatureFailuresInWindow } from "./billing-webhook-health";
import {
    RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET,
    RAZORPAY_WEBHOOK_SECRET,
    readPlatformSecret,
} from "./providers/platform-secrets";
import type { MoneyReport } from "./tokens/money-check";
import { renewalsWithoutBill } from "./tokens/money-check";
import { BILLING_RENEWAL_SWEEP_TYPE } from "./tokens/renewal.job";

export type BillingRowState = "ok" | "warn" | "failed" | "unmeasured";

export interface BillingRowValue {
    state: BillingRowState;
    summary: string;
    action?: { label: string; consoleHref: string };
}

export interface BillingRow extends BillingRowValue {
    key: string;
    label: string;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
// Saroh's own bills are India's, so their counts group as India's do.
const NUMBER = new Intl.NumberFormat(editionProfile("INDIA").numberLocale);
const n = (v: number) => NUMBER.format(v);
const dayColumn = (day: string) => new Date(`${day}T00:00:00.000Z`);

/** The codes the daily money check raises (its open rows warn `saroh-money`). */
export const MONEY_CHECK_CODES: readonly BillingActionCode[] = [
    "saroh_captured_without_invoice",
    "saroh_invoice_without_capture",
    "saroh_renewal_missing",
    "saroh_two_current_tokens",
    "saroh_invoice_series_gap",
];

const BILLING: BillingRowValue["action"] = {
    label: "Open Billing",
    consoleHref: "/billing",
};

// ── saroh-renewals ───────────────────────────────────────────────────

export async function sarohRenewals(now: Date): Promise<BillingRowValue> {
    const onTokens = await prisma.subscription.count({
        where: { collection: "TOKENS", status: { not: "CANCELLED" } },
    });
    if (onTokens === 0) {
        return {
            state: "unmeasured",
            summary:
                "No business renews on Saroh's own bills yet, so no renewal run is expected.",
        };
    }
    const action = {
        label: "Open the job queue",
        consoleHref: `/operations/jobs?type=${BILLING_RENEWAL_SWEEP_TYPE}`,
    };
    const [pending, last, missing] = await Promise.all([
        prisma.job.findFirst({
            where: { type: BILLING_RENEWAL_SWEEP_TYPE, status: "PENDING" },
            orderBy: { runAt: "asc" },
            select: { runAt: true },
        }),
        prisma.job.findFirst({
            where: {
                type: BILLING_RENEWAL_SWEEP_TYPE,
                status: { in: ["DONE", "FAILED"] },
            },
            orderBy: { updatedAt: "desc" },
            select: { status: true },
        }),
        renewalsWithoutBill(new Date(now.getTime() + 2 * DAY_MS - 2 * HOUR_MS)),
    ]);
    const running = await prisma.job.count({
        where: { type: BILLING_RENEWAL_SWEEP_TYPE, status: "PROCESSING" },
    });
    if (!pending && running === 0) {
        return {
            state: "failed",
            summary: `No renewal run is scheduled, and ${n(onTokens)} ${onTokens === 1 ? "business renews" : "businesses renew"} through it.`,
            action,
        };
    }
    if (last?.status === "FAILED") {
        return {
            state: "failed",
            summary: "The last renewal run failed.",
            action,
        };
    }
    if (missing.length > 0) {
        return {
            state: "failed",
            summary: `${n(missing.length)} ${missing.length === 1 ? "renewal is" : "renewals are"} due within two days with no bill.`,
            action,
        };
    }
    const lateMs = pending ? now.getTime() - pending.runAt.getTime() : 0;
    if (lateMs > 30 * MINUTE_MS) {
        return {
            state: "warn",
            summary: `The next renewal run is ${Math.round(lateMs / MINUTE_MS)} minutes late. Is the worker running?`,
            action,
        };
    }
    return {
        state: "ok",
        summary: `Next run scheduled; ${n(onTokens)} ${onTokens === 1 ? "business renews" : "businesses renew"} through it, and every renewal within two days has its bill.`,
    };
}

// ── saroh-autopay ────────────────────────────────────────────────────

export async function sarohAutopay(now: Date): Promise<BillingRowValue> {
    const setups = await prisma.sarohMandate.findMany({
        where: { createdAt: { gte: new Date(now.getTime() - 7 * DAY_MS) } },
        select: {
            method: true,
            status: true,
            activatedAt: true,
            setupExpiresAt: true,
        },
    });
    if (setups.length === 0) {
        return {
            state: "unmeasured",
            summary: "No autopay was set up in the last 7 days.",
        };
    }
    const parts: string[] = [];
    let warn = false;
    for (const method of ["UPI", "CARD"] as const) {
        const rows = setups.filter((s) => s.method === method);
        if (rows.length === 0) continue;
        const confirmed = rows.filter((s) => s.activatedAt !== null).length;
        const lost = rows.filter(
            (s) =>
                s.status === "FAILED" ||
                (s.status === "PENDING" && s.setupExpiresAt <= now),
        ).length;
        if (rows.length >= 5 && lost / rows.length > 0.3) warn = true;
        parts.push(
            `${method === "UPI" ? "UPI" : "card"} ${n(rows.length)}/${n(confirmed)}/${n(lost)}`,
        );
    }
    return {
        state: warn ? "warn" : "ok",
        summary: `Set up / confirmed / refused or never confirmed: ${parts.join(", ")}.`,
        ...(warn ? { action: BILLING } : {}),
    };
}

// ── saroh-payment-due ────────────────────────────────────────────────

export async function sarohPaymentDue(now: Date): Promise<BillingRowValue> {
    const today = istDayOf(now);
    const [renewals, failed, due, lapsing] = await Promise.all([
        prisma.sarohBill.count({
            where: { kind: "RENEWAL", cycleStart: dayColumn(today) },
        }),
        prisma.sarohBill.count({
            where: {
                kind: "RENEWAL",
                cycleStart: dayColumn(today),
                payLinkReason: "FAILED",
            },
        }),
        prisma.sarohBill.findMany({
            where: {
                status: "OPEN",
                collectBy: "PAY_LINK",
                payBy: { lte: now },
            },
            select: { payBy: true },
        }),
        prisma.sarohBill.count({
            where: {
                status: "OPEN",
                collectBy: "PAY_LINK",
                dueAt: { gt: now, lte: new Date(now.getTime() + 7 * DAY_MS) },
            },
        }),
    ]);
    const ages = [0, 0, 0];
    for (const bill of due) {
        const days = Math.floor(
            (istStartOf(today).getTime() -
                istStartOf(istDayOf(bill.payBy ?? now)).getTime()) /
                DAY_MS,
        );
        ages[days <= 2 ? 0 : days <= 5 ? 1 : 2] += 1;
    }
    const warn = renewals >= 5 && failed / renewals > 0.2;
    return {
        state: warn ? "warn" : "ok",
        summary: `${n(due.length)} due now (0–2 days ${n(ages[0])}, 3–5 days ${n(ages[1])}, 6–7 days ${n(ages[2])}); ${n(lapsing)} lapse to Free within 7 days; ${n(failed)} of today's ${n(renewals)} renewals failed.`,
        ...(warn || due.length > 0
            ? {
                  action: {
                      label: "Open Billing",
                      consoleHref: "/billing",
                  },
              }
            : {}),
    };
}

// ── saroh-money ──────────────────────────────────────────────────────

type StoredMoney = MoneyReport & { at: string };

/** The last money check's report, kept on the next reconcile run's payload. */
export async function lastMoneyCheck(): Promise<StoredMoney | null> {
    // The newest runs: the waiting one carries the last report.
    const jobs = await prisma.job.findMany({
        where: { type: BILLING_RECONCILE_TYPE },
        orderBy: { createdAt: "desc" },
        take: 3,
        select: { payload: true },
    });
    for (const job of jobs) {
        const money = (job.payload as { money?: StoredMoney } | null)?.money;
        if (money?.at) return money;
    }
    return null;
}

export async function sarohMoney(now: Date): Promise<BillingRowValue> {
    const last = await lastMoneyCheck();
    if (!last) {
        return {
            state: "unmeasured",
            summary: "The daily money check hasn't run yet.",
        };
    }
    if (now.getTime() - new Date(last.at).getTime() > 26 * HOUR_MS) {
        return {
            state: "failed",
            summary: `The daily money check last ran for ${last.day}, more than 26 hours ago.`,
            action: {
                label: "Open the job queue",
                consoleHref: `/operations/jobs?type=${BILLING_RECONCILE_TYPE}`,
            },
        };
    }
    const open = await prisma.billingAction.count({
        where: { code: { in: [...MONEY_CHECK_CODES] }, resolvedAt: null },
    });
    const c = last.counts;
    const counts = `${last.day}: ${n(c.due)} renewals due, ${n(c.billed)} bills, ${n(c.captured)} payments captured, ${n(c.invoiced)} invoiced`;
    return open > 0
        ? {
              state: "warn",
              summary: `${n(open)} open ${open === 1 ? "row" : "rows"} from the money check. ${counts}.`,
              action: { label: "Open Needs action", consoleHref: "/billing" },
          }
        : { state: "ok", summary: `Nothing to act on. ${counts}.` };
}

// ── saroh-billing-keys ───────────────────────────────────────────────

/** The platform key's mode from its prefix; the value is never read further. */
export function keyMode(
    keyId: string | undefined,
): "live" | "test" | "other" | null {
    if (!keyId) return null;
    if (keyId.startsWith("rzp_live_")) return "live";
    if (keyId.startsWith("rzp_test_")) return "test";
    return "other";
}

export function sarohBillingKeys(
    tokensOn: boolean,
    read: (name: string) => string | undefined = readPlatformSecret,
    production: boolean = env.POSTHOG_ENVIRONMENT === "production",
): BillingRowValue {
    const mode = keyMode(read(RAZORPAY_KEY_ID));
    const missing = [
        RAZORPAY_KEY_ID,
        RAZORPAY_KEY_SECRET,
        RAZORPAY_WEBHOOK_SECRET,
    ].filter((name) => !read(name));
    if (tokensOn && missing.length > 0) {
        return {
            state: "failed",
            summary: `Token billing is on but ${missing.join(", ")} ${missing.length === 1 ? "isn't" : "aren't"} set.`,
        };
    }
    if (mode === "other") {
        return {
            state: "failed",
            summary: `${RAZORPAY_KEY_ID} isn't a Razorpay key id (rzp_live_ or rzp_test_).`,
        };
    }
    const expected = production ? "live" : "test";
    if (mode && mode !== expected) {
        return {
            state: "failed",
            summary: `${mode}: this ${production ? "production" : "non-production"} API should have a ${expected} key.`,
        };
    }
    if (!mode) {
        return {
            state: "unmeasured",
            summary: "No Saroh Razorpay key is set, and token billing is off.",
        };
    }
    return { state: "ok", summary: mode };
}

// ── billing-webhook-signatures ───────────────────────────────────────

export async function webhookSignatures(
    now: Date,
    read = signatureFailuresInWindow,
): Promise<BillingRowValue> {
    const { bad, missingSecret } = await read(now.getTime());
    if (missingSecret > 0) {
        return {
            state: "failed",
            summary: `${n(missingSecret)} refused in the last hour because the webhook secret isn't set on this API.`,
        };
    }
    // Anyone can post junk to the public webhook URL, so a bad signature
    // only warns: failing would email the alert list every hour forever.
    if (bad >= 1) {
        return {
            state: "warn",
            summary: `${n(bad)} refused for a bad signature in the last hour.`,
        };
    }
    return { state: "ok", summary: "None refused in the last hour." };
}

// ── billing-webhooks-quiet ───────────────────────────────────────────

export async function webhooksQuiet(now: Date): Promise<BillingRowValue> {
    const since = new Date(now.getTime() - DAY_MS);
    const [captures, received] = await Promise.all([
        prisma.sarohCharge.count({
            where: { status: "CAPTURED", finalAt: { gte: since } },
        }),
        prisma.billingWebhookEvent.count({
            where: {
                provider: { equals: "razorpay", mode: "insensitive" },
                receivedAt: { gte: since },
            },
        }),
    ]);
    if (captures > 0 && received === 0) {
        return {
            state: "warn",
            summary: `${n(captures)} Saroh ${captures === 1 ? "payment was" : "payments were"} captured in the last day, but no Razorpay billing webhook arrived.`,
            action: {
                label: "Open webhooks",
                consoleHref: "/operations/webhooks",
            },
        };
    }
    return {
        state: "ok",
        summary: `${n(received)} Razorpay billing ${received === 1 ? "webhook" : "webhooks"} and ${n(captures)} captured ${captures === 1 ? "payment" : "payments"} in the last day.`,
    };
}

// ── The board's seven, and the hourly alert ──────────────────────────

/** The rows in their fixed order: key, label, and how to read it. */
export function billingRowReaders(
    flags: Pick<FeatureFlagService, "isEnabled">,
    now: Date = new Date(),
): [string, string, () => Promise<BillingRowValue>][] {
    return [
        ["saroh-renewals", "Saroh renewals", () => sarohRenewals(now)],
        [
            "saroh-autopay",
            "Saroh autopay setups (7 days)",
            () => sarohAutopay(now),
        ],
        ["saroh-payment-due", "Saroh bills due", () => sarohPaymentDue(now)],
        ["saroh-money", "Saroh money check", () => sarohMoney(now)],
        [
            "saroh-billing-keys",
            "Saroh billing keys",
            async () =>
                sarohBillingKeys(
                    await flags.isEnabled(FlagKey.SAROH_BILLING_TOKENS),
                ),
        ],
        [
            "billing-webhook-signatures",
            "Billing webhook signatures",
            () => webhookSignatures(now),
        ],
        [
            "billing-webhooks-quiet",
            "Billing webhooks arriving",
            () => webhooksQuiet(now),
        ],
    ];
}

const logger = new Logger("BillingHealth");

/**
 * Every hour: each failed billing row emails the alert list, at most once
 * an hour per row (`saroh-money`'s breaches are emailed by the reconcile,
 * once a day). Never throws.
 */
export async function alertFailedBillingRows(
    flags: Pick<FeatureFlagService, "isEnabled">,
    now: Date = new Date(),
    send = (alert: Parameters<ReturnType<typeof billingAlerts>["send"]>[0]) =>
        billingAlerts().send(alert, now),
): Promise<number> {
    let failed = 0;
    for (const [key, label, read] of billingRowReaders(flags, now)) {
        let row: BillingRowValue;
        try {
            row = await read();
        } catch (error) {
            row = {
                state: "failed",
                summary: `Could not be read: ${error instanceof Error ? error.name : "unknown"}`,
            };
        }
        if (row.state !== "failed") continue;
        failed += 1;
        logger.warn(`billing_health_failed row=${key}`);
        await send({
            code: key,
            subject: `Saroh billing: ${label} failed`,
            lines: [row.summary, "Open Admin › Health."],
            path: "/health",
        });
    }
    return failed;
}
