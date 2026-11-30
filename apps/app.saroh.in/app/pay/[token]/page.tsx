import { Wordmark } from "@saroh/ui/wordmark";
import type { Metadata } from "next";

import { getPublicJson } from "@/lib/api/http";
import { payRelayHeaders } from "@/lib/saroh-billing/pay-relay";
import type { PublicBill } from "@/lib/saroh-billing/public-pay";
import {
    PAY_TOKEN,
    PAY_WORDS,
    payPageView,
} from "@/lib/saroh-billing/public-pay";

import { PayButton, Said } from "./pay-button";

// Never cached: a bill paid a moment ago must say so. `noindex` is
// `withPrivateApp`'s, on every answer.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: { absolute: PAY_WORDS.title } };

/**
 * A Saroh bill's single-bill pay page (billing map U8, U11, R35; board 6
 * frame 3), open to anyone with the link (`lib/public-paths.ts`): the
 * business's name, the bill's dates and its total, and Pay. Nothing else:
 * no lines, no plan, no email, no GSTIN. It never reads a session, signed
 * in or not, and draws no shell. An unknown, retired or expired link all
 * say the same, so a guess learns nothing.
 */
export default async function PayLinkPage({
    params,
}: {
    params: Promise<{ token: string }>;
}) {
    const { token } = await params;
    // A link that isn't one reads as an ended one, in the same words and the
    // same answer: a guess learns nothing.
    const bill = PAY_TOKEN.test(token)
        ? await getPublicJson<PublicBill>(
              `/public/billing/pay/${encodeURIComponent(token)}`,
              await payRelayHeaders(),
          )
        : null;
    return (
        <main className="flex min-h-screen items-start justify-center bg-background px-4 py-7 sm:items-center">
            <section
                aria-labelledby="pay-title"
                className="grid w-full max-w-[380px] gap-1.5 rounded-2xl border border-border bg-card px-[22px] py-6"
            >
                <div className="mb-3.5">
                    <Wordmark />
                </div>
                <h1 id="pay-title" className="sr-only">
                    {PAY_WORDS.title}
                </h1>
                {bill === null || bill.status === "CLOSED" ? (
                    <Said text={PAY_WORDS.expired} />
                ) : (
                    <Bill bill={bill} token={token} />
                )}
            </section>
        </main>
    );
}

function Bill({ bill, token }: { bill: PublicBill; token: string }) {
    const v = payPageView(bill);
    return (
        <>
            <p className="text-[15px] font-semibold">{v.businessName}</p>
            <p className="text-[13.5px] text-foreground/80">{v.span}</p>
            <p className="mt-1 whitespace-nowrap font-display text-[34px] font-semibold tabular-nums tracking-[-0.02em]">
                {v.total}
            </p>
            {bill.status === "PAID" ? (
                <Said text={PAY_WORDS.paid} done />
            ) : bill.status === "COLLECTING" ? (
                <Said text={PAY_WORDS.collecting} />
            ) : (
                <PayButton token={token} label={v.pay} />
            )}
        </>
    );
}
