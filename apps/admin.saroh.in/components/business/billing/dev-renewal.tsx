"use client";

import { DateInput } from "@saroh/ui/date-picker";
import { Input } from "@saroh/ui/input";
import { Label } from "@saroh/ui/label";
import { useId, useState } from "react";

import type { DevRenewalStep } from "@/lib/dev-renewal-actions";
import { runDevRenewalAction } from "@/lib/dev-renewal-actions";

import { OperatorDialog } from "../../operator-dialog";
import { selectClass } from "../offer-parts";

const STEPS: { value: "" | DevRenewalStep; label: string }[] = [
    { value: "", label: "All" },
    { value: "SWEEP", label: "Freeze the bill" },
    { value: "CHARGE", label: "Charge" },
    { value: "LAPSE", label: "Lapse" },
];

/** The date and time picked, as an instant in the browser's zone; none when no date. */
export function asOfFrom(day?: string, time?: string): string | undefined {
    if (!day) return undefined;
    const at = new Date(`${day}T${time?.length ? time : "00:00"}`);
    return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

/**
 * Run renewal now (dev), billing map U13: one business's renewal as the job
 * would run it, against Razorpay test mode. Rendered only when the API
 * says its dev tools are on (never in production, where the route 404s).
 * The run's answer stays beside the button.
 */
export function DevRenewal({ organizationId }: { organizationId: string }) {
    const id = useId();
    const [said, setSaid] = useState<string | null>(null);
    return (
        <div className="flex flex-wrap items-center gap-3" data-dev-renewal>
            <OperatorDialog
                trigger="Run renewal now (dev)"
                title="Run renewal now (dev)"
                effect="Development only. Runs this business's renewal as the job would, against Razorpay test mode."
                submitLabel="Run it"
                fields={
                    <div className="grid gap-3">
                        <div className="grid gap-1.5">
                            <Label htmlFor={`${id}-step`}>Step</Label>
                            <select
                                id={`${id}-step`}
                                name="step"
                                className={selectClass}
                                defaultValue=""
                            >
                                {STEPS.map((s) => (
                                    <option key={s.value} value={s.value}>
                                        {s.label}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div className="grid gap-1.5">
                            <Label htmlFor={`${id}-day`}>
                                As if it were (optional)
                            </Label>
                            <div className="flex gap-2">
                                <DateInput
                                    id={`${id}-day`}
                                    name="day"
                                    className="w-full"
                                    clearable
                                    placeholder="Now"
                                />
                                <Input
                                    type="time"
                                    name="time"
                                    aria-label="Time"
                                    className="w-32"
                                />
                            </div>
                        </div>
                    </div>
                }
                onSubmit={async ({ reason, values }) => {
                    const step = values.step as DevRenewalStep | "";
                    const result = await runDevRenewalAction({
                        organizationId,
                        reason,
                        ...(step ? { step } : {}),
                        ...(asOfFrom(values.day, values.time)
                            ? { asOf: asOfFrom(values.day, values.time) }
                            : {}),
                    });
                    if (result.ok) setSaid(result.data.message);
                    return result;
                }}
            />
            {said && (
                <span className="text-sm text-muted-foreground" role="status">
                    {said}
                </span>
            )}
        </div>
    );
}
