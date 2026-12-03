import { alertSignup, signupAlertRecipients } from "./signup-alert";

describe("the sign-up alert", () => {
    it("reads a comma list, trimmed, and nothing when unset", () => {
        expect(
            signupAlertRecipients(" a@example.com, ,b@example.com "),
        ).toEqual(["a@example.com", "b@example.com"]);
        expect(signupAlertRecipients(undefined)).toEqual([]);
    });

    it("emails each address the account's id and its console page, and no personal detail", async () => {
        const mail = jest.fn().mockResolvedValue("sent");
        const sent = await alertSignup(
            "usr_1",
            ["a@example.com", "b@example.com"],
            mail,
        );
        expect(sent).toBe(2);
        expect(mail).toHaveBeenCalledTimes(2);
        const [to, alert] = mail.mock.calls[0] as [
            string,
            { subject: string; lines: string[]; path: string },
        ];
        expect(to).toBe("a@example.com");
        expect(alert.path).toBe("/users/usr_1");
        expect(alert.lines.join(" ")).toContain("usr_1");
        expect(`${alert.subject} ${alert.lines.join(" ")}`).not.toMatch(/@/);
    });

    it("sends nothing with no addresses, and never throws", async () => {
        const mail = jest.fn().mockRejectedValue(new Error("smtp down"));
        expect(await alertSignup("usr_1", [], mail)).toBe(0);
        expect(mail).not.toHaveBeenCalled();
        await expect(
            alertSignup("usr_1", ["a@example.com"], mail),
        ).resolves.toBe(0);
    });
});
