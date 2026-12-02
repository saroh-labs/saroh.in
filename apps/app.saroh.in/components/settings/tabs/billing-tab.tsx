"use client";

import { Button } from "@saroh/ui/button";
import { FailedState, PermissionDeniedState } from "@saroh/ui/data-state";
import { PartialRead } from "@saroh/ui/failed-read";
import { IntentLink } from "@saroh/ui/intent-link";
import { useState } from "react";

import {
    NOTHING_CHANGED,
    couldntLoad,
    nothingChanged,
    planLabel,
} from "@saroh/ui/lib/state-copy";

import { AutopayRow } from "@/components/billing/autopay-row";
import { NextBillCard } from "@/components/billing/next-bill";
import { PaidSheet, PaySheet } from "@/components/billing/pay-sheet";

import { SettingsLoading } from "@/components/settings/page/settings-loading";
import {
    SettingsPanel,
    SettingsPanelHeader,
} from "@/components/settings/page/settings-panel";
import { AddonsCard } from "@/components/settings/plan-billing/addons-card";
import { AskAiUsageRow } from "@/components/settings/plan-billing/ask-ai-usage-row";
import { BillingProfilePanel } from "@/components/settings/plan-billing/billing-profile-panel";
import { CurrentPlanCard } from "@/components/settings/plan-billing/current-plan-card";
import { FreeNote } from "@/components/settings/plan-billing/free-note";
import { HowBillingWorks } from "@/components/settings/plan-billing/how-billing-works";
import { OldPlanLink } from "@/components/settings/plan-billing/old-plan-link";
import { RefreshButton } from "@/components/settings/plan-billing/refresh-button";
import { SarohInvoices } from "@/components/settings/plan-billing/saroh-invoices";
import { PLANS_HREF, card } from "@/components/settings/plan-billing/styles";
import { YourPlan } from "@/components/settings/plan-billing/your-plan";
import { ReadOnlyNote } from "@/components/shared/states/read-only-note";
import { whoCanChange } from "@/components/shared/states/who-can-change";
import type { BillingScreen, TokenScreen } from "@/lib/saroh-billing/queries";
import { useBillingScreen } from "@/lib/saroh-billing/use-billing";

import { Drawn } from "./drawn";

const TITLE = "Plan and billing";

/** Plan and billing's loader: `loading.tsx` draws the same pieces. */
function BillingLoading() {
    return <SettingsLoading title={TITLE} rows={4} />;
}

/**
 * Settings › Plan and billing on React Query (DEC-259): the status line,
 * the plan it is on, who Saroh bills (the owner's alone), add-ons and
 * Saroh's invoices, worked out on the server (`screen-service.ts`). A
 * change here (cancel, add-on, billing profile, a payment confirmed) calls
 * `afterSettingsSave()`, which reads this tab and the shell again.
 */
export function BillingContainer() {
    return (
        <Drawn
            query={useBillingScreen()}
            section="billing"
            loading={<BillingLoading />}
        >
            {(b) => <BillingView screen={b} />}
        </Drawn>
    );
}

/** The tab as read: props in, nothing fetched. */
export function BillingView({ screen: b }: { screen: BillingScreen }) {
    const header = <SettingsPanelHeader title={TITLE} holdsData={false} />;
    if (b.kind === "free") {
        return (
            <SettingsPanel header={header}>
                <FreeNote />
            </SettingsPanel>
        );
    }
    if (b.kind === "denied") {
        return (
            <SettingsPanel header={header}>
                <PermissionDeniedState {...whoCanChange({ thing: TITLE })} />
            </SettingsPanel>
        );
    }
    const { canChange } = b;
    if (b.tokens) return <TokenBillingView screen={b} tokens={b.tokens} />;
    return (
        <SettingsPanel header={header}>
            <OldPlanLink />
            <div className="grid gap-4">
                {b.partial ? (
                    <PartialRead things={b.partial} so={NOTHING_CHANGED} />
                ) : null}
                {canChange ? null : (
                    <ReadOnlyNote className="mb-0" ownerOnly>
                        Your role can read the plan but not change it.
                    </ReadOnlyNote>
                )}
                <YourPlan {...b.plan} canChange={canChange} />
                {b.card ? (
                    <CurrentPlanCard
                        row={b.card.row}
                        coming={b.coming}
                        canChange={canChange}
                    />
                ) : canChange ? (
                    // A plan from before the catalogue: the way to the plans.
                    <p>
                        <Button asChild variant="outline">
                            <IntentLink href={PLANS_HREF}>
                                {planLabel()}
                            </IntentLink>
                        </Button>
                    </p>
                ) : null}
                {b.askAi ? (
                    <AskAiUsageRow
                        used={b.askAi.used}
                        limit={b.askAi.limit}
                        canOpen={b.canOpenAskAi}
                    />
                ) : null}
                {b.billedTo !== undefined ? (
                    <BillingProfilePanel view={b.billedTo} />
                ) : null}
                <HowBillingWorks
                    notes={b.notes}
                    yearly={b.yearly}
                    charges={b.charges}
                    canChange={canChange}
                />
                {b.addons ? (
                    <AddonsCard
                        rows={b.addons.rows}
                        sum={b.addons.sum}
                        canChange={b.addons.canChange}
                    />
                ) : null}
                <SarohInvoices invoices={b.invoices} />
            </div>
        </SettingsPanel>
    );
}

