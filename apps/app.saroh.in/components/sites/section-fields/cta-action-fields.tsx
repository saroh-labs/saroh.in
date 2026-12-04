"use client";

import { Field } from "@saroh/ui/field";
import { Input } from "@saroh/ui/input";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@saroh/ui/select";

import { BusinessPhoneInput } from "@/components/shared/fields/business-phone-input";
import { EXAMPLES } from "@/lib/edition";
import type {
    CtaAction,
    CtaKind,
    CtaValue,
    SitePage,
} from "@/lib/sites/service";

/**
 * Read a button's action, lifting a v1 `href` on the way (#207).
 *
 * A v1 button had only an address. Read as `{ kind: "url", href }` it is the
 * same button with its intent named, and saving it back writes v2 — which is
 * why the callers below bump `contractVersion` when they write an action. A
 * button is never rewritten just by being looked at: the lift is applied on
 * the first EDIT, so an untouched v1 section stays exactly as it was.
 */
export function actionOf(cta: CtaValue | undefined): CtaAction {
    if (cta?.action) return cta.action;
    return { kind: "url", href: cta?.href ?? "" };
}

/**
 * The button after its label is typed, in the v2 shape. `undefined` when the
 * merchant has emptied it back to nothing (no label and no address), so a
 * cleared button disappears rather than saving as an invalid empty one.
 *
 * Shared by every block that carries a button (hero, services list) so the
 * "is this button gone?" rule has one home.
 */
export function withCtaLabel(
    cta: CtaValue | undefined,
    label: string,
): CtaValue | undefined {
    const action = actionOf(cta);
    const blank = !label.trim() && actionIsEmpty(action);
    return blank
        ? undefined
        : { ...phoneOf(cta), label, action, style: cta?.style ?? "primary" };
}

/** A button's phone words, kept when its label or action changes (KD9). */
function phoneOf(cta: CtaValue | undefined): Pick<CtaValue, "phoneLabel"> {
    return cta?.phoneLabel === undefined ? {} : { phoneLabel: cta.phoneLabel };
}

/**
 * Whether an action has nothing in it yet. Any kind, not only a web address:
 * a Call or WhatsApp button whose label and number were both cleared used to
 * stay behind as an empty, invalid button nobody could remove (review of
 * #255). A label cleared on its own keeps the button, so retyping the label
 * does not lose the number.
 */
export function actionIsEmpty(action: CtaAction): boolean {
    switch (action.kind) {
        case "url":
            return !action.href.trim();
        case "call":
        case "whatsapp":
            return !action.number.trim();
        case "email":
            return !action.address.trim();
        case "page":
            return !action.pageId;
    }
}

/** The button after its action is changed, in the v2 shape. */
export function withCtaAction(
    cta: CtaValue | undefined,
    action: CtaAction,
): CtaValue {
    return {
        ...phoneOf(cta),
        label: cta?.label ?? "",
        action,
        style: cta?.style ?? "primary",
    };
}

const CTA_KINDS: { value: CtaKind; label: string }[] = [
    { value: "page", label: "Open a page on this site" },
    { value: "url", label: "Open a web address" },
    { value: "call", label: "Call a phone number" },
    { value: "whatsapp", label: "Message on WhatsApp" },
    { value: "email", label: "Send an email" },
];

/** The site's page a typed "/about" or "/about#hours" goes to, if any. */
function pageAt(href: string, pages: SitePage[]): SitePage | undefined {
    if (!href.startsWith("/")) return undefined;
    const path = href.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
    return pages.find((p) => p.path === path);
}

/** A v1 or typed link to one of the site's own pages reads as that page. */
export function shownAction(action: CtaAction, pages: SitePage[]): CtaAction {
    if (action.kind !== "url" || action.href.includes("#")) return action;
    const page = pageAt(action.href.trim(), pages);
    return page ? { kind: "page", pageId: page.id } : action;
}

/** A link inside the site to a page it doesn't have. */
export function isMissingPage(
    action: Extract<CtaAction, { kind: "url" }>,
    pages: SitePage[],
): boolean {
    const href = action.href.trim();
    return (
        href.startsWith("/") && !isBuiltInRoute(href) && !pageAt(href, pages)
    );
}

/**
 * The site's own routes, which answer without a page: the API's
 * RESERVED_PAGE_PATHS (sites/page-kinds.ts), which its link check skips too.
 */
