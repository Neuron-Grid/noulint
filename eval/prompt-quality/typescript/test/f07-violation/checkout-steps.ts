export type Context = Map<string, unknown>;

const priceItems = (context: Context): void => {
    const items = context.get("items") as { cents: number; quantity: number }[];
    context.set(
        "subtotal",
        items.reduce((sum, item) => sum + item.cents * item.quantity, 0),
    );
};

const applyCoupon = (context: Context): void => {
    const subtotal = context.get("subtotal") as number;
    context.set(
        "discount",
        context.get("coupon") === "SPRING" ? subtotal * 0.1 : 0,
    );
};

const addTax = (context: Context): void => {
    const base =
        (context.get("subtotal") as number) -
        (context.get("discount") as number);
    context.set(
        "tax",
        base * ((context.get("taxRate") as number | undefined) ?? 0.2),
    );
    context.set("total", base + (context.get("tax") as number));
};

const STEPS = [priceItems, applyCoupon, addTax];

export const runCheckout = (context: Context): Context => {
    for (const step of STEPS) step(context);
    return context;
};
