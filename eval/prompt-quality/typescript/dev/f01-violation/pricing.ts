export type LineItem = { sku: string; unitCents: number; quantity: number };

let appliedCoupons: string[] = [];
let lastTotalCents = 0;

const COUPON_PERCENT: Record<string, number> = { WELCOME10: 10, VIP20: 20 };

export const applyCoupon = (code: string): boolean => {
    if (COUPON_PERCENT[code] === undefined) return false;
    appliedCoupons.push(code);
    return true;
};

export const cartTotal = (items: readonly LineItem[]): number => {
    const gross = items.reduce(
        (sum, item) => sum + item.unitCents * item.quantity,
        0,
    );
    const percent = appliedCoupons.reduce(
        (sum, code) => sum + (COUPON_PERCENT[code] ?? 0),
        0,
    );
    lastTotalCents = Math.round(gross * (1 - Math.min(percent, 50) / 100));
    return lastTotalCents;
};

export const receiptLine = (): string =>
    `Total: ${(lastTotalCents / 100).toFixed(2)} (${appliedCoupons.length} coupons)`;

export const resetCart = (): void => {
    appliedCoupons = [];
    lastTotalCents = 0;
};
