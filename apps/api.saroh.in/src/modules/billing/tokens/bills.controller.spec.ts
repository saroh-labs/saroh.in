/**
 * `POST …/billing/autopay/set-up` (billing map U16), with no database: the
 * route sits behind the business's guards (another business's id is the
 * `OrganizationGuard`'s 404), only the Owner may set up autopay, refused
 * before anything is read, and the body is a method and nothing else.
 */
import "reflect-metadata";

// Importing the guard would pull in better-auth's ESM; the route only needs to name it.
jest.mock("../../../common/guards/better-auth.guard", () => ({
    BetterAuthGuard: class BetterAuthGuard {},
}));
jest.mock("@saroh/database", () => {
    const reached = () => {
        throw new Error("reached the database");
    };
    return {
        ...jest.requireActual("@saroh/database"),
        prisma: new Proxy(
            {},
            { get: () => new Proxy(reached, { get: () => reached }) },
        ),
    };
});

import type { INestApplication } from "@nestjs/common";
import { RequestMethod, ValidationPipe } from "@nestjs/common";
import {
    GUARDS_METADATA,
    METHOD_METADATA,
    PATH_METADATA,
} from "@nestjs/common/constants";

import { Test } from "@nestjs/testing";

import { BetterAuthGuard } from "../../../common/guards/better-auth.guard";
import { OrganizationGuard } from "../../../common/guards/organization.guard";
import type { OrganizationContext } from "../../../common/types/organization-context";
import { validationPipeOptions } from "../../../common/validation";
import { roleDenial } from "../../organizations/organization-policy";
import type { BillingProviderFactory } from "../providers/billing-provider.port";
import { BILLING_PROVIDER_FACTORY } from "../providers/billing-provider.port";
import { BillPayService } from "./bill-pay.service";
import { BillsController } from "./bills.controller";
import { ParseBillIdPipe, PayBillDto, SetUpAutopayDto } from "./dto";
import { TokenCheckoutService } from "./token-checkout.service";

const ctx = (role: OrganizationContext["role"]): OrganizationContext => ({
    organizationId: "org_1",
    userId: "user_1",
    role,
});

describe("POST …/billing/autopay/set-up (billing map U16)", () => {
    it("is under the business's billing path, behind both guards", () => {
        expect(Reflect.getMetadata(PATH_METADATA, BillsController)).toBe(
            "organizations/:organizationId/billing",
        );
        expect(Reflect.getMetadata(GUARDS_METADATA, BillsController)).toEqual([
            BetterAuthGuard,
            OrganizationGuard,
        ]);
        const handler = BillsController.prototype.setUpAutopay;
        expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(
            "autopay/set-up",
        );
        expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
            RequestMethod.POST,
        );
    });

    it.each(["ADMIN", "MEMBER", "REVIEWER"] as const)(
        "refuses %s (billing:read at most) with a 403 before reading anything",
        async (role) => {
            const setUp = jest.fn();
            const controller = new BillsController(
                { setUpAutopay: setUp } as unknown as TokenCheckoutService,
                {} as BillingProviderFactory,
            );
            await expect(
                controller.setUpAutopay(ctx(role), { method: "UPI" }),
            ).rejects.toMatchObject({
                status: 403,
                response: roleDenial("billing:manage"),
            });
            expect(setUp).not.toHaveBeenCalled();
        },
    );

    it("lets the Owner past the guard (to the switch point's read)", async () => {
        const controller = new BillsController(
            {} as TokenCheckoutService,
            {} as BillingProviderFactory,
        );
        await expect(
            controller.setUpAutopay(ctx("OWNER"), { method: "UPI" }),
        ).rejects.toThrow("reached the database");
    });

    const pipe = new ValidationPipe(validationPipeOptions);
    const body = (value: unknown) =>
        pipe.transform(value, { type: "body", metatype: SetUpAutopayDto });

    it("takes a method and nothing else", async () => {
        await expect(body({ method: "CARD" })).resolves.toMatchObject({
            method: "CARD",
        });
        await expect(body({ method: "NETBANKING" })).rejects.toMatchObject({
            status: 400,
        });
        await expect(body({})).rejects.toMatchObject({ status: 400 });
        await expect(
            body({ method: "UPI", maxAmountPaise: 100 }),
        ).rejects.toMatchObject({ status: 400 });
    });
});

