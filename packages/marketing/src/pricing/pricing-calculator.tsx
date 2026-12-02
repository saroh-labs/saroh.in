"use client";

import {
    Camera,
    Check,
    Dumbbell,
    Mail,
    Minus,
    Plus,
    Scissors,
    ShieldCheck,
    ShoppingBag,
    Sparkles,
    Stethoscope,
    Tag,
} from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

import { buttonClasses } from "../buttons/button";
import { cn } from "../cn";
import { chipClasses } from "../kit/chip";
import { Container } from "../layout/container";
import { Pill } from "../links/pill";
import { ring } from "../ring";
import { Section } from "../sections/section";
import { SegmentToggle } from "./billing-toggle";
import type { CalcDim, CalcInputs, CalcModel, QuoteView } from "./calculator";
import { CALC_DIMS, crossoverView, quote } from "./calculator";
import type { PlanCtaLook } from "./plan-cards";

const ICONS = {
    salon: Scissors,
    shop: ShoppingBag,
    gym: Dumbbell,
    clinic: Stethoscope,
    start: Sparkles,
    camera: Camera,
} as const;

/** A business like yours: its chip, the hint under the chips, its numbers. */
export interface CalcPreset {
    id: string;
    label: string;
    /** "a 3-stylist salon", after "Typical numbers for". */
    about: string;
    icon: keyof typeof ICONS;
    values: CalcInputs;
}

/** The site's words for each number asked. */
export type CalcFields = Record<CalcDim, { label: string; hint: string }>;

/** Each field's slider (desk only): its range and the marks under it. */
const RANGE: Record<CalcDim, { min: number; max: number; ticks: string[] }> = {
    // The marks sit evenly, so the range ends at the last mark: 4 or more fills the slider.
    places: { min: 1, max: 4, ticks: ["1", "2", "3", "4+"] },
    people: { min: 1, max: 40, ticks: ["1", "10", "20", "30", "40"] },
    orders: { min: 0, max: 3000, ticks: ["0", "1,000", "2,000", "3,000"] },
    bookings: { min: 0, max: 3000, ticks: ["0", "1,000", "2,000", "3,000"] },
};

/** The button a plan's answer starts: the site's, as on the plan cards. */
export type CalcCta = (
    plan: NonNullable<QuoteView["plan"]>,
    look: PlanCtaLook,
) => ReactNode;

const LOOK: PlanCtaLook = {
    size: "md",
    variant: "saffron",
    className: "h-12 w-full active:scale-[0.98]",
};

/**
 * "What would Saroh cost you?" (board PRO): a business like yours or your
 * own four numbers, and the plan that holds them with what it costs, offer
 * and tax shown (`calculator.ts`, every figure from the catalogue). Then,
 * when the catalogue has packs that make it so, "When Pro starts to pay".
 * The server draws the first preset's answer, so it reads without script;
 * on a phone the answer rides along at the bottom once the calculator has
 * scrolled away, until the plan cards (`until`, their section's id).
 */
