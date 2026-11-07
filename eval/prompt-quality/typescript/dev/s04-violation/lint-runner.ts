export type Finding = { line: number; message: string };

const checkTabs = (lines: readonly string[]): Finding[] =>
    lines.flatMap((text, index) =>
        text.includes("\t")
            ? [{ line: index + 1, message: "tab character" }]
            : [],
    );

const checkLineLength = (lines: readonly string[]): Finding[] =>
    lines.flatMap((text, index) =>
        text.length > 100
            ? [{ line: index + 1, message: "line too long" }]
            : [],
    );

const checkTrailingSpace = (lines: readonly string[]): Finding[] =>
    lines.flatMap((text, index) =>
        /\s+$/.test(text)
            ? [{ line: index + 1, message: "trailing space" }]
            : [],
    );

export const runLint = (source: string): Finding[] => {
    const lines = source.split("\n");
    const findings: Finding[] = [];
    findings.push(...checkTabs(lines));
    findings.push(...checkLineLength(lines));
    findings.push(...checkTrailingSpace(lines));
    return findings.toSorted((left, right) => left.line - right.line);
};

export const enabledCheckNames = (): string[] => [
    "tabs",
    "line-length",
    "trailing-space",
];
