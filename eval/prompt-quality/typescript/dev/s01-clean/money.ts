export type Currency = "EUR" | "USD" | "JPY";

export type Money = { readonly cents: number; readonly currency: Currency };

const DECIMALS: Readonly<Record<Currency, number>> = { EUR: 2, USD: 2, JPY: 0 };

export const money = (cents: number, currency: Currency): Money => ({
    cents,
    currency,
});

export const add = (left: Money, right: Money): Money | undefined =>
    left.currency === right.currency
        ? money(left.cents + right.cents, left.currency)
        : undefined;

export const parseMoney = (
    text: string,
    currency: Currency,
): Money | undefined => {
    const value = Number(text);
    return Number.isFinite(value)
        ? money(Math.round(value * 10 ** DECIMALS[currency]), currency)
        : undefined;
};

export const formatMoney = ({ cents, currency }: Money): string =>
    `${(cents / 10 ** DECIMALS[currency]).toFixed(DECIMALS[currency])} ${currency}`;
