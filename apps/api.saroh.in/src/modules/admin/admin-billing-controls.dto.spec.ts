/**
 * An admin adjustment carries no line text (billing map U10): the business
 * sees a fixed "Credit from Saroh" or "Charge from Saroh", so the body is
 * exactly a direction, an amount, a reason and its idempotency key.
 */
import { getMetadataStorage } from "class-validator";

import {
    AdjustmentDto,
    CancelAdjustmentDto,
} from "./admin-billing-controls.dto";

const fields = (dto: new () => unknown) =>
    [
        ...new Set(
            getMetadataStorage()
                .getTargetValidationMetadatas(dto, "", true, false)
                .map((m) => m.propertyName),
        ),
    ].sort();

describe("adjustment DTOs (billing map U10)", () => {
    it("Add credit or charge takes exactly these fields", () => {
        expect(fields(AdjustmentDto)).toEqual([
            "amountPaise",
            "direction",
            "idempotencyKey",
            "reason",
        ]);
    });

    it("withdrawing one takes a reason only", () => {
        expect(fields(CancelAdjustmentDto)).toEqual([
            "idempotencyKey",
            "reason",
        ]);
    });
});
