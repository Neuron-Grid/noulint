import { spawnSync } from "node:child_process";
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

export const withoutApiCredentials = (
    environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv => {
    const sanitized = { ...environment };
    delete sanitized["TYPESAFE_API_KEY"];
    delete sanitized["NOULINT_API_URL"];
    delete sanitized["NOULINT_API_KEY"];
    return sanitized;
};

export const createCliRunner = (runtime: CliRuntime) => {
    const cliPath = join(runtime.projectRoot, "src", "cli", "cli.ts");
    const baseEnvironment = withoutApiCredentials(runtime.environment);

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
