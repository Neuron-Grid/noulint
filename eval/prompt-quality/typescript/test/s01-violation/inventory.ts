export type StockItem = {
    sku: string;
    onHand: number;
    costCents: number;
    supplierEmail: string;
};

export class InventoryManager {
    private readonly items = new Map<string, StockItem>();

    importCsv(csv: string): number {
        for (const line of csv.split("\n").slice(1)) {
            const [sku = "", onHand = "0", cost = "0", supplierEmail = ""] =
                line.split(";");
            if (sku !== "") {
                this.items.set(sku, {
                    sku,
                    onHand: Number(onHand),
                    costCents: Number(cost),
                    supplierEmail,
                });
            }
        }
        return this.items.size;
    }

    adjust(sku: string, delta: number): void {
        const item = this.items.get(sku);
        if (item !== undefined) item.onHand = Math.max(0, item.onHand + delta);
    }

    retailPriceCents(sku: string, season: "regular" | "holiday"): number {
        const cost = this.items.get(sku)?.costCents ?? 0;
        const markup = season === "holiday" ? 1.6 : 1.4;
        return Math.ceil((cost * markup) / 5) * 5;
    }

    reorderEmail(sku: string): string | undefined {
        const item = this.items.get(sku);
        if (item === undefined || item.onHand > 10) return undefined;
        return `To: ${item.supplierEmail}\nSubject: Reorder ${sku}\n\nPlease ship 50 units of ${sku}.`;
    }
}
