"use client";

import { phoneCountry, phoneExample } from "@saroh/block-contract";
import type { KeyboardEvent, ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";

import { destructiveAlertClasses } from "../alert";
import { focusRing, quietFill } from "../booking-flow/styles";
import { NO_CAPTURE_ATTRS, NO_CAPTURE_CLASS } from "../consent-events";
import {
    SHEET_CLOSE_SIZE,
    SHEET_HEIGHT,
    useScrollLock,
} from "../lib/sheet-shell";
import { cn } from "../lib/utils";
import { useSiteBusiness } from "../site-business";
import { useTestRelease } from "../test-release/context";
import { SIGN_IN_OFF_TEXT } from "../test-release/words";
import type {
    CodeRequestResult,
    SheetWay,
    SignedInCustomer,
    SignInApi,
    SignInOptions,
    VerifyResult,
} from "./api";
import {
    codeDigits,
    looksLikeEmail,
    looksLikePhone,
    retryText,
    sheetWays,
    UNAVAILABLE_TEXT,
} from "./api";
import { ChallengeWidget } from "./challenge";
import {
    clearSignInDraft,
    readSignInDraft,
    writeSignInDraft,
} from "./sign-in-draft";

/**
 * The sign-in sheet on a merchant's site (ADR-011; round-2 plan A, A3), as
 * the Customer Site design draws it: a sheet from the bottom, email first,
 * then the six-digit code. One flow for new and returning customers — "The
 * same code creates your account" — and it never says whether an account
 * existed. Email only this round (ADR-011 §6).
 *
 * Opened at the last step of booking (A9), it leads with "Last step: confirm
 * it's you". When the code can't be sent it says so, with the business's
 * phone when there is one, and nothing is booked: there is no guest path.
 *
 * The code is sent for checking as soon as its sixth digit is typed or
 * pasted (the button stays, for a code a password manager fills). The
 * email and the step are kept for the visit (`sign-in-draft.ts`), so a page
 * loaded again on the way back from the email app opens on "Enter the
 * code" with the email still there. The code itself is never kept.
 *
 * It takes focus, keeps Tab inside, closes on Escape and gives focus back
 * to whatever opened it. Drawn in the site's own tokens and type only (H1).
 * It never calls the API: the site's server actions arrive as `api`.
 *
 * On a test release (DEC-071, KTD-9) signing in is off: a first sign-in
 * makes a contact and sends a real code. The sheet takes the email as
 * usual, then says so instead of asking for a code, and nothing is sent.
 *
 * The ways follow the business's choice and order (DEC-196, `sheetWays`):
 * the first opens, the others are "Use … instead" links in that order.
 * WhatsApp asks for a mobile number and sends the code on WhatsApp,
 * through the same code step; every WhatsApp code costs the business, so
 * the challenge is always shown for it. A number no account holds yet
 * signs up on its own where the business allows a phone alone, and is
 * otherwise asked for an email, whose code finishes signing in and adds
 * the number. When WhatsApp answers that it can't send (the business ran
 * out of balance since the page was drawn), "Use email instead" is offered
 * even where email wasn't listed: the server has brought email back.
 * Where email isn't listed at all, "Signed up with email?" still opens
 * the email code (DEC-196, Follow-ups): the server sends it only to an
 * account made by email that has no phone, and answers everyone alike.
 *
 * Me opens it to change or add the sign-in email ("change-email",
 * "add-email") and to add a WhatsApp number ("add-phone").
 */

export interface SignInSheetProps {
    open: boolean;
    onClose: () => void;
    options: SignInOptions;
    api: SignInApi;
    /**
     * "book": asked at the last step of booking or buying. "change-email":
     * Me's change of sign-in email (A5), where the code goes to the new
     * address and `onSignedIn` gets the customer as they now are.
     */
    purpose?: "book" | "sign-in" | "change-email" | "add-email" | "add-phone";
    onSignedIn: (customer: SignedInCustomer) => void;
}

/** Why a code couldn't be sent or checked; the inline code says it too. */
export type Problem =
    | Exclude<CodeRequestResult, { ok: true }>
    | Exclude<VerifyResult, { ok: true }>;

// 17px: under 16px, iOS Safari zooms the page when the field takes focus.
const input = cn(
    "border-site-border bg-site-bg text-site-fg mt-1.5 block h-[50px] w-full rounded-[calc(var(--site-radius)+10px)] border px-3.5 text-[17px]",
    focusRing,
);

function primaryButton(off: boolean): string {
    return cn(
        "mt-4 block h-[52px] w-full rounded-[calc(var(--site-radius)+10px)] text-base font-bold",
        focusRing,
        off
            ? cn("text-site-muted cursor-default", quietFill)
            : "bg-site-accent text-site-accent-fg cursor-pointer hover:opacity-90",
    );
}

const altButton = cn(
    "text-site-fg mt-2 block h-11 w-full cursor-pointer text-sm font-semibold underline",
    focusRing,
);

export function SignInSheet({
    open,
    onClose,
    options,
    api,
    purpose = "sign-in",
    onSignedIn,
}: SignInSheetProps) {
    const ids = useId();
    const sheet = useRef<HTMLDivElement>(null);
    const field = useRef<HTMLInputElement>(null);
    // The whole number, country code and all, so only the hint can start
    // on the business's country.
    const { phoneNumbers, country, phoneSignIn = true } = useSiteBusiness();
    const phoneHint =
        phoneNumbers === "indian"
            ? "+91 98450 12345"
            : `+${phoneCountry(country).dial}`;
    const opener = useRef<Element | null>(null);
    const testRelease = useTestRelease() !== null;

    // Me's errands (an email or a number to add or change): nothing kept.
    const changing = purpose === "change-email" || purpose === "add-email";
    const addingPhone = purpose === "add-phone";
    const keeps = !changing && !addingPhone;
    // What an earlier load of the page had got to. Nothing is drawn from
    // it until the sheet opens, so the server's blank and the browser's
    // draft can differ.
    const [kept] = useState(() =>
        keeps && typeof window !== "undefined" ? readSignInDraft() : null,
    );
    const [step, setStep] = useState<"email" | "code">(kept?.step ?? "email");
    const [email, setEmail] = useState(kept?.email ?? "");
    // The way the code goes (DEC-196), the number, and the proof a WhatsApp
    // code left when the number needs an email to finish.
    // Null until the customer picks another: then the business's first.
    const [picked, setPicked] = useState<SheetWay | null>(null);
    const [phone, setPhone] = useState("");
    const [phoneProof, setPhoneProof] = useState<string | null>(null);
    // When the code on its way was sent: what makes a restored "Enter the
    // code" step worth showing.
    const [sentAt, setSentAt] = useState<number | null>(kept?.sentAt ?? null);
    const [code, setCode] = useState("");
    const [busy, setBusy] = useState(false);
    // A check under way, from the moment it is asked: the sixth digit and
    // a press of the button in the same breath are one check.
    const checking = useRef(false);
    const [problem, setProblem] = useState<Problem | null>(null);
    const [token, setToken] = useState<string | null>(null);
    // When another code may be asked for, as the API said when it sent
    // this one, and a clock for "Resend code in 24s" (UX-075).
    const [resendAt, setResendAt] = useState<number | null>(null);
    const [now, setNow] = useState(0);

    // The challenge's key: the one the API asked with, else the options'
    // when they say a challenge is likely. Derived, not copied, because the
    // options can land after the sheet opened (`AccountEntry`, #838).
    const [askedKey, setAskedKey] = useState<string | null>(null);
    // Phone sign-in only where the edition offers it (DEC-211): never on
    // Global, so its Indian-mobile words can't show there.
    const canPhone =
        phoneSignIn &&
        api.requestPhoneCode !== undefined &&
        api.verifyPhoneCode !== undefined;
    // The business's ways, in its order (DEC-196); Me's errands have one.
    const ways: SheetWay[] = addingPhone
        ? ["phone"]
        : changing
          ? ["email"]
          : sheetWays(options, canPhone);
    const via: SheetWay = picked ?? ways[0];
    const byPhone = via === "phone";
    // A WhatsApp code always asks the challenge, when there is one.
    const siteKey =
        askedKey ??
        (options.challenge.required || byPhone
            ? options.challenge.siteKey
            : null);
    // WhatsApp couldn't send: email is back on the server, so offer it.
    // Email off: an account made by email still signs in with it.
    const emailFallback = keeps && !ways.includes("email");
    const others: SheetWay[] =
        byPhone &&
        !addingPhone &&
        problem?.reason === "unavailable" &&
        !ways.includes("email")
            ? ["email"]
            : ways.filter((way) => way !== via);

    // Focus in on open; back to the opener on close.
    useEffect(() => {
        if (!open) return;
        opener.current = document.activeElement;
        field.current?.focus();
        return () => {
            if (opener.current instanceof HTMLElement) opener.current.focus();
        };
    }, [open]);

    // Each step starts with its field focused.
    useEffect(() => {
        if (open) field.current?.focus();
    }, [open, step]);

    // The resend countdown ticks only while the code step is showing.
    useEffect(() => {
        if (!open || step !== "code" || resendAt === null) return;
        const timer = setInterval(() => setNow(Date.now()), 1_000);
        return () => clearInterval(timer);
    }, [open, step, resendAt]);

    // Kept for the visit while the sheet is open; never the code.
    useEffect(() => {
        if (keeps && open && via === "email" && !phoneProof) {
            writeSignInDraft({ email, step, sentAt });
        }
    }, [keeps, open, email, step, sentAt, via, phoneProof]);

    // The page behind stays still while the sheet is open.
    useScrollLock(open);

    if (!open) return null;

    const { businessName } = options;
    const emailReady =
        (byPhone ? looksLikePhone(phone) : looksLikeEmail(email)) &&
        (!siteKey || token !== null);
    const codeReady = codeDigits(code).length === 6;

    async function sendCode() {
        if (busy || !emailReady) return;
        if (testRelease) {
            setProblem({ ok: false, reason: "test-release" });
            return;
        }
        setBusy(true);
        setProblem(null);
        const result = await (
            byPhone && api.requestPhoneCode
                ? api.requestPhoneCode(phone.trim(), token ?? undefined)
                : api.requestCode(email.trim(), token ?? undefined)
        ).catch((): CodeRequestResult => ({ ok: false, reason: "error" }));
        setBusy(false);
        // A challenge token is good for one request.
        setToken(null);
        if (result.ok) {
            const at = Date.now();
            setResendAt(at + resendDelayMs(result.resendAfterSeconds));
            setNow(at);
            setSentAt(at);
            setCode("");
            setStep("code");
            return;
        }
        if (result.reason === "challenge") setAskedKey(result.siteKey);
        setProblem(result);
    }

    /** Check a code: the one in the field, or the one just typed. */
    async function verify(typed: string = code) {
        const digits = codeDigits(typed);
        if (busy || checking.current || digits.length !== 6) return;
        if (testRelease) {
            setProblem({ ok: false, reason: "test-release" });
            return;
        }
        checking.current = true;
        setBusy(true);
        setProblem(null);
        const result = await (
            byPhone && api.verifyPhoneCode
                ? api.verifyPhoneCode(phone.trim(), digits)
                : phoneProof
                  ? api.verifyCode(email.trim(), digits, phoneProof)
                  : api.verifyCode(email.trim(), digits)
        ).catch((): VerifyResult => ({ ok: false, reason: "error" }));
        checking.current = false;
        setBusy(false);
        if (!result.ok && result.reason === "email-needed") {
            // The number is proved; an email finishes, and takes the number.
            setPhoneProof(result.phoneProof);
            setPicked("email");
            setCode("");
            setResendAt(null);
            setAskedKey(null);
            setStep("email");
            return;
        }
        if (result.ok) {
            // Signed in: nothing of the sign-in is kept, here or stored.
            if (keeps) clearSignInDraft();
            setEmail("");
            setCode("");
            setPhone("");
            setPhoneProof(null);
            setPicked(null);
            setStep("email");
            onSignedIn(result.customer);
            onClose();
            return;
        }
        setProblem(result);
    }

    /** The code as typed; its sixth digit sends it to be checked. */
    function onCode(value: string) {
        const digits = codeDigits(value);
        const complete = digits.length === 6 && codeDigits(code).length < 6;
        setCode(digits);
        if (complete) void verify(digits);
    }

    function changeEmail() {
        setStep("email");
        setCode("");
        setProblem(null);
    }

    /** Another of the business's ways, from the first step. */
    function switchWay(way: SheetWay) {
        setPicked(way);
        setProblem(null);
        setToken(null);
        setAskedKey(null);
    }

    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
            return;
        }
        if (event.key !== "Tab" || !sheet.current) return;
        const stops = Array.from(
            sheet.current.querySelectorAll<HTMLElement>(
                "button, input, a[href], iframe",
            ),
        ).filter((el) => !(el as HTMLButtonElement).disabled);
        const first = stops.at(0);
        const last = stops.at(-1);
        if (!first || !last) return;
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }

    const title =
        step === "code"
            ? "Enter the code"
            : purpose === "add-email"
              ? "Add your email"
              : changing
                ? "Change your sign-in email"
                : addingPhone
                  ? "Add your WhatsApp number"
                  : phoneProof
                    ? "Add your email"
                    : `Sign in to ${businessName}`;
    const lead =
        step === "code"
            ? byPhone
                ? `We sent a 6-digit code on WhatsApp to ${phone.trim()}.`
                : `We sent a 6-digit code to ${email.trim()}.`
            : changing
              ? "We'll send a code to the new address to check it's yours."
              : addingPhone
                ? "You can then sign in with a code on WhatsApp. We'll send one now to check it's yours."
                : phoneProof
                  ? "Your number is confirmed. Add your email to finish. We'll send a code to check it's yours."
                  : purpose === "book"
                    ? "Last step: confirm it's you, then we'll finish. No password."
                    : byPhone
                      ? "No password. We'll send you a one-time code on WhatsApp."
                      : "No password. We'll send you a one-time code.";
    const expired = problem?.reason === "expired";
    const resendIn = resendWait(resendAt, now);

    function resend() {
        if (resendIn > 0) return;
        // A challenge token is good for one request: solve it again first.
        if (siteKey) {
            changeEmail();
            return;
        }
        void sendCode();
    }

    return (
        <>
            <div
                aria-hidden="true"
                onClick={onClose}
                className="fixed inset-0 z-[60] bg-[hsl(var(--site-fg)/0.45)]"
            />
            <div
                ref={sheet}
                role="dialog"
                aria-modal="true"
                aria-labelledby={`${ids}-title`}
                aria-describedby={`${ids}-lead`}
                tabIndex={-1}
                onKeyDown={onKeyDown}
                {...NO_CAPTURE_ATTRS}
                className={`bg-site-surface text-site-fg font-site-body fixed inset-x-0 bottom-0 z-[61] mx-auto max-w-[560px] overflow-y-auto rounded-t-[calc(var(--site-radius)+18px)] px-[18px] pb-[calc(20px+env(safe-area-inset-bottom))] pt-[18px] shadow-[0_-12px_40px_hsl(var(--site-fg)/0.2)] outline-none ${SHEET_HEIGHT} ${NO_CAPTURE_CLASS}`}
            >
                <div className="flex items-center gap-2.5">
                    <h2
                        id={`${ids}-title`}
                        className="font-site-heading flex-1 text-[21px] font-semibold tracking-[-0.015em]"
                    >
                        {title}
                    </h2>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close"
                        className={cn(
                            "text-site-fg shrink-0 cursor-pointer rounded-full text-base",
                            SHEET_CLOSE_SIZE,
                            quietFill,
                            focusRing,
                        )}
                    >
                        ✕
                    </button>
                </div>
                <p
                    id={`${ids}-lead`}
                    className="text-site-body mt-1.5 text-sm leading-normal"
                >
                    {lead}
                </p>

                <form
                    onSubmit={(event) => {
                        event.preventDefault();
                        void (step === "email" ? sendCode() : verify());
                    }}
                    noValidate
                >
                    {step === "email" && byPhone ? (
                        <label className="mt-3.5 block text-[13.5px] font-medium">
                            Mobile number
                            <input
                                ref={field}
                                type="tel"
                                inputMode="tel"
                                autoComplete="tel"
                                placeholder={phoneHint}
                                value={phone}
                                onChange={(e) => setPhone(e.target.value)}
                                className={input}
                            />
                        </label>
                    ) : step === "email" ? (
                        <label className="mt-3.5 block text-[13.5px] font-medium">
                            {changing ? "New email" : "Email"}
                            <input
                                ref={field}
                                type="email"
                                inputMode="email"
                                autoComplete="email"
                                placeholder="you@example.com"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                className={input}
                            />
                        </label>
                    ) : (
                        <label className="mt-3.5 block text-[13.5px] font-medium">
                            Code
                            <input
                                ref={field}
                                type="text"
                                inputMode="numeric"
                                autoComplete="one-time-code"
                                placeholder="• • • • • •"
                                value={code}
                                maxLength={6}
                                onChange={(e) => onCode(e.target.value)}
                                className={cn(input, "tracking-[0.4em]")}
                            />
                        </label>
                    )}

                    {step === "email" && siteKey ? (
                        <ChallengeWidget
                            key={via}
                            siteKey={siteKey}
                            onToken={setToken}
                        />
                    ) : null}

                    {problem ? (
                        <ProblemText
                            problem={problem}
                            businessName={businessName}
                            phone={options.phone}
                            via={via}
                            emailListed={ways.includes("email")}
                        />
                    ) : null}

                    {step === "email" &&
                    keeps &&
                    !phoneProof &&
                    !(emailFallback && !byPhone) &&
                    (!byPhone || options.phoneOnlySignUp === true) ? (
                        <p className="text-site-muted mt-2.5 text-[12.5px] leading-normal">
                            New here? The same code creates your account.
                        </p>
                    ) : null}

                    <button
                        type="submit"
                        disabled={
                            busy ||
                            (step === "email" ? !emailReady : !codeReady)
                        }
                        className={primaryButton(
                            busy ||
                                (step === "email" ? !emailReady : !codeReady),
                        )}
                    >
                        {step === "email"
                            ? busy
                                ? "Sending…"
                                : "Send code"
                            : busy
                              ? "Checking…"
                              : changing
                                ? purpose === "add-email"
                                    ? "Confirm email"
                                    : "Confirm new email"
                                : addingPhone
                                  ? "Confirm number"
                                  : "Sign in"}
                    </button>
                </form>

                {step === "code" && expired ? (
                    <button
                        type="button"
                        // A challenge token is good for one request.
                        onClick={() =>
                            siteKey ? changeEmail() : void sendCode()
                        }
                        className={altButton}
                    >
                        Send a new code
                    </button>
                ) : null}
                {step === "code" && !expired ? (
                    <button
                        type="button"
                        onClick={resend}
                        disabled={busy || resendIn > 0}
                        className={cn(
                            altButton,
                            resendIn > 0 && "cursor-default opacity-60",
                        )}
                    >
                        {resendIn > 0
                            ? `Resend code in ${resendIn}s`
                            : "Resend code"}
                    </button>
                ) : null}
                {step === "code" ? (
                    <button
                        type="button"
                        onClick={changeEmail}
                        className={altButton}
                    >
                        {changing
                            ? "Use another email"
                            : byPhone
                              ? "Change number"
                              : "Change email"}
                    </button>
                ) : null}
                {step === "email" && !phoneProof
                    ? others.map((way) => (
                          <button
                              key={way}
                              type="button"
                              onClick={() => switchWay(way)}
                              className={altButton}
                          >
                              {way === "phone"
                                  ? "Use WhatsApp instead"
                                  : "Use email instead"}
                          </button>
                      ))
                    : null}
                {step === "email" &&
                !phoneProof &&
                emailFallback &&
                byPhone &&
                !others.includes("email") ? (
                    <button
                        type="button"
                        onClick={() => switchWay("email")}
                        className={cn(altButton, "font-normal")}
                    >
                        Signed up with email?
                    </button>
                ) : null}
            </div>
        </>
    );
}

