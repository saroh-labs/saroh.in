import type { TokenBanner } from "@/lib/saroh-billing/token-view";

/**
 * Which one banner the shell shows (billing map U11, U2's one-message
 * order): closing, then a failed payment (Saroh's own bill, or the old
 * path's DEC-210), a bill to pay or due, the packs bill, a higher autopay
 * limit, a card expiring, then a plan ending. Only the first true one.
 * The paused banner (#800) is a person's access, not the plan's message,
 * and stays beside it.
 */
export type ShellBanner =
    "closing" | "paymentDue" | "token" | "planEnding" | null;

const TOKEN_RANK: Record<TokenBanner["why"], number> = {
    failed: 2,
    billToPay: 3,
    due: 3,
    addonBillToPay: 4,
    raiseLimit: 5,
    cardExpiring: 6,
};

export function shellBanner(input: {
    closing: boolean;
    /** Saroh's own bills. Off, closing hides nothing: the old path's banners are drawn as before. */
    tokenBilling?: boolean;
    token: TokenBanner | null;
    paymentDue: boolean;
    planEnding: boolean;
}): ShellBanner {
    const shown: [ShellBanner, number][] = [
        ["closing", input.closing && input.tokenBilling ? 1 : Infinity],
        ["paymentDue", input.paymentDue ? 2 : Infinity],
        ["token", input.token ? TOKEN_RANK[input.token.why] : Infinity],
        ["planEnding", input.planEnding ? 12 : Infinity],
    ];
    const ranked = shown
        .filter(([, rank]) => rank !== Infinity)
        .sort((a, b) => a[1] - b[1]);
    return ranked.length > 0 ? ranked[0][0] : null;
}
