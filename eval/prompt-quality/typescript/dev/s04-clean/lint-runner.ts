export type Finding = { line: number; message: string };

export type Check = {
    name: string;
    run: (lines: readonly string[]) => Finding[];
};

const perLine =
    (message: string, matches: (text: string) => boolean) =>
    (lines: readonly string[]): Finding[] =>
        lines.flatMap((text, index) =>
            matches(text) ? [{ line: index + 1, message }] : [],
        );

export const DEFAULT_CHECKS: readonly Check[] = [
    {
        name: "tabs",
        run: perLine("tab character", (text) => text.includes("\t")),
    },
    {
        name: "line-length",
        run: perLine("line too long", (text) => text.length > 100),
    },
    {
        name: "trailing-space",
        run: perLine("trailing space", (text) => /\s+$/.test(text)),
    },
];

export const runLint = (
    source: string,
    checks: readonly Check[],
): Finding[] => {
    const lines = source.split("\n");
    return checks
        .flatMap((check) => check.run(lines))
        .toSorted((left, right) => left.line - right.line);
};
