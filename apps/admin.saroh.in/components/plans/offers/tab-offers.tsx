"use client";

import { planTaxed } from "@/lib/plan-money";
import { AddonsPanel } from "./addons-panel";
import { CouponsPanel } from "./coupons-panel";
import { OfferAutopay } from "./offer-autopay";
import { OfferGst } from "./offer-gst";
import { OfferLaunch } from "./offer-launch";
import { OfferTrials } from "./offer-trials";
import { OfferYearly } from "./offer-yearly";

/**
 * The Offers tab (plans catalogue U9): yearly billing, which price the
 * pricing page shows first, free trials, how many charges one autopay
 * covers (DEC-161) with its autopay steps, the launch offer (billing map
 * U3) and add-ons, all part of the shared draft; and coupons,
 * which aren't, and apply as soon as they are saved. No heading of its
 * own: the tab's label already says "Offers".
 */
export function TabOffers() {
    return (
        <section aria-label="Offers" className="grid gap-3.5 text-[13.5px]">
            <p className="text-[12.5px] text-muted-foreground">
                What a business can get on top of a plan&apos;s price, one card
                each. These go live with the next published version. Coupons are
                the exception: they apply as soon as they are saved.
            </p>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-3.5">
                <OfferYearly />
                {/* No tax on an export catalogue (Global, stage 9). */}
                {planTaxed() ? <OfferGst /> : null}
                <OfferTrials />
                <OfferAutopay />
            </div>
            {/* Full width, its prices a table by plan (board BT9). */}
            <OfferLaunch />
            <AddonsPanel />
            <CouponsPanel />
        </section>
    );
}
