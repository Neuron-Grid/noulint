/** A strict parse: the value, or why the text is not acceptable JSON. */
export type StrictJsonParse =
    | { ok: true; value: unknown }
    | { ok: false; reason: "invalid-json" | "duplicate-key" };

type StrictJsonFailureReason = Extract<
    StrictJsonParse,
    { ok: false }
>["reason"];

/** Unwinds a nested parse to the public boundary, which returns it as data. */
class StrictJsonFailure extends Error {
    readonly reason: StrictJsonFailureReason;

    constructor(reason: StrictJsonFailureReason) {
        super(reason);
        this.reason = reason;
    }
}

/** A parsed value and the index just after it. */
type Parsed<T> = { value: T; end: number };

type ItemParser<T> = (text: string, start: number) => Parsed<T>;

const invalid = () => new StrictJsonFailure("invalid-json");

const skipWhitespace = (text: string, start: number) => {
    const whitespace = /[\t\n\r ]*/y;
    whitespace.lastIndex = start;
    return whitespace.exec(text) === null ? start : whitespace.lastIndex;
};

/** Parses a string token; JSON.parse decodes escapes and rejects raw control characters. */
const parseString = (text: string, start: number): Parsed<string> => {
    const token = /"(?:[^"\\]|\\[\s\S])*"/y;
    token.lastIndex = start;
    const match = token.exec(text);
    if (match === null) throw invalid();
    const value: unknown = (() => {
        try {
            return JSON.parse(match[0]);
        } catch {
            throw invalid();
        }
    })();
    if (typeof value !== "string") throw invalid();
    return { value, end: token.lastIndex };
};

const parseNumber = (text: string, start: number): Parsed<number> => {
    const token = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
    token.lastIndex = start;
    const match = token.exec(text);
    if (match === null) throw invalid();
    const value = Number(match[0]);
    if (!Number.isFinite(value)) throw invalid();
    return { value, end: token.lastIndex };
};

const LITERALS = [
    ["true", true],
    ["false", false],
    ["null", null],
] as const;

/**
 * Parses comma-separated items up to `close`, starting just after the opening
 * bracket; returns the items and the index after `close`.
 */
const parseDelimited = <T>(
    text: string,
    start: number,
    close: "}" | "]",
    parseItem: ItemParser<T>,
): Parsed<T[]> => {
    const items: T[] = [];
    let index = skipWhitespace(text, start);
    if (text[index] === close) return { value: items, end: index + 1 };
    while (index < text.length) {
        const item = parseItem(text, index);
        items.push(item.value);
        index = skipWhitespace(text, item.end);
        if (text[index] === close) return { value: items, end: index + 1 };
        if (text[index] !== ",") throw invalid();
        index += 1;
    }
    throw invalid();
};

/** Parses `"key": value`, rejecting a key already seen in the same object. */
const memberParser =
    (seenKeys: Set<string>): ItemParser<readonly [string, unknown]> =>
    (text, start) => {
        const keyStart = skipWhitespace(text, start);
        if (text[keyStart] !== '"') throw invalid();
        const key = parseString(text, keyStart);
        if (seenKeys.has(key.value))
            throw new StrictJsonFailure("duplicate-key");
        seenKeys.add(key.value);
        const colon = skipWhitespace(text, key.end);
        if (text[colon] !== ":") throw invalid();
        const member = parseValue(text, colon + 1);
        return { value: [key.value, member.value], end: member.end };
    };

const parseObject = (text: string, start: number): Parsed<object> => {
    const members = parseDelimited(
        text,
        start + 1,
        "}",
        memberParser(new Set()),
    );
    return { value: Object.fromEntries(members.value), end: members.end };
};

const parseArray = (text: string, start: number): Parsed<unknown[]> =>
    parseDelimited(text, start + 1, "]", parseValue);

const parseValue = (text: string, start: number): Parsed<unknown> => {
    const index = skipWhitespace(text, start);
    const character = text[index];
    if (character === '"') return parseString(text, index);
    if (character === "{") return parseObject(text, index);
    if (character === "[") return parseArray(text, index);
    const literal = LITERALS.find(([token]) => text.startsWith(token, index));
    return literal === undefined
        ? parseNumber(text, index)
        : { value: literal[1], end: index + literal[0].length };
};

/**
 * Parses JSON while rejecting duplicate object keys, including keys that become
 * equal after JSON escape decoding. Failures are returned, not thrown; text the
 * parser cannot finish, such as nesting deeper than its stack, is invalid JSON.
 * @param text Untrusted JSON text.
 */
export const parseStrictJson = (text: string): StrictJsonParse => {
    try {
        const parsed = parseValue(text, 0);
        return skipWhitespace(text, parsed.end) === text.length
            ? { ok: true, value: parsed.value }
            : { ok: false, reason: "invalid-json" };
    } catch (error) {
        return {
            ok: false,
            reason:
                error instanceof StrictJsonFailure
                    ? error.reason
                    : "invalid-json",
        };
    }
};
