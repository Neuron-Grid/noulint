#!/usr/bin/env -S bun --no-env-file

import { resolve } from "node:path";

import packageMetadata from "@/package.json" with { type: "json" };
import { HELP, parseCliOptions } from "@/src/cli/options.ts";
import { resolveApiConfig } from "@/src/config/api-config.ts";
import { resolveGitRoot, runReview } from "@/src/review/review.ts";
import type { ReviewOutcome } from "@/src/type/review/outcome.ts";

const VERSION = `noulint ${packageMetadata.version}`;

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
        const { apiKey, ...apiConfig } = resolveApiConfig(environment);
        const requestedCwd = resolve(processCwd, parsed.options.cwd);
        const repositoryRoot = resolveGitRoot(requestedCwd);

        return await review({
            cwd: repositoryRoot,
            source: parsed.options.source,
            ...apiConfig,
            ...(apiKey === undefined ? {} : { apiKey }),
            ...(parsed.options.details === undefined
                ? {}
                : { details: parsed.options.details }),
            ...(parsed.options.certificatePath === undefined
                ? {}
                : {
                      certificatePath: resolve(
                          processCwd,
                          parsed.options.certificatePath,
                      ),
                  }),
            ...(parsed.options.experimentalOptIn === undefined
                ? {}
                : { experimentalOptIn: parsed.options.experimentalOptIn }),
        });
    } catch (error) {
        return cliError(errorMessage(error));
    }
};

const reportOutcome = (outcome: ReviewOutcome): number => {
    if (outcome.status === "ERROR") {
        console.error(`noulint: ${outcome.message}`);
        if (outcome.auditFailure !== undefined) {
            console.error(
                `Audit failure evidence: ${JSON.stringify(outcome.auditFailure)}`,
            );
        }
        if (outcome.usageAttempts !== undefined) {
            console.error(
                `Provider usage attempts: ${JSON.stringify(outcome.usageAttempts)}`,
            );
        }
    }

    return outcome.exitCode;
};

if (import.meta.main) {
    process.exitCode = reportOutcome(await main());
}
