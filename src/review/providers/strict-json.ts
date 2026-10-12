/**
 * Parses JSON while rejecting duplicate object keys, including keys that become
 * equal after JSON escape decoding.
 * @param text Untrusted JSON text.
 */
export const parseStrictJson = (text: string) => {
    let index = 0;

    const invalidJson = () => new Error("Invalid JSON.");
    const skipWhitespace = () => {
        while (index < text.length && /[\t\n\r ]/.test(text[index] ?? "")) {
            index += 1;
        }
    };
    const parseString = () => {
        const start = index;
        index += 1;
        let escaped = false;
        while (index < text.length) {
            const character = text[index] ?? "";
            if (escaped) {
                escaped = false;
                index += 1;
                continue;
            }
            if (character === "\\") {
                escaped = true;
                index += 1;
                continue;
            }
            if (character === '"') {
                index += 1;
                try {
                    const value: unknown = JSON.parse(text.slice(start, index));
                    if (typeof value !== "string") throw invalidJson();
                    return value;
                } catch {
                    throw invalidJson();
                }
            }
            if (character.charCodeAt(0) < 0x20) throw invalidJson();
            index += 1;
        }
        throw invalidJson();
    };

    const parseValue = () => {
        skipWhitespace();
        const character = text[index];
        if (character === '"') return parseString();
        if (character === "{") return parseObject();
        if (character === "[") return parseArray();
        if (character === "t" && text.slice(index, index + 4) === "true") {
            index += 4;
            return true;
        }
        if (character === "f" && text.slice(index, index + 5) === "false") {
            index += 5;
            return false;
        }
        if (character === "n" && text.slice(index, index + 4) === "null") {
            index += 4;
            return null;
        }

        const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(
            text.slice(index),
        );
        if (number === null) throw invalidJson();
        index += number[0].length;
        const value = Number(number[0]);
        if (!Number.isFinite(value)) throw invalidJson();
        return value;
    };

    const parseObject = () => {
        index += 1;
        skipWhitespace();
        const entries: Array<[string, unknown]> = [];
        const keys = new Set<string>();
        if (text[index] === "}") {
            index += 1;
            return Object.fromEntries(entries);
        }
        while (index < text.length) {
            skipWhitespace();
            if (text[index] !== '"') throw invalidJson();
            const key = parseString();
            if (keys.has(key)) throw new Error("Duplicate JSON object key.");
            keys.add(key);
            skipWhitespace();
            if (text[index] !== ":") throw invalidJson();
            index += 1;
            entries.push([key, parseValue()]);
            skipWhitespace();
            if (text[index] === "}") {
                index += 1;
                return Object.fromEntries(entries);
            }
            if (text[index] !== ",") throw invalidJson();
            index += 1;
        }
        throw invalidJson();
    };

    const parseArray = () => {
        index += 1;
        skipWhitespace();
        const values: unknown[] = [];
        if (text[index] === "]") {
            index += 1;
            return values;
        }
        while (index < text.length) {
            values.push(parseValue());
            skipWhitespace();
            if (text[index] === "]") {
                index += 1;
                return values;
            }
            if (text[index] !== ",") throw invalidJson();
            index += 1;
        }
        throw invalidJson();
    };

    const value = parseValue();
    skipWhitespace();
    if (index !== text.length) throw invalidJson();
    return value;
};
