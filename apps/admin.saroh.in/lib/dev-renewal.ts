import { adminFetch } from "./control-plane";

/**
 * Whether the API runs billing's dev tools (billing map U13): the route
 * exists only with `SAROH_BILLING_DEV_TOOLS=on` (a 404 otherwise, as in
 * production) and says true only with a Razorpay test key.
 */
export async function readDevTools(): Promise<boolean> {
    try {
        const res = await adminFetch("/dev/billing/tools");
        if (!res.ok) return false;
        const body = (await res.json()) as { devTools?: unknown };
        return body.devTools === true;
    } catch {
        return false;
    }
}
