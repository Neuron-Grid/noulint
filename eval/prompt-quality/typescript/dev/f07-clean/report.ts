export type Row = { name: string; active: boolean; amount: number };

export const parseRows = (csv: string): Row[] =>
    csv
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => {
            const [name = "", active = "", amount = "0"] = line.split(",");
            return { name, active: active === "yes", amount: Number(amount) };
        });

export const activeRows = (rows: readonly Row[]): Row[] =>
    rows.filter((row) => row.active);

export const total = (rows: readonly Row[]): number =>
    rows.reduce((sum, row) => sum + row.amount, 0);

export const renderReport = (rows: readonly Row[]): string =>
    `${rows.length} active, total ${total(rows)}`;

export const runReport = (csv: string): string =>
    renderReport(activeRows(parseRows(csv)));
