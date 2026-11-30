/**
 * `collectingRenewal` (board 13): which open bill makes a move down wait a
 * cycle more. Pure; the database cases are in token-checkout.db.spec.ts.
 */
import { collectingRenewal } from "./token-moves";

const bill = (
    kind: string,
    stream: string,
    charges: { kind: string; status: string }[],
) => ({ kind, stream, charges });

describe("collectingRenewal (board 13)", () => {
    it("the plan's renewal with an autopay debit in flight", () => {
        const debiting = bill("RENEWAL", "PLAN", [
            { kind: "RENEWAL_DEBIT", status: "DEBITING" },
        ]);
        expect(
            collectingRenewal([
                bill("RENEWAL", "PLAN", [
                    { kind: "PAY_LINK", status: "ORDERED" },
                ]),
                debiting,
            ]),
        ).toBe(debiting);
    });

    it("none for the packs' renewal, a change bill, or a renewal with nothing in flight", () => {
        expect(
            collectingRenewal([
                bill("RENEWAL", "ADDONS", [
                    { kind: "RENEWAL_DEBIT", status: "ORDERED" },
                ]),
                bill("CHANGE", "PLAN", [{ kind: "SETUP", status: "ORDERED" }]),
                bill("RENEWAL", "PLAN", [
                    { kind: "RENEWAL_DEBIT", status: "FAILED" },
                ]),
            ]),
        ).toBeUndefined();
    });
});
