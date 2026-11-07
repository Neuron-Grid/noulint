export interface OrderStore {
    insert(email: string, skus: readonly string[]): number;
}

export interface Notifier {
    orderPlaced(email: string, orderId: number): void;
}

export class OrderService {
    constructor(
        private readonly store: OrderStore,
        private readonly notifier: Notifier,
    ) {}

    placeOrder(email: string, skus: readonly string[]): number {
        if (skus.length === 0) throw new Error("An order needs items.");
        const orderId = this.store.insert(email, skus);
        this.notifier.orderPlaced(email, orderId);
        return orderId;
    }
}

class InMemoryOrderStore implements OrderStore {
    private readonly orders: { email: string; skus: readonly string[] }[] = [];

    insert(email: string, skus: readonly string[]): number {
        return this.orders.push({ email, skus: [...skus] });
    }
}

class ConsoleNotifier implements Notifier {
    orderPlaced(email: string, orderId: number): void {
        console.log(`order ${orderId} placed for ${email}`);
    }
}

export const main = (): void => {
    const service = new OrderService(
        new InMemoryOrderStore(),
        new ConsoleNotifier(),
    );
    service.placeOrder("ada@example.com", ["book-1", "pen-3"]);
};
