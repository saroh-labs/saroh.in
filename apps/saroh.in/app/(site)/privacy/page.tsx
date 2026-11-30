import type { Metadata } from "next";

import { LegalPage } from "@/components/legal/legal-page";
import { PRIVACY, PRIVACY_TOKEN_BILLING } from "@/content/privacy";
import { claimOn } from "@/lib/feature-switches";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
    title: "Privacy Policy · Saroh",
    socialTitle: "Saroh's Privacy Policy",
    description: PRIVACY.description,
    path: PRIVACY.href,
});

/** The Privacy Policy: the owner's text, verbatim (`content/privacy.ts`). */
export default function PrivacyPage() {
    // The accepted billing text only from token billing's switch day (U14).
    const tokenBilling = claimOn("token-billing");
    const text = tokenBilling ? PRIVACY_TOKEN_BILLING : PRIVACY;
    return (
        <LegalPage
            id="privacy"
            title={text.title}
            body={text.body}
            tokenBilling={tokenBilling}
        />
    );
}
