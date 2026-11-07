export type SaleRow = { date: string; region: string; cents: number };

const escapeCell = (text: string): string =>
    /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;

export const writeSalesCsv = (rows: readonly SaleRow[]): string =>
    [
        "date,region,amount",
        ...rows.map((row) =>
            [
                row.date,
                escapeCell(row.region),
                (row.cents / 100).toFixed(2),
            ].join(","),
        ),
    ].join("\n");
