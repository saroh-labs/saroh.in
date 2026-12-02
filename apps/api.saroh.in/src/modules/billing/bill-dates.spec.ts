import {
    addMonthsAnchored,
    cycleEndOf,
    daysBetween,
    istDayOf,
    istStartOf,
    offerEndFor,
} from "./bill-dates";

describe("bill dates (billing map U4)", () => {
    it("keeps the anchor through short months", () => {
        expect(addMonthsAnchored("2030-01-31", 1, 31)).toBe("2030-02-28");
        expect(addMonthsAnchored("2030-02-28", 1, 31)).toBe("2030-03-31");
        expect(cycleEndOf("2032-01-31", "month", 31)).toBe("2032-02-29");
        expect(cycleEndOf("2032-02-29", "year", 29)).toBe("2033-02-28");
        expect(addMonthsAnchored("2033-02-28", 36, 29)).toBe("2036-02-29");
    });

    it("reads the day in India", () => {
        expect(istDayOf(new Date("2030-06-15T18:29:00Z"))).toBe("2030-06-15");
        expect(istDayOf(new Date("2030-06-15T18:31:00Z"))).toBe("2030-06-16");
        expect(istStartOf("2030-06-16").toISOString()).toBe(
            "2030-06-15T18:30:00.000Z",
        );
    });

    it("ends an offer `months` on, exclusive", () => {
        expect(offerEndFor("2030-03-01", 5)).toBe("2030-08-01");
        expect(offerEndFor("2030-01-31", 1)).toBe("2030-02-28");
    });

    it("counts whole days", () => {
        expect(daysBetween("2030-06-16", "2030-07-01")).toBe(15);
        expect(daysBetween("2030-06-16", "2030-06-16")).toBe(0);
        expect(daysBetween("2030-04-01", "2031-04-01")).toBe(365);
    });

    it("throws on a bad day, anchor or months", () => {
        expect(() => istStartOf("2030-02-30")).toThrow(RangeError);
        expect(() => daysBetween("2030-6-1", "2030-07-01")).toThrow(RangeError);
        expect(() => addMonthsAnchored("2030-01-01", 1, 0)).toThrow(RangeError);
        expect(() => addMonthsAnchored("2030-01-01", 1, 32)).toThrow(
            RangeError,
        );
        expect(() => addMonthsAnchored("2030-01-01", -1, 1)).toThrow(
            RangeError,
        );
        expect(() => istDayOf(new Date("nope"))).toThrow(RangeError);
    });
});
