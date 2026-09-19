#!/usr/bin/env bun

import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
    type ReviewOutcome,
    type ReviewSourceName,
    resolveGitRoot,
    runReview,
} from "./review.ts";

const TOOL_ENV_PATH = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    ".env",
);

const HELP = `Usage:
  plumbline [path]
  plumbline --cwd <path>
  plumbline --working-tree [path]

Review staged changes by default. Use --working-tree to inspect staged,
unstaged, and non-ignored untracked changes without modifying Git state.

Options:
  -C, --cwd <path>  Review the repository at <path>
  --working-tree    Review the current working tree read-only
  -h, --help        Show this help

The API key is read from this file first, then from TYPESAFE_API_KEY:
  ${TOOL_ENV_PATH}

Sensitive paths, generated files, dependency metadata, and binaries are skipped.
`;

type CliOptions = {
    cwd: string;
    help: boolean;
    source: ReviewSourceName;
};

type ParsedCwdOption = {
    cwd: string;
    nextIndex: number;
};

const optionValue = (argument: string, option: string): string | undefined => {
    const prefix = `${option}=`;
    return argument.startsWith(prefix)
        ? argument.slice(prefix.length)
        : undefined;
};

const parseCwdOption = (
    argument: string,
    args: readonly string[],
    index: number,
): ParsedCwdOption | undefined => {
    if (argument === "-C" || argument === "--cwd") {
        const cwd = args[index + 1];

        if (!cwd || cwd.startsWith("-")) {
            throw new Error(`${argument} requires a path.`);
        }

        return { cwd, nextIndex: index + 1 };
    }

    const cwd = optionValue(argument, "--cwd") ?? optionValue(argument, "-C");

    if (cwd === undefined) {
        return undefined;
    }

    if (cwd.length === 0) {
        throw new Error("--cwd requires a path.");
    }

    return { cwd, nextIndex: index };
};

const parseArgs = (args: readonly string[], defaultCwd: string): CliOptions => {
    let targetCwd: string | undefined;
    let source: ReviewSourceName = "staged";

    for (let index = 0; index < args.length; index += 1) {
        const argument = args[index];

        if (argument === undefined) {
            continue;
        }

        if (argument === "-h" || argument === "--help") {
            return { cwd: defaultCwd, help: true, source };
        }

        if (argument === "--working-tree") {
            source = "working-tree";
            continue;
        }

        const cwdOption = parseCwdOption(argument, args, index);

        if (cwdOption !== undefined) {
            if (targetCwd !== undefined) {
                throw new Error("Specify the target repository only once.");
            }

            targetCwd = cwdOption.cwd;
            index = cwdOption.nextIndex;
            continue;
        }

        if (argument.startsWith("-")) {
            throw new Error(`Unknown option: ${argument}`);
        }

        if (targetCwd !== undefined) {
            throw new Error("Specify the target repository only once.");
        }

        targetCwd = argument;
    }

    return {
        cwd: targetCwd ?? defaultCwd,
        help: false,
        source,
    };
};

const parseEnvValue = (rawValue: string): string => {
    const value = rawValue.trim();

    if (value.length >= 2) {
        const first = value[0];
        const last = value.at(-1);

        if (
            (first === '"' && last === '"') ||
            (first === "'" && last === "'")
        ) {
            return value.slice(1, -1);
        }
    }

    return value.replace(/\s+#.*$/, "").trim();
};

const readApiKeyFromToolEnv = async (): Promise<string | undefined> => {
    let contents: string;

    try {
        contents = await readFile(TOOL_ENV_PATH, "utf8");
    } catch {
        return undefined;
    }

    let apiKey: string | undefined;

    for (const line of contents.split(/\r?\n/)) {
        const match = /^\s*(?:export\s+)?TYPESAFE_API_KEY\s*=\s*(.*)$/.exec(
            line,
        );

        const rawValue = match?.[1];

        if (rawValue !== undefined) {
            const value = parseEnvValue(rawValue);
            apiKey = value.length > 0 ? value : undefined;
        }
    }

    return apiKey;
};

const resolveApiKey = async (
    environment: Readonly<Record<string, string | undefined>>,
): Promise<string | undefined> =>
    (await readApiKeyFromToolEnv()) || environment.TYPESAFE_API_KEY?.trim();

const main = async (): Promise<ReviewOutcome> => {
    const processCwd = process.cwd();
    const options = parseArgs(process.argv.slice(2), processCwd);

    if (options.help) {
        console.log(HELP);
        return { status: "PASS", exitCode: 0 };
    }

    const requestedCwd = resolve(processCwd, options.cwd);
    const repositoryRoot = resolveGitRoot(requestedCwd);
    const apiKey = await resolveApiKey(process.env);

    return runReview({
        cwd: repositoryRoot,
        apiKey,
        source: options.source,
    });
};

const reportOutcome = (outcome: ReviewOutcome): number => {
    if (outcome.status === "ERROR") {
        console.error(`plumbline: ${outcome.message}`);
    }

    return outcome.exitCode;
};

if (import.meta.main) {
    try {
        process.exitCode = reportOutcome(await main());
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`plumbline: ${message}`);
        process.exitCode = 2;
    }
}
