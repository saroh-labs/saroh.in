import { prisma } from "@saroh/database";

import { BillingWebhookService } from "../../src/modules/billing/billing-webhook.service";
import { FakeBillingProviderFactory } from "../../src/modules/billing/providers/fake.provider";
import {
    SarohWebhookFake,
    signedFakeWebhook,
} from "../../src/modules/billing/tokens/fake-webhooks";
import {
    TokenCancelHandler,
    TokenSettleHandler,
} from "../../src/modules/billing/tokens/token-cancel.job";
import type { RenewalWorld } from "./token-renewals";
import { renewalWorld } from "./token-renewals";

/**
 * The webhook specs' world (billing map U9): the renewal world on a fake
 * whose webhook verify and parse are the real Razorpay adapter's, the
 * webhook service and the two token jobs on it. Sample values only.
 */
export interface WebhookWorld extends RenewalWorld {
    fake: SarohWebhookFake;
    webhooks: BillingWebhookService;
    settle: TokenSettleHandler;
    cancel: TokenCancelHandler;
}

export function webhookWorld(): WebhookWorld {
    const fake = new SarohWebhookFake();
    const world = renewalWorld(fake);
    const factory = new FakeBillingProviderFactory(fake);
    return {
        ...world,
        fake,
        webhooks: new BillingWebhookService(factory, undefined, world.invoices),
        settle: new TokenSettleHandler(factory),
        cancel: new TokenCancelHandler(factory),
    };
}

/** Deliver one signed Razorpay event to the billing webhook. */
export function send(
    w: WebhookWorld,
    type: string,
    payload: Record<string, unknown>,
    opts: { now?: Date; createdAt?: Date; eventId?: string } = {},
) {
    const now = opts.now ?? new Date();
    const { rawBody, headers } = signedFakeWebhook(type, payload, {
        createdAt: opts.createdAt ?? now,
        eventId: opts.eventId,
    });
    return w.webhooks.handle("razorpay", rawBody, headers, now);
}

/** The billing actions raised for the business, by code. */
export async function actionsOf(organizationId: string) {
    const rows = await prisma.billingAction.findMany({
        where: { organizationId },
        orderBy: { createdAt: "asc" },
    });
    return rows.map((r) => r.code);
}

/** The token jobs queued for a mandate, as type@runAt. */
export async function tokenJobs(mandateId: string) {
    const jobs = await prisma.job.findMany({
        where: {
            type: { in: ["billing.token.cancel", "billing.token.expire"] },
            status: "PENDING",
            payload: { path: ["mandateId"], equals: mandateId },
        },
        orderBy: { createdAt: "asc" },
    });
    return jobs.map((j) => ({ type: j.type, runAt: j.runAt }));
}
