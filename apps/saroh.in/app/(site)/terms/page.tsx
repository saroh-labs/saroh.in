import type { Metadata } from "next";

import { LegalPage } from "@/components/legal/legal-page";
import { TERMS, TERMS_TOKEN_BILLING } from "@/content/terms";
import { claimOn } from "@/lib/feature-switches";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
    title: "Terms of Service · Saroh",
    socialTitle: "Saroh's Terms of Service",
    description: TERMS.description,
    path: TERMS.href,
});

/** The Terms of Service: the owner's text, verbatim (`content/terms.ts`). */
export default function TermsPage() {
    // The accepted billing text only from token billing's switch day (U14).
    const tokenBilling = claimOn("token-billing");
    const text = tokenBilling ? TERMS_TOKEN_BILLING : TERMS;
    return (
        <LegalPage
            id="terms"
            title={text.title}
            body={text.body}
            tokenBilling={tokenBilling}
        />
    );
}
