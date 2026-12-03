jest.mock("@saroh/database", () => ({ prisma: {} }));

import { alertSignup, signupAlertRecipients } from "./signup-alert";

const asha = () =>
    Promise.resolve({ name: " Asha Rao ", email: "asha@example.com" });

describe("the sign-up alert", () => {
    it("reads a comma list, trimmed, and nothing when unset", () => {
        expect(
            signupAlertRecipients(" a@example.com, ,b@example.com "),
        ).toEqual(["a@example.com", "b@example.com"]);
        expect(signupAlertRecipients(undefined)).toEqual([]);
    });

    it("emails each address who joined, the account's id and its console page", async () => {
        const mail = jest.fn().mockResolvedValue("sent");
        const sent = await alertSignup(
            "usr_1",
            ["a@example.com", "b@example.com"],
            mail,
            asha,
        );
        expect(sent).toBe(2);
        expect(mail).toHaveBeenCalledTimes(2);
        const [to, alert] = mail.mock.calls[0] as [
            string,
            { subject: string; lines: string[]; path: string },
        ];
        expect(to).toBe("a@example.com");
        expect(alert.path).toBe("/users/usr_1");
        expect(alert.lines).toEqual([
            "A new account was made.",
            "Name: Asha Rao",
            "Email: asha@example.com",
            "Account: usr_1",
        ]);
        // The subject carries no one's details: it shows in a notification.
        expect(alert.subject).toBe("Someone joined Saroh");
    });

    it("says not given for a name or email it doesn't have", async () => {
        const mail = jest.fn().mockResolvedValue("sent");
        await alertSignup("usr_2", ["a@example.com"], mail, () =>
            Promise.resolve(null),
        );
        const [, alert] = mail.mock.calls[0] as [string, { lines: string[] }];
        expect(alert.lines).toContain("Name: not given");
        expect(alert.lines).toContain("Email: not given");
    });

    it("reads no one and sends nothing with no addresses, and never throws", async () => {
        const mail = jest.fn().mockRejectedValue(new Error("smtp down"));
        const find = jest.fn(asha);
        expect(await alertSignup("usr_1", [], mail, find)).toBe(0);
        expect(find).not.toHaveBeenCalled();
        expect(mail).not.toHaveBeenCalled();
        await expect(
            alertSignup("usr_1", ["a@example.com"], mail, find),
        ).resolves.toBe(0);
        await expect(
            alertSignup("usr_1", ["a@example.com"], mail, () =>
                Promise.reject(new Error("db down")),
            ),
        ).resolves.toBe(0);
    });
});
