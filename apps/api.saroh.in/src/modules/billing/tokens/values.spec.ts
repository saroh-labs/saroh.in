/**
 * Each CHECK in the tokens migration lists exactly its `as const` array
 * (billing map U5): read from the migration's SQL, so a value added on one
 * side only fails here, before a write is refused in production.
 */
import { readFileSync } from "node:fs";
import * as path from "node:path";

import {
    ADJUSTMENT_DIRECTIONS,
    BILL_COLLECT_BY,
    BILL_CYCLES,
    BILL_KINDS,
    BILL_STATUSES,
    BILL_STREAMS,
    BILL_TAX_TYPES,
    BILL_VOID_REASONS,
    billChargeKey,
    CHARGE_KINDS,
    CHARGE_STATUSES,
    COLLECTIONS,
    MANDATE_CANCEL_REASONS,
    MANDATE_METHODS,
    MANDATE_STATUSES,
    NOTIFICATION_STATUSES,
    PAY_LINK_REASONS,
} from "./values";

const sql = readFileSync(
    path.resolve(
        __dirname,
        "../../../../../../packages/database/prisma/migrations/20270301110000_saroh_billing_tokens/migration.sql",
    ),
    "utf8",
).replace(/--[^\n]*/g, "");

/** The statement adding CHECK `name`. */
function check(name: string): string {
    const m = new RegExp(`ADD CONSTRAINT "${name}"\\s+CHECK[\\s\\S]*?;`).exec(
        sql,
    );
    if (!m) throw new Error(`no CHECK ${name} in the migration`);
    return m[0];
}

/** The values `column IN (…)` lists inside CHECK `name`. */
function listed(name: string, column: string): string[] {
    const m = new RegExp(`"${column}" IN \\(([^)]*)\\)`).exec(check(name));
    if (!m) throw new Error(`${name} lists no values for ${column}`);
    return m[1]!.split(",").map((v) => v.trim().replace(/^'|'$/g, ""));
}

describe("the tokens migration's CHECKs and values.ts", () => {
    it.each<[string, string, readonly string[]]>([
        ["SarohMandate_values", "method", MANDATE_METHODS],
        ["SarohMandate_values", "status", MANDATE_STATUSES],
        ["SarohMandate_values", "cancelReason", MANDATE_CANCEL_REASONS],
        ["SarohBill_values", "stream", BILL_STREAMS],
        ["SarohBill_values", "kind", BILL_KINDS],
        ["SarohBill_values", "status", BILL_STATUSES],
        ["SarohBill_values", "collectBy", BILL_COLLECT_BY],
        ["SarohBill_values", "payLinkReason", PAY_LINK_REASONS],
        ["SarohBill_values", "voidReason", BILL_VOID_REASONS],
        ["SarohBill_values", "cycle", BILL_CYCLES],
        ["SarohBill_values", "taxType", BILL_TAX_TYPES],
        ["SarohCharge_values", "kind", CHARGE_KINDS],
        ["SarohCharge_values", "status", CHARGE_STATUSES],
        ["SarohCharge_values", "notificationStatus", NOTIFICATION_STATUSES],
        ["SarohBillAdjustment_values", "direction", ADJUSTMENT_DIRECTIONS],
        ["Subscription_collection_known", "collection", COLLECTIONS],
    ])("%s lists exactly the %s values", (name, column, values) => {
        expect(listed(name, column)).toEqual([...values]);
    });

    it("holds the mandate to INR, monthly, and a positive limit", () => {
        const s = check("SarohMandate_values");
        expect(s).toContain(`"currency" = 'INR'`);
        expect(s).toContain(`"frequency" = 'MONTHLY'`);
        expect(s).toContain(`"maxAmountPaise" > 0`);
    });
});

describe("billChargeKey", () => {
    it("keys a bill's attempt sb_<billId>_<attempt>", () => {
        expect(billChargeKey("bill1", 1)).toBe("sb_bill1_1");
        expect(billChargeKey("bill1", 12)).toBe("sb_bill1_12");
    });

    it.each([0, -1, 1.5, Number.NaN])("refuses attempt %p", (attempt) => {
        expect(() => billChargeKey("bill1", attempt)).toThrow();
    });

    it("refuses an empty bill id", () => {
        expect(() => billChargeKey("", 1)).toThrow();
    });
});
