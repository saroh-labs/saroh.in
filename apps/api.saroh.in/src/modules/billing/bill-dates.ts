/**
 * The calendar days Saroh's own bills are counted in (billing map U4): IST
 * days on both editions, written "YYYY-MM-DD", a cycle's end exclusive (the
 * next cycle's start). Pure: no clock, no database. Bad input throws a
 * `RangeError` rather than being read as something else.
 */

/** An IST calendar day, "YYYY-MM-DD". */
export type IstDay = string;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;
// Asia/Kolkata (SAROH_TIMEZONE) has kept +05:30 with no daylight saving since 1945.
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

function parts(day: IstDay): { y: number; m: number; d: number } {
    const match = DAY.exec(day);
    if (!match) throw new RangeError(`Not a day: ${String(day)}`);
    const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) {
        throw new RangeError(`Not a day: ${day}`);
    }
    return { y, m, d };
}

function daysInMonth(y: number, m: number): number {
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const write = (y: number, m: number, d: number): IstDay =>
    `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

/** The calendar day `at` falls on in India. */
export function istDayOf(at: Date): IstDay {
    const t = at.getTime();
    if (Number.isNaN(t)) throw new RangeError("Not a date");
    return new Date(t + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** That day's 00:00 in India, as an instant. */
export function istStartOf(day: IstDay): Date {
    const { y, m, d } = parts(day);
    return new Date(Date.UTC(y, m - 1, d) - IST_OFFSET_MS);
}

/**
 * The same anchor day `months` later, clamped to that month's last day:
 * 31 Jan, 1, 31 → 28 Feb; 28 Feb, 1, 31 → 31 Mar.
 */
export function addMonthsAnchored(
    day: IstDay,
    months: number,
    anchorDay: number,
): IstDay {
    const { y, m } = parts(day);
    if (!Number.isInteger(months) || months < 0) {
        throw new RangeError(`Months must be a whole number, 0 or more`);
    }
    if (!Number.isInteger(anchorDay) || anchorDay < 1 || anchorDay > 31) {
        throw new RangeError(`An anchor day is 1 to 31`);
    }
    const index = y * 12 + (m - 1) + months;
    const ty = Math.floor(index / 12);
    const tm = (index % 12) + 1;
    return write(ty, tm, Math.min(anchorDay, daysInMonth(ty, tm)));
}

/** A cycle's end (exclusive): a month or a year on, at the anchor. */
export function cycleEndOf(
    start: IstDay,
    cycle: "month" | "year",
    anchorDay: number,
): IstDay {
    return addMonthsAnchored(start, cycle === "year" ? 12 : 1, anchorDay);
}

/** Whole days from `a` to `b` (b − a); 0 when they are the same day. */
export function daysBetween(a: IstDay, b: IstDay): number {
    const pa = parts(a);
    const pb = parts(b);
    return Math.round(
        (Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) /
            DAY_MS,
    );
}

/** The day of the month of `day` (1–31). */
export function dayOf(day: IstDay): number {
    return parts(day).d;
}

/** The launch offer's end (exclusive): `months` on from the first payment's day (R8). */
export function offerEndFor(firstPaidOn: IstDay, months: number): IstDay {
    return addMonthsAnchored(firstPaidOn, months, dayOf(firstPaidOn));
}

/** `day` plus `n` days (n may be negative). */
export function addDays(day: IstDay, n: number): IstDay {
    const { y, m, d } = parts(day);
    if (!Number.isInteger(n)) throw new RangeError("Days must be whole");
    return new Date(Date.UTC(y, m - 1, d) + n * DAY_MS)
        .toISOString()
        .slice(0, 10);
}
