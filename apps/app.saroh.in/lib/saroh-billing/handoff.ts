import type { CheckoutHandoff } from "./plan-view";

/**
 * The API's checkout handoff (DEC-093), checked field by field before the
 * browser opens Razorpay's window with it: a public key, one subscription
 * or order id, and the owner's details. Anything else reads as none, and
 * the payment page's link is used instead.
 */
const ID = /^[A-Za-z0-9_]{1,64}$/;

const text = (v: unknown, max: number): string | null =>
    typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

const NOTE_KEY = /^[a-z_]{1,32}$/;

/** At most 15 short notes, as Razorpay keeps them. */
function cleanNotes(value: unknown): Record<string, string> {
    if (!value || typeof value !== "object") return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (Object.keys(out).length >= 15) break;
        const t = text(v, 250);
        if (NOTE_KEY.test(k) && t) out[k] = t;
    }
    return out;
}

export function cleanHandoff(value: unknown): CheckoutHandoff | null {
    if (!value || typeof value !== "object") return null;
    const v = value as Record<string, unknown>;
    const keyId = text(v.keyId, 64);
    const subscriptionId = text(v.subscriptionId, 64);
    const orderId = text(v.orderId, 64);
    if (!keyId || !ID.test(keyId)) return null;
    if (subscriptionId ? !ID.test(subscriptionId) : !orderId) return null;
    if (orderId && !ID.test(orderId)) return null;
    if (v.provider !== "RAZORPAY") return null;
    const amount =
        typeof v.amountPaise === "number" &&
        Number.isSafeInteger(v.amountPaise) &&
        v.amountPaise > 0
            ? v.amountPaise
            : null;
    const prefill = (v.prefill ?? {}) as Record<string, unknown>;
    const customerId = text(v.customerId, 64);
    return {
        provider: "RAZORPAY",
        keyId,
        subscriptionId,
        orderId: subscriptionId ? null : orderId,
        amountPaise: subscriptionId ? null : amount,
        currency: text(v.currency, 3) ?? "INR",
        prefill: {
            name: text(prefill.name, 120),
            email: text(prefill.email, 254),
            contact: text(prefill.contact, 20),
        },
        customerId:
            !subscriptionId && customerId && ID.test(customerId)
                ? customerId
                : null,
        notes: cleanNotes(v.notes),
        // An autopay setup's order (U7); never a subscription's window.
        ...(!subscriptionId && v.recurring === true ? { recurring: true } : {}),
    };
}

const RETURN_SHAPES = {
    razorpay_order_id: /^order_[A-Za-z0-9]{1,40}$/,
    razorpay_payment_id: /^pay_[A-Za-z0-9]{1,40}$/,
    razorpay_signature: /^[a-f0-9]{64}$/i,
} as const;

/** Razorpay's return, field by field; anything else is left out (actions take any input). */
export function windowReturnOf(value: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (!value || typeof value !== "object") return out;
    const v = value as Record<string, unknown>;
    for (const [key, shape] of Object.entries(RETURN_SHAPES)) {
        const given = v[key];
        if (typeof given === "string" && shape.test(given)) out[key] = given;
    }
    return out;
}
