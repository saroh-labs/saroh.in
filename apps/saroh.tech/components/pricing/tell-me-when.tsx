"use client";

import type { ButtonVariant } from "@saroh/marketing/button";
import { Button } from "@saroh/marketing/button";
import { ChallengeWidget } from "@saroh/site-blocks/challenge";
import type { FormEvent } from "react";
import { useId, useRef, useState, useSyncExternalStore } from "react";

import { Field } from "@/components/shared/field";
import { TELL_ME } from "@/content/plan-words";
import {
    askedBefore,
    emailLooksRight,
    rememberAsked,
    sendTellMeWhen,
} from "@/lib/tell-me-when";
import { site } from "@/site.config";

const copy = TELL_ME;

type Send = "idle" | "sending" | "failed" | "check";

/**
 * One state for every "Tell me when" on the page: it is one list, whichever
 * plan's button was pressed. So one form is open at a time, and once an
 * address is sent every button says "We'll tell you".
 */
let shared: { openId: string | null; asked: boolean } = {
    openId: null,
    asked: false,
};
const watchers = new Set<() => void>();
const share = (next: Partial<typeof shared>) => {
    shared = { ...shared, ...next };
    for (const tell of watchers) tell();
};
const watch = (tell: () => void) => {
    watchers.add(tell);
    return () => {
        watchers.delete(tell);
    };
};
const read = () => shared;

/**
 * "Tell me when" under a paid plan (Global launch plan KTD8). A press opens
 * one email field and Turnstile's check, and closes any other plan's; once
 * sent every plan's button says "We'll tell you". An address this browser
 * has asked with before is told so and not sent again (the API answers a
 * new and a repeat address alike). A failed send keeps the email typed.
 */
export function TellMeWhen({
    plan,
    look,
}: {
    plan: string;
    /** The card's button look: on the Ink card, its Saffron one, so the words show. */
    look?: { variant: ButtonVariant; className: string };
}) {
    const id = useId();
    const { openId, asked } = useSyncExternalStore(watch, read, read);
    const open = openId === id;
    const [email, setEmail] = useState("");
    const [badEmail, setBadEmail] = useState(false);
    const [already, setAlready] = useState(false);
    const [send, setSend] = useState<Send>("idle");
    // A token passes once: each send draws a fresh check.
    const [round, setRound] = useState(0);
    const token = useRef<string | null>(null);

    if (asked || !open) {
        return (
            <div className="grid justify-items-start gap-2">
                <Button
                    variant={look?.variant ?? "secondary"}
                    className={look?.className}
                    size="sm"
                    disabled={asked}
                    onClick={() => share({ openId: id })}
                    data-cta={`tell-me-when-${plan}`}
                >
                    {asked ? copy.asked : copy.ask}
                </Button>
                {asked ? (
                    <p
                        role="status"
                        className="m-0 text-[14px] text-muted-foreground"
                    >
                        {copy.askedLine}
                    </p>
                ) : null}
            </div>
        );
    }

    const onSubmit = async (e: FormEvent) => {
        e.preventDefault();
        if (send === "sending") return;
        if (!emailLooksRight(email)) {
            setBadEmail(true);
            return;
        }
        setBadEmail(false);
        if (askedBefore(email)) {
            setAlready(true);
            return;
        }
        setSend("sending");
        const sent = token.current;
        token.current = null;
        const result = await sendTellMeWhen(site.apiUrl, email, sent);
        if (sent) setRound((r) => r + 1);
        if (result === "sent") {
            setSend("idle");
            rememberAsked(email);
            share({ asked: true, openId: null });
        } else if (result === "email") {
            setSend("idle");
            setBadEmail(true);
        } else {
            setSend(result === "check" ? "check" : "failed");
        }
    };

    return (
        <form noValidate onSubmit={onSubmit} className="grid w-full gap-3">
            <Field
                id={`${id}-email`}
                name="email"
                type="email"
                autoComplete="email"
                label={copy.label}
                value={email}
                maxLength={320}
                aria-required
                error={badEmail ? copy.invalid : undefined}
                onChange={(e) => {
                    setEmail(e.target.value);
                    setAlready(false);
                    if (send !== "sending") setSend("idle");
                }}
            />
            {site.turnstileSiteKey ? (
                <ChallengeWidget
                    key={round}
                    siteKey={site.turnstileSiteKey}
                    onToken={(t) => {
                        token.current = t;
                    }}
                />
            ) : null}
            {send === "failed" || send === "check" ? (
                <p
                    role="alert"
                    className="m-0 text-[14px] font-semibold text-destructive"
                >
                    {send === "check" ? copy.check : copy.failed}
                </p>
            ) : null}
            {already ? (
                <p role="status" className="m-0 text-[14px] font-semibold">
                    {copy.already}
                </p>
            ) : null}
            <div>
                <Button type="submit" size="sm" disabled={send === "sending"}>
                    {copy.ask}
                </Button>
            </div>
        </form>
    );
}
