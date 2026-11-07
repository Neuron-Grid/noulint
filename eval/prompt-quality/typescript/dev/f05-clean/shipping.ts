export type Zone = "domestic" | "neighbor" | "overseas";

const RATE_CENTS_PER_KG: Readonly<Record<Zone, number>> = Object.freeze({
    domestic: 450,
    neighbor: 900,
    overseas: 2100,
});

const MINIMUM_CENTS = 300;

export const shippingCost = (weightKg: number, zone: Zone): number =>
    Math.max(MINIMUM_CENTS, Math.ceil(weightKg * RATE_CENTS_PER_KG[zone]));

export const cheapestZone = (weightKg: number, zones: readonly Zone[]) =>
    zones.toSorted(
        (left, right) =>
            shippingCost(weightKg, left) - shippingCost(weightKg, right),
    )[0];
