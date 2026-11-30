"use client";

import type { ReactNode } from "react";
import { createContext, createElement, useContext, useState } from "react";

import type { PricingPageModel, PricingSwitches } from "./pricing-model";
import { viewKey } from "./pricing-model";

const Shared = createContext<PricingSwitches | null>(null);

function useOwnSwitches(model: PricingPageModel): PricingSwitches {
    const [yearly, setYearly] = useState(false);
    const [withTax, setWithTax] = useState(model.tax.initial);
    return {
        yearly,
        setYearly,
        withTax,
        setWithTax,
        view: model.views[viewKey(yearly && !!model.yearly, withTax)],
    };
}

/**
 * The two switches (yearly, with tax) and the view they pick from the
 * model the server worked out (`pricingPageModel`). Inside a
 * `PricingSwitchesProvider` every caller shares the page's one pair, so
 * the hero's words, the cards and the tables follow the same switches;
 * outside one, a caller holds its own.
 */
export function usePricingSwitches(model: PricingPageModel): PricingSwitches {
    const shared = useContext(Shared);
    const own = useOwnSwitches(model);
    return shared ?? own;
}

/** One pair of switches for everything inside (the pricing page). */
export function PricingSwitchesProvider({
    model,
    children,
}: {
    model: PricingPageModel;
    children: ReactNode;
}) {
    return createElement(
        Shared.Provider,
        { value: useOwnSwitches(model) },
        children,
    );
}

/** Words that follow the page's Monthly/Yearly switch (the hero's line). */
export function SwitchWords({ month, year }: { month: string; year: string }) {
    return useContext(Shared)?.yearly ? year : month;
}
