import type { Edition } from "@saroh/edition";
import {
    EDITIONS,
    editionProfile,
    environmentOfHost,
    hostsFor,
    urlOf,
} from "@saroh/edition";
import type { SendMailOptions, Transporter } from "nodemailer";
import nodemailer from "nodemailer";

import { declaredNodeEnv, env } from "../env";
import {
    codeSenderName,
    codeSubject,
    siteAccountEmailFooter,
} from "../modules/site-accounts/sender-name";
import type { WelcomeMail } from "./email-welcome";
import { welcomeEmail } from "./email-welcome";
import { structuredLogger } from "./logging/structured-logger";
import { withoutReservedRecipients } from "./reserved-email";
import {
    siteCodesFakeAllowed,
    writeSiteCodeOutbox,
    writeStaffInviteOutbox,
} from "./site-code-outbox";
import { dayWords, whenWords } from "./words-format";

const FROM =
    env.EMAIL_FROM ??
    env.SENDER_EMAIL_ID ??
    editionProfile("INDIA").defaultSenders.mail;

/**
 * Told when a mail nobody waits on fails. Set at boot to `emailSendFailed`
 * (`email-send-health.ts`); a setter, since that module's owner alert sends
 * through this file.
 */
let quietSendFailed: (security: string | null) => Promise<unknown> = () =>
    Promise.resolve();
export function onQuietSendFailed(
    handler: (security: string | null) => Promise<unknown>,
): void {
    quietSendFailed = handler;
}

/**
 * How long any Saroh SMTP send waits to connect, for the greeting and on a
 * quiet socket. Nodemailer's own defaults run to minutes, so a stuck
 * provider would hold a request or a job lane; with these the send fails,
 * and the job's retry rules send it again.
 */
export const SEND_TIMEOUTS = {
    connectionTimeout: 5_000,
    greetingTimeout: 5_000,
    socketTimeout: 10_000,
};

function getTransporter(): Transporter | null {
    const host = env.SMTP_HOST ?? env.SMTP_HOSTNAME;
    const port = env.SMTP_PORT;
    const user = env.SMTP_USER ?? env.USER_ACCOUNT;
    const pass = env.SMTP_PASS ?? env.USER_PASSWORD;

    if (host && user && pass) {
        return nodemailer.createTransport({
            host,
            port: port ? Number(port) : 465,
            secure: env.SMTP_SECURE !== "false",
            auth: { user, pass },
            ...SEND_TIMEOUTS,
        });
    }
    if (user && pass) {
        return nodemailer.createTransport({
            service: "Gmail",
            host: "smtp.gmail.com",
            port: 465,
            secure: true,
            auth: { user, pass },
            ...SEND_TIMEOUTS,
        });
    }
    return null;
}

const transporter = getTransporter();

/** Global's senders until their env names are set (KTD6). */
export const GLOBAL_EMAIL_FROM_DEFAULT =
    editionProfile("GLOBAL").defaultSenders.mail;
export const GLOBAL_SITE_CODES_FROM_DEFAULT =
    editionProfile("GLOBAL").defaultSenders.codes;

/**
 * Which transport a mail goes out on: Saroh's identity mail, or the site
 * codes' own stream (`SITE_CODES_SMTP_*`).
 */
export type MailStream = "identity" | "site-codes";

/** A mail without its sender: {@link send} picks that by edition. */
export type OutgoingMail = Omit<SendMailOptions, "from"> & {
    /** The display name, on the site-codes stream ("‹Business› via Saroh"). */
    fromName?: string;
};

function senderOf(
    stream: MailStream,
    edition: Edition,
    name: string | undefined,
): SendMailOptions["from"] {
    // India keeps its original env names; another edition reads its own
    // (`EMAIL_FROM_GLOBAL`), else its domain's default.
    const { envSuffix, defaultSenders } = editionProfile(edition);
    const own = (base: "EMAIL_FROM" | "SITE_CODES_EMAIL_FROM") =>
        env[`${base}${envSuffix}` as keyof typeof env] as string | undefined;
    const address = !envSuffix
        ? stream === "site-codes"
            ? SITE_CODES_FROM_ADDRESS
            : FROM
        : stream === "site-codes"
          ? (own("SITE_CODES_EMAIL_FROM") ?? defaultSenders.codes)
          : (own("EMAIL_FROM") ?? defaultSenders.mail);
    return name ? { name, address } : address;
}

/**
 * SES refusing the sender because its identity isn't verified (SMTP 554
 * "Email address is not verified"). The one refusal that a second try from
 * another sender can fix: anything else may have been delivered already,
 * or will fail again.
 */
export function isUnverifiedSender(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const { response, message } = error as {
        response?: unknown;
        message?: unknown;
    };
    const text = typeof response === "string" ? response : message;
    // Also SES refusing the address under the sending user's policy (a
    // FromAddress condition): "not authorized to perform ses:SendRawEmail".
    // Nothing was sent either way, so a second try can't send twice.
    return (
        typeof text === "string" &&
        (/\bnot verified\b/i.test(text) ||
            /not authorized to perform\W+ses:Send/i.test(text))
    );
}

/**
 * Every Saroh mail goes out here (KTD6): from the edition's sender, on the
 * stream's transport. A business's mail takes the business's edition, and
 * account mail the sign-in instance's. Throws as the transport does, and
 * when the stream has no transport (callers check that first).
 *
 * Global's sender unverified at SES retries once from India's, at ERROR
 * (`email_global_sender_fallback`): a safety net that never loses a code,
 * not a way to launch without the identity. No other failure is retried, so
 * nothing goes out twice.
 */
export async function send(
    edition: Edition,
    mail: OutgoingMail,
    stream: MailStream = "identity",
): Promise<"sent" | "skipped"> {
    const via = stream === "site-codes" ? siteCodesTransporter : transporter;
    if (!via) throw new Error(`No ${stream} mail transport`);
    // Reserved and test names (example.com, *.test, …) never take mail: a
    // send there only bounces and costs SES reputation (DEC-284). Dropped
    // quietly; with nobody left the send is skipped, not failed, so nothing
    // retries it.
    const guarded = withoutReservedRecipients(mail);
    if (guarded.dropped.length > 0) {
        structuredLogger.info("email_reserved_recipients_dropped", {
            stream,
            count: guarded.dropped.length,
            domains: [...new Set(guarded.dropped)].join(","),
            skipped: !guarded.kept,
        });
        if (!guarded.kept) return "skipped";
    }
    const { fromName, ...rest } = guarded.mail;
    try {
        await via.sendMail({
            ...rest,
            from: senderOf(stream, edition, fromName),
        });
    } catch (error) {
        const fallback = senderOf(stream, "INDIA", fromName);
        if (
            !isUnverifiedSender(error) ||
            JSON.stringify(fallback) ===
                JSON.stringify(senderOf(stream, edition, fromName))
        ) {
            throw error;
        }
        structuredLogger.error("email_global_sender_fallback", { stream });
        await via.sendMail({ ...rest, from: fallback });
    }
    return "sent";
}

/**
 * {@link send} for a mail nobody waits on: a failure is logged, never an
 * unhandled rejection. The line names no address and no subject.
 */
function sendQuietly(
    edition: Edition,
    mail: OutgoingMail,
    /** A security notice's kind: its failure alerts staff at once (04 S13). */
    security: string | null = null,
): void {
    send(edition, mail).catch((error: unknown) => {
        structuredLogger.error("email_send_failed", {
            edition,
            reason: error instanceof Error ? error.name : "unknown error",
            responseCode: (error as { responseCode?: unknown } | null)
                ?.responseCode,
            ...(security ? { notice: security } : {}),
        });
        void quietSendFailed(security).catch(() => undefined);
    });
}

