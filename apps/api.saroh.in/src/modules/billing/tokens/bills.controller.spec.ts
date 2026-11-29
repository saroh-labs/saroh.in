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

import { RequestMethod, ValidationPipe } from "@nestjs/common";
import {
    GUARDS_METADATA,
    METHOD_METADATA,
    PATH_METADATA,
} from "@nestjs/common/constants";

import { BetterAuthGuard } from "../../../common/guards/better-auth.guard";
import { OrganizationGuard } from "../../../common/guards/organization.guard";
import type { OrganizationContext } from "../../../common/types/organization-context";
import { validationPipeOptions } from "../../../common/validation";
import { roleDenial } from "../../organizations/organization-policy";
import type { BillingProviderFactory } from "../providers/billing-provider.port";
import { BillsController } from "./bills.controller";
import { SetUpAutopayDto } from "./dto";
import type { TokenCheckoutService } from "./token-checkout.service";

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
