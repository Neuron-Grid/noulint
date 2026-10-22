import { expect, test } from "bun:test";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { main as buildMain } from "@/scripts/build.ts";
import { main as checksumsMain } from "@/scripts/checksums.ts";
import {
    RELEASE_ARTIFACTS,
    releaseArtifactPath,
} from "@/scripts/release/artifacts.ts";
import {
    executeReleaseBuild,
    type ReleaseBuildSpawnRequest,
} from "@/scripts/release/build.ts";
import {
    releaseBuildFilesystem,
    removeStaleReleaseOutputs,
} from "@/scripts/release/build-filesystem.ts";
import { releaseChecksumFilesystem } from "@/scripts/release/checksum-filesystem.ts";
import {
    calculateReleaseArtifactChecksums,
    createReleaseChecksumOutputs,
    formatReleaseArtifactChecksum,
    type ReleaseChecksumOutput,
} from "@/scripts/release/checksums.ts";
import { selectRequestedReleaseArtifacts } from "@/scripts/release/target-selection.ts";

function withTempDirectory(prefix: string, run: (directory: string) => void) {
    const directory = mkdtempSync(join(tmpdir(), prefix));

    try {
        run(directory);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

test("release targets select four supported platforms, including native Linux AArch64", () => {
    expect(
        RELEASE_ARTIFACTS.map(({ target, outputName }) => [target, outputName]),
    ).toEqual([
        ["bun-darwin-arm64", "noulint-darwin-arm64"],
        ["bun-linux-arm64", "noulint-linux-arm64"],
        ["bun-linux-x64", "noulint-linux-x64"],
        ["bun-windows-x64", "noulint-windows-x64.exe"],
    ]);
    expect(selectRequestedReleaseArtifacts([], "linux", "arm64")).toEqual({
        ok: true,
        artifacts: [RELEASE_ARTIFACTS[1]],
    });
    expect(selectRequestedReleaseArtifacts(["--all"], "linux", "x64")).toEqual({
        ok: true,
        artifacts: RELEASE_ARTIFACTS,
    });
    expect(
        selectRequestedReleaseArtifacts(
            ["--", "bun-linux-arm64", "bun-linux-arm64"],
            "darwin",
            "arm64",
        ),
    ).toEqual({ ok: true, artifacts: [RELEASE_ARTIFACTS[1]] });
    expect(selectRequestedReleaseArtifacts([], "darwin", "x64")).toEqual({
        ok: false,
        message: "Unsupported build host: darwin-x64",
    });
    expect(
        selectRequestedReleaseArtifacts(["bun-darwin-x64"], "linux", "arm64"),
    ).toEqual({
        ok: false,
        message: `Unknown target: bun-darwin-x64. Expected one of: ${RELEASE_ARTIFACTS.map(({ target }) => target).join(", ")}`,
    });
});

test("Linux AArch64 builds use the existing isolated Bun compile flags", () => {
    const requests: ReleaseBuildSpawnRequest[] = [];
    const execution = {
        runtimePath: "/bun",
        cwd: "/repo",
        outputDirectory: "/repo/dist",
        spawnSync: (request: ReleaseBuildSpawnRequest) => {
            requests.push(request);
            return { exitCode: 0 };
        },
    };

    executeReleaseBuild([RELEASE_ARTIFACTS[1]], execution);
    expect(requests).toEqual([
        {
            cmd: [
                "/bun",
                "--no-env-file",
                "build",
                "--compile",
                "--entry-naming=[name].ts",
                "--target=bun-linux-arm64",
                "--env=disable",
                "--no-compile-autoload-dotenv",
                "--no-compile-autoload-bunfig",
                "--no-compile-autoload-tsconfig",
                "--no-compile-autoload-package-json",
                "./src/cli/cli.ts",
                "./src/adapters/source/file-worker.ts",
                "--outfile",
                "/repo/dist/noulint-linux-arm64",
            ],
            cwd: "/repo",
            stderr: "inherit",
            stdout: "inherit",
        },
    ]);
    expect(() =>
        executeReleaseBuild([RELEASE_ARTIFACTS[1]], {
            ...execution,
            spawnSync: () => ({ exitCode: 7 }),
        }),
    ).toThrow("Build failed for bun-linux-arm64 (exit 7).");
});

test("release entrypoints can be imported without process or filesystem effects", () => {
    withTempDirectory("noulint-release-import-", (cwd) => {
        const code = ["build.ts", "checksums.ts"]
            .map(
                (name) =>
                    `import ${JSON.stringify(join(import.meta.dir, "..", "scripts", name))};`,
            )
            .join("\n");
        const result = Bun.spawnSync(
            [process.execPath, "--no-env-file", "-e", code],
            { cwd, stdout: "pipe", stderr: "pipe" },
        );

        expect(result.exitCode).toBe(0);
        expect(new TextDecoder().decode(result.stderr)).toBe("");
        expect(readdirSync(cwd)).toEqual([]);
    });
});

test("build entrypoint uses the supplied working directory, host, and runtime", () => {
    withTempDirectory("noulint-build-entrypoint-", (cwd) => {
        const requests: ReleaseBuildSpawnRequest[] = [];
        buildMain({
            args: [],
            platform: "linux",
            arch: "arm64",
            cwd,
            runtimePath: "/fixture-bun",
            filesystem: releaseBuildFilesystem,
            spawnSync: (request) => {
                requests.push(request);
                return { exitCode: 0 };
            },
        });

        expect(existsSync(join(cwd, "dist"))).toBe(true);
        expect(requests).toHaveLength(1);
        expect(requests[0]?.cwd).toBe(cwd);
        expect(requests[0]?.cmd[0]).toBe("/fixture-bun");
        expect(requests[0]?.cmd).toContain("--target=bun-linux-arm64");
        expect(requests[0]?.cmd.slice(-2)).toEqual([
            "--outfile",
            join(cwd, "dist", "noulint-linux-arm64"),
        ]);
    });
});

test("build entrypoint rejects invalid targets before creating output files", () => {
    withTempDirectory("noulint-invalid-build-", (cwd) => {
        expect(() =>
            buildMain({
                args: ["invalid-target"],
                platform: "linux",
                arch: "arm64",
                cwd,
                runtimePath: "/fixture-bun",
                filesystem: releaseBuildFilesystem,
                spawnSync: () => {
                    throw new Error(
                        "Invalid builds must not spawn a compiler.",
                    );
                },
            }),
        ).toThrow("Unknown target: invalid-target.");
        expect(readdirSync(cwd)).toEqual([]);
    });
});

test("checksum entrypoint uses the supplied filesystem and working directory", () => {
    withTempDirectory("noulint-checksums-inputs-", (cwd) => {
        const directory = join(cwd, "dist");
        const file = {
            artifact: RELEASE_ARTIFACTS[0],
            path: join(directory, "noulint-darwin-arm64"),
        };
        const written: ReleaseChecksumOutput[] = [];
        checksumsMain(cwd, {
            discoverArtifactFiles: (requestedDirectory) => {
                expect(requestedDirectory).toBe(directory);
                return [file];
            },
            readArtifactContents: (files) => {
                expect(files).toEqual([file]);
                return [{ ...file, bytes: Buffer.from("abc") }];
            },
            writeChecksumOutputs: (outputs) => {
                written.push(...outputs);
            },
        });

        const checksumLine =
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  noulint-darwin-arm64\n";
        expect(written).toEqual([
            {
                path: join(directory, "noulint-darwin-arm64.sha256"),
                contents: checksumLine,
            },
            { path: join(directory, "SHA256SUMS"), contents: checksumLine },
        ]);
    });
});

test("checksum entrypoint rejects an empty release directory without writing checksums", () => {
    withTempDirectory("noulint-empty-checksums-", (cwd) => {
        const directory = join(cwd, "dist");
        mkdirSync(directory);
        expect(() => checksumsMain(cwd, releaseChecksumFilesystem)).toThrow(
            "No Noulint release artifacts found in dist.",
        );
        expect(readdirSync(directory)).toEqual([]);
    });
});

test("build cleanup removes stale current and retired outputs but preserves unrelated files", () => {
    withTempDirectory("noulint-release-test-", (directory) => {
        const names = [
            ...RELEASE_ARTIFACTS.flatMap(({ outputName }) => [
                outputName,
                `${outputName}.sha256`,
            ]),
            "noulint-darwin-x64",
            "noulint-darwin-x64.sha256",
            "SHA256SUMS",
        ];
        for (const name of [...names, "keep.txt"]) {
            writeFileSync(join(directory, name), "stale");
        }

        removeStaleReleaseOutputs(directory, RELEASE_ARTIFACTS);

        for (const name of names) {
            expect(existsSync(join(directory, name))).toBe(false);
        }
        expect(readFileSync(join(directory, "keep.txt"), "utf8")).toBe("stale");
    });
});

test("checksums produce four sidecars and a manifest from final artifact bytes", () => {
    withTempDirectory("noulint-release-test-", (directory) => {
        for (const artifact of RELEASE_ARTIFACTS) {
            writeFileSync(
                releaseArtifactPath(directory, artifact),
                artifact.target === "bun-linux-arm64" ? "abc" : artifact.target,
            );
        }
        writeFileSync(join(directory, "noulint-darwin-x64"), "retired");

        const files =
            releaseChecksumFilesystem.discoverArtifactFiles(directory);
        expect(files.map(({ artifact }) => artifact.outputName)).toEqual(
            RELEASE_ARTIFACTS.map(({ outputName }) => outputName),
        );
        const checksums = calculateReleaseArtifactChecksums(
            releaseChecksumFilesystem.readArtifactContents(files),
        );
        expect(
            checksums.find(
                ({ artifact }) => artifact.target === "bun-linux-arm64",
            )?.sha256,
        ).toBe(
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        );

        const outputs = createReleaseChecksumOutputs(checksums, directory);
        expect(outputs).toHaveLength(5);
        releaseChecksumFilesystem.writeChecksumOutputs(outputs);

        for (const checksum of checksums) {
            expect(readFileSync(`${checksum.path}.sha256`, "utf8")).toBe(
                `${formatReleaseArtifactChecksum(checksum)}\n`,
            );
        }
        expect(readFileSync(join(directory, "SHA256SUMS"), "utf8")).toBe(
            `${checksums.map(formatReleaseArtifactChecksum).join("\n")}\n`,
        );
        expect(existsSync(join(directory, "noulint-darwin-x64.sha256"))).toBe(
            false,
        );
    });
});

test("checksum entrypoint reads and writes dist under its working directory", () => {
    withTempDirectory("noulint-checksums-entrypoint-", (cwd) => {
        const directory = join(cwd, "dist");
        mkdirSync(directory);
        writeFileSync(join(directory, "noulint-darwin-arm64"), "abc");

        const result = Bun.spawnSync(
            [
                process.execPath,
                "--no-env-file",
                join(import.meta.dir, "..", "scripts", "checksums.ts"),
            ],
            { cwd, stdout: "pipe", stderr: "pipe" },
        );

        expect(result.exitCode).toBe(0);
        const checksumLine =
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  noulint-darwin-arm64\n";
        expect(
            readFileSync(
                join(directory, "noulint-darwin-arm64.sha256"),
                "utf8",
            ),
        ).toBe(checksumLine);
        expect(readFileSync(join(directory, "SHA256SUMS"), "utf8")).toBe(
            checksumLine,
        );
    });
});

test("GitLab publishes the four binaries, their checksums, and the manifest", async () => {
    const pipeline = Bun.YAML.parse(
        await Bun.file(join(import.meta.dir, "..", ".gitlab-ci.yml")).text(),
    ) as {
        "release:build": {
            parallel: {
                matrix: { BUN_TARGET: string; ARTIFACT_NAME: string }[];
            };
        };
        "release:checksums": { artifacts: { paths: string[] } };
        "publish:package": { script: string[] };
        "release:gitlab": {
            release: {
                assets: {
                    links: {
                        name: string;
                        url: string;
                        filepath: string;
                        link_type: string;
                    }[];
                };
            };
        };
    };
    const names = [
        ...RELEASE_ARTIFACTS.flatMap(({ outputName }) => [
            outputName,
            `${outputName}.sha256`,
        ]),
        "SHA256SUMS",
    ];

    expect(pipeline["release:build"].parallel.matrix).toEqual(
        RELEASE_ARTIFACTS.map(({ target, outputName }) => ({
            BUN_TARGET: target,
            ARTIFACT_NAME: outputName,
        })),
    );
    expect(pipeline["release:checksums"].artifacts.paths).toEqual([
        "dist/*.sha256",
        "dist/SHA256SUMS",
    ]);
    const uploads = Array.from(
        (pipeline["publish:package"].script[0] ?? "").matchAll(
            /dist\/([^\s\\]+)/g,
        ),
        ([, name]) => name,
    );
    expect(uploads).toEqual(names);

    const links = pipeline["release:gitlab"].release.assets.links;
    expect(links.map(({ name }) => name)).toEqual(names);
    for (const link of links) {
        expect(link).toEqual({
            name: link.name,
            url: `$CI_API_V4_URL/projects/$CI_PROJECT_ID/packages/generic/$PACKAGE_NAME/$CI_COMMIT_TAG/${link.name}`,
            filepath: `/${link.name}`,
            link_type: "package",
        });
    }
});
