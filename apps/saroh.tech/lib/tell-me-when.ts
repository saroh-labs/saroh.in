/**
 * "Tell me when" under a paid plan (Global launch plan KTD8). saroh.tech is
 * static, so the browser posts straight to the API's public waitlist with
 * source `paid-plans` and Turnstile's token. The API answers a new and a
 * repeat address alike, so this can only say it went, not whether the
 * address was already on the list.
 */
export type TellMeWhenResult = "sent" | "email" | "check" | "unavailable";

const EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;
const EMAIL_MAX = 320;

/** Whether the address is worth sending; the API checks it again. */
export const emailLooksRight = (email: string) => {
    const e = email.trim();
    return EMAIL.test(e) && e.length <= EMAIL_MAX;
};

export async function sendTellMeWhen(
    apiUrl: string,
    email: string,
    turnstileToken: string | null,
    fetcher: typeof fetch = fetch,
): Promise<TellMeWhenResult> {
    try {
        const res = await fetcher(`${apiUrl}/public/waitlist`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                email: email.trim(),
                source: "paid-plans",
                ...(turnstileToken ? { turnstileToken } : {}),
            }),
        });
        if (res.ok) return "sent";
        if (res.status === 400) return "email";
        return res.status === 403 ? "check" : "unavailable";
    } catch {
        return "unavailable";
    }
}

/**
 * Which addresses this browser has already asked with, so a second ask with
 * the same one is answered here ("you've already asked") instead of sent
 * again. The API answers a new and a repeat address alike, so only the
 * browser can know. A short hash is kept, never the address.
 */
const ASKED_KEY = "saroh.tell-me-when";

type Kept = Pick<Storage, "getItem" | "setItem">;

const browserStore = (): Kept | null => {
    try {
        return typeof window === "undefined" ? null : window.localStorage;
    } catch {
        return null;
    }
};

/** djb2 over the trimmed, lower-cased address: enough to tell two apart. */
const mark = (email: string) => {
    let h = 5381;
    for (const ch of email.trim().toLowerCase()) {
        h = ((h << 5) + h + ch.charCodeAt(0)) | 0;
    }
    return (h >>> 0).toString(36);
};

const marks = (store: Kept | null): string[] => {
    try {
        const raw: unknown = JSON.parse(store?.getItem(ASKED_KEY) ?? "[]");
        return Array.isArray(raw)
            ? raw.filter((m): m is string => typeof m === "string")
            : [];
    } catch {
        return [];
    }
};

export const askedBefore = (email: string, store = browserStore()) =>
    marks(store).includes(mark(email));

export function rememberAsked(email: string, store = browserStore()) {
    const kept = marks(store);
    if (kept.includes(mark(email))) return;
    try {
        // The last twenty: a shared computer's list never grows without end.
        store?.setItem(
            ASKED_KEY,
            JSON.stringify([...kept, mark(email)].slice(-20)),
        );
    } catch {
        // Storage is off or full: the ask still went, it just isn't remembered.
    }
}
