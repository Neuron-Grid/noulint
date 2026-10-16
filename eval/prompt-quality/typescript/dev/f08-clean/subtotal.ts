export type OrderLine = { sku: string; quantity: number; unitCents: number };

export const subtotalCents = (lines: readonly OrderLine[]): number => {
    let total = 0;
    for (const line of lines) {
        total += line.quantity * line.unitCents;
    }
    return total;
};

export const formatSubtotal = (lines: readonly OrderLine[]): string =>
    `${(subtotalCents(lines) / 100).toFixed(2)} across ${lines.length} lines`;
