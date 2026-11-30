import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { LegalText } from "@/components/legal/legal-text";
import { LEGAL_PAGES, isLive, legalUpdatedOn } from "@/content/resources";
import { formatDay } from "@/lib/format/day";
import { parseLegal } from "@/lib/legal-markdown";
import { resourcesContext } from "@/lib/resources-context";
import { Container } from "@saroh/marketing/container";
import { SectionHeading } from "@saroh/marketing/section-heading";

import { markTitle } from "@saroh/marketing/page-hero";

/**
 * A legal page (plan U1, R6): the owner's text, verbatim, in a 720px reading
 * column. Served from its `publishOn` day in India (`LEGAL_PAGES`); before
 * that it is a 404 and is linked nowhere (KTD-2). "Last updated" is that day.
 */
export function LegalPage({
    id,
    title,
    body,
    tokenBilling = false,
}: {
    id: string;
    title: string;
    body: string;
    /** The token-billing text is drawn (its claim switch, U14): its own "Last updated". */
    tokenBilling?: boolean;
}) {
    const page = LEGAL_PAGES.find((p) => p.id === id);
    if (!page || !isLive(page, resourcesContext())) notFound();
    const updated = legalUpdatedOn(page, tokenBilling);
    return (
        <LegalFrame title={title}>
            <p className="m-0 text-[14px] text-muted-foreground">
                Last updated{" "}
                <time dateTime={updated}>
                    {formatDay(updated, { month: "long", year: true })}
                </time>
            </p>
            <LegalText blocks={parseLegal(body)} />
        </LegalFrame>
    );
}

/**
 * The legal pages' reading column and title, which /customers shares
 * (DEC-195, A23).
 */
export function LegalFrame({
    title,
    children,
}: {
    title: string;
    children: ReactNode;
}) {
    return (
        <Container
            as="article"
            width="article"
            className="grid gap-5 pt-12 min-[760px]:pt-[72px]"
        >
            <SectionHeading as="h1" size="kit-h1" title={markTitle(title)} />
            {children}
        </Container>
    );
}
