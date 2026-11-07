export type Column<T> = { header: string; value: (row: T) => string | number };

const escapeCell = (value: string | number): string => {
    const text = String(value);
    return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

export const renderCsv = <T>(
    rows: readonly T[],
    columns: readonly Column<T>[],
): string => {
    const out: string[] = [
        columns.map((column) => escapeCell(column.header)).join(","),
    ];
    for (const row of rows) {
        out.push(
            columns.map((column) => escapeCell(column.value(row))).join(","),
        );
    }
    return out.join("\n");
};
