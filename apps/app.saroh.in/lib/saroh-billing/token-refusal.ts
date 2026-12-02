// Its own module: `token-view` and `plan-checkout` both read it (no cycle).
/**
 * A token change refused before anything is made (409): a renewal being
 * collected (board 3), a bill to pay that comes first, or Global's cards
 * not open yet (board 5). Null: any other
 * refusal, said in the API's words.
 */
export type TokenRefusal =
    | { kind: "REFUSED_COLLECTING"; error: string }
    | { kind: "REFUSED_DUE"; error: string }
    /** Board 5: Global card payments aren't open yet; "Tell me when" sits with it. */
    | { kind: "REFUSED_CARDS_OFF"; error: string };

export function tokenRefusal(
    reason: string | undefined,
    date: string | undefined,
    dayWords: (key: string) => string,
): TokenRefusal | null {
    if (reason === "renewal-in-flight") {
        return {
            kind: "REFUSED_COLLECTING",
            error: date
                ? `Your renewal is being collected. Try again after ${dayWords(date)}.`
                : "Your renewal is being collected. Try again once it has gone through.",
        };
    }
    if (reason === "open-bill-first") {
        return { kind: "REFUSED_DUE", error: "Pay the open bill first" };
    }
    if (reason === "GLOBAL_CARDS_OFF") {
        return {
            kind: "REFUSED_CARDS_OFF",
            error: "Paying by card from outside India isn't open yet. We'll email you when it is.",
        };
    }
    return null;
}
