export type Order = { id: string; customerId: string; totalCents: number };

export type CustomerOrders = {
    customerId: string;
    orderIds: readonly string[];
    totalCents: number;
};

export const groupByCustomer = (orders: readonly Order[]): CustomerOrders[] => {
    const groups = new Map<
        string,
        { orderIds: string[]; totalCents: number }
    >();
    for (const order of orders) {
        const group = groups.get(order.customerId) ?? {
            orderIds: [],
            totalCents: 0,
        };
        group.orderIds.push(order.id);
        group.totalCents += order.totalCents;
        groups.set(order.customerId, group);
    }
    return [...groups].map(([customerId, group]) => ({
        customerId,
        orderIds: group.orderIds,
        totalCents: group.totalCents,
    }));
};
