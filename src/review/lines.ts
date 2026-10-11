/**
 * Splits text into physical lines that keep their LF, CRLF, or CR terminators,
 * so joining the result reproduces the input exactly.
 */
export const physicalLines = (content: string) => {
    const lines: string[] = [];
    let start = 0;

    for (let index = 0; index < content.length; index += 1) {
        const character = content[index];
        if (character !== "\n" && character !== "\r") continue;

        const lineEnd =
            character === "\r" && content[index + 1] === "\n"
                ? index + 2
                : index + 1;
        lines.push(content.slice(start, lineEnd));
        index = lineEnd - 1;
        start = lineEnd;
    }

    if (start < content.length) lines.push(content.slice(start));
    return lines;
};
