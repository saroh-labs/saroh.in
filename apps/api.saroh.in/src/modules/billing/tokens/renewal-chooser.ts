/**
 * `chooseRenewalCollection` with what it needs read (billing map U8): the
 * business's tokens and the charges flag, on the caller's transaction.
 * The freeze, a pending change's re-freeze and U9's `token.confirmed`
 * re-freeze pass the result to `freezeBillInTx` / `refreezeOpenBillsInTx`.
 */
import type { Prisma } from "@saroh/database";
import { onTransaction } from "@saroh/database";

import { FeatureFlagService } from "../../feature-flags/feature-flags.service";
import { FlagKey } from "../../feature-flags/flags";
import { istStartOf } from "../bill-dates";
import { autopayState } from "./autopay-state";
import type { ChooseCollection, CollectionChoice } from "./bills";
import { chooseRenewalCollection } from "./renewal-collection";
import { currentTokenInTx } from "./tokens";
import type { PayLinkReason } from "./values";

type Tx = Prisma.TransactionClient;

/**
 * A bill to pay that a re-freeze keeps as it is: one autopay already
 * failed or a dispute was lost, the kill switch put it there ("never back
 * to AUTOPAY"), or its renewal has come.
 */
const STAYS_BY_LINK: ReadonlySet<string> = new Set<PayLinkReason>([
    "FAILED",
    "NOTICE_FAILED",
    "DISPUTE_LOST",
    "KILL_SWITCH",
]);

/** `SAROH_BILLING_TOKEN_CHARGES` for the business, read on `tx`. */
export function tokenChargesOn(
    tx: Tx,
    organizationId: string,
    flags: Pick<FeatureFlagService, "isEnabled"> = new FeatureFlagService(),
): Promise<boolean> {
    return onTransaction(tx, () =>
        flags.isEnabled(FlagKey.SAROH_BILLING_TOKEN_CHARGES, organizationId),
    );
}

/** The renewal chooser for one business, its token and flag read now. */
export async function renewalChooserInTx(
    tx: Tx,
    organizationId: string,
    now: Date,
    flags?: Pick<FeatureFlagService, "isEnabled">,
): Promise<ChooseCollection> {
    const [{ current, pending }, chargesOn, open] = await Promise.all([
        currentTokenInTx(tx, organizationId),
        tokenChargesOn(tx, organizationId, flags),
        tx.sarohBill.findMany({
            where: { organizationId, status: "OPEN", kind: "RENEWAL" },
        }),
    ]);
    return (bill) => {
        const renewalAt = istStartOf(bill.period.cycleStart);
        const old = open.find(
            (b) =>
                b.stream === bill.stream &&
                b.cycleStart.toISOString().slice(0, 10) ===
                    bill.period.cycleStart,
        );
        if (
            old?.collectBy === "PAY_LINK" &&
            ((old.payLinkReason && STAYS_BY_LINK.has(old.payLinkReason)) ||
                (old.payBy && now >= old.payBy))
        ) {
            const kept: CollectionChoice = {
                collectBy: old.collectBy,
                payLinkReason: old.payLinkReason as PayLinkReason | null,
                payBy: old.payBy,
                dueAt: old.dueAt,
            };
            return kept;
        }
        return chooseRenewalCollection({
            bill,
            autopay: autopayState({
                current,
                setup: pending,
                nextBillTotalPaise: bill.totals.totalPaise,
                renewalAt,
            }),
            chargesOn,
            currentMandateId: current?.id ?? null,
            renewalAt,
        });
    };
}