export function PricingCalculator({
    model,
    title,
    lede,
    presets,
    fields,
    cta,
    email,
    tellMeWhen,
    until,
    showCrossover = true,
}: {
    model: CalcModel;
    title: string;
    lede: string;
    presets: readonly CalcPreset[];
    fields: CalcFields;
    cta: CalcCta;
    /** Talk to us, past every plan: the contact email only. */
    email: string;
    /** Planned paid plans (Global): the site's Tell me when. */
    tellMeWhen?: (plan: string) => ReactNode;
    /** The plan cards' element id: the phone's answer bar leaves there. */
    until?: string;
    showCrossover?: boolean;
}) {
    const [inputs, setInputs] = useState<CalcInputs>(presets[0].values);
    const [preset, setPreset] = useState<string | null>(presets[0].id);
    const [yearly, setYearly] = useState(false);
    const [withTax, setWithTax] = useState(false);
    const q = quote(model, inputs, { yearly, withTax });
    const cross =
        showCrossover && !model.planned ? crossoverView(model, inputs) : null;
    const chosen = presets.find((p) => p.id === preset);

    const set = (d: CalcDim, v: number) => {
        const min = RANGE[d].min;
        setInputs((i) => ({
            ...i,
            [d]: Math.max(min, Number.isFinite(v) ? Math.floor(v) : min),
        }));
        setPreset(null);
    };

    const answerRef = useRef<HTMLElement>(null);
    const bar = useAnswerBar(answerRef, until);

    return (
        <div className="pb-16 min-[760px]:pb-24">
            <Section
                id="calculator"
                titleId="calculator-title"
                title={title}
                lead={lede}
                size="kit-h2"
                className="grid scroll-mt-6 gap-6 pt-6 min-[760px]:gap-10 min-[760px]:pt-10"
            >
                <section
                    ref={answerRef}
                    aria-label="What would I pay?"
                    className="grid overflow-hidden rounded-[18px] border border-border bg-card shadow-mk-panel min-[760px]:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] min-[760px]:rounded-[20px]"
                >
                    <div className="grid content-start gap-5 px-4 py-5 min-[760px]:gap-[26px] min-[760px]:p-8">
                        <div className="grid gap-3">
                            <p
                                id="calc-presets"
                                className="m-0 text-[15px] font-semibold"
                            >
                                Start from a business like yours
                            </p>
                            <div
                                role="group"
                                aria-labelledby="calc-presets"
                                className="flex flex-wrap gap-2"
                            >
                                {presets.map((p) => {
                                    const Icon = ICONS[p.icon];
                                    return (
                                        <button
                                            key={p.id}
                                            type="button"
                                            aria-pressed={p.id === preset}
                                            onClick={() => {
                                                setPreset(p.id);
                                                setInputs(p.values);
                                            }}
                                            className={chipClasses({
                                                on: p.id === preset,
                                                className:
                                                    "min-h-11 cursor-pointer px-4 text-[14.5px]",
                                            })}
                                        >
                                            <Icon
                                                aria-hidden
                                                className="size-4"
                                                strokeWidth={1.8}
                                            />
                                            {p.label}
                                        </button>
                                    );
                                })}
                            </div>
                            <p className="m-0 text-mk-note text-muted-foreground">
                                {chosen
                                    ? `Typical numbers for ${chosen.about}. Change any of them below.`
                                    : "Your own numbers. Pick a business above to start again."}
                            </p>
                        </div>
                        {CALC_DIMS.map((d) => (
                            <Field
                                key={d}
                                dim={d}
                                words={fields[d]}
                                value={inputs[d]}
                                over={q.over[d]}
                                onChange={(v) => set(d, v)}
                            />
                        ))}
                        {model.taxPercent !== null ? (
                            <button
                                type="button"
                                role="switch"
                                aria-checked={withTax}
                                onClick={() => setWithTax((v) => !v)}
                                className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-mk-btn border-none bg-transparent p-0 text-left text-[15px] font-medium text-foreground ${ring()}`}
                            >
                                <span
                                    aria-hidden
                                    className={cn(
                                        "relative h-[26px] w-11 shrink-0 rounded-full transition-colors duration-fast",
                                        withTax ? "bg-foreground" : "bg-border",
                                    )}
                                >
                                    <span
                                        className={cn(
                                            "absolute top-[3px] size-5 rounded-full bg-card shadow-mk-card transition-[left] duration-fast",
                                            withTax
                                                ? "left-[21px]"
                                                : "left-[3px]",
                                        )}
                                    />
                                </span>
                                Show prices with GST ({model.taxPercent}%)
                            </button>
                        ) : null}
                    </div>
                    <Answer
                        q={q}
                        model={model}
                        yearly={yearly}
                        setYearly={setYearly}
                        cta={cta}
                        email={email}
                        tellMeWhen={tellMeWhen}
                        cross={!!cross}
                    />
                </section>
            </Section>
            {cross ? <Crossover v={cross} /> : null}
            <AnswerBar q={q} shown={bar} cta={cta} email={email} />
        </div>
    );
}

function Field({
    dim,
    words,
    value,
    over,
    onChange,
}: {
    dim: CalcDim;
    words: { label: string; hint: string };
    value: number;
    over?: string;
    onChange: (v: number) => void;
}) {
    const r = RANGE[dim];
    const id = `calc-${dim}`;
    const step = `flex size-11 cursor-pointer items-center justify-center border-none bg-transparent p-0 text-mk-copy hover:bg-mk-hover ${ring()}`;
    return (
        <div className="grid grid-cols-1 items-center gap-x-4 gap-y-1.5 border-t border-mk-line-row pt-4 min-[360px]:grid-cols-[minmax(0,1fr)_auto] min-[760px]:pt-[22px]">
            <div>
                <label htmlFor={id} className="text-[15px] font-semibold">
                    {words.label}
                </label>
                <p
                    id={`${id}-hint`}
                    className="m-0 text-mk-note text-muted-foreground"
                >
                    {words.hint}
                </p>
            </div>
            <div className="inline-flex items-center justify-self-start overflow-hidden rounded-[10px] border border-border bg-card min-[360px]:justify-self-auto">
                <button
                    type="button"
                    aria-label={`One less: ${words.label}`}
                    className={step}
                    onClick={() => onChange(value - 1)}
                >
                    <Minus
                        aria-hidden
                        className="size-[18px]"
                        strokeWidth={1.8}
                    />
                </button>
                <input
                    id={id}
                    type="number"
                    inputMode="numeric"
                    min={r.min}
                    value={value}
                    aria-describedby={`${id}-hint`}
                    onChange={(e) => onChange(Number(e.target.value))}
                    className="h-11 w-[60px] border-x border-y-0 border-mk-line-row bg-card text-center font-display text-[17px] font-semibold text-foreground [appearance:textfield] focus-visible:outline-2 focus-visible:outline-brand-500 min-[760px]:w-[72px] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                />
                <button
                    type="button"
                    aria-label={`One more: ${words.label}`}
                    className={step}
                    onClick={() => onChange(value + 1)}
                >
                    <Plus
                        aria-hidden
                        className="size-[18px]"
                        strokeWidth={1.8}
                    />
                </button>
            </div>
            <input
                type="range"
                min={r.min}
                max={r.max}
                value={Math.min(value, r.max)}
                aria-label={words.label}
                // Past the end the thumb sits at the end: say the real number, not the max.
                aria-valuetext={String(value)}
                onChange={(e) => onChange(Number(e.target.value))}
                className="col-span-full hidden h-7 w-full accent-foreground min-[760px]:block"
            />
            {/* Each mark under its value: the thumb's centre runs from 8px in to 8px from the end. */}
            <div
                aria-hidden
                className="relative col-span-full hidden h-[18px] text-[12px] text-muted-foreground min-[760px]:block"
            >
                {r.ticks.map((t, i) => {
                    const at =
                        (Number(t.replace(/\D/g, "")) - r.min) /
                        (r.max - r.min);
                    const edge =
                        i === 0
                            ? "left-0"
                            : i === r.ticks.length - 1
                              ? "right-0"
                              : "-translate-x-1/2";
                    return (
                        <span
                            key={t}
                            className={`absolute top-0 ${edge}`}
                            style={
                                i === 0 || i === r.ticks.length - 1
                                    ? undefined
                                    : {
                                          left: `calc(8px + ${at} * (100% - 16px))`,
                                      }
                            }
                        >
                            {t}
                        </span>
                    );
                })}
            </div>
            {over ? (
                <p className="col-span-full m-0 text-mk-note font-semibold text-brand-700">
                    {over}
                </p>
            ) : null}
        </div>
    );
}

function Answer({
    q,
    model,
    yearly,
    setYearly,
    cta,
    email,
    tellMeWhen,
    cross,
}: {
    q: QuoteView;
    model: CalcModel;
    yearly: boolean;
    setYearly: (v: boolean) => void;
    cta: CalcCta;
    email: string;
    tellMeWhen?: (plan: string) => ReactNode;
    cross: boolean;
}) {
    const muted = "text-mk-on-ink-muted";
    return (
        <div
            data-answer={q.kind}
            className="grid content-start gap-[22px] bg-foreground px-4 py-6 text-background min-[760px]:p-8"
        >
            <div aria-live="polite" className="grid gap-2">
                <p className={cn("m-0 text-[14px]", muted)}>{q.summary}</p>
                <h3 className="m-0 font-display text-[28px] font-bold leading-[1.05] tracking-[-0.03em] text-background min-[760px]:text-[34px]">
                    {q.fit.name ? (
                        <em className="not-italic text-mk-on-ink-accent">
                            {q.fit.name}
                        </em>
                    ) : null}
                    {q.fit.rest}
                </h3>
            </div>
            {model.yearly && q.kind !== "talk" ? (
                <SegmentToggle
                    label="How to pay"
                    value={yearly}
                    off="Pay monthly"
                    on="Pay yearly"
                    onChange={setYearly}
                    onInk
                />
            ) : null}
            <div className="grid gap-2.5">
                {q.tag ? (
                    <Pill
                        tone="soon"
                        className="inline-flex items-center gap-1.5 justify-self-start bg-mk-ink-hover px-2.5 py-1 text-[12.5px] text-mk-on-ink-accent"
                    >
                        <Tag
                            aria-hidden
                            className="size-3.5"
                            strokeWidth={1.8}
                        />
                        {q.tag}
                    </Pill>
                ) : null}
                <p
                    data-calc-total=""
                    className="m-0 font-display text-[52px] font-bold leading-none tracking-[-0.035em] text-background min-[760px]:text-[64px]"
                >
                    {q.was ? <span className="sr-only">Now </span> : null}
                    {q.total}
                    {q.was ? (
                        <s
                            className={cn(
                                "ml-1.5 text-[22px] font-medium tracking-normal decoration-2 min-[760px]:ml-2.5 min-[760px]:text-[28px]",
                                muted,
                            )}
                        >
                            <span className="sr-only">, regular price </span>
                            {q.was}
                        </s>
                    ) : null}
                    {q.per ? (
                        <small className="mt-2 block font-sans text-[16px] font-medium tracking-normal text-mk-on-ink">
                            {q.per}
                        </small>
                    ) : null}
                </p>
                {q.then ? (
                    <p className="m-0 text-[15px] text-mk-on-ink">{q.then}</p>
                ) : null}
            </div>
            {q.rows.length || q.sum ? (
                <dl className="m-0 grid gap-2 border-y border-mk-ink-hover py-4 text-[14.5px] text-mk-on-ink">
                    {q.rows.map((r) => (
                        <div
                            key={r.label}
                            className="flex justify-between gap-4"
                        >
                            <dt>{r.label}</dt>
                            <dd className="m-0 whitespace-nowrap text-right">
                                {r.was ? (
                                    <s className={cn("mr-1.5", muted)}>
                                        <span className="sr-only">
                                            Regular price{" "}
                                        </span>
                                        {r.was}
                                    </s>
                                ) : null}
                                {r.value}
                            </dd>
                        </div>
                    ))}
                    {q.sum ? (
                        <div className="flex justify-between gap-4 border-t border-dashed border-mk-on-ink-line pt-2 font-semibold text-background">
                            <dt>{q.sum.label}</dt>
                            <dd className="m-0 whitespace-nowrap text-right">
                                {q.sum.value}
                            </dd>
                        </div>
                    ) : null}
                </dl>
            ) : null}
            {q.steps || q.note || q.ends ? (
                <div className="grid gap-2.5">
                    {q.steps ? (
                        <div
                            className={cn(
                                "grid gap-1",
                                q.steps.length > 1 && "grid-cols-[3fr_4fr]",
                            )}
                        >
                            {q.steps.map((s, i) => (
                                <div
                                    key={s.label}
                                    className={cn(
                                        "grid gap-0.5 rounded-lg px-3 py-2.5",
                                        i === 0
                                            ? "bg-mk-ink-hover shadow-[inset_0_0_0_1px_hsl(var(--brand-700))]"
                                            : "bg-mk-on-ink-hover",
                                    )}
                                >
                                    <span className="text-[12.5px] text-mk-on-ink">
                                        {s.label}
                                    </span>
                                    <b className="font-display text-[20px] text-background">
                                        {s.value}
                                        {s.was ? (
                                            <s
                                                className={cn(
                                                    "ml-1.5 text-[13px] font-medium",
                                                    muted,
                                                )}
                                            >
                                                {s.was}
                                            </s>
                                        ) : null}
                                    </b>
                                    <span className="text-[12.5px] text-mk-on-ink">
                                        {s.sub}
                                    </span>
                                </div>
                            ))}
                        </div>
                    ) : null}
                    {q.note ? (
                        <p
                            className={cn(
                                "m-0 text-mk-note leading-normal",
                                muted,
                            )}
                        >
                            {q.note}
                        </p>
                    ) : null}
                    {q.ends ? (
                        <p className={cn("m-0 text-[12.5px]", muted)}>
                            {q.ends}
                        </p>
                    ) : null}
                </div>
            ) : null}
            <div className="grid gap-3">
                <AnswerAction q={q} cta={cta} email={email} />
                {q.kind === "planned" && q.plan && tellMeWhen
                    ? tellMeWhen(q.plan.id)
                    : null}
                {q.reassure && q.kind !== "free" ? (
                    <p
                        className={cn(
                            "m-0 flex gap-2 text-mk-note leading-[1.45]",
                            muted,
                        )}
                    >
                        <ShieldCheck
                            aria-hidden
                            className="mt-0.5 size-[15px] shrink-0 text-mk-on-ink-accent"
                            strokeWidth={1.8}
                        />
                        <span>{q.reassure}</span>
                    </p>
                ) : null}
            </div>
            {q.aside ? (
                <p
                    className={cn(
                        "m-0 border-t border-mk-ink-hover pt-3.5 text-mk-note leading-normal",
                        muted,
                    )}
                >
                    {q.aside}{" "}
                    {cross && q.asideCross ? (
                        <a
                            href="#cross"
                            className={`text-mk-on-ink-accent underline decoration-brand-700 underline-offset-[3px] ${ring({ color: "paper" })}`}
                        >
                            See where
                        </a>
                    ) : null}
                </p>
            ) : null}
        </div>
    );
}

/** The answer's one main button: the plan's start, or Talk to us. */
function AnswerAction({
    q,
    cta,
    email,
    look = LOOK,
}: {
    q: QuoteView;
    cta: CalcCta;
    email: string;
    look?: PlanCtaLook;
}) {
    if (q.plan && q.kind === "planned") {
        // Nothing is on sale: the start is Free.
        return <>{cta({ ...q.plan, id: "free", paid: false }, look)}</>;
    }
    if (q.plan) return <>{cta(q.plan, look)}</>;
    return (
        <a
            href={`mailto:${email}?subject=${encodeURIComponent("A custom plan")}`}
            className={buttonClasses({ ...look })}
        >
            <Mail aria-hidden className="size-4" strokeWidth={1.8} />
            Talk to us by email
        </a>
    );
}

/**
 * Whether the phone's answer bar shows: once the calculator is above the
 * window, until the plan cards (`until`) come into it.
 */
function useAnswerBar(
    ref: React.RefObject<HTMLElement | null>,
    until?: string,
) {
    const [shown, setShown] = useState(false);
    useEffect(() => {
        const calc = ref.current;
        if (!calc) return;
        let frame = 0;
        const check = () => {
            frame = 0;
            const end = until ? document.getElementById(until) : null;
            const past = calc.getBoundingClientRect().bottom < 0;
            // Leaves once the plan cards fill the lower part of the window.
            const reached = end
                ? end.getBoundingClientRect().top < window.innerHeight * 0.6
                : false;
            setShown(past && !reached);
        };
        const onScroll = () => {
            if (!frame) frame = requestAnimationFrame(check);
        };
        window.addEventListener("scroll", onScroll, { passive: true });
        return () => {
            window.removeEventListener("scroll", onScroll);
            if (frame) cancelAnimationFrame(frame);
        };
    }, [ref, until]);
    return shown;
}

function AnswerBar({
    q,
    shown,
    cta,
    email,
}: {
    q: QuoteView;
    shown: boolean;
    cta: CalcCta;
    email: string;
}) {
    return (
        <div
            data-calc-bar
            data-shown={shown || undefined}
            inert={!shown}
            className="fixed inset-x-4 bottom-4 z-40 flex translate-y-[calc(100%+24px)] items-center gap-3 rounded-2xl bg-foreground py-2.5 pl-4 pr-2.5 text-background shadow-mk-hero transition-transform duration-base ease-out data-[shown]:translate-y-0 motion-reduce:transition-none min-[760px]:hidden"
        >
            <p className="m-0 grid min-w-0 flex-1 text-[12.5px] text-mk-on-ink">
                <span className="truncate">{q.bar.line}</span>
                <b className="font-display text-[20px] text-background">
                    {q.bar.total}
                </b>
            </p>
            <AnswerAction
                q={q}
                cta={cta}
                email={email}
                look={{
                    size: "md",
                    variant: "saffron",
                    className: "h-11 w-auto px-4",
                }}
            />
        </div>
    );
}

/** "When Pro starts to pay": the crossing, drawn from the catalogue's numbers. */
function Crossover({
    v,
}: {
    v: NonNullable<ReturnType<typeof crossoverView>>;
}) {
    const { low, high, pack, n } = v;
    const X = Math.max(20, Math.ceil((n * 1.5) / 20) * 20);
    const top = Math.max(low.price + X * pack.price, high.price);
    const step = niceStep(top / 6);
    let y0 = Math.floor(low.price / step) * step;
    if (y0 === low.price && y0 > 0) y0 -= step;
    const y1 = y0 + step * Math.ceil((top - y0) / step);
    const px = (k: number) => 64 + (560 * k) / X;
    const py = (m: number) => 312 - (292 * (m - y0)) / (y1 - y0);
    let path = `M${px(0)},${py(low.price)}`;
    for (let k = 1; k <= X; k++)
        path += ` H${px(k)} V${py(low.price + k * pack.price)}`;
    const cx = px(n - 0.5);
    // Past the chart (or past what the plan can add), no dot.
    const you = v.you.packs <= Math.min(X, pack.max) ? v.you.packs : null;
    const yTicks: number[] = [];
    for (let m = y0; m <= y1; m += step) yTicks.push(m);
    const xTicks = [0, X / 4, X / 2, (3 * X) / 4, X];
    return (
        <Container
            as="section"
            id="cross"
            aria-labelledby="cross-title"
            className="scroll-mt-6 pt-16 min-[760px]:pt-24"
        >
            <div className="grid items-center gap-5 min-[760px]:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] min-[760px]:gap-12">
                <div>
                    <h2
                        id="cross-title"
                        className="m-0 font-display text-[32px] font-bold leading-[1.05] tracking-[-0.03em] min-[760px]:text-[44px]"
                    >
                        {v.title}
                    </h2>
                    <p className="m-0 mt-4 text-[16.5px] leading-[1.6] text-mk-copy min-[760px]:text-[18px]">
                        {v.lede}
                    </p>
                    <ul className="m-0 mt-[22px] grid list-none gap-3.5 p-0">
                        {v.facts.map((f) => (
                            <li
                                key={f}
                                className="flex gap-2.5 text-[15.5px] text-mk-copy"
                            >
                                <Check
                                    aria-hidden
                                    className="mt-[3px] size-4 shrink-0 text-brand-500"
                                    strokeWidth={2.2}
                                />
                                {f}
                            </li>
                        ))}
                    </ul>
                </div>
                <figure className="m-0 rounded-2xl border border-border bg-card px-3 pb-3 pt-4 min-[760px]:px-6 min-[760px]:pb-4 min-[760px]:pt-6">
                    <svg
                        viewBox="0 0 640 360"
                        role="img"
                        aria-label={v.aria}
                        className="block h-auto w-full text-[12px]"
                    >
                        <rect
                            x={cx}
                            y={20}
                            width={624 - cx}
                            height={292}
                            className="fill-mk-tint"
                        />
                        {yTicks.map((m) => (
                            <g key={m}>
                                <line
                                    x1={64}
                                    x2={624}
                                    y1={py(m)}
                                    y2={py(m)}
                                    className="stroke-mk-line-row"
                                />
                                <text
                                    x={54}
                                    y={py(m) + 4}
                                    textAnchor="end"
                                    className="fill-muted-foreground"
                                >
                                    {v.money(m)}
                                </text>
                            </g>
                        ))}
                        {xTicks.map((k) => (
                            <text
                                key={k}
                                x={px(k)}
                                y={332}
                                textAnchor="middle"
                                className="fill-muted-foreground"
                            >
                                {k}
                            </text>
                        ))}
                        <path
                            d={path}
                            fill="none"
                            strokeWidth={2.5}
                            className="stroke-brand-500"
                        />
                        <line
                            x1={64}
                            x2={624}
                            y1={py(high.price)}
                            y2={py(high.price)}
                            strokeWidth={2.5}
                            className="stroke-foreground"
                        />
                        <line
                            x1={cx}
                            x2={cx}
                            y1={20}
                            y2={312}
                            strokeDasharray="4 4"
                            className="stroke-brand-500"
                        />
                        <text
                            x={cx + 8}
                            y={36}
                            className="fill-brand-700 text-[12.5px] font-semibold"
                        >
                            {v.crossLabel}
                        </text>
                        {you !== null ? (
                            <>
                                <circle
                                    cx={px(you)}
                                    cy={py(low.price + you * pack.price)}
                                    r={7}
                                    strokeWidth={2}
                                    className="fill-mk-saffron stroke-foreground"
                                />
                                <text
                                    x={Math.min(px(you) + 12, 470)}
                                    y={py(low.price + you * pack.price) + 22}
                                    className="fill-foreground text-[12.5px] font-semibold"
                                >
                                    {v.you.label}
                                </text>
                            </>
                        ) : null}
                        <text
                            x={620}
                            y={py(high.price) - 8}
                            textAnchor="end"
                            className="fill-foreground text-[12.5px] font-semibold"
                        >
                            {v.highLabel}
                        </text>
                        <text
                            x={344}
                            y={354}
                            textAnchor="middle"
                            className="fill-mk-copy"
                        >
                            {v.packsAxis}
                        </text>
                    </svg>
                    <figcaption className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-mk-note text-mk-copy">
                        <span className="inline-flex items-center gap-2">
                            <i
                                aria-hidden
                                className="inline-block h-[3px] w-[18px] rounded-sm bg-brand-500"
                            />
                            {v.lowLabel}
                        </span>
                        <span className="inline-flex items-center gap-2">
                            <i
                                aria-hidden
                                className="inline-block h-[3px] w-[18px] rounded-sm bg-foreground"
                            />
                            {high.name}
                        </span>
                        <span>{v.caption}</span>
                    </figcaption>
                </figure>
            </div>
        </Container>
    );
}

/** A round axis step near `raw`: 1, 2, 2.5 or 5 times a power of ten. */
function niceStep(raw: number): number {
    const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= raw) return m * p;
    return 10 * p;
}
