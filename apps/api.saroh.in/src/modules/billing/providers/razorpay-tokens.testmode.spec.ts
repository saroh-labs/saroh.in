// U15 (billing map): the Razorpay TEST-MODE spike, run by hand one step at a
// time with `pnpm --filter @saroh/api test:testmode` and `U15_STEP=<step>`.
// U13 adds its cases T1-T9 by `U13_CASE=<T#>`: most are a U15 step under the
// suite's name (`U13_CASES`); T6-T8 are its own. T3 runs only with
// `U13_UPI=on` (UPI Autopay enabled in Test), else it is a recorded skip.
// Never in the unit or integration suites (their configs ignore
// `*.testmode.spec.ts`).
//
// The guard: the spike is skipped, before any call, unless
// SAROH_RAZORPAY_TEST_KEY_ID starts `rzp_test_`, its secret is set and
// U15_STEP names a step below. Its only keys are that `_TEST_` pair (from the
// environment or `.env.local`); the platform key SAROH_RAZORPAY_KEY_ID is
// never read. Output masks ids (last 4) and never prints a key, VPA or phone.
// Amounts are the sample figures only. Only T8 reads the local webhook
// inbox; nothing writes to a database.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { Logger } from "@nestjs/common";
import { parse } from "dotenv";

import { safeDisplayHint } from "../../payments/mandate-rules";
import type { ProviderCredentials } from "../../payments/providers/provider.port";
import {
    MandateCallError,
    PRE_DEBIT_LEAD_HOURS,
} from "../../payments/providers/provider.port";
import { RazorpayMandates } from "../../payments/providers/razorpay-mandates";
import { paymentPayload, signedFakeWebhook } from "../tokens/fake-webhooks";
import { billChargeKey } from "../tokens/values";
import type { TokenMethod } from "./billing-provider.port";
import { BillingProviderError } from "./billing-provider.port";
import {
    SarohRazorpayTokens,
    TOKEN_LIFETIME_YEARS,
    TOKEN_NOTICE_MODE,
} from "./razorpay-tokens";
import { redact, requireTestModeKeys } from "./testmode-guard";

// Read lazily by the mock below (jest allows `mock`-prefixed names).
let mockTestKeys: ProviderCredentials | null = null;
jest.mock("./platform-secrets", () => ({
    ...jest.requireActual<object>("./platform-secrets"),
    // The adapter's keys are the `_TEST_` pair, so a live key in the
    // environment can never be used.
    platformRazorpayCredentials: (): ProviderCredentials => {
        if (!mockTestKeys) throw new Error("u15: the test keys are not set");
        return mockTestKeys;
    },
}));

type Base =
    | "setup"
    | "debit-none"
    | "debit-order"
    | "retries"
    | "restart"
    | "above-max"
    | "setup-above-max"
    | "cancel"
    | "renewal-1"
    | "renewal-2"
    // U13's own cases.
    | "usd-order"
    | "wrong-secret"
    | "test-webhook";
type Notice = "ORDER" | "NONE";

/** Every `U15_STEP`, with the Checks row it records. UPI rows are `-U`. */
export const U15_STEPS: Readonly<
    Record<string, { base: Base; method: TokenMethod; row: string }>
> = {
    "setup-card": { base: "setup", method: "CARD", row: "S1/S2" },
    "debit-1-none": { base: "debit-none", method: "CARD", row: "S3" },
    "debit-1-order": { base: "debit-order", method: "CARD", row: "S4" },
    "retries-card": { base: "retries", method: "CARD", row: "S6" },
    restart: { base: "restart", method: "CARD", row: "S7" },
    "above-max": { base: "above-max", method: "CARD", row: "S8" },
    "setup-above-max": { base: "setup-above-max", method: "CARD", row: "S9" },
    cancel: { base: "cancel", method: "CARD", row: "S10" },
    "renewal-1": { base: "renewal-1", method: "CARD", row: "G1" },
    "renewal-2": { base: "renewal-2", method: "CARD", row: "G2" },
    "setup-upi": { base: "setup", method: "UPI", row: "S1-U" },
    "debit-1-none-upi": { base: "debit-none", method: "UPI", row: "S3-U" },
    "debit-1-order-upi": { base: "debit-order", method: "UPI", row: "S4-U" },
    "retries-upi": { base: "retries", method: "UPI", row: "S6-U" },
    "restart-upi": { base: "restart", method: "UPI", row: "S7-U" },
    "renewal-1-upi": { base: "renewal-1", method: "UPI", row: "G1-U" },
    "renewal-2-upi": { base: "renewal-2", method: "UPI", row: "G2-U" },
};

