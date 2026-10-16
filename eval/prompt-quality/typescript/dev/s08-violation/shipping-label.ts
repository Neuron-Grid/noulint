export type Address = {
    name: string;
    street: string;
    city: string;
    postcode: string;
};

export interface OrderRepository {
    create(customerId: string, skus: readonly string[]): string;
    cancel(orderId: string): void;
    refund(orderId: string, amountCents: number): void;
    findAddress(orderId: string): Address | undefined;
    updateAddress(orderId: string, address: Address): void;
    exportCsv(): string;
    purgeOlderThan(days: number): number;
}

export const shippingLabel = (
    orders: OrderRepository,
    orderId: string,
): string | undefined => {
    const address = orders.findAddress(orderId);
    return address === undefined
        ? undefined
        : [
              address.name,
              address.street,
              `${address.postcode} ${address.city}`,
          ].join("\n");
};
