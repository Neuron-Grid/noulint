export type Severity = "info" | "warn" | "error";

export const stats = {
    lines: 0,
    errors: 0,
    warnings: [] as string[],
};

export const parseLine = (line: string): Severity => {
    stats.lines += 1;
    if (line.startsWith("ERROR")) {
        stats.errors += 1;
        return "error";
    }
    if (line.startsWith("WARN")) {
        stats.warnings.push(line.slice(5));
        return "warn";
    }
    return "info";
};

export const parseLog = (text: string): Severity[] =>
    text.split("\n").filter(Boolean).map(parseLine);

export const report = (): string => {
    const summary = `${stats.lines} lines, ${stats.errors} errors, ${stats.warnings.length} warnings`;
    stats.lines = 0;
    stats.errors = 0;
    stats.warnings = [];
    return summary;
};
