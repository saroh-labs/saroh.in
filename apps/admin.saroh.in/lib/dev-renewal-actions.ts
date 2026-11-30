"use server";

import { adminWrite } from "./control-plane";

export type DevRenewalStep = "SWEEP" | "CHARGE" | "LAPSE";

/** What the run did, in the API's words (billing map U13). */
export interface DevRenewalAnswer {
    ok: true;
    message: string;
}

/** Run one business's renewal now, as the job would, on Razorpay test mode. */
export async function runDevRenewalAction(input: {
    organizationId: string;
    step?: DevRenewalStep;
    asOf?: string;
    reason: string;
}) {
    const { organizationId, ...body } = input;
    return adminWrite<DevRenewalAnswer>(
        `/dev/billing/organizations/${encodeURIComponent(organizationId)}/renewal`,
        "POST",
        body,
        "Could not run the renewal.",
    );
}