/** The wait before Resend when the API names none (its own limit's). */
export const RESEND_FALLBACK_SECONDS = 30;

/** The API's wait, in milliseconds; a missing or odd value falls back. */
export function resendDelayMs(seconds: number | undefined): number {
    const s =
        typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
            ? seconds
            : RESEND_FALLBACK_SECONDS;
    return s * 1_000;
}

/** Whole seconds left before Resend, 0 when it may be pressed. */
export function resendWait(resendAt: number | null, now: number): number {
    if (resendAt === null) return 0;
    return Math.max(0, Math.ceil((resendAt - now) / 1_000));
}

/**
 * What went wrong, in the site's words. Shared with the code asked inside
 * a look's Your details (`booking-flow/inline-code.tsx`, U10), which says
 * a wrong code its own way.
 */
export function ProblemText({
    problem,
    businessName,
    phone,
    via = "email",
    emailListed = true,
}: {
    problem: Problem;
    businessName: string;
    phone: string | null;
    /** How the code went: a wrong WhatsApp code says WhatsApp. */
    via?: "email" | "phone";
    /** Whether "Use your email instead" can be said (DEC-196). */
    emailListed?: boolean;
}) {
    const { phoneNumbers, country } = useSiteBusiness();
    if (problem.reason === "test-release") {
        // Not a failure: what a test release does here, said plainly.
        return (
            <p
                role="status"
                data-test-release-stop=""
                className="border-site-border text-site-fg mt-3 rounded-[calc(var(--site-radius)+10px)] border border-dashed px-3.5 py-3 text-sm leading-normal"
            >
                {SIGN_IN_OFF_TEXT}
            </p>
        );
    }
    let body: ReactNode;
    switch (problem.reason) {
        case "unavailable": {
            // The problem, then the way out (DEC-229): call the business.
            const number = phone?.trim();
            body = number ? (
                <>
                    {`${UNAVAILABLE_TEXT}, or call ${businessName}.`}
                    <br />
                    <a
                        href={`tel:${number.replace(/[^\d+]/g, "")}`}
                        className="inline-flex min-h-11 items-center font-semibold underline"
                    >
                        {`Call ${number}`}
                    </a>
                </>
            ) : (
                `${UNAVAILABLE_TEXT}.`
            );
            break;
        }
        case "limit":
        case "wait":
            body = `${retryText(problem.retryAfterSeconds)}.`;
            break;
        case "challenge":
            body = "Confirm you're not a robot, then send the code again.";
            break;
        case "closed":
            body = `${businessName} isn't taking sign-ins right now.`;
            break;
        case "email":
            body = "Enter your email address, like you@example.com.";
            break;
        case "phone":
            body =
                phoneNumbers === "indian"
                    ? "Enter an Indian mobile number, like +91 98450 12345."
                    : `Enter a mobile number with its country code, like ${phoneExample(country)}.`;
            break;
        case "not-on-whatsapp":
            body = emailListed
                ? "This number isn't on WhatsApp. Use your email instead."
                : "This number isn't on WhatsApp. Try another number.";
            break;
        case "invalid":
            body =
                via === "phone"
                    ? "That code isn't right. Check WhatsApp and try again."
                    : "That code isn't right. Check the email and try again.";
            break;
        case "expired":
            body = "That code has expired. Send a new one.";
            break;
        case "merged":
            body =
                via === "phone"
                    ? `This number now signs in as ${problem.signsInAs}. Use that instead.`
                    : `This email now signs in as ${problem.signsInAs}. Use that email instead.`;
            break;
        case "blocked":
            body = `You can't sign in here. Please contact ${businessName}.`;
            break;
        default:
            body = "We couldn't reach the business. Try again in a moment.";
    }
    return (
        <p role="alert" className={cn(destructiveAlertClasses, "mt-3")}>
            {body}
        </p>
    );
}
