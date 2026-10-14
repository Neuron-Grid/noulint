import { expect, test } from "bun:test";

import { parseStrictJson } from "@/src/review/providers/strict-json.ts";

test("strict JSON parses the same values as JSON.parse for valid input", () => {
    const samples = [
        '{"a":[1,-2.5e3,0.25,true,false,null],"b":{"c":"\\u00e9\\n"}}',
        " [ ] ",
        "{}",
        '"\\ud83d\\ude00"',
        "0",
        '{"__proto__":{"polluted":true}}',
    ];
    for (const sample of samples) {
        expect(parseStrictJson(sample)).toEqual({
            ok: true,
            value: JSON.parse(sample),
        });
    }
    const parsed = parseStrictJson('{"__proto__":{"polluted":true}}');
    expect(parsed.ok && Object.getPrototypeOf(parsed.value)).toBe(
        Object.prototype,
    );
});

test("strict JSON reports duplicate keys, including escape-equivalent keys", () => {
    expect(parseStrictJson('{"a":1,"a":2}')).toEqual({
        ok: false,
        reason: "duplicate-key",
    });
    expect(parseStrictJson('{"a":1,"\\u0061":2}')).toEqual({
        ok: false,
        reason: "duplicate-key",
    });
    expect(parseStrictJson('{"a":{"a":1},"b":{"a":2}}').ok).toBe(true);
    // The duplicate is reported before a later syntax error in its value.
    expect(parseStrictJson('{"a":1,"a":tru}')).toEqual({
        ok: false,
        reason: "duplicate-key",
    });
});

test("strict JSON rejects malformed text as data", () => {
    const malformed = [
        "",
        "{",
        '{"a":1,}',
        "[1,]",
        '{"a" 1}',
        "01",
        "1.",
        "NaN",
        "1e999",
        '"raw\u0001control"',
        '"bad \\x escape"',
        '"unterminated',
        "[1] trailing",
        "{'a':1}",
    ];
    for (const sample of malformed) {
        expect(parseStrictJson(sample)).toEqual({
            ok: false,
            reason: "invalid-json",
        });
    }
});

test("strict JSON reports nesting deeper than the parser can follow as invalid JSON", () => {
    const depth = 200_000;
    expect(parseStrictJson(`${"[".repeat(depth)}${"]".repeat(depth)}`)).toEqual(
        { ok: false, reason: "invalid-json" },
    );
});
