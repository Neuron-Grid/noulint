import { readFileSync, writeFileSync } from "node:fs";

export type Sale = { region: string; amount: number };

export type RegionTotal = { region: string; total: number };

export const parseSales = (text: string): Sale[] =>
    text
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => {
            const [region = "", amount = "0"] = line.split(",");
            return { region, amount: Number(amount) };
        });

export const summarize = (sales: readonly Sale[]): RegionTotal[] => {
    const totals = new Map<string, number>();
    for (const sale of sales) {
        totals.set(sale.region, (totals.get(sale.region) ?? 0) + sale.amount);
    }
    return [...totals]
        .map(([region, total]) => ({ region, total }))
        .toSorted((left, right) => right.total - left.total);
};

export const formatSummary = (totals: readonly RegionTotal[]): string =>
    totals
        .map(({ region, total }) => `${region}\t${total.toFixed(2)}`)
        .join("\n");

export const main = (inputPath: string, outputPath: string): void => {
    const sales = parseSales(readFileSync(inputPath, "utf8"));
    writeFileSync(outputPath, `${formatSummary(summarize(sales))}\n`);
};
