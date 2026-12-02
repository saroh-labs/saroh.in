import { describe, expect, it } from "vitest";

import type { TokenBanner } from "@/lib/saroh-billing/token-view";

import { shellBanner } from "./plan-banner";

const token = (why: TokenBanner["why"]): TokenBanner => ({
    why,
    words: why,
    action: why === "raiseLimit" || why === "cardExpiring" ? "setUp" : "pay",
});

const none = {
    closing: false,
    token: null,
    paymentDue: false,
    planEnding: false,
};

describe("shellBanner: one banner, in U2's order (U11)", () => {
    it("closing > payment failed > bill to pay > packs > raise limit > card expiring > plan ending", () => {
        const all = {
            ...none,
            closing: true,
            paymentDue: true,
            planEnding: true,
        };
        expect(
            shellBanner({
                ...all,
                tokenBilling: true,
                token: token("billToPay"),
            }),
        ).toBe("closing");
        expect(
            shellBanner({ ...all, closing: false, token: token("billToPay") }),
        ).toBe("paymentDue");
        const order: TokenBanner["why"][] = [
            "failed",
            "billToPay",
            "addonBillToPay",
            "raiseLimit",
            "cardExpiring",
        ];
        for (const why of order) {
            expect(
                shellBanner({ ...none, planEnding: true, token: token(why) }),
            ).toBe("token");
        }
        expect(shellBanner({ ...none, planEnding: true })).toBe("planEnding");
        expect(shellBanner(none)).toBeNull();
    });

    it("switches off: closing hides nothing, the payment due banner shows as today", () => {
        expect(shellBanner({ ...none, closing: true, paymentDue: true })).toBe(
            "paymentDue",
        );
        expect(shellBanner({ ...none, closing: true, planEnding: true })).toBe(
            "planEnding",
        );
        expect(shellBanner({ ...none, closing: true })).toBeNull();
    });
});