/** U13's cases: a U15 step under the suite's name, or one of its own. */
export const U13_CASES: Readonly<
    Record<string, { step: string } | { base: Base; upi?: true }>
> = {
    T1: { step: "setup-card" },
    T2: { step: "renewal-1" },
    T3: { step: "setup-upi" },
    "T3-RENEWAL": { step: "renewal-1-upi" },
    T4: { step: "above-max" },
    T5: { step: "cancel" },
    T6: { base: "usd-order" },
    T7: { base: "wrong-secret" },
    T8: { base: "test-webhook" },
    T9: { step: "restart" },
};

export interface SpikeConfig {
    credentials: ProviderCredentials;
    step: string;
    base: Base;
    method: TokenMethod;
    row: string;
    /** The mode S5 chose, for G1, G2, S6 and S7 (`U15_NOTICE`). */
    notice: Notice;
    /** The local API the webhook cases post to (`U13_API_URL`). */
    apiUrl: string;
    /** Why a U13 case is skipped (T3 without UPI Autopay). */
    skip?: string;
}

/** The guard: the spike's config, or null (skip, no call made). */
export function spikeConfig(
    env: Record<string, string | undefined>,
): SpikeConfig | null {
    let credentials: ProviderCredentials;
    try {
        const { keyId, keySecret } = requireTestModeKeys(env);
        credentials = { keyId, keySecret };
    } catch {
        return null;
    }
    const u13 = env.U13_CASE?.trim().toUpperCase() ?? "";
    const apiUrl = env.U13_API_URL?.trim() || "https://api.saroh.localhost";
    let skip: string | undefined;
    let step = env.U15_STEP?.trim() ?? "";
    if (u13) {
        if (!Object.hasOwn(U13_CASES, u13)) return null;
        const c = U13_CASES[u13];
        if (!("step" in c)) {
            return {
                credentials,
                step: u13,
                base: c.base,
                method: "CARD",
                row: u13,
                notice: TOKEN_NOTICE_MODE.CARD,
                apiUrl,
            };
        }
        step = c.step;
        if (u13.startsWith("T3") && env.U13_UPI?.trim() !== "on") {
            skip = "UPI Autopay not enabled";
        }
    }
    if (!Object.hasOwn(U15_STEPS, step)) return null;
    const { base, method } = U15_STEPS[step];
    const row = u13 ? `${u13} (${U15_STEPS[step].row})` : U15_STEPS[step].row;
    const asked = env.U15_NOTICE?.trim().toUpperCase();
    const notice: Notice =
        asked === "ORDER" || asked === "NONE"
            ? asked
            : TOKEN_NOTICE_MODE[method];
    return { credentials, step, base, method, row, notice, apiUrl, skip };
}

/** An id as the spike prints it: its last four only. */
export function mask(id: string | null | undefined): string {
    return id ? `…${id.slice(-4)}` : "none";
}

const IST_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Whether `now` is (in India) the last day of a monthly cycle anchored at `anchor`. */
export function isCycleLastDay(anchor: Date, now: Date): boolean {
    const a = new Date(anchor.getTime() + IST_MS);
    const tomorrow = new Date(now.getTime() + IST_MS + DAY_MS);
    const daysInMonth = new Date(
        Date.UTC(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, 0),
    ).getUTCDate();
    return tomorrow.getUTCDate() === Math.min(a.getUTCDate(), daysInMonth);
}

const TEST_NAMES = [
    "SAROH_RAZORPAY_TEST_KEY_ID",
    "SAROH_RAZORPAY_TEST_KEY_SECRET",
    "SAROH_RAZORPAY_TEST_WEBHOOK_SECRET",
] as const;

/** Only the `_TEST_` names leave `.env.local`; nothing else is read from it. */
function envLocal(): Record<string, string> {
    const file = join(__dirname, "../../../../.env.local");
    if (!existsSync(file)) return {};
    const all = parse(readFileSync(file));
    return Object.fromEntries(
        TEST_NAMES.filter((n) => all[n]).map((n) => [n, all[n]]),
    );
}

const fromShell = globalThis.process.env;
const config = spikeConfig({
    ...envLocal(),
    ...Object.fromEntries(
        [
            ...TEST_NAMES,
            "U15_STEP",
            "U15_NOTICE",
            "U13_CASE",
            "U13_UPI",
            "U13_API_URL",
        ]
            .filter((n) => fromShell[n] !== undefined)
            .map((n) => [n, fromShell[n]]),
    ),
});

// ---------------------------------------------------------------- the run

