import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const TARGETS = [
    "bun-darwin-arm64",
    "bun-darwin-x64",
    "bun-linux-x64",
    "bun-windows-x64",
] as const;

type Target = (typeof TARGETS)[number];

const isTarget = (value: string): value is Target =>
    TARGETS.includes(value as Target);

const hostTarget = (): Target => {
    const platform =
        process.platform === "win32" ? "windows" : process.platform;
    const target = `bun-${platform}-${process.arch}`;

    if (!isTarget(target)) {
        throw new Error(
            `Unsupported build host: ${process.platform}-${process.arch}`,
        );
    }

    return target;
};

const requestedTargets = (): readonly Target[] => {
    const args = process.argv.slice(2).filter((argument) => argument !== "--");

    if (args.length === 0) {
        return [hostTarget()];
    }

    if (args.length === 1 && args[0] === "--all") {
        return TARGETS;
    }

    for (const argument of args) {
        if (!isTarget(argument)) {
            throw new Error(
                `Unknown target: ${argument}. Expected one of: ${TARGETS.join(", ")}`,
            );
        }
    }

    return [...new Set(args as Target[])];
};

const outputPath = (target: Target): string => {
    const suffix = target.replace(/^bun-/, "");
    return join(
        "dist",
        `plumbline-${suffix}${target.includes("windows") ? ".exe" : ""}`,
    );
};

const build = (target: Target): void => {
    const output = outputPath(target);
    const result = Bun.spawnSync({
        cmd: [
            process.execPath,
            "--no-env-file",
            "build",
            "--compile",
            `--target=${target}`,
            "--env=disable",
            "--no-compile-autoload-dotenv",
            "--no-compile-autoload-bunfig",
            "--no-compile-autoload-tsconfig",
            "--no-compile-autoload-package-json",
            "./src/cli.ts",
            "--outfile",
            output,
        ],
        cwd: process.cwd(),
        stderr: "inherit",
        stdout: "inherit",
    });

    if (result.exitCode !== 0) {
        throw new Error(
            `Build failed for ${target} (exit ${result.exitCode}).`,
        );
    }
};

mkdirSync("dist", { recursive: true });
const targets = requestedTargets();
rmSync(join("dist", "SHA256SUMS"), { force: true });

for (const target of TARGETS) {
    const output = outputPath(target);
    rmSync(output, { force: true });
    rmSync(`${output}.sha256`, { force: true });
}

for (const target of targets) {
    build(target);
}
