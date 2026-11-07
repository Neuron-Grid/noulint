export type Item = { cents: number; quantity: number };
export type Priced = { subtotal: number };
export type Discounted = Priced & { discount: number };
export type Invoice = Discounted & { tax: number; total: number };

export const price = (items: readonly Item[]): Priced => ({
    subtotal: items.reduce((sum, item) => sum + item.cents * item.quantity, 0),
});

export const applyCoupon = (
    priced: Priced,
    coupon: string | undefined,
): Discounted => ({
    ...priced,
    discount: coupon === "SPRING" ? priced.subtotal * 0.1 : 0,
});

export const addTax = (discounted: Discounted, taxRate: number): Invoice => {
    const base = discounted.subtotal - discounted.discount;
    const tax = base * taxRate;
    return { ...discounted, tax, total: base + tax };
};

export const checkout = (
    items: readonly Item[],
    coupon: string | undefined,
    taxRate: number,
): Invoice => addTax(applyCoupon(price(items), coupon), taxRate);
