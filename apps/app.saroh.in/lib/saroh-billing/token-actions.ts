"use server";

import { forgetGateAfter } from "@/lib/access/gate-memo";
import type { ApiFailure } from "@/lib/api/failure";
import { toFailure } from "@/lib/api/failure";
import { apiFetch, orgBase } from "@/lib/api/http";

import { cleanHandoff } from "./handoff";
import type { CheckoutHandoff } from "./plan-view";

/**
 * Saroh's own bills' writes (billing map U8, U16, U11): Pay now on a bill
 * to pay (alone, or with autopay set up in the same payment), Turn off
 * autopay, and Set up autopay with nothing owed. Only ids and a method go
 * to the API, never an amount: what is paid is the frozen bill's. Actions
 * take any input, so each is checked again here.
 */

/** A refusal, with the API's reason (a 409's `details.reason`). */
export type BillFailure = ApiFailure & { reason?: string };

type Result<T> = { ok: true; data: T } | BillFailure;

const BILL_ID = /^c[a-z0-9]{20,32}$/;
const PAY_FAILED =
    "We couldn't start the payment. Nothing was charged. Try again.";
const OFF_FAILED = "Autopay couldn't be turned off just now. Try again.";
const SET_UP_FAILED =
    "Autopay couldn't be set up just now. Nothing was charged. Try again.";

function reasonOf(body: unknown): string | undefined {
    const b = (body ?? {}) as { details?: unknown; error?: unknown };
    const inner =
        b.error && typeof b.error === "object"
            ? (b.error as { details?: unknown }).details
            : undefined;
    const d = (inner ?? b.details) as { reason?: unknown } | undefined;
    return typeof d?.reason === "string" ? d.reason.slice(0, 64) : undefined;
}

async function send<T>(
    path: string,
    fallback: string,
    body: unknown,
): Promise<Result<T>> {
    const base = await orgBase();
    if (!base) return { ok: false, error: fallback };
    const res = await apiFetch(`${base}${path}`, {
        method: "POST",
        body: JSON.stringify(body),
    });
    const read: unknown = await res.json().catch(() => null);
    if (res.ok && read) return { ok: true, data: read as T };
    // A server failure's words are generic: say ours instead.
    const said = res.status >= 500 ? null : read;
    const reason = reasonOf(said);
    return { ...toFailure(said, fallback), ...(reason ? { reason } : {}) };
}

function method(value: unknown): "UPI" | "CARD" | null {
    return value === "UPI" || value === "CARD" ? value : null;
}

/**
 * Pay now on a bill to pay: the window's handoff for its order. With
 * `setUpAutopay` and a method, the payment also sets up autopay (an India
 * monthly bill within the top step; the API refuses anything else with a
 * reason, and the sheet offers plain Pay).
 */
export async function payBillAction(
    billId: unknown,
    input?: unknown,
): Promise<Result<CheckoutHandoff>> {
    if (typeof billId !== "string" || !BILL_ID.test(billId)) {
        return { ok: false, error: PAY_FAILED };
    }
    const raw = (input ?? {}) as Record<string, unknown>;
    const m = method(raw.method);
    const body =
        raw.setUpAutopay === true && m ? { setUpAutopay: true, method: m } : {};
    const res = await send<unknown>(
        `/billing/bills/${encodeURIComponent(billId)}/pay`,
        PAY_FAILED,
        body,
    );
    if (!res.ok) return res;
    const handoff = cleanHandoff(res.data);
    return handoff
        ? { ok: true, data: handoff }
        : { ok: false, error: PAY_FAILED };
}

/** Turn off autopay: the plan stays; the next bills come by email. */
export async function turnOffAutopayAction(): Promise<Result<{ ok: true }>> {
    return forgetGateAfter(
        await send<{ ok: true }>("/billing/autopay/off", OFF_FAILED, {}),
    );
}

/**
 * Set up autopay with nothing owed (U16, R27): the window that approves
 * it, and the one line the page says.
 */
export async function setUpAutopayAction(
    chosen: unknown,
): Promise<Result<{ handoff: CheckoutHandoff; message: string }>> {
    const m = method(chosen);
    if (!m) return { ok: false, error: SET_UP_FAILED };
    const res = await send<{ handoff?: unknown; message?: unknown }>(
        "/billing/autopay/set-up",
        SET_UP_FAILED,
        { method: m },
    );
    if (!res.ok) return res;
    const handoff = cleanHandoff(res.data.handoff);
    if (!handoff) return { ok: false, error: SET_UP_FAILED };
    return {
        ok: true,
        data: {
            handoff,
            message:
                typeof res.data.message === "string" ? res.data.message : "",
        },
    };
}
