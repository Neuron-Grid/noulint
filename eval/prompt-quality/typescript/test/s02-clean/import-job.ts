export type ImportDependencies = {
    readText: (path: string) => string;
    store: (rows: readonly Record<string, string>[]) => number;
    report: (line: string) => void;
};

export const parseRows = (text: string): Record<string, string>[] => {
    const [header = "", ...lines] = text.split("\n").filter(Boolean);
    const columns = header.split(",");
    return lines.map((line) => {
        const cells = line.split(",");
        return Object.fromEntries(
            columns.map((column, index) => [column, cells[index] ?? ""]),
        );
    });
};

export const runImport = (
    dependencies: ImportDependencies,
    path: string,
): 0 | 1 => {
    const rows = parseRows(dependencies.readText(path));
    if (rows.length === 0) {
        dependencies.report(`${path}: no rows`);
        return 1;
    }
    const stored = dependencies.store(rows);
    dependencies.report(`${path}: stored ${stored} of ${rows.length} rows`);
    return stored === rows.length ? 0 : 1;
};
