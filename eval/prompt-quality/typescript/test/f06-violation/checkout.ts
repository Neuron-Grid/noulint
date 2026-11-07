export type CartLine = { sku: string; cents: number; quantity: number };

export const finalPriceCents = (lines: readonly CartLine[]): number => {
    const gross = lines.reduce(
        (sum, line) => sum + line.cents * line.quantity,
        0,
    );
    const promoPercent = Number(process.env["PROMO_PERCENT"] ?? "0");
    const discounted = gross * (1 - promoPercent / 100);
    return process.env["ROUNDING"] === "down"
        ? Math.floor(discounted)
        : Math.round(discounted);
};

export const savingsCents = (lines: readonly CartLine[]): number =>
    lines.reduce((sum, line) => sum + line.cents * line.quantity, 0) -
    finalPriceCents(lines);
