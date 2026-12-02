import type { Metadata } from "next";

import { PricingPage } from "@/components/pricing/pricing-page";
import { JsonLd } from "@/components/shared/layout/json-ld";
import { PRICING_COPY, PRICING_DESCRIPTION } from "@/content/pricing";
import { readLivePricingVersion } from "@/lib/pricing";
import { pricingQuestions } from "@/lib/pricing-faq";
import {
    placeholderPricingModel,
    pricingCalculatorModel,
    pricingPageModel,
} from "@/lib/pricing-view";
import { pageMetadata, pageTitle } from "@/lib/seo";
import {
    breadcrumbLd,
    faqPageLd,
    softwareApplicationLd,
} from "@/lib/structured-data";

/**
 * `/pricing` (plans catalogue U24): the Pricing design, drawn from the
 * published catalogue. Static, built from the catalogue when the site is
 * built; a publish starts a build (KTD-10). With no catalogue to read, every
 * price is the `PRICE_NOTE` placeholder.
 */

export const metadata: Metadata = pageMetadata({
    title: pageTitle("Pricing and plans"),
    socialTitle: `Pricing: ${PRICING_COPY.title}`,
    description: PRICING_DESCRIPTION,
    path: "/pricing",
});

export default async function PricingRoute() {
    const read = await readLivePricingVersion();
    const catalog = read?.catalog ?? null;
    const model = read
        ? pricingPageModel(read.catalog, read.offers)
        : placeholderPricingModel();
    const questions = read ? pricingQuestions(read.catalog, read.offers) : [];
    return (
        <>
            <JsonLd
                data={[
                    softwareApplicationLd(catalog, PRICING_DESCRIPTION),
                    breadcrumbLd([
                        { name: "Home", path: "/" },
                        { name: "Pricing", path: "/pricing" },
                    ]),
                    ...(questions.length ? [faqPageLd(questions)] : []),
                ]}
            />
            <PricingPage
                model={model}
                questions={questions}
                calculator={catalog ? pricingCalculatorModel(catalog) : null}
            />
        </>
    );
}
