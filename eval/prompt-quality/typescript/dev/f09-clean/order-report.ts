export type Order = { customer: string; amount: number; currency: string };

export const parseOrder = (line: string): Order | undefined => {
    const [customer = "", amountText = "", currency = ""] = line
        .trim()
        .split(",");
    const amount = Number(amountText);
    return customer === "" || !Number.isFinite(amount) || amount < 0
        ? undefined
        : { customer, amount, currency };
};

export const toEur = (order: Order, eurPerUsd: number): number =>
    order.currency === "USD" ? order.amount * eurPerUsd : order.amount;

export const totalsByCustomer = (
    orders: readonly Order[],
    eurPerUsd: number,
): [string, number][] => {
    const totals = new Map<string, number>();
    for (const order of orders) {
        totals.set(
            order.customer,
            (totals.get(order.customer) ?? 0) + toEur(order, eurPerUsd),
        );
    }
    return [...totals].toSorted((left, right) => right[1] - left[1]);
};

export const renderTotals = (totals: readonly [string, number][]): string =>
    [
        "customer,total_eur",
        ...totals.map(([name, total]) => `${name},${total.toFixed(2)}`),
    ].join("\n");

export const orderReport = (csv: string, eurPerUsd: number): string => {
    const orders = csv.split("\n").flatMap((line) => parseOrder(line) ?? []);
    return renderTotals(totalsByCustomer(orders, eurPerUsd));
};
