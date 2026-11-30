import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RazorpayId, shortRazorpayId } from "./razorpay-id";

describe("a Razorpay id, short (board BT8)", () => {
    it("keeps the prefix and a little of each end; a short id stays whole", () => {
        expect(shortRazorpayId("order_Pq7Lw2abcdefgha81c")).toBe(
            "order_Pq7Lw2…a81c",
        );
        expect(shortRazorpayId("order_Short1")).toBe("order_Short1");
    });

    it("says the whole id in its title and to a screen reader", () => {
        const html = renderToStaticMarkup(
            <RazorpayId id="order_Pq7Lw2abcdefgha81c" short />,
        );
        expect(html).toContain(">order_Pq7Lw2…a81c<");
        expect(html).toContain('aria-label="order_Pq7Lw2abcdefgha81c"');
    });
});
