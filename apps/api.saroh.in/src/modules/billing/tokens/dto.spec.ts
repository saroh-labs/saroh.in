/**
 * No body a token checkout takes can carry an amount (billing map U7):
 * every amount is the frozen bill's.
 */
import { getMetadataStorage } from "class-validator";

import { ChangePlanDto, SetAddonDto } from "../dto";
import {
    ConfirmCheckoutDto,
    PayBillDto,
    PayBillParams,
    PublicPayConfirmDto,
    PublicPayParams,
    SetUpAutopayDto,
} from "./dto";

const AMOUNT_LIKE = /paise|cents|amount|price|total/i;

describe("token checkout DTOs (billing map U7)", () => {
    it.each([
        ChangePlanDto,
        SetAddonDto,
        ConfirmCheckoutDto,
        SetUpAutopayDto,
        PayBillDto,
        PayBillParams,
        PublicPayParams,
        PublicPayConfirmDto,
    ])("%p has no amount-like property", (dto) => {
        const names = getMetadataStorage()
            .getTargetValidationMetadatas(dto, "", true, false)
            .map((m) => m.propertyName);
        expect(names.length).toBeGreaterThan(0);
        expect(names.filter((n) => AMOUNT_LIKE.test(n))).toEqual([]);
    });
});
