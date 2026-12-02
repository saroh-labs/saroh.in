import type {
    ActionState,
    BillingActionPage,
    EventFilter,
    ProviderEventPage,
} from "./billing-action-words";
import type {
    BillingCounts,
    GstinFilter,
    InvoiceStatus,
    SarohInvoicePage,
    SarohSubscriptionDetail,
    SarohSubscriptionPage,
    SubscriptionStatus,
    SubscriptionView,
} from "./billing-words";
import { adminFetch, getJson } from "./control-plane";
import type { BillingHistoryPage, HistoryShow } from "./subscription-sheet";
import type { AdminTokenBilling } from "./token-billing-words";

/**
 * Admin › Billing's reads (DEC-179). Server-only: each forwards the
 * operator's session to `/admin/billing/*`, where the API decides, with
 * `saroh-billing:read`, whether they may see it. `null` is the API's
 * refusal (401/403); a throw is an outage.
 */

function query(params: Record<string, string | number | undefined>): string {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== "") search.set(key, String(value));
    }
    return search.size > 0 ? `?${search.toString()}` : "";
}

export function listSarohInvoices(filters: {
    month?: string;
    q?: string;
    gstin?: GstinFilter;
    status?: InvoiceStatus;
    page?: number;
}): Promise<SarohInvoicePage | null> {
    return getJson<SarohInvoicePage>(`/billing/invoices${query(filters)}`);
}

export function listSarohSubscriptions(filters: {
    q?: string;
    status?: SubscriptionStatus;
    plan?: string;
    view?: SubscriptionView;
    page?: number;
}): Promise<SarohSubscriptionPage | null> {
    return getJson<SarohSubscriptionPage>(
        `/billing/subscriptions${query(filters)}`,
    );
}

/** Each Billing tab's count, for the tabs (R25). */
export function getBillingCounts(): Promise<BillingCounts | null> {
    return getJson<BillingCounts>("/billing/counts");
}

export function getSarohSubscription(
    subscriptionId: string,
): Promise<SarohSubscriptionDetail | null> {
    return getJson<SarohSubscriptionDetail>(
        `/billing/subscriptions/${encodeURIComponent(subscriptionId)}`,
    );
}

/**
 * One subscription for the list's sheet, or why there is none: refused
 * (401/403), not found (404: a wrong or removed id), or the read failed.
 */
export async function readSarohSubscription(subscriptionId: string): Promise<{
    detail: SarohSubscriptionDetail | null;
    failed?: "error" | "refused" | "not-found";
}> {
    try {
        const res = await adminFetch(
            `/billing/subscriptions/${encodeURIComponent(subscriptionId)}`,
        );
        if (res.status === 401 || res.status === 403) {
            return { detail: null, failed: "refused" };
        }
        if (res.status === 404) return { detail: null, failed: "not-found" };
        if (!res.ok) return { detail: null, failed: "error" };
        return { detail: (await res.json()) as SarohSubscriptionDetail };
    } catch {
        return { detail: null, failed: "error" };
    }
}

/**
 * One subscription's history (admin plan U15): provider events, invoices,
 * billing emails and staff actions, newest first, a page at a time.
 */
export function getSubscriptionHistory(
    subscriptionId: string,
    filters: { show?: HistoryShow; page?: number },
): Promise<BillingHistoryPage | null> {
    return getJson<BillingHistoryPage>(
        `/billing/subscriptions/${encodeURIComponent(subscriptionId)}/history${query(
            {
                show: filters.show === "everything" ? undefined : filters.show,
                page:
                    filters.page && filters.page > 1 ? filters.page : undefined,
            },
        )}`,
    );
}

/** The month's CSV, as the API sent it (the caller passes it on). */
export function fetchInvoicesExport(filters: {
    month: string;
    q?: string;
    gstin?: GstinFilter;
    status?: InvoiceStatus;
}): Promise<Response> {
    return adminFetch(`/billing/invoices/export${query(filters)}`);
}

/** The month's referrals and managers CSV (#1189), as the API sent it. */
export function fetchAttributionExport(month: string): Promise<Response> {
    return adminFetch(
        `/billing/invoices/attribution-export${query({ month })}`,
    );
}

/** Billing › Needs action (DEC-166): open or resolved, a page. */
export function listBillingActions(filters: {
    state?: ActionState;
    q?: string;
    page?: number;
}): Promise<BillingActionPage | null> {
    return getJson<BillingActionPage>(`/billing/actions${query(filters)}`);
}

/** Billing › Provider events (DEC-166). */
export function listProviderEvents(filters: {
    filter?: EventFilter;
    q?: string;
    page?: number;
}): Promise<ProviderEventPage | null> {
    return getJson<ProviderEventPage>(`/billing/events${query(filters)}`);
}

/** One invoice's PDF, as the API sent it. */
export function fetchInvoicePdf(invoiceId: string): Promise<Response> {
    return adminFetch(`/billing/invoices/${encodeURIComponent(invoiceId)}/pdf`);
}

/**
 * A business's Saroh billing on tokens (billing map U10, board 8): `null`
 * is the API's refusal (no `saroh-billing:read`); a throw is an outage.
 */
export function getTokenBilling(
    organizationId: string,
): Promise<AdminTokenBilling | null> {
    return getJson<AdminTokenBilling>(
        `/billing/organizations/${encodeURIComponent(organizationId)}/tokens`,
    );
}
