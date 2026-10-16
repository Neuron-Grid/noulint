export type Token =
    | { kind: "number"; value: number }
    | { kind: "symbol"; value: "+" | "-" | "*" | "/" | "(" | ")" };

const SYMBOLS = ["+", "-", "*", "/", "(", ")"] as const;

const symbolAt = (input: string, position: number) =>
    SYMBOLS.find((symbol) => symbol === input.charAt(position));

const numberEnd = (input: string, start: number): number => {
    let end = start;
    while (end < input.length && /[\d.]/.test(input.charAt(end))) end += 1;
    return end;
};

export const tokenize = (input: string): readonly Token[] => {
    const tokens: Token[] = [];
    let position = 0;
    while (position < input.length) {
        const end = numberEnd(input, position);
        const symbol = symbolAt(input, position);
        if (end > position) {
            tokens.push({
                kind: "number",
                value: Number(input.slice(position, end)),
            });
            position = end;
            continue;
        }
        if (symbol !== undefined)
            tokens.push({ kind: "symbol", value: symbol });
        position += 1;
    }
    return tokens;
};
