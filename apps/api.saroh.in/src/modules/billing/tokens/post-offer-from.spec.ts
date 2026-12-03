import type { PeriodBill } from "../period-bill";
import { postOfferFrom } from "./token-checkout-rules";

const bill = (renewal: number, after: number | null) =>
    ({
        period: { cycleEnd: "2030-01-03", anchorDay: 3 },
        next: { renewalTotalPaise: renewal, postOfferTotalPaise: after },
    }) as unknown as PeriodBill;

describe("the bill after an offer", () => {
    it("is announced from the first cycle at or after the offer's end", () => {
        expect(postOfferFrom(bill(1600, 2000), "2030-06-03")).toBe(
            "2030-06-03",
        );
    });

    it("is not announced when the offer leaves the bill as it is", () => {
        expect(postOfferFrom(bill(2000, 2000), "2030-06-03")).toBeNull();
    });
});
