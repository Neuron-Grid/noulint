#!/usr/bin/env -S bun --no-env-file

import { resolve } from "node:path";

import packageMetadata from "../package.json" with { type: "json" };
import { HELP, parseCliOptions } from "./cli-options.ts";
import {
    type ReviewOutcome,
    resolveGitRoot,
    runReview,
} from "./review.ts";

const VERSION = `plumbline ${packageMetadata.version}`;

const errorMessage = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

const cliError = (message: string): ReviewOutcome => ({
    status: "ERROR",
    exitCode: 2,
    message,
});

export const main = async (
    args: readonly string[] = process.argv.slice(2),
    processCwd: string = process.cwd(),
    review: typeof runReview = runReview,
    environment: NodeJS.ProcessEnv = process.env,
): Promise<ReviewOutcome> => {
    const parsed = parseCliOptions(args, processCwd);

    if (!parsed.ok) {
        return cliError(parsed.message);
    }

    if (parsed.options.action === "help") {
        console.log(HELP);
        return { status: "PASS", exitCode: 0 };
    }

    if (parsed.options.action === "version") {
        console.log(VERSION);
        return { status: "PASS", exitCode: 0 };
    }

    try {
        const requestedCwd = resolve(processCwd, parsed.options.cwd);
        const repositoryRoot = resolveGitRoot(requestedCwd);
        const apiKey = environment.TYPESAFE_API_KEY?.trim();

        return await review({
            cwd: repositoryRoot,
            apiKey,
            source: parsed.options.source,
        });
    } catch (error) {
        return cliError(errorMessage(error));
    }
};

const reportOutcome = (outcome: ReviewOutcome): number => {
    if (outcome.status === "ERROR") {
        console.error(`plumbline: ${outcome.message}`);
    }

    return outcome.exitCode;
};

if (import.meta.main) {
    process.exitCode = reportOutcome(await main());
}