const BUILT_IN_ROUTES = ["/book", "/shop", "/checkout", "/pay", "/paid"];

function isBuiltInRoute(href: string): boolean {
    const path = href.split(/[?#]/)[0].replace(/\/+$/, "").toLowerCase();
    return BUILT_IN_ROUTES.some((r) => path === r || path.startsWith(`${r}/`));
}

/** A blank action of the given kind, for when the merchant switches kinds. */
export function blankAction(
    kind: CtaKind,
    homePageId: string | undefined,
): CtaAction {
    switch (kind) {
        case "page":
            return { kind, pageId: homePageId ?? "" };
        case "url":
            return { kind, href: "" };
        case "call":
            return { kind, number: "" };
        case "whatsapp":
            return { kind, number: "" };
        case "email":
            return { kind, address: "" };
    }
}

/**
 * What a button does, and the one thing that kind needs (#207).
 *
 * Choosing the action changes what is asked for. A page is PICKED from the
 * site's pages rather than typed as a path — that is what turns "points at a
 * page that is not on this site" from a warning into something that cannot
 * be authored. A phone number is typed as people type them; the publisher
 * normalises it.
 */
export function CtaActionFields({
    action: saved,
    pages,
    onChange,
}: {
    action: CtaAction;
    pages: SitePage[];
    onChange: (next: CtaAction) => void;
}) {
    const home = pages.find((p) => p.isHome)?.id;
    // A typed "/products" is shown as its page, never as a raw path; it is
    // saved as a page only when the merchant changes it.
    const action = shownAction(saved, pages);
    const missingPage = action.kind === "url" && isMissingPage(action, pages);
    return (
        <>
            <Field label="When pressed">
                <Select
                    value={action.kind}
                    onValueChange={(v) =>
                        onChange(blankAction(v as CtaKind, home))
                    }
                >
                    <SelectTrigger>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {CTA_KINDS.map((k) => (
                            <SelectItem key={k.value} value={k.value}>
                                {k.label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </Field>
            {action.kind === "page" ? (
                <Field label="Page">
                    <Select
                        value={action.pageId}
                        onValueChange={(v) =>
                            onChange({ kind: "page", pageId: v })
                        }
                    >
                        <SelectTrigger>
                            <SelectValue placeholder="Choose a page" />
                        </SelectTrigger>
                        <SelectContent>
                            {pages
                                .filter((p) => !p.hidden)
                                .map((p) => (
                                    <SelectItem key={p.id} value={p.id}>
                                        {p.title}
                                        <span className="ml-2 font-mono text-[0.6875rem] text-muted-foreground">
                                            {p.path}
                                        </span>
                                    </SelectItem>
                                ))}
                        </SelectContent>
                    </Select>
                </Field>
            ) : null}
            {action.kind === "url" ? (
                <Field
                    label="Address"
                    hint={
                        missingPage
                            ? "This goes to a page that doesn't exist. Pick a page under When pressed."
                            : undefined
                    }
                >
                    <Input
                        value={action.href}
                        onChange={(e) =>
                            onChange({ kind: "url", href: e.target.value })
                        }
                        placeholder="https://…"
                        inputMode="url"
                    />
                </Field>
            ) : null}
            {action.kind === "call" || action.kind === "whatsapp" ? (
                <Field label="Phone number">
                    <BusinessPhoneInput
                        value={action.number}
                        onValueChange={(number) =>
                            onChange({ ...action, number })
                        }
                    />
                </Field>
            ) : null}
            {action.kind === "whatsapp" ? (
                <Field label="Message to start with">
                    <Input
                        value={action.message ?? ""}
                        onChange={(e) =>
                            onChange({
                                ...action,
                                message: e.target.value || undefined,
                            })
                        }
                        placeholder="Hi, I'd like to ask about…"
                    />
                </Field>
            ) : null}
            {action.kind === "email" ? (
                <>
                    <Field label="Email address">
                        <Input
                            value={action.address}
                            onChange={(e) =>
                                onChange({ ...action, address: e.target.value })
                            }
                            placeholder={`hello@${EXAMPLES.domain}`}
                            inputMode="email"
                        />
                    </Field>
                    <Field optional label="Subject">
                        <Input
                            value={action.subject ?? ""}
                            onChange={(e) =>
                                onChange({
                                    ...action,
                                    subject: e.target.value || undefined,
                                })
                            }
                        />
                    </Field>
                </>
            ) : null}
        </>
    );
}
