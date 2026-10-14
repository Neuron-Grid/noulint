import { expect, test } from "bun:test";

import type { GitRunner } from "@/src/git/command.ts";
import {
    collectDiffPaths,
    collectIgnoredPathPolicies,
    collectIgnoredPaths,
    collectProjectPaths,
} from "@/src/git/paths.ts";

test("ignored index entries are excluded before Git inspects worktree changes", () => {
    const commands: string[][] = [];
    const runGit: GitRunner = (args) => {
        commands.push([...args]);
        return Buffer.from(
            args[0] === "ls-files" ? "private[1].ts\0" : "public.ts\0",
        );
    };

    const paths = collectDiffPaths("/repository", false, runGit);

    expect(paths).toEqual({
        changedPaths: ["public.ts"],
        contextPaths: ["public.ts"],
        ignoredPaths: ["private[1].ts"],
        expectedPaths: ["private[1].ts", "public.ts"],
    });
    expect(commands[0]).toEqual([
        "ls-files",
        "--cached",
        "--ignored",
        "--exclude-standard",
        "-z",
    ]);
    for (const command of commands.slice(1)) {
        expect(command.slice(0, 3)).toEqual([
            "-c",
            "diff.autoRefreshIndex=false",
            "diff",
        ]);
        expect(command).toContain("--no-renames");
        expect(command).toContain("--no-ext-diff");
        expect(command).toContain("--no-textconv");
        expect(command.slice(-2)).toEqual([
            "--",
            ":(top,exclude,literal)private[1].ts",
        ]);
    }
});

test("ignore checks pass arbitrary path names through NUL-delimited stdin", () => {
    const calls: Array<{ args: readonly string[]; input: string | undefined }> =
        [];
    const runGit: GitRunner = (args, _cwd, input) => {
        calls.push({ args, input: input?.toString("utf8") });
        return Buffer.from("space name.ts\0line\nbreak.ts\0");
    };

    expect(
        collectIgnoredPaths(
            ["space name.ts", "line\nbreak.ts", "--flag.ts"],
            "/repository",
            runGit,
        ),
    ).toEqual(["space name.ts", "line\nbreak.ts"]);
    expect(calls).toEqual([
        {
            args: ["check-ignore", "--no-index", "-z", "--stdin"],
            input: "space name.ts\0line\nbreak.ts\0--flag.ts\0",
        },
    ]);
});

test("ignore policy metadata retains the matching Git rule", () => {
    const calls: Array<{ args: readonly string[]; input: string | undefined }> =
        [];
    const runGit: GitRunner = (args, _cwd, input) => {
        calls.push({ args, input: input?.toString("utf8") });
        return Buffer.from(
            [".gitignore", "2", "*.secret", "private.secret", ""].join("\0"),
        );
    };

    expect(
        collectIgnoredPathPolicies(["private.secret"], "/repository", runGit),
    ).toEqual([
        {
            source: ".gitignore",
            line: 2,
            pattern: "*.secret",
            path: "private.secret",
        },
    ]);
    expect(calls).toEqual([
        {
            args: ["check-ignore", "--no-index", "--verbose", "-z", "--stdin"],
            input: "private.secret\0",
        },
    ]);
});

test("project path inventory includes ignored files only when requested", () => {
    const commands: string[][] = [];
    const runGit: GitRunner = (args) => {
        commands.push([...args]);
        if (args[0] === "ls-files" && args.includes("--deleted")) {
            return Buffer.alloc(0);
        }
        if (args[0] === "ls-files") {
            return Buffer.from("tracked.ts\0private.secret\0");
        }
        return Buffer.from("private.secret\0");
    };

    expect(collectProjectPaths("/repository", runGit, true)).toEqual({
        changedPaths: ["tracked.ts"],
        contextPaths: ["tracked.ts"],
        ignoredPaths: ["private.secret"],
        expectedPaths: ["tracked.ts", "private.secret"],
    });
    expect(commands).toContainEqual(["ls-files", "--cached", "--others", "-z"]);
});

test("non-UTF-8 Git paths fail before a diff can read ignored contents", () => {
    const commands: string[][] = [];
    const runGit: GitRunner = (args) => {
        commands.push([...args]);
        return Buffer.from([0xff, 0]);
    };

    expect(() => collectDiffPaths("/repository", false, runGit)).toThrow();
    expect(commands).toEqual([
        ["ls-files", "--cached", "--ignored", "--exclude-standard", "-z"],
    ]);
    expect(
        collectIgnoredPaths(["\ufeffprivate.ts"], "/repository", () =>
            Buffer.from("\ufeffprivate.ts\0"),
        ),
    ).toEqual(["\ufeffprivate.ts"]);
});

test("ignore checks treat exit 1 as no matches but propagate Git failures", () => {
    const noMatches: GitRunner = () => {
        throw Object.assign(new Error("no matches"), { status: 1 });
    };
    const failed: GitRunner = () => {
        throw Object.assign(new Error("ignore check failed"), { status: 128 });
    };

    expect(
        collectIgnoredPaths(["public.ts"], "/repository", noMatches),
    ).toEqual([]);
    expect(() =>
        collectIgnoredPaths(["public.ts"], "/repository", failed),
    ).toThrow("ignore check failed");
    expect(collectIgnoredPaths([], "/repository", failed)).toEqual([]);
});