type PlanScreen = Extract<BillingScreen, { kind: "plan" }>;

/**
 * Plan and billing on Saroh's own bills (billing map U11, board 1): the one
 * message, the plan card, the next bill line by line (two for a yearly plan
 * with packs) with Pay now while one is open, the Autopay row, who Saroh
 * bills, packs, invoices, and How billing works. A Member reads the plan
 * name and limits only: no bill, no autopay, no invoices.
 */
function TokenBillingView({
    screen: b,
    tokens: t,
}: {
    screen: PlanScreen;
    tokens: TokenScreen;
}) {
    const header = <SettingsPanelHeader title={TITLE} holdsData={false} />;
    // Board 6 frame 4: said here, as the paid bill's own sheet leaves with it.
    const [paid, setPaid] = useState<string | null>(null);
    if (t.member) {
        return (
            <SettingsPanel header={header}>
                <div className="grid gap-4">
                    <ReadOnlyNote className="mb-0" ownerOnly>
                        Your role can read the plan but not change it.
                    </ReadOnlyNote>
                    <YourPlan {...b.plan} canChange={false} />
                    {b.card ? (
                        <CurrentPlanCard
                            row={b.card.row}
                            coming={null}
                            canChange={false}
                            priced={false}
                        />
                    ) : null}
                </div>
            </SettingsPanel>
        );
    }
    return (
        <SettingsPanel header={header}>
            <div className="grid gap-4">
                {b.partial ? (
                    <PartialRead things={b.partial} so={NOTHING_CHANGED} />
                ) : null}
                <YourPlan {...b.plan} canChange />
                {b.card ? (
                    <CurrentPlanCard
                        row={b.card.row}
                        coming={b.coming}
                        canChange
                    />
                ) : null}
                {t.read ? null : (
                    <FailedState
                        size="panel"
                        title={couldntLoad("your billing")}
                        description={nothingChanged("Your plan is as it was.")}
                        action={<RefreshButton />}
                        className={card}
                    />
                )}
                {t.blocks.map((block) => (
                    <NextBillCard
                        key={block.label}
                        block={block}
                        action={
                            t.pay?.stream === block.stream ? (
                                <PaySheet
                                    sheet={t.pay}
                                    hasPhone={t.hasPhone}
                                    phoneProfileId={t.phoneProfileId}
                                    onPaidSettingUp={setPaid}
                                />
                            ) : undefined
                        }
                    />
                ))}
                {paid ? (
                    <PaidSheet title={paid} onClose={() => setPaid(null)} />
                ) : null}
                {t.autopay ? <AutopayRow row={t.autopay} canChange /> : null}
                {b.askAi ? (
                    <AskAiUsageRow
                        used={b.askAi.used}
                        limit={b.askAi.limit}
                        canOpen={b.canOpenAskAi}
                    />
                ) : null}
                {b.billedTo !== undefined ? (
                    <BillingProfilePanel view={b.billedTo} />
                ) : null}
                {b.addons ? (
                    <AddonsCard
                        rows={b.addons.rows}
                        sum={b.addons.sum}
                        canChange={b.addons.canChange}
                    />
                ) : null}
                <SarohInvoices invoices={b.invoices} tokens />
                <HowBillingWorks
                    notes={b.notes}
                    yearly={b.yearly}
                    charges={b.charges}
                    canChange
                    path="tokens"
                />
            </div>
        </SettingsPanel>
    );
}
