import type { Catalog } from "@saroh/pricing-catalog";
import { describe, expect, it } from "vitest";

import { packTimingNotes } from "./pricing-usage";

const yearly = (on: boolean) => ({ yearly: { on, paid: 10 } }) as Catalog;

/** When a pack is paid, by the site's billing path (owner, 1 Dec 2026). */
describe("packTimingNotes", () => {
    it("token path: paid on adding with a credit; a yearly plan's packs monthly from the first", () => {
        expect(packTimingNotes(yearly(true), { tokens: true })).toEqual([
            "A pack is paid when you add it, and you're credited for the days you'd already paid.",
            "On a yearly plan, packs and extra team members are paid monthly, from the day you add the first.",
        ]);
        expect(packTimingNotes(yearly(false), { tokens: true })).toHaveLength(
            1,
        );
    });

    it("old path: billed after the month; a year paid once charges the rest of the year on adding", () => {
        expect(packTimingNotes(yearly(true), { tokens: false })).toEqual([
            "A pack is billed after the month it covers. Added part-way through, it costs only the days left.",
            "On a yearly plan, a pack is paid when you add it, for the rest of your year.",
        ]);
    });

    it("a site that can't say which path: nothing", () => {
        expect(packTimingNotes(yearly(true), {})).toEqual([]);
    });
});