// Minimal inline HTML. The richer React-Email templates in @saroh/emails need
// that package to ship a build (it currently exports raw .tsx, unusable from
// plain Node) — wiring them is a follow-up; links are delivered fine here.
/**
 * Escape a value before it lands in the HTML above.
 *
 * These bodies carry tenant-chosen text — an organization's name, a site's
 * name — which is to say text a stranger can choose. Interpolating it raw put
 * whatever they typed into an email we send in our own name.
 */
function esc(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function actionEmail(heading: string, body: string, url: string, cta: string) {
    const href = esc(url);
    return `<div style="font-family:sans-serif;max-width:480px;margin:0 auto">
  <h2>${esc(heading)}</h2>
  <p>${esc(body)}</p>
  <p><a href="${href}" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;text-decoration:none;border-radius:6px">${esc(cta)}</a></p>
  <p style="color:#666;font-size:12px">Or paste this link: ${href}</p>
</div>`;
}

export function sendPasswordResetEmail(
    to: string,
    resetUrl: string,
    /** Whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<void> {
    if (!transporter) {
        console.info(`[Password reset] (no SMTP) ${to}: ${resetUrl}`);
        return Promise.resolve();
    }
    sendQuietly(edition, {
        to,
        subject: "Reset your Saroh password",
        html: actionEmail(
            "Reset your password",
            "Click below to choose a new password.",
            resetUrl,
            "Reset password",
        ),
    });
    return Promise.resolve();
}

/** Whether an origin is one edition's own accounts address. */
function isAccountsOfEdition(origin: string): boolean {
    try {
        const { host } = new URL(origin);
        const environment = environmentOfHost(host);
        return (
            environment !== null &&
            EDITIONS.some((e) => hostsFor(e, environment).accounts === host)
        );
    } catch {
        return false;
    }
}

/**
 * Where the sign-in pages are, for a link in an email: `ACCOUNTS_URL`, else
 * the origin the request came from (already checked against the trusted
 * list by the caller), else the local accounts app in development. Null
 * when this instance cannot say, and the email goes without buttons.
 */
export function accountsBase(
    source: { ACCOUNTS_URL?: string; NODE_ENV?: string },
    origin?: string,
): string | null {
    // A sign-up on another edition's accounts is answered there (DEC-204).
    const otherEdition =
        origin && isAccountsOfEdition(origin) && source.ACCOUNTS_URL
            ? origin
            : undefined;
    const base =
        otherEdition ??
        source.ACCOUNTS_URL ??
        origin ??
        (source.NODE_ENV === "development"
            ? "https://accounts.saroh.localhost"
            : undefined);
    return base ? base.replace(/\/$/, "") : null;
}

/**
 * {@link accountsBase} for an edition: that edition's accounts in the same
 * environment as `ACCOUNTS_URL`, for a link in mail sent without a request
 * (a staff invite from the Global console goes to Global sign-in). A local
 * stack has one accounts app, so it stays on it.
 */
export function accountsBaseFor(
    edition: Edition,
    source: { ACCOUNTS_URL?: string; NODE_ENV?: string } = env,
): string | null {
    const base = accountsBase(source);
    if (!base) return null;
    const environment = environmentOfHost(new URL(base).host);
    return environment ? urlOf(hostsFor(edition, environment).accounts) : base;
}

export const EXISTING_ACCOUNT_SUBJECT = "You already have a Saroh account";

const BUTTON =
    "display:inline-block;padding:10px 16px;text-decoration:none;border-radius:6px";

/**
 * What the owner of an address reads when someone signs up with it again
 * (UX audit, 10 Oct). The sign-up screen says "Check your email" either
 * way, so this is the only place that can say an account already exists:
 * it reaches the mailbox's owner and nobody else.
 */
export function existingAccountEmail(to: string, base: string | null): string {
    const buttons = base
        ? `<p><a href="${esc(`${base}/login?email=${encodeURIComponent(to)}`)}" style="${BUTTON};background:#111;color:#fff">Sign in</a>
  &nbsp;<a href="${esc(`${base}/forgot-password`)}" style="${BUTTON};border:1px solid #111;color:#111">Reset password</a></p>`
        : "<p>Open Saroh and choose Sign in. If you have forgotten your password, choose Forgot it? on that page.</p>";
    return `<div style="font-family:sans-serif;max-width:480px;margin:0 auto">
  <h2>${esc(EXISTING_ACCOUNT_SUBJECT)}</h2>
  <p>Someone, probably you, tried to sign up for Saroh with this email address. It already has an account, so no new one was made.</p>
  <p>Sign in to carry on. If you have forgotten your password, reset it.</p>
  ${buttons}
  <p style="color:#666;font-size:12px">If this wasn't you, you can ignore this email. Nobody got into your account.</p>
</div>`;
}

/** See {@link existingAccountEmail}. Console-only without SMTP, like its neighbours. */
export function sendExistingAccountEmail(
    to: string,
    origin: string | undefined,
    /** Whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<void> {
    const base = accountsBase(
        env,
        origin ?? accountsBaseFor(edition) ?? undefined,
    );
    if (!transporter) {
        console.info(
            `[Existing account] (no SMTP) ${to}: ${base ? `${base}/login` : "no accounts address"}`,
        );
        return Promise.resolve();
    }
    sendQuietly(edition, {
        to,
        subject: EXISTING_ACCOUNT_SUBJECT,
        html: existingAccountEmail(to, base),
    });
    return Promise.resolve();
}

/** A code, rendered big and monospaced so it is easy to read off and retype. */
function codeEmail(
    heading: string,
    body: string,
    otp: string,
    minutes: number,
) {
    return `<div style="font-family:sans-serif;max-width:480px;margin:0 auto">
  <h2>${heading}</h2>
  <p>${body}</p>
  <p style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:8px;padding:16px 0">${otp}</p>
  <p style="color:#666;font-size:12px">This code expires in ${minutes} minutes. If you didn't request it, you can ignore this email.</p>
</div>`;
}

/**
 * "‹Business› is set up on Saroh" to whoever created it (`email-welcome.ts`
 * has the words and the rules). Awaited and it says how it went, though the
 * caller only logs: a welcome that didn't leave never undoes a business.
 * With no SMTP the log names the subject and never the address.
 */
export async function sendWelcomeEmail(
    to: string,
    mail: WelcomeMail,
    /** Whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<EmailOutcome> {
    const { subject, html } = welcomeEmail(mail);
    if (!transporter) {
        console.info(`[Welcome] (no SMTP) not sent: ${subject}`);
        return "not-configured";
    }
    try {
        await send(edition, { to, subject, html });
        return "sent";
    } catch {
        return "failed";
    }
}

export const SIGN_IN_CODE_SUBJECT = "Your Saroh sign-in code";

/** A code email's subject and body, for one kind of code. */
export function verificationOtpEmail(
    type: VerificationOtpType,
    otp: string,
    expiresInSeconds: number,
): { subject: string; html: string } {
    const copy = OTP_COPY[type];
    const minutes = Math.max(1, Math.round(expiresInSeconds / 60));
    return {
        subject: copy.subject,
        html: codeEmail(copy.heading, copy.body, otp, minutes),
    };
}

const OTP_COPY: Record<
    VerificationOtpType,
    { subject: string; heading: string; body: string }
> = {
    "email-verification": {
        subject: "Your Saroh verification code",
        heading: "Verify your email",
        body: "Enter this code to finish setting up your Saroh account.",
    },
    // Signing up and signing in (owner, 10 Oct 2026): one email for both,
    // because asking for a code must not say whether the address has an
    // account. The heading is the subject, and the body names the screen
    // the person is looking at ("Check your email").
    "sign-in": {
        subject: SIGN_IN_CODE_SUBJECT,
        heading: SIGN_IN_CODE_SUBJECT,
        body: "Enter this code on the Saroh page that says Check your email. New to Saroh? The same code creates your account.",
    },
    // Also what sets a first password from the account page.
    "forget-password": {
        subject: "Your Saroh password code",
        heading: "Your Saroh password code",
        body: "Enter this code to set a new password.",
    },
    "change-email": {
        subject: "Your Saroh email change code",
        heading: "Confirm your new email",
        body: "Enter this code to confirm the change to your account's email address.",
    },
};

export type VerificationOtpType =
    "sign-in" | "email-verification" | "forget-password" | "change-email";

/**
 * Deliver a one-time code. This is what a signing-up user actually receives —
 * the link sender below is no longer on the signup path (see the `emailOTP`
 * plugin config in @saroh/auth).
 *
 * The console fallback prints the code so local dev, which has no SMTP, can
 * still complete a signup. Where the fake code transport is allowed (never in
 * production, `siteCodesFakeAllowed`), it also leaves the code in the
 * temp-directory outbox, so a browser test can sign up a new account from
 * the marketing site end to end (plan U27, `signup-from-marketing.spec.ts`).
 */
export function sendVerificationOtpEmail(
    to: string,
    otp: string,
    type: VerificationOtpType,
    expiresInSeconds: number,
    /** Whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<void> {
    const mail = verificationOtpEmail(type, otp, expiresInSeconds);
    if (!transporter) {
        console.info(`[${mail.subject}] (no SMTP) ${to}: code ${otp}`);
        if (siteCodesFakeAllowed(declaredNodeEnv, env.SITE_CODES_EMAIL_FAKE)) {
            writeSiteCodeOutbox(to, otp);
        }
        return Promise.resolve();
    }
    sendQuietly(edition, {
        to,
        subject: mail.subject,
        html: mail.html,
    });
    return Promise.resolve();
}

// A link-based `sendVerificationEmail` used to live here. Email verification is
// now code-based end to end (see `sendVerificationOtpEmail` above and the
// emailOTP plugin in @saroh/auth), and defining a link sender at all would have
// suppressed the plugin's code sender — so it is gone rather than left unused.

/**
 * Approve an email change. Deliberately addressed to the account's CURRENT
 * address — the holder of the existing mailbox authorizes the move — and it
 * names the destination so a victim of an unauthorized attempt can see where
 * their account was about to go.
 */
export function sendChangeEmailConfirmationEmail(
    to: string,
    confirmUrl: string,
    newEmail: string,
    /** Whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<void> {
    if (!transporter) {
        console.info(
            `[Change email] (no SMTP) ${to} -> ${newEmail}: ${confirmUrl}`,
        );
        return Promise.resolve();
    }
    sendQuietly(edition, {
        to,
        subject: "Confirm your new Saroh email address",
        html: actionEmail(
            "Confirm your email change",
            `We received a request to change your Saroh sign-in email to ${newEmail}. ` +
                "Confirm below if that was you. If it wasn't, ignore this email. Nothing changes.",
            confirmUrl,
            "Confirm change",
        ),
    });
    return Promise.resolve();
}

/**
 * Saroh staff changed this account's sign-in email (admin console U9). Sent
 * to the OLD address, naming the new one only masked (`maskEmail`), so the
 * mailbox's owner can tell it wasn't them without the notice handing out
 * where the account went. The new address gets no code for 24 hours unless
 * a second staff member confirms, so there is time to answer.
 */
export function sendSignInEmailChangedNotice(
    to: string,
    maskedNewEmail: string,
    /** Whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<void> {
    const html = signInEmailChangedEmail(maskedNewEmail);
    if (!transporter) {
        console.info(`[Sign-in email changed] (no SMTP) notice to ${to}`);
        return Promise.resolve();
    }
    sendQuietly(
        edition,
        {
            to,
            subject: "Your Saroh sign-in email was changed",
            html,
        },
        "sign-in email changed",
    );
    return Promise.resolve();
}

/** The notice's body; the masked address is escaped like any value. */
export function signInEmailChangedEmail(maskedNewEmail: string): string {
    return `<div style="font-family:sans-serif;max-width:480px;margin:0 auto">
  <h2>Your sign-in email was changed</h2>
  <p>Saroh support changed the email you sign in to Saroh with, at your request, to ${esc(maskedNewEmail)}. This address won't sign you in any more.</p>
  <p>If you didn't ask for this, reply to this email or write to Saroh support straight away. The new address can't sign in for 24 hours unless a second person at Saroh confirms the change, so there is time to stop it.</p>
</div>`;
}

/**
 * Saroh staff added or removed an Owner of a business (review F3). Sent to
 * each of its Owners from before the change, once a second staff member
 * confirmed it, so a takeover through support can't go unseen.
 */
export function sendOwnerChangedNotice(
    to: string,
    change: { business: string; person: string; added: boolean },
    /** The business's edition: whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<void> {
    const html = ownerChangedEmail(change);
    if (!transporter) {
        console.info(`[Owner changed] (no SMTP) notice to ${to}`);
        return Promise.resolve();
    }
    sendQuietly(
        edition,
        {
            to,
            subject: change.added
                ? `A new Owner was added to ${change.business}`
                : `An Owner was removed from ${change.business}`,
            html,
        },
        "Owner changed",
    );
    return Promise.resolve();
}

/** The notice's body; the names are the business's own, so escaped. */
export function ownerChangedEmail(change: {
    business: string;
    person: string;
    added: boolean;
}): string {
    const what = change.added
        ? `made ${esc(change.person)} an Owner of ${esc(change.business)}`
        : `removed ${esc(change.person)} as an Owner of ${esc(change.business)}`;
    return `<div style="font-family:sans-serif;max-width:480px;margin:0 auto">
  <h2>${change.added ? "A new Owner was added" : "An Owner was removed"}</h2>
  <p>Saroh support ${what}. Two people at Saroh approved it.</p>
  <p>If nobody at your business asked for this, reply to this email or write to Saroh support straight away.</p>
</div>`;
}

/** Confirm account deletion. Irreversible, so it always requires this link. */
export function sendDeleteAccountEmail(
    to: string,
    confirmUrl: string,
    /** Whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<void> {
    if (!transporter) {
        console.info(`[Delete account] (no SMTP) ${to}: ${confirmUrl}`);
        return Promise.resolve();
    }
    sendQuietly(edition, {
        to,
        subject: "Confirm deleting your Saroh account",
        html: actionEmail(
            "Confirm account deletion",
            "This permanently deletes your Saroh account and cannot be undone. " +
                "If you didn't request this, ignore this email. Nothing is deleted.",
            confirmUrl,
            "Delete my account",
        ),
    });
    return Promise.resolve();
}

/**
 * Notify an org OWNER/ADMIN that a new enquiry (Lead) landed. Fired by the
 * `enquiry.notify` job handler (S3-006), once per recipient. Mirrors the other
 * `send*` helpers: console-fallback when no SMTP is configured, and never
 * throws on the console path so the durable in-app Notification is the source
 * of truth even without mail.
 */
export function sendEnquiryNotificationEmail(
    to: string,
    details: {
        contactName: string;
        formName: string;
        leadUrl: string;
        /** A short line of what they wrote (UX-002); null when nothing but an address. */
        message?: string | null;
    },
    /** Whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<void> {
    const { contactName, formName, leadUrl, message } = details;
    if (!transporter) {
        console.info(
            `[New enquiry] (no SMTP) ${to}: ${contactName} via ${formName} -> ${leadUrl}`,
        );
        return Promise.resolve();
    }
    sendQuietly(edition, {
        to,
        subject: `New enquiry from ${contactName}`,
        html: actionEmail(
            `New enquiry from ${contactName}`,
            message
                ? `${contactName} wrote through the "${formName}" form: “${message}” Open the lead to reply.`
                : `${contactName} submitted the "${formName}" form. Open the lead to follow up.`,
            leadUrl,
            "View lead",
        ),
    });
    return Promise.resolve();
}

/** What a team alert email says, worded by `notifications/team-alert.handler.ts`. */
export interface TeamAlertMail {
    subject: string;
    heading: string;
    body: string;
    /** Where it opens in the workspace; none when there is nowhere to open. */
    url: string | null;
    /** The button's words; "Open it in Saroh" when not said. */
    cta?: string;
    /** Why they got it, and where to change it. */
    footer: string;
}

/**
 * A team alert (round-2 F14: a new order, a booking, a failed payment,
 * someone joining, a scheduled go-live, a provider that refused its keys,
 * a website review) to one person on a business's team. The only mail
 * helper for the team's alerts: every one goes through
 * `notifications/team-alert.handler.ts`.
 * Saroh telling a business about its own business, so Saroh sends it, as
 * the new-enquiry alert above, whether or not the business has an email
 * provider (DEC-011, amended 2026-10-07).
 *
 * Sent in Saroh's own name, so the handler words it in fixed words and the
 * business's cleaned names only (`site-accounts/sender-name.ts`), never
 * text a customer typed; everything is escaped again here. Console
 * fallback with no SMTP, like the other `send*` helpers.
 */
export function sendTeamAlertEmail(
    to: string,
    mail: TeamAlertMail,
    /** Whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<void> {
    if (!transporter) {
        console.info(
            `[Team alert] (no SMTP) ${to}: ${mail.subject}${mail.url ? ` -> ${mail.url}` : ""}`,
        );
        return Promise.resolve();
    }
    const button = mail.url
        ? `<p><a href="${esc(mail.url)}" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;text-decoration:none;border-radius:6px">${esc(mail.cta ?? "Open it in Saroh")}</a></p>`
        : "";
    sendQuietly(edition, {
        to,
        subject: mail.subject,
        html: `<div style="font-family:sans-serif;max-width:480px;margin:0 auto">
  <h2>${esc(mail.heading)}</h2>
  <p>${esc(mail.body)}</p>
  ${button}
  <p style="color:#666;font-size:12px">${esc(mail.footer)}</p>
</div>`,
    });
    return Promise.resolve();
}

/** What the "your data is ready" email says (DEC-120). */
export interface DataExportReadyMail {
    /** The business's name; escaped here. */
    businessName: string;
    /** The signed link to the zip itself. */
    url: string;
    /** When that link stops working. */
    linkExpiresAt: Date;
    /** Until when the workspace can make a new link. */
    keptUntil: Date;
    /** Settings › Your data in the workspace. */
    workspaceUrl: string;
    /** The business's zone: the days are its own. */
    timeZone: string;
}

function dayOf(date: Date, zone: string): string {
    return dayWords(date, zone, { year: true });
}

/**
 * "Your data is ready" to the owner who asked for it (DEC-120): Saroh
 * speaking to its own user about their own business (DEC-011 amended
 * 2026-10-07, sent as DEC-085 has it), so Saroh sends it, provider or not.
 * The link is a signed one to the zip that stops working after a day; the
 * workspace makes a new one until the zip is deleted. Awaited, so the job
 * knows whether it went. Without SMTP the log says so and never prints
 * the link: the link is the data.
 */
export async function sendDataExportReadyEmail(
    to: string,
    mail: DataExportReadyMail,
    /** Whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<"sent" | "not-configured" | "failed"> {
    // One line: a name is tenant text, and a subject takes no line break.
    const name = mail.businessName.replace(/\s+/g, " ").trim().slice(0, 80);
    const subject = `Your data from ${name} is ready`;
    if (!transporter) {
        console.info(`[Data export] (no SMTP) ready email not sent to ${to}`);
        return "not-configured";
    }
    const html = `<div style="font-family:sans-serif;max-width:480px;margin:0 auto">
  <h2>${esc(subject)}</h2>
  <p>${esc(`Everything ${name} keeps in Saroh is in one zip file: customers, orders, invoices and credit notes, bookings, products and stock, memberships, class packs, courses and enquiries as spreadsheets (CSV), and the photos and videos you uploaded.`)}</p>
  <p><a href="${esc(mail.url)}" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;text-decoration:none;border-radius:6px">Download your data</a></p>
  <p>${esc(`This link works until ${dayOf(mail.linkExpiresAt, mail.timeZone)}. After that, download it from Settings › Your data in Saroh until ${dayOf(mail.keptUntil, mail.timeZone)}, when the file is deleted.`)}</p>
  <p><a href="${esc(mail.workspaceUrl)}">Open Settings › Your data</a></p>
  <p style="color:#666;font-size:12px">${esc("You asked for this from your business's Settings in Saroh. The file holds your customers' details, so keep it somewhere safe.")}</p>
</div>`;
    try {
        await send(edition, { to, subject, html });
        return "sent";
    } catch {
        return "failed";
    }
}

/**
 * Tell an owner or admin a customer wrote from their account on the
 * business's site (UX-014). Sent by the `customer-message.notify` job, once
 * per recipient, the way an enquiry's notice is: console fallback with no
 * SMTP, and the in-app notice stays the record. Every value is escaped in
 * the body (`actionEmail`); the subject is kept to one line.
 */
export function sendCustomerMessageNotificationEmail(
    to: string,
    details: {
        customerName: string;
        /** A short line of what they wrote. */
        message: string;
        threadUrl: string;
    },
    /** Whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<void> {
    const { customerName, message, threadUrl } = details;
    const name = customerName.replace(/[\r\n]+/g, " ").trim();
    if (!transporter) {
        console.info(
            `[Customer message] (no SMTP) ${to}: ${name} -> ${threadUrl}`,
        );
        return Promise.resolve();
    }
    sendQuietly(edition, {
        to,
        subject: `${name} sent you a message`,
        html: actionEmail(
            `${name} sent you a message`,
            `${name} wrote from their account on your website: “${message}” They see your reply when they sign in there.`,
            threadUrl,
            "Read and reply",
        ),
    });
    return Promise.resolve();
}

/**
 * Marker prefix that stamps every self-test/preview email (S6-004). It is
 * applied to BOTH the subject and the top of the body so the message can never
 * be mistaken for production Organization delivery — a template preview goes
 * out via Saroh's OWN transactional transporter, addressed only to the
 * requesting user's own verified account email.
 */
export const SAROH_TEST_LABEL = "[Saroh test]";

/**
 * Send a Saroh self-test / template-preview email (S6-004).
 *
 * SECURITY: this helper deliberately has NO template/recipient business logic —
 * the caller (SelfTestService) hard-binds `to` to the authenticated user's own
 * verified account email and renders one of a fixed set of built-in preview
 * templates. Every message is loudly labeled `[Saroh test]` in the subject and
 * again at the head of the body so it is unmistakably a Saroh preview and never
 * a production Organization message. Console-fallback when no SMTP is
 * configured, mirroring the other `send*` helpers.
 */
export function sendSelfTestEmail(
    to: string,
    details: { templateLabel: string; html: string },
    /** Whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<void> {
    const { templateLabel, html } = details;
    const subject = `${SAROH_TEST_LABEL} ${templateLabel}`;
    const bodyHtml = `<div style="font-family:sans-serif;max-width:480px;margin:0 auto">
  <p style="background:#fffbe6;border:1px solid #f0d000;border-radius:6px;padding:8px 12px;color:#665500;font-size:13px;margin:0 0 16px">
    ${SAROH_TEST_LABEL} This is a Saroh preview email sent only to your own
    verified account address. It is not a real message from any business.
  </p>
  ${html}
</div>`;

    if (!transporter) {
        console.info(`[Saroh self-test] (no SMTP) ${to}: ${subject}`);
        return Promise.resolve();
    }
    sendQuietly(edition, {
        to,
        subject,
        html: bodyHtml,
    });
    return Promise.resolve();
}

export function sendStoreInvitationEmail(
    to: string,
    acceptUrl: string,
    storeName: string,
    /** Whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<void> {
    if (!transporter) {
        console.info(
            `[Store invite] (no SMTP) ${to} -> ${storeName}: ${acceptUrl}`,
        );
        return Promise.resolve();
    }
    sendQuietly(edition, {
        to,
        subject: `You've been invited to ${storeName} on Saroh`,
        html: actionEmail(
            `Join ${storeName}`,
            `You've been invited to collaborate on ${storeName}. Accept below to join the team.`,
            acceptUrl,
            "Accept invitation",
        ),
    });
    return Promise.resolve();
}

/**
 * Invite someone to an ORGANIZATION (#276) — the tenant root, not a store.
 *
 * The subject names the workspace because the recipient often knows the
 * business and has never heard of Saroh: an outside reviewer asked to look at
 * a client's site should not have to guess what the email is about.
 */
export function sendOrganizationInvitationEmail(
    to: string,
    acceptUrl: string,
    organizationName: string,
    /** Whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<void> {
    if (!transporter) {
        console.info(
            `[Workspace invite] (no SMTP) ${to} -> ${organizationName}: ${acceptUrl}`,
        );
        return Promise.resolve();
    }
    sendQuietly(edition, {
        to,
        subject: `You've been invited to ${organizationName} on Saroh`,
        html: actionEmail(
            `Join ${organizationName}`,
            `You've been invited to work on ${organizationName} in Saroh. Accept below to join. The link expires in a week.`,
            acceptUrl,
            "Accept invitation",
        ),
    });
    return Promise.resolve();
}

/** Whether an email actually left, for a sender that has to know. */
export type EmailOutcome = "sent" | "not-configured" | "failed";

/**
 * The opening-day invite off the waitlist (marketing plan U31): "Your Saroh
 * invite", with a link that is the invitee's alone. Awaited and it says how
 * it went: the batch records an invite as sent
 * only once its email has left.
 *
 * With no SMTP it never leaves the process: where the fake transport is
 * allowed (development, or `SITE_CODES_EMAIL_FAKE` named off production,
 * `siteCodesFakeAllowed`), `log` prints it and counts it sent and `fail`
 * fails it; anywhere else nothing left. `businessName` is what the visitor
 * typed, so it is escaped. The email names no offer length or price: the
 * waitlist page says what the offer is. A Global entry's names no offer at
 * all: Global is Free only (DEC-211, owner 9 Nov 2026).
 */
export async function sendWaitlistLaunchInviteEmail(
    to: string,
    details: { url: string; businessName: string | null; validDays: number },
    /** Whose sender it goes from (KTD6). Defaulted only while the waitlist's callers are being moved over; make it required once they pass it. */
    edition: Edition = "INDIA",
): Promise<EmailOutcome> {
    const { url, businessName, validDays } = details;
    if (!transporter) {
        if (siteCodesFakeAllowed(declaredNodeEnv, env.SITE_CODES_EMAIL_FAKE)) {
            if (env.SITE_CODES_EMAIL_FAKE === "fail") return "failed";
            console.info(`[Saroh invite] (no SMTP) ${to}: ${url}`);
            return "sent";
        }
        return "not-configured";
    }
    try {
        await send(edition, {
            to,
            subject: LAUNCH_INVITE_SUBJECT,
            html: launchInviteEmail(
                url,
                businessName,
                validDays,
                editionProfile(edition).sarohBilling,
            ),
        });
        return "sent";
    } catch {
        return "failed";
    }
}

export const LAUNCH_INVITE_SUBJECT = "Your Saroh invite";

/**
 * The invite's body; every value in it is escaped. `withOffer`: India's
 * names the launch offer, Global's (Free only) says nothing of plans.
 */
export function launchInviteEmail(
    url: string,
    businessName: string | null,
    validDays: number,
    withOffer = true,
): string {
    const href = esc(url);
    const what = businessName ? esc(businessName) : "your business";
    const start = withOffer
        ? ` It starts on the launch offer from the waitlist page, and you add no payment details to begin.`
        : "";
    return `<div style="font-family:sans-serif;max-width:480px;margin:0 auto">
  <h2>Saroh is open, and you're in</h2>
  <p>You joined the waitlist and we promised one email, on opening day. This is it.</p>
  <p>Create your account with this email address and set up ${what}.${start}</p>
  <p><a href="${href}" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;text-decoration:none;border-radius:6px">Set up ${what}</a></p>
  <p style="color:#666;font-size:12px">The link is yours alone: it works once, with this email address, for ${validDays} days. Or paste it: ${href}</p>
</div>`;
}

/** What happened to an account's phone (DEC-198). */
export type PhoneNoticeKind = "added" | "changed" | "removed" | "signed-in";

export interface PhoneNotice {
    kind: PhoneNoticeKind;
    /** The phone's last four digits: the notice never carries the number. */
    lastFour: string;
    at: Date;
    /** A rough place ("Bengaluru, IN"), when the request said one. */
    place: string | null;
}

export const PHONE_NOTICE_SUBJECTS: Record<PhoneNoticeKind, string> = {
    added: "Your Saroh account's phone was added",
    changed: "Your Saroh account's phone was changed",
    removed: "Your Saroh account's phone was removed",
    "signed-in": "Someone signed in to your Saroh account with your phone",
};

/**
 * Tell the account's email that its phone was added, changed or removed,
 * or signed in with (DEC-198): a stolen session that adds a phone, or a
 * recycled number, is seen by the mailbox's owner. Awaited, and it says
 * how it went; the caller logs a failure. With no SMTP, where the fake
 * transport is allowed (never production), it logs that one was sent and
 * counts it sent; `fail` fails it.
 */
export async function sendAccountPhoneNotice(
    to: string,
    notice: PhoneNotice,
    /** Whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<EmailOutcome> {
    if (!transporter) {
        if (siteCodesFakeAllowed(declaredNodeEnv, env.SITE_CODES_EMAIL_FAKE)) {
            if (env.SITE_CODES_EMAIL_FAKE === "fail") return "failed";
            console.info(`[Phone notice] (no SMTP) ${notice.kind}`);
            return "sent";
        }
        return "not-configured";
    }
    try {
        await send(edition, {
            to,
            subject: PHONE_NOTICE_SUBJECTS[notice.kind],
            html: accountPhoneNoticeEmail(notice),
        });
        return "sent";
    } catch {
        return "failed";
    }
}

/** The notice's body; every value in it is escaped. */
export function accountPhoneNoticeEmail(notice: PhoneNotice): string {
    const four = esc(notice.lastFour);
    const what: Record<PhoneNoticeKind, string> = {
        added: `A phone ending in ${four} was added to your Saroh account. It can now sign you in.`,
        changed: `Your Saroh account's phone was changed to one ending in ${four}. It now signs you in, and the old one doesn't.`,
        removed: `The phone ending in ${four} was removed from your Saroh account. It can't sign you in any more.`,
        "signed-in": `Someone signed in to your Saroh account with your phone ending in ${four}.`,
    };
    // Phone sign-in is India's only (`phoneSignIn`), so India time.
    const when = `${whenWords(notice.at, "Asia/Kolkata", { year: true })} (India time)`;
    const where = notice.place ? ` Near ${esc(notice.place)}.` : "";
    const ifNot =
        notice.kind === "removed"
            ? "If this wasn't you, sign in with your email and add your phone again."
            : "If this wasn't you, sign in with your email and remove the phone.";
    return `<div style="font-family:sans-serif;max-width:480px;margin:0 auto">
  <h2>${esc(PHONE_NOTICE_SUBJECTS[notice.kind])}</h2>
  <p>${what[notice.kind]}</p>
  <p>When: ${esc(when)}.${where}</p>
  <p>${ifNot}</p>
</div>`;
}

export const STAFF_INVITE_SUBJECT = "You're invited to join Saroh's team";

/**
 * An invitation to Saroh's team (admin console U24): a one-time link, valid
 * for `validDays`, that works only with this email address. Awaited, and it
 * says how it went, so the console can offer Resend when it didn't leave.
 *
 * With no SMTP it never reaches the network: where the fake transport is
 * allowed (`siteCodesFakeAllowed`, never production) the link is left in
 * the staff-invite outbox for the browser test and the log says only that
 * one was sent, never the link (it is a credential); `fail` fails it.
 */
export async function sendStaffInviteEmail(
    to: string,
    details: {
        url: string;
        name: string;
        invitedByName: string | null;
        validDays: number;
    },
    /** Whose sender it goes from (KTD6). Saroh's staff: India's, unless a caller says otherwise. */
    edition: Edition = "INDIA",
): Promise<EmailOutcome> {
    if (!transporter) {
        if (siteCodesFakeAllowed(declaredNodeEnv, env.SITE_CODES_EMAIL_FAKE)) {
            if (env.SITE_CODES_EMAIL_FAKE === "fail") return "failed";
            writeStaffInviteOutbox(to, details.url);
            console.info(`[Staff invite] (no SMTP) to ${to}`);
            return "sent";
        }
        return "not-configured";
    }
    try {
        await send(edition, {
            to,
            subject: STAFF_INVITE_SUBJECT,
            html: staffInviteEmail(details),
        });
        return "sent";
    } catch {
        return "failed";
    }
}

/** The invite's body; every value in it is escaped. */
export function staffInviteEmail(details: {
    url: string;
    name: string;
    invitedByName: string | null;
    validDays: number;
}): string {
    const href = esc(details.url);
    const who = details.invitedByName
        ? `${esc(details.invitedByName)} has invited you`
        : "You've been invited";
    return `<div style="font-family:sans-serif;max-width:480px;margin:0 auto">
  <h2>Hi ${esc(details.name)}, join Saroh's team</h2>
  <p>${who} to work on Saroh's console, where the team looks after the businesses on Saroh.</p>
  <p>Open the link, then sign in or create your Saroh account with this email address. You'll be asked to confirm it with a code.</p>
  <p><a href="${href}" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;text-decoration:none;border-radius:6px">Join the team</a></p>
  <p style="color:#666;font-size:12px">The link is yours alone: it works once, with this email address, for ${details.validDays} days. Don't forward it. If you weren't expecting it, ignore this email. Or paste it: ${href}</p>
</div>`;
}

// ---------------------------------------------------------------------------
// Saroh's own billing mail (pricing catalogue U17)
// ---------------------------------------------------------------------------

/** One Saroh billing email: an invoice, a failed payment, a trial ending. */
export interface SarohBillingEmail {
    to: string[];
    subject: string;
    html: string;
    /** Where a reply goes (`SAROH_BILLING_EMAIL`), when set. */
    replyTo?: string | null;
    attachments?: { filename: string; content: Buffer }[];
    /** The business's edition: whose sender it goes from (KTD6). */
    edition?: Edition;
}

/**
 * Send Saroh's own billing mail to a business (U17): Saroh billing the
 * business for its plan, from Saroh's identity transport. Awaited, and it
 * says how it went, because the `billing.email` job retries a failure and
 * records a send.
 *
 * With no SMTP it never reaches the network: the fake transport the code
 * email uses (`SITE_CODES_EMAIL_FAKE`, development by default) logs the
 * subject and how many it was for — never the addresses or the body — or
 * fails every send with `fail`. Anywhere else with no SMTP, nothing left.
 */
export async function sendSarohBillingEmail(
    email: SarohBillingEmail,
): Promise<EmailOutcome> {
    if (email.to.length === 0) return "not-configured";
    if (!transporter) {
        if (siteCodesFakeAllowed(declaredNodeEnv, env.SITE_CODES_EMAIL_FAKE)) {
            if (env.SITE_CODES_EMAIL_FAKE === "fail") return "failed";
            const files = email.attachments?.length ?? 0;
            console.info(
                `[Saroh billing] (no SMTP) ${email.subject} to ${email.to.length} recipient(s)${files ? `, ${files} attachment(s)` : ""}`,
            );
            return "sent";
        }
        return "not-configured";
    }
    try {
        await send(email.edition ?? "INDIA", {
            to: email.to,
            ...(email.replyTo ? { replyTo: email.replyTo } : {}),
            subject: email.subject,
            html: email.html,
            attachments: email.attachments?.map((a) => ({
                filename: a.filename,
                content: a.content,
                contentType: "application/pdf",
            })),
        });
        return "sent";
    } catch {
        return "failed";
    }
}

/**
 * The link preview tool's report (resources plan U2, KTD-5), to the address
 * the visitor typed to unlock it: plain text, Saroh's own words and the
 * facts the API read itself — never text the caller sent. Awaited, so the
 * page can say whether a copy went. Without SMTP it prints only in
 * development (the fake transport); elsewhere nothing leaves.
 */
export async function sendLinkReportEmail(
    to: string,
    subject: string,
    text: string,
    /** Whose sender it goes from (KTD6). */
    edition: Edition,
): Promise<EmailOutcome> {
    if (!transporter) {
        if (env.NODE_ENV === "development") {
            console.info(`[Link report] (no SMTP) ${to}: ${subject}`);
            return "sent";
        }
        return "not-configured";
    }
    try {
        await send(edition, { to, subject, text });
        return "sent";
    } catch {
        return "failed";
    }
}

/** Where the team reads what people write to Saroh (DEC-101). */
export const CONTACT_INBOX = "contact@saroh.in";

/**
 * Tells the team a message came in from saroh.in/contact (DEC-137; owner,
 * 11 Oct 2026). Only ever to Saroh's own inbox, so the form can't be used
 * to make Saroh write to a stranger. Plain text: the writer's words are
 * never read as markup. The subject is Saroh's own words and nothing the
 * writer typed, and a reply goes straight to the writer.
 *
 * The message is already stored when this is called, so a failure loses
 * nothing: the caller logs the outcome and answers the visitor as sent.
 * Without SMTP it prints the subject only in development; elsewhere
 * nothing leaves.
 */
export async function sendContactMessageNotice(notice: {
    /** Saroh's own words for the topic: "A question before signing up". */
    topic: string;
    name: string;
    email: string;
    /** What kind of business, in Saroh's words; absent when not given. */
    kind?: string;
    message: string;
}): Promise<EmailOutcome> {
    const subject = `New message from saroh.in: ${notice.topic}`;
    if (!transporter) {
        if (env.NODE_ENV === "development") {
            console.info(`[Contact message] (no SMTP) ${subject}`);
            return "sent";
        }
        return "not-configured";
    }
    const text = [
        `From: ${notice.name} <${notice.email}>`,
        `About: ${notice.topic}`,
        ...(notice.kind ? [`Business: ${notice.kind}`] : []),
        "",
        notice.message,
        "",
        "Reply to this email to answer them. The message is also in the admin console, under Messages.",
    ].join("\n");
    try {
        await send("INDIA", {
            to: CONTACT_INBOX,
            replyTo: notice.email,
            subject,
            text,
        });
        return "sent";
    } catch {
        return "failed";
    }
}

/**
 * Where the admin console is, for a link in a staff email: `ADMIN_URL`, else
 * the local admin app in development. Null when this instance can't say,
 * and the email goes without links.
 */
export function adminBase(source: {
    ADMIN_URL?: string;
    NODE_ENV?: string;
}): string | null {
    const base =
        source.ADMIN_URL ??
        (source.NODE_ENV === "development"
            ? "https://admin.saroh.localhost"
            : undefined);
    return base ? base.replace(/\/$/, "") : null;
}

/** What a business went quiet on, as the inactivity signals name it. */
export type ManagerSignalKind =
    "NO_ACTIVITY" | "NO_TRADING" | "PAYMENT_DISCONNECTED";

/** A quiet business in a manager's daily email, and its signals. */
export interface ManagerSignalBusiness {
    organizationId: string;
    name: string;
    signals: { kind: ManagerSignalKind; since: Date }[];
}

const SIGNAL_WORDS: Record<ManagerSignalKind, string> = {
    NO_ACTIVITY: "No team activity since",
    NO_TRADING: "No bookings or orders since",
    PAYMENT_DISCONNECTED: "Payments disconnected since",
};

export function managerSignalsSubject(count: number): string {
    return count === 1
        ? "1 of your businesses has gone quiet"
        : `${count} of your businesses have gone quiet`;
}

/** The manager email's plain-text body: Saroh's words and business names. */
export function managerSignalsEmail(
    name: string | null,
    businesses: ManagerSignalBusiness[],
    base: string | null,
): string {
    return [
        `Hi ${name ?? "there"},`,
        "",
        "These businesses you look after have gone quiet. A call or a message may help.",
        "",
        ...businesses.flatMap((business) => [
            business.name,
            ...business.signals.map(
                (signal) =>
                    // Saroh's own team, in India: India time on purpose.
                    `- ${SIGNAL_WORDS[signal.kind]} ${dayOf(signal.since, "Asia/Kolkata")}`,
            ),
            ...(base ? [`${base}/businesses/${business.organizationId}`] : []),
            "",
        ]),
        "Each sign is emailed once. It stays in the admin console until the business is active again.",
    ].join("\n");
}

/**
 * An account manager's daily list of their businesses that went quiet
 * (R13, #1199): one email a manager, Saroh's fixed words and the business
 * names, plain text so a name is never read as markup. Awaited, so the
 * sweep marks a signal emailed only once its email has left. Without SMTP
 * it prints the subject only in development; elsewhere nothing leaves.
 */
export async function sendManagerSignalsEmail(
    manager: { email: string; name: string | null },
    businesses: ManagerSignalBusiness[],
): Promise<EmailOutcome> {
    const subject = managerSignalsSubject(businesses.length);
    if (!transporter) {
        if (env.NODE_ENV === "development") {
            console.info(`[Manager signals] (no SMTP) ${subject}`);
            return "sent";
        }
        return "not-configured";
    }
    try {
        await send("INDIA", {
            to: manager.email,
            subject,
            text: managerSignalsEmail(manager.name, businesses, adminBase(env)),
        });
        return "sent";
    } catch {
        return "failed";
    }
}

/**
 * An Ask AI alarm to one of Saroh's platform owners (DEC-220, plan
 * 2026-11-13-001 U8): Saroh's fixed words and numbers, plain text, never a
 * question or an answer. Awaited, like the managers' email. Without SMTP it
 * prints the subject only in development; elsewhere nothing leaves.
 */
export async function sendAiOwnerAlertEmail(
    to: { email: string; name: string | null },
    alert: { subject: string; lines: string[]; path?: string },
): Promise<EmailOutcome> {
    if (!transporter) {
        if (env.NODE_ENV === "development") {
            console.info(`[Ask AI alert] (no SMTP) ${alert.subject}`);
            return "sent";
        }
        return "not-configured";
    }
    const base = adminBase(env);
    try {
        await send("INDIA", {
            to: to.email,
            subject: alert.subject,
            text: [
                `Hi ${to.name ?? "there"},`,
                "",
                ...alert.lines,
                ...(base ? ["", `${base}${alert.path ?? "/ask-ai"}`] : []),
            ].join("\n"),
        });
        return "sent";
    } catch {
        return "failed";
    }
}

/**
 * A Saroh billing alert (billing map U14) to one address of
 * `SAROH_BILLING_ALERT_EMAILS`: counts and ids only, plain text, never a
 * business's details. Without SMTP it prints the subject only in
 * development; elsewhere nothing leaves.
 */
export async function sendBillingAlertEmail(
    to: string,
    alert: { subject: string; lines: string[]; path?: string },
): Promise<EmailOutcome> {
    if (!transporter) {
        if (env.NODE_ENV === "development") {
            console.info(`[Billing alert] (no SMTP) ${alert.subject}`);
            return "sent";
        }
        return "not-configured";
    }
    const base = adminBase(env);
    try {
        await send("INDIA", {
            to,
            subject: alert.subject,
            text: [
                ...alert.lines,
                ...(base ? ["", `${base}${alert.path ?? "/"}`] : []),
            ].join("\n"),
        });
        return "sent";
    } catch {
        return "failed";
    }
}

// ---------------------------------------------------------------------------
// Site sign-in codes (ADR-011; round-2 plan A, A2)
// ---------------------------------------------------------------------------

/**
 * The code email's own sending address, on Saroh's identity domain and apart
 * from workspace sign-in mail, so a complaint about one merchant's codes
 * cannot hurt the workspace's delivery.
 */
const SITE_CODES_FROM_ADDRESS =
    env.SITE_CODES_EMAIL_FROM ?? editionProfile("INDIA").defaultSenders.codes;

/**
 * The code email's own transport: its own SMTP credentials (its sending
 * stream) when `SITE_CODES_SMTP_*` are set, else the identity SMTP
 * credentials. Either way a transport of its own with short timeouts, so a
 * stuck provider answers inside the request and the caller can retry.
 */
/**
 * Whether the code stream's own SMTP connection starts in TLS (review M-3).
 * `SITE_CODES_SMTP_SECURE` says so outright; unset, the port decides: 465
 * is implicit TLS, anything else (587, 25, 2525) starts plain and upgrades
 * with STARTTLS. Never `SMTP_SECURE`: that belongs to the identity stream,
 * whose port may differ, and a TLS hello on 587 fails every send.
 */
export function siteCodesSmtpSecure(
    port: number,
    secure: string | undefined,
): boolean {
    if (secure === "true") return true;
    if (secure === "false") return false;
    return port === 465;
}

type SiteCodesSmtpEnv = IdentitySmtpEnv &
    Pick<
        typeof env,
        | "SITE_CODES_SMTP_HOST"
        | "SITE_CODES_SMTP_PORT"
        | "SITE_CODES_SMTP_USER"
        | "SITE_CODES_SMTP_PASS"
        | "SITE_CODES_SMTP_SECURE"
    >;

/**
 * How every pooled Saroh send connects (codes, a business's email). Codes
 * and booking emails come in bursts, and a send that finds a connection still
 * open skips the TLS and login round trips. An idle connection still closes
 * after `socketTimeout`, so a lone send opens a fresh one; two at most keeps
 * a burst from opening a crowd of them at the provider. The short timeouts
 * let a stuck provider fail inside the request or job, so it can retry.
 */
export const POOLED_SEND = {
    pool: true as const,
    maxConnections: 2,
    ...SEND_TIMEOUTS,
};

type IdentitySmtpEnv = Pick<
    typeof env,
    | "SMTP_HOST"
    | "SMTP_HOSTNAME"
    | "SMTP_PORT"
    | "SMTP_SECURE"
    | "SMTP_USER"
    | "SMTP_PASS"
    | "USER_ACCOUNT"
    | "USER_PASSWORD"
>;

/**
 * A pooled transport on the identity `SMTP_*` set (in production, SES;
 * DEC-085), connecting as the identity transport does, or null with no SMTP.
 * Each caller makes its own pool from it, so one stream's burst never queues
 * behind another's.
 */
export function identitySmtpOptions(source: IdentitySmtpEnv) {
    const host = source.SMTP_HOST ?? source.SMTP_HOSTNAME;
    const user = source.SMTP_USER ?? source.USER_ACCOUNT;
    const pass = source.SMTP_PASS ?? source.USER_PASSWORD;
    if (!host || !user || !pass) return null;
    return {
        host,
        port: source.SMTP_PORT ? Number(source.SMTP_PORT) : 465,
        secure: source.SMTP_SECURE !== "false",
        auth: { user, pass },
        ...POOLED_SEND,
    };
}

/** The code transport's settings: its own SMTP set, else the identity one. */
export function siteCodesTransportOptions(source: SiteCodesSmtpEnv) {
    if (source.SITE_CODES_SMTP_HOST === undefined) {
        return identitySmtpOptions(source);
    }
    const host = source.SITE_CODES_SMTP_HOST;
    const user = source.SITE_CODES_SMTP_USER;
    const pass = source.SITE_CODES_SMTP_PASS;
    if (!host || !user || !pass) return null;
    const port = source.SITE_CODES_SMTP_PORT
        ? Number(source.SITE_CODES_SMTP_PORT)
        : 465;
    return {
        host,
        port,
        secure: siteCodesSmtpSecure(port, source.SITE_CODES_SMTP_SECURE),
        auth: { user, pass },
        ...POOLED_SEND,
    };
}

function getSiteCodesTransporter(): Transporter | null {
    const options = siteCodesTransportOptions(env);
    return options ? nodemailer.createTransport(options) : null;
}

const siteCodesTransporter = getSiteCodesTransporter();

/**
 * Send a customer their sign-in code for a business's site.
 *
 * `businessName` must already be cleaned (`site-accounts/sender-name.ts`):
 * it goes into the display name ("‹Business› via Saroh") and the subject
 * ("Your code for ‹Business›"), and is escaped again here for the body.
 *
 * Awaited, and it says how it went, because a code that did not leave is a
 * booking that cannot be made: the caller retries and alerts. Nothing here
 * logs the address or the code outside development.
 *
 * With no SMTP, development prints the code (the fake transport) and leaves
 * it in the temp-directory outbox a local browser test reads
 * (`site-code-outbox.ts`), or fails every send when
 * `SITE_CODES_EMAIL_FAKE=fail`. Outside development the fake runs only when
 * `SITE_CODES_EMAIL_FAKE` names it, and never in production; anywhere else
 * nothing left.
 */
export async function sendSiteSignInCodeEmail(
    to: string,
    details: {
        code: string;
        businessName: string;
        minutes: number;
        /** The business's edition: whose sender it goes from (KTD6). */
        edition?: Edition;
    },
): Promise<EmailOutcome> {
    const { code, businessName, minutes, edition = "INDIA" } = details;
    if (!siteCodesTransporter) {
        // NODE_ENV as declared, not the schema's default (review A-4).
        if (siteCodesFakeAllowed(declaredNodeEnv, env.SITE_CODES_EMAIL_FAKE)) {
            if (env.SITE_CODES_EMAIL_FAKE === "fail") return "failed";
            console.info(
                `[Site sign-in code] (no SMTP) ${to} for ${businessName}: code ${code}`,
            );
            // Where a browser test on this machine picks it up (A9).
            writeSiteCodeOutbox(to, code);
            return "sent";
        }
        return "not-configured";
    }
    try {
        await send(
            edition,
            {
                fromName: codeSenderName(businessName),
                to,
                subject: codeSubject(businessName),
                html: siteCodeEmail(businessName, code, minutes),
            },
            "site-codes",
        );
        return "sent";
    } catch {
        return "failed";
    }
}

/** The code email's body; every value in it is escaped. */
export function siteCodeEmail(
    businessName: string,
    code: string,
    minutes: number,
): string {
    const name = esc(businessName);
    return `<div style="font-family:sans-serif;max-width:480px;margin:0 auto">
  <h2>Your code for ${name}</h2>
  <p>Enter this code on ${name}'s website to confirm it's you.</p>
  <p style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:8px;padding:16px 0">${esc(code)}</p>
  <p style="color:#666;font-size:12px">This code expires in ${minutes} minutes. If you didn't ask for it, you can ignore this email.</p>
  <p style="color:#666;font-size:12px">${siteAccountEmailFooter(name)}</p>
</div>`;
}

/**
 * Tell the old address its sign-in email for a business's site changed
 * (ADR-011, "the one other identity mail"; round-2 plan A, A5). From the
 * code stream's own sender, in the business's name, as the code is.
 *
 * Nothing in it names the new address: whoever reads the old inbox learns
 * that the change happened and whom to ask, not where the account went.
 * `businessName` must already be cleaned (`site-accounts/sender-name.ts`).
 * With no SMTP, development logs that it went (the code's fake transport);
 * `SITE_CODES_EMAIL_FAKE=fail` fails it.
 */
export async function sendSiteEmailChangedEmail(
    to: string,
    details: { businessName: string; edition?: Edition },
): Promise<EmailOutcome> {
    const { businessName, edition = "INDIA" } = details;
    if (!siteCodesTransporter) {
        if (siteCodesFakeAllowed(declaredNodeEnv, env.SITE_CODES_EMAIL_FAKE)) {
            if (env.SITE_CODES_EMAIL_FAKE === "fail") return "failed";
            console.info(
                `[Site sign-in email changed] (no SMTP) notice to ${to} for ${businessName}`,
            );
            return "sent";
        }
        return "not-configured";
    }
    try {
        await send(
            edition,
            {
                fromName: codeSenderName(businessName),
                to,
                subject: emailChangedSubject(businessName),
                html: siteEmailChangedEmail(businessName),
            },
            "site-codes",
        );
        return "sent";
    } catch {
        return "failed";
    }
}

/**
 * A notice to a customer about their own account on a business's site, from
 * the code stream's sender in the business's name, as the code is: today
 * the "Ask to remove my data" acknowledgement and its done or closed notice
 * (DEC-172, which widens DEC-011's identity mail to them). The words are the
 * caller's (`site-accounts/data-request-emails.ts`), already escaped;
 * `businessName` must already be cleaned (`site-accounts/sender-name.ts`).
 * With no SMTP, development logs that it went (the code's fake transport);
 * `SITE_CODES_EMAIL_FAKE=fail` fails it. Nothing logged names the address
 * outside development.
 */
export async function sendSiteAccountNoticeEmail(
    to: string,
    details: {
        businessName: string;
        subject: string;
        html: string;
        edition?: Edition;
    },
): Promise<EmailOutcome> {
    const { businessName, subject, html, edition = "INDIA" } = details;
    if (!siteCodesTransporter) {
        if (siteCodesFakeAllowed(declaredNodeEnv, env.SITE_CODES_EMAIL_FAKE)) {
            if (env.SITE_CODES_EMAIL_FAKE === "fail") return "failed";
            console.info(
                `[Site account notice] (no SMTP) "${subject}" to ${to} for ${businessName}`,
            );
            return "sent";
        }
        return "not-configured";
    }
    try {
        await send(
            edition,
            {
                fromName: codeSenderName(businessName),
                to,
                subject,
                html,
            },
            "site-codes",
        );
        return "sent";
    } catch {
        return "failed";
    }
}

/** "Your sign-in email for ‹Business› changed". */
export function emailChangedSubject(businessName: string): string {
    return `Your sign-in email for ${businessName} changed`;
}

/** The notice's body; every value in it is escaped. */
export function siteEmailChangedEmail(businessName: string): string {
    const name = esc(businessName);
    return `<div style="font-family:sans-serif;max-width:480px;margin:0 auto">
  <h2>Your sign-in email changed</h2>
  <p>The email you use to sign in on ${name}'s website was changed to another address. This address won't sign you in there any more.</p>
  <p>If you didn't make this change, contact ${name} straight away.</p>
  <p style="color:#666;font-size:12px">${siteAccountEmailFooter(name)}</p>
</div>`;
}
