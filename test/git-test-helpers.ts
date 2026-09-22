import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const runGit = (cwd: string, args: readonly string[]): void => {
    execFileSync("git", [...args], { cwd, stdio: "pipe" });
};

const createTemporaryRepository = (): string => {
    const cwd = mkdtempSync(join(tmpdir(), "plumbline-test-"));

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

    return cwd;
};

export const withTemporaryRepository = <T>(run: (cwd: string) => T): T => {
    const cwd = createTemporaryRepository();

    try {
        return run(cwd);
    } finally {
        rmSync(cwd, { recursive: true, force: true });
    }
};
