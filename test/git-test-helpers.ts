import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const runGit = (cwd: string, args: readonly string[]): void => {
    execFileSync("git", [...args], { cwd, stdio: "pipe" });
};

const createTemporaryRepository = (): string => {
    const cwd = mkdtempSync(join(tmpdir(), "noulint-test-"));

    runGit(cwd, ["init", "--quiet"]);
    runGit(cwd, ["config", "user.email", "noulint@example.invalid"]);
    runGit(cwd, ["config", "user.name", "Noulint Test"]);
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

    return cwd;
};

export function withTemporaryRepository<T>(
    run: (cwd: string) => Promise<T>,
): Promise<T>;
export function withTemporaryRepository<T>(run: (cwd: string) => T): T;
export function withTemporaryRepository<T>(
    run: (cwd: string) => T | Promise<T>,
) {
    const cwd = createTemporaryRepository();
    const cleanup = () => rmSync(cwd, { recursive: true, force: true });

    let result: T | Promise<T>;
    try {
        result = run(cwd);
    } catch (error) {
        cleanup();
        throw error;
    }

    if (result instanceof Promise) {
        return result.finally(cleanup);
    }

    cleanup();
    return result;
}
