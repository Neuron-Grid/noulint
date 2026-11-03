#!/usr/bin/env -S bun --no-env-file

import { resolve } from "node:path";

import packageMetadata from "@/package.json" with { type: "json" };
import { HELP, parseCliOptions } from "@/src/cli/options.ts";
import type { UserConfiguration } from "@/src/config/user-config.ts";
import type { ReviewOutput } from "@/src/reporting/model.ts";
import type { ReviewOutcome } from "@/src/reporting/outcome.ts";
import { writeToConsole } from "@/src/reporting/output.ts";
import { resolveCliConnection } from "@/src/review/cli-configuration.ts";
import { resolveGitRoot, runReview } from "@/src/review/review.ts";

const VERSION = `noulint ${packageMetadata.version}`;

const errorMessage = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

const cliError = (message: string): ReviewOutcome => ({
    status: "ERROR",
    exitCode: 2,
    message,
});

type CliRuntime = Readonly<{
    environment: NodeJS.ProcessEnv;
    output?: ReviewOutput;
    loadUserConfiguration?: () => Promise<UserConfiguration | undefined>;
    assertExclusionOverrideUnchanged?: () => void;
}>;

/**
 * Runs one CLI invocation from explicit process inputs; only the entrypoint
 * below reads `process.argv`, `process.cwd()`, and `process.env`.
 */
export const main = async (
    args: readonly string[],
    processCwd: string,
    review: typeof runReview,
    runtime: CliRuntime,
): Promise<ReviewOutcome> => {
    const { environment, output = writeToConsole } = runtime;
    const parsed = parseCliOptions(args, processCwd);

    if (!parsed.ok) {
        return cliError(parsed.message);
    }

    if (parsed.options.action === "help") {
        output({ channel: "log", message: HELP });
        return { status: "PASS", exitCode: 0 };
    }

    if (parsed.options.action === "version") {
        output({ channel: "log", message: VERSION });
        return { status: "PASS", exitCode: 0 };
    }

    try {
        const connection = await resolveCliConnection(
            environment,
            runtime.loadUserConfiguration,
        );
        if (runtime.assertExclusionOverrideUnchanged !== undefined) {
            connection.assertExclusionOverrideUnchanged =
                runtime.assertExclusionOverrideUnchanged;
        }
        const requestedCwd = resolve(processCwd, parsed.options.cwd);
        const repositoryRoot = resolveGitRoot(requestedCwd);

        return await review({
            cwd: repositoryRoot,
            source: parsed.options.source,
            output,
            ...connection,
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

/** The error lines for an ERROR outcome, including its audit and usage evidence. */
const outcomeErrorLines = (outcome: ReviewOutcome) =>
    outcome.status === "ERROR"
        ? [
              `noulint: ${outcome.message}`,
              ...(outcome.auditFailure === undefined
                  ? []
                  : [
                        `Audit failure evidence: ${JSON.stringify(outcome.auditFailure)}`,
                    ]),
              ...(outcome.usageAttempts === undefined
                  ? []
                  : [
                        `Provider usage attempts: ${JSON.stringify(outcome.usageAttempts)}`,
                    ]),
          ]
        : [];

const reportOutcome = (outcome: ReviewOutcome, output: ReviewOutput) => {
    for (const message of outcomeErrorLines(outcome))
        output({ channel: "error", message });
    return outcome.exitCode;
};

if (import.meta.main) {
    process.exitCode = reportOutcome(
        await main(process.argv.slice(2), process.cwd(), runReview, {
            environment: process.env,
            output: writeToConsole,
        }),
        writeToConsole,
    );
}
