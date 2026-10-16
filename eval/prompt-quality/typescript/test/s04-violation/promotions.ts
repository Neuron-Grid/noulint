export type Line = {
    sku: string;
    category: string;
    cents: number;
    quantity: number;
};
export type Customer = { loyaltyYears: number };

export const checkoutTotal = (
    lines: readonly Line[],
    customer: Customer,
    month: number,
): number => {
    let total = lines.reduce(
        (sum, line) => sum + line.cents * line.quantity,
        0,
    );

    const books = lines.filter((line) => line.category === "books");
    const bookUnits = books.reduce((sum, line) => sum + line.quantity, 0);
    if (bookUnits >= 3) {
        const cheapest = Math.min(...books.map((line) => line.cents));
        total -= cheapest * Math.floor(bookUnits / 3);
    }

    if (month === 12) total = Math.round(total * 0.9);

    if (customer.loyaltyYears >= 5) total -= 500;
    else if (customer.loyaltyYears >= 2) total -= 200;

    return Math.max(0, total);
};
