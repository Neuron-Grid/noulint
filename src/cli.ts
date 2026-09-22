#!/usr/bin/env -S bun --no-env-file

import { resolve } from "node:path";

import packageMetadata from "../package.json" with { type: "json" };
import {
    type ReviewOutcome,
    type ReviewSourceName,
    resolveGitRoot,
    runReview,
} from "./review.ts";

const VERSION = `plumbline ${packageMetadata.version}`;

const HELP = `Usage:
  plumbline [path]
  plumbline --cwd <path>
  plumbline --project [path]
  plumbline --staged [path]

Review the exact output of git diff by default. Use --project to review all
tracked and non-ignored project source files without modifying Git state.

Options:
  -C, --cwd <path>  Review the repository at <path>
  --project         Review the whole project source
  --staged          Review the exact output of git diff --cached
  --working-tree    Alias for the default git diff review
  -h, --help        Show this help
  --version         Show the Plumbline version

Set TYPESAFE_API_KEY in the environment before a review is required.
Sensitive paths, generated files, dependency metadata, and binaries are excluded
from source context. The git diff itself is sent unchanged.
`;

type CliOptions = {
    cwd: string;
    help: boolean;
    source: ReviewSourceName;
    version: boolean;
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
    let source: ReviewSourceName = "diff";
    let sourceOption: string | undefined;

    for (let index = 0; index < args.length; index += 1) {
        const argument = args[index];

        if (argument === undefined) {
            continue;
        }

        if (argument === "-h" || argument === "--help") {
            return {
                cwd: defaultCwd,
                help: true,
                source,
                version: false,
            };
        }

        if (argument === "--version") {
            return {
                cwd: defaultCwd,
                help: false,
                source,
                version: true,
            };
        }

        if (
            argument === "--project" ||
            argument === "--staged" ||
            argument === "--working-tree"
        ) {
            if (sourceOption !== undefined) {
                throw new Error("Specify only one review mode.");
            }

            sourceOption = argument;

            if (argument === "--project") {
                source = "project";
            } else if (argument === "--staged") {
                source = "staged";
            } else {
                source = "diff";
            }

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
        version: false,
    };
};

export const main = async (
    args: readonly string[] = process.argv.slice(2),
    processCwd: string = process.cwd(),
    review: typeof runReview = runReview,
): Promise<ReviewOutcome> => {
    const options = parseArgs(args, processCwd);

    if (options.help) {
        console.log(HELP);
        return { status: "PASS", exitCode: 0 };
    }

    if (options.version) {
        console.log(VERSION);
        return { status: "PASS", exitCode: 0 };
    }

    const requestedCwd = resolve(processCwd, options.cwd);
    const repositoryRoot = resolveGitRoot(requestedCwd);
    const apiKey = process.env.TYPESAFE_API_KEY?.trim();

    return review({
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
