import {
    isReservedEmailAddress,
    withoutReservedRecipients,
} from "./reserved-email";

describe("reserved and test names never take mail (RFC 2606, 6761)", () => {
    it("knows the example domains and the reserved top-level names", () => {
        for (const address of [
            "a@example.com",
            "a@EXAMPLE.ORG",
            "a@example.net",
            "a@shop.example",
            "a@mail.test",
            "a@nowhere.invalid",
            "a@app.saroh.localhost",
            "Priya <priya@example.com>",
        ]) {
            expect(isReservedEmailAddress(address)).toBe(true);
        }
        for (const address of [
            "a@saroh.in",
            "a@gmail.com",
            "a@example.co.in",
            "a@myexample.com",
            "a@testing.dev",
        ]) {
            expect(isReservedEmailAddress(address)).toBe(false);
        }
    });

    it("leaves a mail to a real domain exactly as it was", () => {
        const mail = { to: "a@saroh.in", subject: "s" };
        const out = withoutReservedRecipients(mail);
        expect(out).toEqual({ mail, dropped: [], kept: true });
        expect(out.mail).toBe(mail);
    });

    it("drops an example.com recipient, and with nobody left keeps none", () => {
        const out = withoutReservedRecipients({ to: "a@example.com" });
        expect(out.kept).toBe(false);
        expect(out.dropped).toEqual(["example.com"]);
    });

    it("keeps the real recipient of a mixed list, in every field", () => {
        const out = withoutReservedRecipients({
            to: "a@example.com, b@saroh.in",
            cc: [{ name: "C", address: "c@shop.test" }],
            bcc: ["d@gmail.com"],
        });
        expect(out.kept).toBe(true);
        expect(out.mail).toEqual({
            to: ["b@saroh.in"],
            cc: undefined,
            bcc: ["d@gmail.com"],
        });
        expect(out.dropped).toEqual(["example.com", "shop.test"]);
    });
});
