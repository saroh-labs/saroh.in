import type { Metadata } from "next";

import { LegalPage } from "@/components/legal/legal-page";
import { REFUNDS, REFUNDS_TOKEN_BILLING } from "@/content/refunds";
import { claimOn } from "@/lib/feature-switches";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
    title: "Refund and Cancellation Policy · Saroh",
    socialTitle: "Saroh's Refund and Cancellation Policy",
    description: REFUNDS.description,
    path: REFUNDS.href,
});

/** The Refund and Cancellation Policy: the owner's text, verbatim (`content/refunds.ts`). */
export default function RefundsPage() {
    // The accepted billing text only from token billing's switch day (U14).
    const tokenBilling = claimOn("token-billing");
    const text = tokenBilling ? REFUNDS_TOKEN_BILLING : REFUNDS;
    return (
        <LegalPage
            id="refunds"
            title={text.title}
            body={text.body}
            tokenBilling={tokenBilling}
        />
    );
}