const FIRST_PAISE = 9_824;
const MAX_PAISE = 20_000;
const ABOVE_MAX_PAISE = 20_100;
const SETUP_ABOVE_MAX_PAISE = 24_000;
const ORG = "u15-testmode";
// A sample contact Razorpay needs for card autopay; never printed.
const CONTACT = "9000090000";
const STATE_DIR = join(homedir(), ".saroh-testmode");
const STATE_FILE = join(STATE_DIR, "u15-state.json");

interface TokenState {
    customerId: string;
    setupOrderId: string;
    tokenId: string | null;
    startAt: string;
}
interface DebitState {
    billId: string;
    orderId: string;
    notice: Notice;
    amountPaise: number;
    debitAfter: string;
}
interface State {
    customers: Record<string, string>;
    tokens: Record<string, TokenState>;
    debits: Record<string, DebitState>;
    oneTime: Record<string, string>;
}

function loadState(): State {
    const empty = { customers: {}, tokens: {}, debits: {}, oneTime: {} };
    if (!existsSync(STATE_FILE)) return empty;
    return {
        ...empty,
        ...(JSON.parse(readFileSync(STATE_FILE, "utf8")) as State),
    };
}

function saveState(state: State): void {
    mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, {
        mode: 0o600,
    });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(
    read: () => Promise<T>,
    done: (v: T) => boolean,
    forMs: number,
): Promise<T> {
    const until = Date.now() + forMs;
    let v = await read();
    while (!done(v) && Date.now() < until) {
        await sleep(10_000);
        v = await read();
    }
    return v;
}

/** A refusal in the words the note records: kind, status and reason code. */
function outcome(err: unknown): string {
    if (err instanceof MandateCallError) {
        return `${err.outcome}: ${err.message}${err.reason ? ` [reason ${err.reason}]` : ""}`;
    }
    if (err instanceof BillingProviderError) {
        const above =
            "aboveLimit" in err && err.aboveLimit ? " [aboveLimit]" : "";
        return `${err.kind}: ${err.message}${above}`;
    }
    return `error: ${JSON.stringify(redact(err))}`;
}

