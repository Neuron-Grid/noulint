import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

type CliRuntime = {
    environment: NodeJS.ProcessEnv;
    executable: string;
    projectRoot: string;
};

type RunCliOptions = {
    cwd?: string;
    environment?: NodeJS.ProcessEnv;
};

const API_CREDENTIAL_VARIABLES: ReadonlySet<string> = new Set([
    "TYPESAFE_API_KEY",
    "NOULINT_API_URL",
    "NOULINT_API_KEY",
    "NOULINT_PROVIDER",
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_API_TOKEN",
    "NOULINT_CLOUDFLARE_MODEL",
]);

/** The environment without the variables that select or authenticate a provider. */
export const withoutApiCredentials = (
    environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv =>
    Object.fromEntries(
        Object.entries(environment).filter(
            ([name]) => !API_CREDENTIAL_VARIABLES.has(name),
        ),
    );

export const createCliRunner = (runtime: CliRuntime) => {
    const cliPath = join(runtime.projectRoot, "src", "cli", "cli.ts");
    const isolatedHome = join(tmpdir(), `noulint-cli-home-${randomUUID()}`);
    const baseEnvironment = {
        ...withoutApiCredentials(runtime.environment),
        HOME: isolatedHome,
        USERPROFILE: isolatedHome,
    };

    return (args: readonly string[], options: RunCliOptions = {}) =>
        spawnSync(runtime.executable, ["--no-env-file", cliPath, ...args], {
            cwd: options.cwd ?? runtime.projectRoot,
            encoding: "utf8",
            env: {
                ...baseEnvironment,
                ...options.environment,
            },
        });
};
