/** One line and its LF, CRLF, or CR terminator, or a final unterminated line. */
const PHYSICAL_LINE = /[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/gu;

/**
 * Splits text into physical lines that keep their LF, CRLF, or CR terminators,
 * so joining the result reproduces the input exactly.
 */
export const physicalLines = (content: string): string[] =>
    content.match(PHYSICAL_LINE) ?? [];