async function runStep(c: SpikeConfig): Promise<void> {
    // The adapters' own log lines carry full order ids; the spike prints masked ones.
    Logger.overrideLogger(false);
    mockTestKeys = c.credentials;
    const rp = new RazorpayMandates();
    const tokens = new SarohRazorpayTokens({ isEnabled: async () => true }, rp);
    const state = loadState();
    const m = c.method;
    const key = (slot: string) => `${m}:${slot}`;
    const say = (line: string) =>
        globalThis.process.stdout.write(
            `u15 ${c.row} ${m.toLowerCase()}: ${line}\n`,
        );
    const run = Date.now().toString(36);

    /** Razorpay's raw answer, for what the adapters don't expose; fields are picked, never dumped. */
    const raw = async (method: "GET" | "POST", path: string, body?: object) => {
        const auth = Buffer.from(
            `${c.credentials.keyId}:${c.credentials.keySecret}`,
        ).toString("base64");
        const res = await fetch(`https://api.razorpay.com/v1${path}`, {
            method,
            headers: {
                Authorization: `Basic ${auth}`,
                ...(body ? { "Content-Type": "application/json" } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(15_000),
        });
        const json = (await res.json().catch(() => ({}))) as Record<
            string,
            unknown
        >;
        return { status: res.status, json };
    };

    const customer = async (slot: string): Promise<string> => {
        const known = state.customers[key(slot)];
        if (known) return known;
        const { status, json } = await raw("POST", "/customers", {
            name: `U15 spike ${slot}`,
            email: `u15-${m.toLowerCase()}-${slot}@example.com`,
            contact: CONTACT,
            fail_existing: "0",
        });
        const err = (json.error ?? {}) as Record<string, unknown>;
        if (typeof json.id !== "string") {
            throw new Error(
                `u15: customer refused (HTTP ${status}, ${String(err.code)})`,
            );
        }
        state.customers[key(slot)] = json.id;
        saveState(state);
        return json.id;
    };

    const writePage = (
        orderId: string,
        customerId: string,
        recurring: boolean,
    ) => {
        const file = join(tmpdir(), `saroh-u15-${orderId}.html`);
        const options = {
            key: c.credentials.keyId, // the key id only, never the secret
            order_id: orderId,
            customer_id: customerId,
            ...(recurring ? { recurring: "1" } : {}),
            prefill: { method: m.toLowerCase() },
            name: "Saroh test mode",
            description: "U15 spike",
        };
        const json = JSON.stringify(options).replace(/</g, "\\u003c");
        writeFileSync(
            file,
            `<!doctype html><meta charset="utf-8"><title>U15 checkout</title>
<p id="s">Razorpay test checkout. Pay with Razorpay's test ${m === "CARD" ? "recurring card" : "VPA"}.</p>
<button id="b">Open checkout</button>
<script src="https://checkout.razorpay.com/v1/checkout.js"></script>
<script>
const s = document.getElementById("s");
const o = ${json};
o.handler = () => { s.textContent = "Paid. Back to the terminal."; };
o.modal = { ondismiss: () => { s.textContent = "Closed. Open it again to pay."; } };
const open = () => new Razorpay(o).open();
document.getElementById("b").onclick = open;
open();
</script>
`,
            { mode: 0o600 },
        );
        say(`open ${file} and pay; polling every 10 s for up to 10 minutes`);
    };

    /** S1/S2/S9: a setup paid by hand; true once its token is known. */
    const setup = async (
        slot: string,
        first: number,
        max: number,
    ): Promise<boolean> => {
        let t = state.tokens[key(slot)];
        if (!t) {
            const customerId = await customer(slot);
            const startAt = new Date(Date.now() + 15 * 60_000);
            try {
                const made = await tokens.createSetup({
                    organizationId: ORG,
                    purpose: { billId: `u15${slot}${run}`, attempt: 1 },
                    method: m,
                    providerCustomerId: customerId,
                    customerPhone: CONTACT,
                    firstAmountPaise: first,
                    maxAmountPaise: max,
                    startAt,
                    description: "Saroh test plan",
                });
                t = {
                    customerId,
                    setupOrderId: made.setupOrderId,
                    tokenId: null,
                    startAt: startAt.toISOString(),
                };
            } catch (err) {
                say(`setup refused: ${outcome(err)}`);
                return false;
            }
            state.tokens[key(slot)] = t;
            saveState(state);
            say(
                `order ${mask(t.setupOrderId)} accepted; first ${first}, max ${max}, start ${t.startAt}`,
            );
        }
        const tok = t;
        if (!tok.tokenId) writePage(tok.setupOrderId, tok.customerId, true);
        const read = () =>
            tokens.getToken({
                organizationId: ORG,
                providerCustomerId: tok.customerId,
                providerTokenId: tok.tokenId,
                setupOrderId: tok.setupOrderId,
            });
        const view = await poll(
            read,
            (v) => v.status === "ACTIVE" || v.status === "FAILED",
            tok.tokenId ? 0 : 10 * 60_000,
        );
        tok.tokenId = view.providerTokenId;
        saveState(state);
        const paid = await rp.findCharge({
            providerIntentId: tok.setupOrderId,
            credentials: c.credentials,
        });
        say(
            `payment ${mask(view.setupPayment?.providerPaymentId)} ${view.setupPayment?.captured ? "captured" : "not captured"} for ${paid.amountCents ?? "?"}; token ${mask(view.providerTokenId)} ${view.status}, max ${view.maxAmountPaise ?? "?"}, hint ${safeDisplayHint(view.displayHint) ?? "none"}${view.failureReason ? `, failure ${view.failureReason}` : ""}`,
        );
        if (view.providerTokenId) {
            const { json } = await raw(
                "GET",
                `/customers/${tok.customerId}/tokens/${view.providerTokenId}`,
            );
            const at = (v: unknown) =>
                typeof v === "number"
                    ? new Date(v * 1000).toISOString()
                    : "absent";
            const sentExpiry = new Date(tok.startAt);
            sentExpiry.setUTCFullYear(
                sentExpiry.getUTCFullYear() + TOKEN_LIFETIME_YEARS,
            );
            say(
                `frequency ${String(json.frequency ?? "absent")}; start_time sent ${tok.startAt}, stored ${at(json.start_time)}; expire_at sent ${sentExpiry.toISOString()}, stored ${at(json.expired_at ?? json.expire_at)}`,
            );
        }
        return view.status === "ACTIVE";
    };

    const activeToken = (slot: string): TokenState | null => {
        const t = state.tokens[key(slot)];
        if (!t?.tokenId) {
            say(`no token for ${slot} yet: run its setup step first`);
            return null;
        }
        if (Date.now() < new Date(t.startAt).getTime()) {
            say(
                `token ${mask(t.tokenId)} starts ${t.startAt}; run again after that`,
            );
            return null;
        }
        return t;
    };

    /** Prepare (first run) and debit a token; a later run debits the same order again. */
    const debit = async (
        slot: string,
        t: TokenState,
        notice: Notice,
        opts: { amountPaise?: number; holdOnLastDay?: boolean } = {},
    ): Promise<void> => {
        const tokenId = t.tokenId as string;
        let d = state.debits[key(slot)];
        if (!d) {
            const billId = `u15${slot}${run}`;
            const amountPaise = opts.amountPaise ?? FIRST_PAISE;
            const debitAt = new Date(
                Date.now() +
                    (notice === "ORDER" ? PRE_DEBIT_LEAD_HOURS * 3_600_000 : 0),
            );
            try {
                const p = await rp.prepareCharge({
                    reference: billChargeKey(billId, 1),
                    providerMandateId: tokenId,
                    providerCustomerId: t.customerId,
                    method: m,
                    amountCents: amountPaise,
                    currency: "INR",
                    debitAt,
                    notice,
                    notes: { saroh_bill: billId },
                    credentials: c.credentials,
                });
                d = {
                    billId,
                    orderId: p.providerIntentId,
                    notice,
                    amountPaise,
                    debitAfter: p.debitAfter.toISOString(),
                };
                say(
                    `order ${mask(d.orderId)} accepted (notice ${notice}, ${p.preDebitStatus}, debit after ${d.debitAfter})`,
                );
            } catch (err) {
                say(`order refused (notice ${notice}): ${outcome(err)}`);
                return;
            }
            state.debits[key(slot)] = d;
            saveState(state);
            if (
                opts.holdOnLastDay &&
                isCycleLastDay(new Date(t.startAt), new Date())
            ) {
                say(
                    "prepared on the cycle's last day; run again tomorrow to debit",
                );
                return;
            }
        }
        const dd = d;
        if (dd.notice === "ORDER") {
            const notified = await rp.getPreDebit({
                providerIntentId: dd.orderId,
                credentials: c.credentials,
            });
            say(`notice ${notified}`);
        }
        const when =
            Date.now() < new Date(dd.debitAfter).getTime() ? "before" : "after";
        try {
            const r = await tokens.charge({
                organizationId: ORG,
                billId: dd.billId,
                attempt: 1,
                providerOrderId: dd.orderId,
                providerTokenId: tokenId,
                providerCustomerId: t.customerId,
                amountPaise: dd.amountPaise,
                maxAmountPaise: MAX_PAISE,
            });
            say(
                `debit ${when} debitAfter: ${r.status}, payment ${mask(r.providerPaymentId)}`,
            );
            if (r.status === "NOT_YET") return;
        } catch (err) {
            say(`debit ${when} debitAfter refused: ${outcome(err)}`);
            return;
        }
        const found = await poll(
            () =>
                rp.findCharge({
                    providerIntentId: dd.orderId,
                    credentials: c.credentials,
                }),
            (f) => f.status === "SUCCEEDED" || f.status === "FAILED",
            2 * 60_000,
        );
        const { json } = await raw("GET", `/orders/${dd.orderId}/payments`);
        const items = Array.isArray(json.items)
            ? (json.items as Record<string, unknown>[])
            : [];
        const attempts = items
            .map(
                (p) =>
                    `${String(p.status)}${p.error_reason ? `(${String(p.error_reason)})` : ""}`,
            )
            .join(", ");
        say(
            `debit ${found.status === "SUCCEEDED" ? "captured" : found.status} for ${found.amountCents ?? "?"}; ${items.length} attempt(s): ${attempts || "none"}`,
        );
    };

    switch (c.base) {
        case "setup":
            await setup("s1", FIRST_PAISE, MAX_PAISE);
            return;
        case "setup-above-max":
            await setup("s9", SETUP_ABOVE_MAX_PAISE, MAX_PAISE);
            return;
        case "debit-none": {
            const t = activeToken("s1");
            if (t) await debit("s3", t, "NONE");
            return;
        }
        case "debit-order": {
            if (!state.tokens[key("s4")]?.tokenId) {
                await setup("s4", FIRST_PAISE, MAX_PAISE);
                return;
            }
            const t = activeToken("s4");
            if (t) await debit("s4", t, "ORDER");
            return;
        }
        case "retries": {
            if (!state.tokens[key("s6")]?.tokenId) {
                say(
                    "set up with Razorpay's test card (or VPA) whose later debits fail",
                );
                await setup("s6", FIRST_PAISE, MAX_PAISE);
                return;
            }
            const t = activeToken("s6");
            if (t) await debit("s6", t, c.notice);
            return;
        }
        case "restart": {
            if (!state.tokens[key("s7")]?.tokenId) {
                await setup("s7", FIRST_PAISE, MAX_PAISE);
                return;
            }
            const t = activeToken("s7");
            if (!t) return;
            if (!state.oneTime[key("s7")]) {
                const { providerOrderId } = await tokens.createBillOrder({
                    organizationId: ORG,
                    billId: `u15s7once${run}`,
                    attempt: 1,
                    amountPaise: FIRST_PAISE,
                    currency: "INR",
                });
                writePage(providerOrderId, t.customerId, false);
                const paid = await poll(
                    () =>
                        rp.findCharge({
                            providerIntentId: providerOrderId,
                            credentials: c.credentials,
                        }),
                    (f) => f.status === "SUCCEEDED" || f.status === "FAILED",
                    10 * 60_000,
                );
                say(
                    `day 1 one-time order ${mask(providerOrderId)}: ${paid.status}`,
                );
                if (paid.status !== "SUCCEEDED") return;
                state.oneTime[key("s7")] = providerOrderId;
                saveState(state);
                say("run again on the cycle's day 2 for the token debit");
                return;
            }
            await debit("s7", t, c.notice);
            return;
        }
        case "above-max": {
            const t = activeToken("s1");
            if (!t?.tokenId) return;
            const billId = `u15s8${run}`;
            try {
                // The merchant adapter directly: past U6's local above-max guard.
                const p = await rp.prepareCharge({
                    reference: billChargeKey(billId, 1),
                    providerMandateId: t.tokenId,
                    providerCustomerId: t.customerId,
                    method: m,
                    amountCents: ABOVE_MAX_PAISE,
                    currency: "INR",
                    debitAt: new Date(),
                    notice: "NONE",
                    notes: { saroh_bill: billId },
                    credentials: c.credentials,
                });
                const r = await rp.charge({
                    reference: billChargeKey(billId, 1),
                    providerIntentId: p.providerIntentId,
                    providerMandateId: t.tokenId,
                    providerCustomerId: t.customerId,
                    amountCents: ABOVE_MAX_PAISE,
                    currency: "INR",
                    notes: { saroh_bill: billId },
                    credentials: c.credentials,
                });
                say(
                    `${ABOVE_MAX_PAISE} on a ${MAX_PAISE} token NOT refused: ${r.status}, payment ${mask(r.providerPaymentRef)}`,
                );
            } catch (err) {
                say(
                    `${ABOVE_MAX_PAISE} on a ${MAX_PAISE} token refused: ${outcome(err)}`,
                );
            }
            return;
        }
        case "cancel": {
            const t = state.tokens[key("s1")];
            if (!t?.tokenId) {
                say("no token for s1 yet: run setup-card first");
                return;
            }
            const calls: string[] = [];
            const realFetch = globalThis.fetch;
            globalThis.fetch = ((
                input: string | URL | Request,
                init?: RequestInit,
            ) => {
                const path = new URL(String(input)).pathname.replace(
                    /(cust|token)_\w+/g,
                    "$1_…",
                );
                calls.push(`${init?.method ?? "GET"} ${path}`);
                return realFetch(input, init);
            }) as typeof fetch;
            const cancel = () =>
                tokens.cancelToken({
                    organizationId: ORG,
                    providerCustomerId: t.customerId,
                    providerTokenId: t.tokenId as string,
                });
            try {
                await cancel();
                say(`first cancel: ${calls.splice(0).join(", ")}`);
                await cancel();
                say(`second cancel: ${calls.splice(0).join(", ")}`);
            } catch (err) {
                say(`cancel refused: ${outcome(err)}`);
            } finally {
                globalThis.fetch = realFetch;
            }
            const after = await tokens.getToken({
                organizationId: ORG,
                providerCustomerId: t.customerId,
                providerTokenId: t.tokenId,
                setupOrderId: null,
            });
            say(
                `token ${mask(t.tokenId)} now ${after.status}; check token.cancelled in the dashboard's webhook log`,
            );
            return;
        }
        case "usd-order": {
            // T6: refused while international is off in Test (t28.3).
            try {
                const { providerOrderId } = await tokens.createBillOrder({
                    organizationId: ORG,
                    billId: `u13t6${run}`,
                    attempt: 1,
                    amountPaise: FIRST_PAISE,
                    currency: "USD",
                });
                say(
                    `USD order ${mask(providerOrderId)} accepted: international is on in Test`,
                );
            } catch (err) {
                say(`USD order refused: ${outcome(err)}`);
            }
            return;
        }
        case "wrong-secret": {
            // T7: a hand-built payment.captured signed with the specs' sample
            // secret, which is never the local API's.
            const { rawBody, headers } = signedFakeWebhook(
                "payment.captured",
                paymentPayload({
                    id: `pay_u13t7${run}`,
                    orderId: `order_u13t7${run}`,
                    amount: FIRST_PAISE,
                }),
            );
            const res = await fetch(
                `${c.apiUrl}/public/billing/webhooks/razorpay`,
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        ...(headers as Record<string, string>),
                    },
                    body: new Uint8Array(rawBody),
                    signal: AbortSignal.timeout(15_000),
                },
            );
            say(
                `wrong-secret webhook: HTTP ${res.status} (expect 401); the API log should say billing_webhook_signature_failed reason=bad`,
            );
            expect(res.status).toBe(401);
            return;
        }
        case "test-webhook": {
            // T8: the owner clicks "Send test webhook" in the dashboard. Read
            // only: the local inbox, rows received since this run began.
            const { prisma } = await import("@saroh/database");
            const since = new Date();
            say(
                "click Send test webhook in Razorpay's dashboard now; waiting up to 2 minutes",
            );
            const rows = await poll(
                () =>
                    prisma.billingWebhookEvent.findMany({
                        where: { receivedAt: { gte: since } },
                        select: { type: true, processedAt: true },
                    }),
                (r) => r.length > 0,
                2 * 60_000,
            );
            await prisma.$disconnect();
            say(
                rows.length
                    ? `inbox: ${rows.map((r) => `${r.type} ${r.processedAt ? "processed" : "unprocessed"}`).join(", ")}; check nothing else changed (IGNORED)`
                    : "no inbox row in 2 minutes",
            );
            expect(rows.length).toBeGreaterThan(0);
            return;
        }
        case "renewal-1":
        case "renewal-2": {
            const t = activeToken("s1");
            if (!t) return;
            await debit(c.base === "renewal-1" ? "g1" : "g2", t, c.notice, {
                holdOnLastDay: c.base === "renewal-2",
            });
            return;
        }
    }
}

