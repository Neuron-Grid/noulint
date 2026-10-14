import { expect, test } from "bun:test";

import { HELP, parseCliOptions } from "@/src/cli/options.ts";

const DEFAULT_CWD = "/default/repository";

test("parses numeric and all detail limits with review modes and targets", () => {
    const cases = [
        {
            args: ["--details", "3"],
            expected: {
                ok: true,
                options: {
                    action: "review",
                    cwd: DEFAULT_CWD,
                    source: "diff",
                    details: 3,
                },
            },
        },
        {
            args: ["--details=3"],
            expected: {
                ok: true,
                options: {
                    action: "review",
                    cwd: DEFAULT_CWD,
                    source: "diff",
                    details: 3,
                },
            },
        },
        {
            args: ["--details", "all"],
            expected: {
                ok: true,
                options: {
                    action: "review",
                    cwd: DEFAULT_CWD,
                    source: "diff",
                    details: "all",
                },
            },
        },
        {
            args: ["--details=all"],
            expected: {
                ok: true,
                options: {
                    action: "review",
                    cwd: DEFAULT_CWD,
                    source: "diff",
                    details: "all",
                },
            },
        },
        {
            args: ["--details", "0", "--project"],
            expected: {
                ok: true,
                options: {
                    action: "review",
                    cwd: DEFAULT_CWD,
                    source: "project",
                    details: 0,
                },
            },
        },
        {
            args: ["--staged", "--details=2"],
            expected: {
                ok: true,
                options: {
                    action: "review",
                    cwd: DEFAULT_CWD,
                    source: "staged",
                    details: 2,
                },
            },
        },
        {
            args: ["--working-tree", "--details", "1"],
            expected: {
                ok: true,
                options: {
                    action: "review",
                    cwd: DEFAULT_CWD,
                    source: "diff",
                    details: 1,
                },
            },
        },
        {
            args: ["--details", "4", "--cwd", "/review/target"],
            expected: {
                ok: true,
                options: {
                    action: "review",
                    cwd: "/review/target",
                    source: "diff",
                    details: 4,
                },
            },
        },
    ] as const;

    for (const { args, expected } of cases) {
        expect(parseCliOptions(args, DEFAULT_CWD)).toEqual(expected);
    }
});

test("omits unspecified details and preserves help and version results", () => {
    expect(parseCliOptions([], DEFAULT_CWD)).toEqual({
        ok: true,
        options: {
            action: "review",
            cwd: DEFAULT_CWD,
            source: "diff",
        },
    });
    expect(parseCliOptions(["--help"], DEFAULT_CWD)).toEqual({
        ok: true,
        options: {
            action: "help",
            cwd: DEFAULT_CWD,
            source: "diff",
        },
    });
    expect(parseCliOptions(["--version"], DEFAULT_CWD)).toEqual({
        ok: true,
        options: {
            action: "version",
            cwd: DEFAULT_CWD,
            source: "diff",
        },
    });
});

test("help describes detail limits and provider usage reporting", () => {
    expect(HELP).toContain("--details <N|all>");
    expect(HELP).toContain("non-PASS judgments");
    expect(HELP).toContain("all excludes PASS");
    expect(HELP).toContain("0 disables extra");
    expect(HELP).toContain("N is a judgment count, not an API request cap.");
    expect(HELP).toContain("--certificate <path>");
    expect(HELP).toContain("Usage counters never prove input coverage.");
    expect(HELP).toContain("--experimental-provider");
});

test("rejects missing detail values without consuming following options", () => {
    for (const args of [
        ["--details"],
        ["--details", "--cwd", "/review/target"],
        ["--details", "--project"],
        ["--details", "-1"],
    ]) {
        expect(parseCliOptions(args, DEFAULT_CWD)).toEqual({
            ok: false,
            message: "--details requires a value.",
        });
    }
});

test("rejects repeated details options, including a zero limit", () => {
    for (const args of [
        ["--details", "0", "--details", "1"],
        ["--details=0", "--details=all"],
    ]) {
        expect(parseCliOptions(args, DEFAULT_CWD)).toEqual({
            ok: false,
            message: "Specify --details only once.",
        });
    }
});

test("rejects empty, non-decimal, and unsafe detail limits", () => {
    for (const args of [
        ["--details", ""],
        ["--details="],
        ["--details=-1"],
        ["--details", "1.5"],
        ["--details=1e2"],
        ["--details", "9007199254740992"],
        ["--details", "ALL"],
        ["--details", "١"],
        ["--details", "3\n"],
        ["--details", "/review/target"],
    ]) {
        expect(parseCliOptions(args, DEFAULT_CWD)).toEqual({
            ok: false,
            message: "--details requires a non-negative safe integer or all.",
        });
    }
});
