jest.mock("../../env", () => ({ env: {} }));
jest.mock("../../common/email", () => ({ sendBillingAlertEmail: jest.fn() }));
jest.mock("../rate-limits/redis-client", () => ({ sharedRedis: () => null }));

import { Logger } from "@nestjs/common";

import { MemoryHealthStore } from "../messaging/whatsapp-signin-health";
import { BillingAlertSender, billingAlertRecipients } from "./billing-alert";

const alert = {
    code: "saroh-money",
    subject: "Saroh billing: money check",
    lines: ["1 open row"],
};

function build(to: string[], mail = jest.fn(async () => "sent" as const)) {
    const sender = new BillingAlertSender(
        new MemoryHealthStore(),
        () => to,
        mail as never,
    );
    return { sender, mail };
}

describe("BillingAlertSender", () => {
    afterEach(() => jest.restoreAllMocks());

    it("sends to each address in the list, and only those", async () => {
        const { sender, mail } = build(["a@example.com", "b@example.com"]);
        await expect(sender.send(alert)).resolves.toBe(2);
        expect(mail.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
            "a@example.com",
            "b@example.com",
        ]);
    });

    it("unset: sends nothing and warns with the code", async () => {
        const warn = jest
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);
        const { sender, mail } = build([]);
        await expect(sender.send(alert)).resolves.toBe(0);
        expect(mail).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
            "billing_alert_no_recipients code=saroh-money",
        );
    });

    it("twice in one window sends once; another code still goes", async () => {
        const { sender, mail } = build(["a@example.com"]);
        await sender.send(alert);
        await sender.send(alert);
        await sender.send({ ...alert, code: "saroh-renewals" });
        expect(mail).toHaveBeenCalledTimes(2);
    });

    it("every send failing frees the window: the next try sends", async () => {
        const mail = jest
            .fn()
            .mockResolvedValueOnce("failed")
            .mockResolvedValue("sent");
        const { sender } = build(["a@example.com"], mail as never);
        await expect(sender.send(alert)).resolves.toBe(0);
        await expect(sender.send(alert)).resolves.toBe(1);
        await expect(sender.send(alert)).resolves.toBe(0);
    });

    it("a key claims per subject: one code, two bills, two emails", async () => {
        const { sender, mail } = build(["a@example.com"]);
        await sender.send({ ...alert, key: "saroh-money:bill-1" });
        await sender.send({ ...alert, key: "saroh-money:bill-1" });
        await sender.send({ ...alert, key: "saroh-money:bill-2" });
        expect(mail).toHaveBeenCalledTimes(2);
    });

    it("never throws when the mail fails", async () => {
        jest.spyOn(Logger.prototype, "error").mockImplementation(
            () => undefined,
        );
        jest.spyOn(Logger.prototype, "warn").mockImplementation(
            () => undefined,
        );
        const { sender } = build(
            ["a@example.com"],
            jest.fn(async () => {
                throw new Error("smtp down");
            }) as never,
        );
        await expect(sender.send(alert)).resolves.toBe(0);
    });

    it("reads the env list, trimmed", () => {
        expect(
            billingAlertRecipients(" a@example.com, ,b@example.com "),
        ).toEqual(["a@example.com", "b@example.com"]);
        expect(billingAlertRecipients(undefined)).toEqual([]);
    });
});