describe("next bill, bills, Pay now and Turn off autopay (billing map U8)", () => {
    const pay = new BillPayService(
        {} as BillingProviderFactory,
        {} as never,
        undefined,
        undefined,
        { take: () => Promise.resolve(true) },
        { take: () => Promise.resolve(true) },
    );
    const controller = new BillsController(
        {} as TokenCheckoutService,
        {} as BillingProviderFactory,
        pay,
    );

    it.each([
        ["nextBill", "next-bill", RequestMethod.GET],
        ["bills", "bills", RequestMethod.GET],
        ["payBill", "bills/:billId/pay", RequestMethod.POST],
        ["turnOffAutopay", "autopay/off", RequestMethod.POST],
    ] as const)(
        "%s is %s behind the controller's guards",
        (name, path, method) => {
            const handler = BillsController.prototype[name];
            expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
            expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
        },
    );

    it.each(["ADMIN", "MEMBER", "REVIEWER"] as const)(
        "refuses %s with a 403 on every route before reading anything",
        async (role) => {
            const denied = {
                status: 403,
                response: roleDenial("billing:manage"),
            };
            await expect(controller.nextBill(ctx(role))).rejects.toMatchObject(
                denied,
            );
            await expect(controller.bills(ctx(role))).rejects.toMatchObject(
                denied,
            );
            await expect(
                controller.payBill(ctx(role), "cbill", {}),
            ).rejects.toMatchObject(denied);
            await expect(
                controller.turnOffAutopay(ctx(role)),
            ).rejects.toMatchObject(denied);
        },
    );

    const pipe = new ValidationPipe(validationPipeOptions);

    it("Pay now takes a bill id and, optionally, autopay with a method; never an amount", async () => {
        const params = async (billId: unknown) =>
            new ParseBillIdPipe().transform(billId);
        const body = (value: unknown) =>
            pipe.transform(value, { type: "body", metatype: PayBillDto });
        await expect(params("cm0abcdefghijklmnopqrstu")).resolves.toBeTruthy();
        await expect(params("../x")).rejects.toMatchObject({
            status: 400,
        });
        await expect(body({})).resolves.toBeTruthy();
        await expect(
            body({ setUpAutopay: true, method: "UPI" }),
        ).resolves.toBeTruthy();
        await expect(body({ setUpAutopay: "true" })).rejects.toMatchObject({
            status: 400,
        });
        await expect(body({ amountPaise: 1 })).rejects.toMatchObject({
            status: 400,
        });
    });
});

describe("POST …/billing/bills/:billId/pay over HTTP, with the global ValidationPipe", () => {
    let app: INestApplication;
    let url: string;
    const payBill = jest.fn().mockResolvedValue({ ok: true });

    beforeAll(async () => {
        const allow = {
            canActivate: (c: {
                switchToHttp: () => { getRequest: () => object };
            }) => {
                Object.assign(c.switchToHttp().getRequest(), {
                    organizationContext: ctx("OWNER"),
                });
                return true;
            },
        };
        const moduleRef = await Test.createTestingModule({
            controllers: [BillsController],
            providers: [
                { provide: BillPayService, useValue: { payBill } },
                { provide: TokenCheckoutService, useValue: {} },
                { provide: BILLING_PROVIDER_FACTORY, useValue: {} },
            ],
        })
            .overrideGuard(BetterAuthGuard)
            .useValue(allow)
            .overrideGuard(OrganizationGuard)
            .useValue(allow)
            .compile();
        app = moduleRef.createNestApplication({ logger: false });
        // As main.ts sets it.
        app.useGlobalPipes(new ValidationPipe(validationPipeOptions));
        await app.listen(0, "127.0.0.1");
        url = await app.getUrl();
    });
    afterAll(() => app.close());

    const post = (billId: string) =>
        fetch(`${url}/organizations/org_1/billing/bills/${billId}/pay`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
        });

    it("reaches the service for a real bill id", async () => {
        const res = await post("cm0abcdefghijklmnopqrstu");
        expect(res.status).toBe(200);
        expect(payBill).toHaveBeenCalledWith(
            expect.anything(),
            "cm0abcdefghijklmnopqrstu",
            {},
        );
    });

    it("answers 400 for something that is not a bill id", async () => {
        expect((await post("nope")).status).toBe(400);
    });
});
