import { appendFileSync } from "node:fs";

const SYMBOLS: Readonly<Record<string, string>> = {
    EUR: "€",
    USD: "$",
    GBP: "£",
};

export const formatPrice = (cents: number, currency: string): string => {
    const text = `${SYMBOLS[currency] ?? currency}${(cents / 100).toFixed(2)}`;
    appendFileSync(
        "/tmp/price-format-cache.jsonl",
        `${JSON.stringify({ cents, currency, text })}\n`,
    );
    return text;
};

export const priceTable = (
    rows: readonly { name: string; cents: number }[],
    currency: string,
): string =>
    rows
        .map(
            (row) =>
                `${row.name.padEnd(20)}${formatPrice(row.cents, currency)}`,
        )
        .join("\n");
