import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
    type BenchmarkSource,
    fail,
    type Workload,
} from "@/scripts/benchmark/model.ts";

export const cleanEnvironment = (source: Readonly<NodeJS.ProcessEnv>) => {
    const environment: Record<string, string> = {};
    for (const [name, value] of Object.entries(source)) {
        if (value !== undefined && !name.toUpperCase().startsWith("GIT_"))
            environment[name] = value;
    }
    return environment;
};

export const isolatedGitEnvironment = (
    source: Readonly<NodeJS.ProcessEnv>,
    tempRoot: string,
) => {
    const root = mkdtempSync(join(tempRoot, "noulint-source-bench-git-"));
    try {
        const xdgConfigHome = join(root, "xdg");
        const globalConfig = join(root, "global.gitconfig");
        mkdirSync(xdgConfigHome);
        writeFileSync(globalConfig, "");
        return {
            environment: {
                ...cleanEnvironment(source),
                GIT_ATTR_NOSYSTEM: "1",
                GIT_CONFIG_GLOBAL: globalConfig,
                GIT_CONFIG_NOSYSTEM: "1",
                XDG_CONFIG_HOME: xdgConfigHome,
            },
            cleanup: () => rmSync(root, { recursive: true, force: true }),
        };
    } catch (error) {
        try {
            rmSync(root, { recursive: true, force: true });
        } catch {
            // Preserve the setup error.
        }
        throw error;
    }
};

const git = (
    cwd: string,
    args: string[],
    environment: Record<string, string>,
) => {
    const result = Bun.spawnSync(["git", ...args], {
        cwd,
        env: environment,
        stdout: "pipe",
        stderr: "pipe",
    });
    if (result.exitCode !== 0)
        fail(`git ${args[0] ?? ""} failed: ${result.stderr.toString("utf8")}`);
    return result.stdout;
};

export const gitRevision = (cwd: string, environment: Record<string, string>) =>
    git(cwd, ["rev-parse", "HEAD"], environment).toString("utf8").trim();

const payloadFor = (index: number, bytes: number, revision: string) => {
    const prefix = `export const value${index} = "${revision}-`;
    const suffix = `";\n`;
    const paddingBytes = Math.max(
        0,
        bytes - Buffer.byteLength(prefix + suffix),
    );
    return `${prefix}${"x".repeat(paddingBytes)}${suffix}`;
};

const writeRevision = (root: string, workload: Workload, revision: string) => {
    for (let index = 0; index < workload.files; index += 1) {
        const path = join(root, `file-${index.toString().padStart(4, "0")}.ts`);
        writeFileSync(path, payloadFor(index, workload.bytesPerFile, revision));
    }
};

export const createRepository = (
    workload: Workload,
    source: BenchmarkSource,
    environment: Record<string, string>,
    tempRoot: string,
) => {
    const root = mkdtempSync(join(tempRoot, "noulint-source-bench-"));
    try {
        git(root, ["init", "--quiet"], environment);
        writeRevision(root, workload, "base");
        git(root, ["add", "."], environment);
        git(
            root,
            [
                "-c",
                "user.name=Noulint Benchmark",
                "-c",
                "user.email=benchmark@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "--quiet",
                "-m",
                "base",
            ],
            environment,
        );
        writeRevision(root, workload, "staged");
        if (source === "staged") git(root, ["add", "."], environment);
        writeRevision(root, workload, "working");
        return root;
    } catch (error) {
        try {
            rmSync(root, { recursive: true, force: true });
        } catch {
            // Preserve the fixture setup error.
        }
        throw error;
    }
};