// Never a pass without keys: the run is skipped, and says why.
let skipReason: string | undefined;
try {
    requireTestModeKeys({ ...envLocal(), ...fromShell });
} catch (e) {
    skipReason = (e as Error).message;
}
if (!config) {
    globalThis.process.stdout.write(
        `testmode skipped: ${skipReason ?? "no U15_STEP or U13_CASE named a step"}\n`,
    );
}

(config ? describe : describe.skip)(
    `u15 test-mode spike ${config?.step ?? "(skipped)"}`,
    () => {
        beforeAll(() => {
            // Again before any call, on exactly the keys the run will use.
            requireTestModeKeys({
                SAROH_RAZORPAY_TEST_KEY_ID: config?.credentials.keyId,
                SAROH_RAZORPAY_TEST_KEY_SECRET: config?.credentials.keySecret,
            });
        });
        (config?.skip ? it.skip : it)(
            config?.skip ?? `runs ${config?.row ?? "the step"}`,
            async () => {
                await runStep(config as SpikeConfig);
            },
        );
    },
);

// ---------------------------------------------------------------- the guard

describe("u15 guard", () => {
    const good = {
        SAROH_RAZORPAY_TEST_KEY_ID: "rzp_test_sample",
        SAROH_RAZORPAY_TEST_KEY_SECRET: "sample_secret",
        U15_STEP: "setup-card",
    };
    const realFetch = globalThis.fetch;
    const fetchStub = jest.fn();
    beforeEach(() => {
        fetchStub.mockReset();
        globalThis.fetch = fetchStub as unknown as typeof fetch;
    });
    afterAll(() => {
        globalThis.fetch = realFetch;
    });

    it.each([
        ["no test key", { ...good, SAROH_RAZORPAY_TEST_KEY_ID: undefined }],
        [
            "a live key",
            { ...good, SAROH_RAZORPAY_TEST_KEY_ID: "rzp_live_sample" },
        ],
        ["no secret", { ...good, SAROH_RAZORPAY_TEST_KEY_SECRET: "" }],
        ["no step", { ...good, U15_STEP: undefined }],
        ["an unknown step", { ...good, U15_STEP: "everything" }],
        ["an inherited name", { ...good, U15_STEP: "toString" }],
        [
            "only the platform key",
            {
                SAROH_RAZORPAY_KEY_ID: "rzp_test_platform",
                SAROH_RAZORPAY_KEY_SECRET: "platform_secret",
                U15_STEP: "setup-card",
            },
        ],
    ])("skips with %s and makes no call", (_, env) => {
        expect(spikeConfig(env)).toBeNull();
        expect(fetchStub).not.toHaveBeenCalled();
    });

    it("runs on the _TEST_ pair only, never the platform key", () => {
        const c = spikeConfig({
            ...good,
            SAROH_RAZORPAY_KEY_ID: "rzp_live_platform",
            SAROH_RAZORPAY_KEY_SECRET: "platform_secret",
        });
        expect(c?.credentials).toEqual({
            keyId: "rzp_test_sample",
            keySecret: "sample_secret",
        });
        expect(c).toMatchObject({
            base: "setup",
            method: "CARD",
            notice: TOKEN_NOTICE_MODE.CARD,
        });
        expect(fetchStub).not.toHaveBeenCalled();
    });

    it("names every Checks row, card and UPI, and takes U15_NOTICE", () => {
        expect(
            Object.values(U15_STEPS)
                .map((s) => s.row)
                .sort(),
        ).toEqual(
            [
                "S1/S2",
                "S3",
                "S4",
                "S6",
                "S7",
                "S8",
                "S9",
                "S10",
                "G1",
                "G2",
                "S1-U",
                "S3-U",
                "S4-U",
                "S6-U",
                "S7-U",
                "G1-U",
                "G2-U",
            ].sort(),
        );
        expect(
            spikeConfig({
                ...good,
                U15_STEP: "renewal-1-upi",
                U15_NOTICE: "none",
            }),
        ).toMatchObject({ method: "UPI", notice: "NONE" });
    });

    it("masks ids to their last four", () => {
        expect(mask("token_Sample0000001")).toBe("…0001");
        expect(mask(null)).toBe("none");
    });

    it("finds a cycle's last day in India", () => {
        const anchor = new Date("2026-12-29T00:00:00+05:30");
        expect(
            isCycleLastDay(anchor, new Date("2027-01-28T12:00:00+05:30")),
        ).toBe(true);
        expect(
            isCycleLastDay(anchor, new Date("2027-01-29T12:00:00+05:30")),
        ).toBe(false);
        const late = new Date("2026-12-31T10:00:00+05:30");
        expect(
            isCycleLastDay(late, new Date("2027-02-27T12:00:00+05:30")),
        ).toBe(true);
    });
});

