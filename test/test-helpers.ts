import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const PROJECT_ROOT = join(import.meta.dir, "..");
const CLI_PATH = join(PROJECT_ROOT, "src", "cli.ts");

export const runGit = (cwd: string, args: readonly string[]): void => {
    execFileSync("git", [...args], { cwd, stdio: "pipe" });
};

export const withTemporaryRepository = <T>(run: (cwd: string) => T): T => {
    const cwd = mkdtempSync(join(tmpdir(), "plumbline-test-"));

    try {
        runGit(cwd, ["init", "--quiet"]);
        runGit(cwd, ["config", "user.email", "plumbline@example.invalid"]);
        runGit(cwd, ["config", "user.name", "Plumbline Test"]);
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 1;\n");
        runGit(cwd, ["add", "tracked.ts"]);
        runGit(cwd, [
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--quiet",
            "-m",
            "initial",
        ]);

        return run(cwd);
    } finally {
        rmSync(cwd, { recursive: true, force: true });
    }
};

const cleanEnvironment = (): NodeJS.ProcessEnv => {
    const environment = { ...process.env };

    delete environment.TYPESAFE_API_KEY;

    return environment;
};

export const runCli = (
    args: readonly string[],
    options: {
        cwd?: string;
        environment?: NodeJS.ProcessEnv;
    } = {},
) =>
    spawnSync(process.execPath, ["--no-env-file", CLI_PATH, ...args], {
        cwd: options.cwd ?? PROJECT_ROOT,
        encoding: "utf8",
        env: {
            ...cleanEnvironment(),
            ...options.environment,
        },
    });

