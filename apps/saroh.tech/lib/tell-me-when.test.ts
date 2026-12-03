import { describe, expect, it } from "vitest";

import {
    askedBefore,
    emailLooksRight,
    rememberAsked,
    sendTellMeWhen,
} from "./tell-me-when";

const answering =
    (status: number): typeof fetch =>
    () =>
        Promise.resolve(new Response("{}", { status }));

describe("Tell me when (KTD8)", () => {
    it("checks the address before sending", () => {
        expect(emailLooksRight(" asha@example.com ")).toBe(true);
        expect(emailLooksRight("asha@example")).toBe(false);
        expect(emailLooksRight("")).toBe(false);
    });

    it("posts a paid-plans join with Turnstile's token to the public waitlist", async () => {
        let url = "";
        let body: unknown;
        await sendTellMeWhen(
            "https://api.example.com",
            " asha@example.com ",
            "tok",
            (input, init) => {
                url = input as string;
                body = JSON.parse(init?.body as string);
                return Promise.resolve(new Response("{}"));
            },
        );
        expect(url).toBe("https://api.example.com/public/waitlist");
        expect(body).toEqual({
            email: "asha@example.com",
            source: "paid-plans",
            turnstileToken: "tok",
        });
    });

    it("reads the answer: sent, the email refused, the check failed, or down", async () => {
        const send = (status: number) =>
            sendTellMeWhen(
                "https://api.example.com",
                "a@example.com",
                null,
                answering(status),
            );
        expect(await send(200)).toBe("sent");
        expect(await send(400)).toBe("email");
        expect(await send(403)).toBe("check");
        expect(await send(429)).toBe("unavailable");
        expect(await send(500)).toBe("unavailable");
        expect(
            await sendTellMeWhen(
                "https://api.example.com",
                "a@example.com",
                null,
                () => Promise.reject(new Error("down")),
            ),
        ).toBe("unavailable");
    });
});

describe("an address asked with before", () => {
    const store = () => {
        const kept = new Map<string, string>();
        return {
            kept,
            getItem: (k: string) => kept.get(k) ?? null,
            setItem: (k: string, v: string) => void kept.set(k, v),
        };
    };

    it("is known again, whatever its case or spaces, and others are not", () => {
        const s = store();
        expect(askedBefore("asha@example.com", s)).toBe(false);
        rememberAsked(" Asha@Example.com ", s);
        expect(askedBefore("asha@example.com", s)).toBe(true);
        expect(askedBefore("ravi@example.com", s)).toBe(false);
    });

    it("keeps a mark, never the address", () => {
        const s = store();
        rememberAsked("asha@example.com", s);
        expect([...s.kept.values()].join()).not.toContain("asha");
    });

    it("says no when storage is off or holds something else", () => {
        expect(askedBefore("asha@example.com", null)).toBe(false);
        const s = store();
        s.kept.set("saroh.tell-me-when", "not json");
        expect(askedBefore("asha@example.com", s)).toBe(false);
        expect(() => rememberAsked("asha@example.com", null)).not.toThrow();
    });
});