describe("u13 cases", () => {
    const keys = {
        SAROH_RAZORPAY_TEST_KEY_ID: "rzp_test_sample",
        SAROH_RAZORPAY_TEST_KEY_SECRET: "sample_secret",
    };

    it("names T1-T9, each a U15 step or its own", () => {
        for (const [name, c] of Object.entries(U13_CASES)) {
            if ("step" in c)
                expect(Object.hasOwn(U15_STEPS, c.step)).toBe(true);
            expect(spikeConfig({ ...keys, U13_CASE: name })).not.toBeNull();
        }
        expect(Object.keys(U13_CASES)).toEqual(
            expect.arrayContaining([
                "T1",
                "T2",
                "T3",
                "T4",
                "T5",
                "T6",
                "T7",
                "T8",
                "T9",
            ]),
        );
    });

    it("runs T1 as the card setup, under its own name", () => {
        expect(spikeConfig({ ...keys, U13_CASE: "t1" })).toMatchObject({
            base: "setup",
            method: "CARD",
            row: "T1 (S1/S2)",
            apiUrl: "https://api.saroh.localhost",
        });
    });

    it("runs T6-T8 as its own cases", () => {
        expect(spikeConfig({ ...keys, U13_CASE: "T6" })?.base).toBe(
            "usd-order",
        );
        expect(
            spikeConfig({
                ...keys,
                U13_CASE: "T7",
                U13_API_URL: "https://api.example.com",
            }),
        ).toMatchObject({
            base: "wrong-secret",
            apiUrl: "https://api.example.com",
        });
    });

    it("skips T3 with its reason until UPI Autopay is on", () => {
        expect(spikeConfig({ ...keys, U13_CASE: "T3" })?.skip).toBe(
            "UPI Autopay not enabled",
        );
        expect(
            spikeConfig({ ...keys, U13_CASE: "T3", U13_UPI: "on" })?.skip,
        ).toBeUndefined();
    });

    it("refuses a live key and an unknown case", () => {
        expect(
            spikeConfig({
                ...keys,
                SAROH_RAZORPAY_TEST_KEY_ID: "rzp_live_sample",
                U13_CASE: "T6",
            }),
        ).toBeNull();
        expect(spikeConfig({ ...keys, U13_CASE: "T99" })).toBeNull();
        expect(spikeConfig({ ...keys, U13_CASE: "toString" })).toBeNull();
    });
});
