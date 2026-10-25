import { test as bunTest, expect } from "bun:test";

import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    readlinkSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Host facts this suite reads once; the installer receives only what each run passes it. */
const HOST = {
    platform: process.platform,
    path: process.env["PATH"] ?? "/usr/bin:/bin",
    bun: process.execPath,
    temporaryDirectory: tmpdir(),
};

const test = HOST.platform === "win32" ? bunTest.skip : bunTest;
const INSTALLER = join(import.meta.dir, "..", "scripts", "install.sh");
const TAG = "v1.2.3";
const RELEASE_URL = `https://gitlab.com/neuron-grid/noulint/-/releases/${TAG}/downloads/`;
const SUPPORTED_PLATFORMS =
    "https://gitlab.com/neuron-grid/noulint/-/blob/main/README.md#supported-platforms";

type Fixture = {
    root: string;
    home: string;
    tools: string;
    assets: string;
    urlLog: string;
    versionLog: string;
    installerPid: string;
    installDir: string;
    destination: string;
};

const shellQuote = (value: string): string =>
    `'${value.replaceAll("'", "'\\''")}'`;

const writeTool = (path: string, contents: string): void => {
    writeFileSync(path, contents, { mode: 0o755 });
};

const systemMv = (): string => {
    const result = Bun.spawnSync(["/bin/sh", "-c", "command -v mv"], {
        env: { PATH: HOST.path },
    });
    const path = new TextDecoder().decode(result.stdout).trim();
    if (result.exitCode !== 0 || !path.startsWith("/")) {
        throw new Error("The signal tests require a system mv executable.");
    }
    return shellQuote(path);
};

const fixturePaths = (root: string): Fixture => {
    const home = join(root, "home with spaces");
    const installDir = join(home, ".local", "bin");
    return {
        root,
        home,
        tools: join(root, "tools"),
        assets: join(root, "assets"),
        urlLog: join(root, "urls"),
        versionLog: join(root, "versions"),
        installerPid: join(root, "installer-pid"),
        installDir,
        destination: join(installDir, "noulint"),
    };
};

type InstallOptions = {
    os?: string;
    arch?: string;
    libc?: string;
    ldd?: string;
    args?: string[];
    releaseTag?: string;
    failDownload?: string;
    pathIncludesInstall?: boolean;
    /** Replacement or extra shims, written after the default ones. */
    tools?: Readonly<Record<string, string>>;
};

const unameTool = (os: string, arch: string) =>
    `#!/bin/sh\ncase "$1" in -s) printf "%s\\n" ${shellQuote(os)} ;; -m) printf "%s\\n" ${shellQuote(arch)} ;; *) exit 1 ;; esac\n`;

const getconfTool = (libc: string) =>
    libc === "unavailable"
        ? "#!/bin/sh\nexit 1\n"
        : `#!/bin/sh\n[ "$1" = GNU_LIBC_VERSION ] || exit 1\nprintf "%s\\n" ${shellQuote(libc)}\n`;

const LDD_OUTPUT: Readonly<Record<string, string>> = {
    glibc: "printf 'ldd (GNU libc) 2.39\\n'",
    musl: "printf 'musl libc (aarch64)\\n' >&2; exit 1",
};

const lddTool = (ldd: string) =>
    `#!/bin/sh\n[ "$1" = --version ] || exit 1\n${LDD_OUTPUT[ldd] ?? "exit 1"}\n`;

/** A curl stand-in that serves only `tag`'s Release assets from the fixture. */
const curlTool = (
    fixture: Fixture,
    tag: string,
    failDownload: string,
) => `#!/bin/sh
set -eu
url=
output=
proto=
proto_redir=
while [ "$#" -gt 0 ]; do
    case "$1" in
        --output) output=$2; shift 2 ;;
        --proto) proto=$2; shift 2 ;;
        --proto-redir) proto_redir=$2; shift 2 ;;
        https://*) url=$1; shift ;;
        *) shift ;;
    esac
done
[ "$proto" = '=https' ] && [ "$proto_redir" = '=https' ] || exit 22
printf '%s\\n' "$url" >> ${shellQuote(fixture.urlLog)}
case "$url" in
    ${shellQuote(`https://gitlab.com/neuron-grid/noulint/-/releases/${tag}/downloads/`)}*) filename=\${url##*/} ;;
    *) exit 22 ;;
esac
[ "$filename" != ${shellQuote(failDownload)} ] || exit 22
cp ${shellQuote(fixture.assets)}/"$filename" "$output" || exit 22
`;

const HASH_SCRIPT = `const filename = process.argv.at(-1);
if (!filename) process.exit(2);
const bytes = await Bun.file(filename).arrayBuffer();
const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
console.log(\`\${digest}  \${filename}\`);
`;

const hashTool = (script: string) =>
    `#!/bin/sh\nexec ${shellQuote(HOST.bun)} --no-env-file ${shellQuote(script)} "$@"\n`;

/** The shims standing in for system tools on one run, each with that run's values embedded. */
const fixtureTools = (
    fixture: Fixture,
    options: InstallOptions,
): Readonly<Record<string, string>> => {
    const hashScript = join(fixture.root, "hash.js");
    return {
        uname: unameTool(options.os ?? "Linux", options.arch ?? "x86_64"),
        getconf: getconfTool(options.libc ?? "glibc 2.39"),
        ldd: lddTool(options.ldd ?? "unavailable"),
        curl: curlTool(
            fixture,
            options.releaseTag ?? TAG,
            options.failDownload ?? "",
        ),
        sha256sum: hashTool(hashScript),
        shasum: hashTool(hashScript),
        ...options.tools,
    };
};

const writeFixtureTools = (
    fixture: Fixture,
    tools: Readonly<Record<string, string>>,
): void => {
    writeFileSync(join(fixture.root, "hash.js"), HASH_SCRIPT);
    for (const [name, contents] of Object.entries(tools))
        writeTool(join(fixture.tools, name), contents);
};

const withFixture = (run: (fixture: Fixture) => void): void => {
    const fixture = fixturePaths(
        mkdtempSync(join(HOST.temporaryDirectory, "noulint-install-test-")),
    );
    try {
        for (const directory of [fixture.home, fixture.tools, fixture.assets])
            mkdirSync(directory);
        run(fixture);
    } finally {
        rmSync(fixture.root, { recursive: true, force: true });
    }
};

/** A release executable that logs each `--version` call and then runs `extra`. */
const releaseExecutable = (
    fixture: Fixture,
    version: string,
    extra: string,
) => `#!/bin/sh
[ "$1" = --version ] || exit 2
printf '%s\\n' "$0" >> ${shellQuote(fixture.versionLog)}
printf '%s\\n' 'noulint ${version}'
${extra}`;

const publish = (
    fixture: Fixture,
    artifact: string,
    version = TAG.slice(1),
    extra = "",
): void => {
    const contents = releaseExecutable(fixture, version, extra);
    writeFileSync(join(fixture.assets, artifact), contents);
    const digest = new Bun.CryptoHasher("sha256")
        .update(contents)
        .digest("hex");
    writeFileSync(
        join(fixture.assets, `${artifact}.sha256`),
        `${digest}  ${artifact}\n`,
    );
};

/** The installer's complete environment: its home and a shim-first PATH. */
const installerEnvironment = (fixture: Fixture, options: InstallOptions) => ({
    HOME: fixture.home,
    PATH: `${options.pathIncludesInstall ? `${fixture.installDir}:` : ""}${fixture.tools}:${HOST.path}`,
});

const install = (fixture: Fixture, options: InstallOptions = {}) => {
    writeFixtureTools(fixture, fixtureTools(fixture, options));
    const result = Bun.spawnSync(
        ["/bin/sh", INSTALLER, ...(options.args ?? [TAG])],
        {
            cwd: fixture.root,
            stdout: "pipe",
            stderr: "pipe",
            env: installerEnvironment(fixture, options),
        },
    );
    return {
        status: result.exitCode,
        stdout: new TextDecoder().decode(result.stdout),
        stderr: new TextDecoder().decode(result.stderr),
    };
};

const requestedUrls = (fixture: Fixture): string[] =>
    existsSync(fixture.urlLog)
        ? readFileSync(fixture.urlLog, "utf8").trim().split("\n")
        : [];

const expectNoStaging = (fixture: Fixture, filenames: string[]): void => {
    expect(readdirSync(fixture.installDir).sort()).toEqual(filenames);
};

for (const { os, arch, artifact } of [
    { os: "Darwin", arch: "arm64", artifact: "noulint-darwin-arm64" },
    { os: "Linux", arch: "x86_64", artifact: "noulint-linux-x64" },
    { os: "Linux", arch: "aarch64", artifact: "noulint-linux-arm64" },
    { os: "Linux", arch: "arm64", artifact: "noulint-linux-arm64" },
]) {
    test(`installs ${os}/${arch} from the pinned Release asset and checksum`, () => {
        withFixture((fixture) => {
            publish(fixture, artifact);
            const result = install(fixture, { os, arch });
            expect(result.status).toBe(0);
            expect(result.stdout).toContain(
                `Installed noulint 1.2.3 at ${fixture.destination}`,
            );
            expect(result.stdout).toContain(
                `Add ${fixture.installDir} to PATH`,
            );
            expect(requestedUrls(fixture)).toEqual([
                `${RELEASE_URL}${artifact}`,
                `${RELEASE_URL}${artifact}.sha256`,
            ]);
            expect(readFileSync(fixture.destination, "utf8")).toBe(
                readFileSync(join(fixture.assets, artifact), "utf8"),
            );
            expect(statSync(fixture.destination).mode & 0o111).not.toBe(0);
            const versionCalls = readFileSync(fixture.versionLog, "utf8")
                .trim()
                .split("\n");
            expect(versionCalls).toHaveLength(2);
            expect(versionCalls[0]).toContain("/.noulint-install.");
            expect(versionCalls[1]).toBe(fixture.destination);
            expectNoStaging(fixture, ["noulint"]);
        });
    });
}

test("requires an explicit protected-style SemVer tag before contacting GitLab", () => {
    withFixture((fixture) => {
        for (const args of [
            [],
            ["1.2.3"],
            ["v01.2.3"],
            ["v1.2.3\nother"],
            ["v1.2.3/../../other"],
            [TAG, TAG],
        ]) {
            const result = install(fixture, { args });
            expect(result.status).not.toBe(0);
            expect(result.stderr).toMatch(/Usage|Invalid release tag/);
            expect(requestedUrls(fixture)).toEqual([]);
            expect(existsSync(fixture.installDir)).toBe(false);
        }
    });
});

test("accepts CI-style prerelease and build metadata", () => {
    withFixture((fixture) => {
        const tag = "v1.2.3-rc.1+build.2";
        publish(fixture, "noulint-linux-x64", tag.slice(1));
        const result = install(fixture, { args: [tag], releaseTag: tag });
        expect(result.status).toBe(0);
        expect(requestedUrls(fixture)).toEqual([
            `https://gitlab.com/neuron-grid/noulint/-/releases/${tag}/downloads/noulint-linux-x64`,
            `https://gitlab.com/neuron-grid/noulint/-/releases/${tag}/downloads/noulint-linux-x64.sha256`,
        ]);
    });
});

for (const { os, arch, libc, ldd, detected } of [
    { os: "Darwin", arch: "x86_64", detected: "unknown" },
    { os: "Linux", arch: "armv7l", detected: "glibc 2.39" },
    { os: "FreeBSD", arch: "x86_64", detected: "unknown" },
    { os: "Linux", arch: "aarch64", libc: "musl libc", detected: "musl" },
    {
        os: "Linux",
        arch: "x86_64",
        libc: "unavailable",
        ldd: "musl",
        detected: "musl",
    },
    { os: "Linux", arch: "x86_64", libc: "unavailable", detected: "unknown" },
]) {
    test(`rejects unsupported ${os}/${arch}/${detected} before downloading`, () => {
        withFixture((fixture) => {
            const result = install(fixture, {
                os,
                arch,
                ...(libc === undefined ? {} : { libc }),
                ...(ldd === undefined ? {} : { ldd }),
            });
            expect(result.status).not.toBe(0);
            expect(result.stderr).toContain(
                `Unsupported platform: OS=${os}, arch=${arch}, libc=${detected}`,
            );
            expect(result.stderr).toContain(
                `README Supported Platforms: ${SUPPORTED_PLATFORMS}`,
            );
            expect(requestedUrls(fixture)).toEqual([]);
            expect(existsSync(fixture.installDir)).toBe(false);
        });
    });
}

test("reports unknown OS, arch, and libc when uname fails", () => {
    withFixture((fixture) => {
        const result = install(fixture, {
            tools: { uname: "#!/bin/sh\nexit 1\n" },
        });
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain(
            "Unsupported platform: OS=unknown, arch=unknown, libc=unknown",
        );
        expect(result.stderr).toContain(SUPPORTED_PLATFORMS);
        expect(requestedUrls(fixture)).toEqual([]);
    });
});

test("uses ldd's GNU libc result if getconf is missing", () => {
    withFixture((fixture) => {
        publish(fixture, "noulint-linux-x64");
        const result = install(fixture, { libc: "unavailable", ldd: "glibc" });
        expect(result.status).toBe(0);
        expectNoStaging(fixture, ["noulint"]);
    });
});

test("an existing FIFO is rejected before backup without changing it", () => {
    withFixture((fixture) => {
        publish(fixture, "noulint-linux-x64");
        mkdirSync(fixture.installDir, { recursive: true });
        const fifo = Bun.spawnSync(["mkfifo", fixture.destination], {
            env: { PATH: HOST.path },
        });
        expect(fifo.exitCode).toBe(0);
        const result = install(fixture, {
            tools: {
                cp: `#!/bin/sh
if [ "$1" = -pP ]; then
    printf 'unexpected special-file backup\\n' >&2
    exit 77
fi
exec /bin/cp "$@"
`,
            },
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("is not a regular file or symlink");
        expect(result.stderr).not.toContain("unexpected special-file backup");
        expect(statSync(fixture.destination).isFIFO()).toBe(true);
        expectNoStaging(fixture, ["noulint"]);
    });
});

test("reinstall replaces the binary and suppresses the PATH notice when already configured", () => {
    withFixture((fixture) => {
        const artifact = "noulint-linux-x64";
        publish(fixture, artifact);
        expect(install(fixture).status).toBe(0);
        const previous = readFileSync(fixture.destination, "utf8");
        publish(fixture, artifact, TAG.slice(1), "# rebuilt release\n");
        const result = install(fixture, { pathIncludesInstall: true });
        expect(result.status).toBe(0);
        expect(result.stdout).not.toContain("Add ");
        expect(readFileSync(fixture.destination, "utf8")).not.toBe(previous);
        expectNoStaging(fixture, ["noulint"]);
    });
});

for (const failure of ["noulint-linux-x64", "noulint-linux-x64.sha256"]) {
    test(`an HTTP failure for ${failure} preserves the previous installation`, () => {
        withFixture((fixture) => {
            publish(fixture, "noulint-linux-x64");
            mkdirSync(fixture.installDir, { recursive: true });
            writeFileSync(fixture.destination, "previous installation\n");
            const result = install(fixture, { failDownload: failure });
            expect(result.status).toBe(1);
            expect(result.stderr).toContain(`Download failed for ${failure}`);
            expect(readFileSync(fixture.destination, "utf8")).toBe(
                "previous installation\n",
            );
            expectNoStaging(fixture, ["noulint"]);
        });
    });
}

test("a checksum mismatch preserves the previous installation", () => {
    withFixture((fixture) => {
        const artifact = "noulint-linux-x64";
        publish(fixture, artifact);
        writeFileSync(join(fixture.assets, artifact), "tampered payload\n");
        mkdirSync(fixture.installDir, { recursive: true });
        writeFileSync(fixture.destination, "previous installation\n");
        const result = install(fixture);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("SHA-256 mismatch");
        expect(readFileSync(fixture.destination, "utf8")).toBe(
            "previous installation\n",
        );
        expectNoStaging(fixture, ["noulint"]);
    });
});

for (const checksum of [
    `${"a".repeat(64)}  other-file\n`,
    `${"a".repeat(64)}  noulint-linux-x64\n${"a".repeat(64)}  noulint-linux-x64\n`,
    `${"a".repeat(64)}  noulint-linux-x64\nextra`,
    `${"a".repeat(64)}  noulint-linux-x64`,
    `${"A".repeat(64)}  noulint-linux-x64\n`,
]) {
    for (const hadPrevious of [false, true]) {
        test(`rejects a malformed or multiple-entry checksum ${hadPrevious ? "and preserves the previous executable" : "without installing"}`, () => {
            withFixture((fixture) => {
                publish(fixture, "noulint-linux-x64");
                writeFileSync(
                    join(fixture.assets, "noulint-linux-x64.sha256"),
                    checksum,
                );
                if (hadPrevious) {
                    mkdirSync(fixture.installDir, { recursive: true });
                    writeFileSync(
                        fixture.destination,
                        "previous installation\n",
                        { mode: 0o750 },
                    );
                }
                const result = install(fixture);
                expect(result.status).not.toBe(0);
                expect(result.stderr).toContain(
                    "Malformed noulint-linux-x64.sha256",
                );
                expect(existsSync(fixture.versionLog)).toBe(false);
                if (hadPrevious) {
                    expect(readFileSync(fixture.destination, "utf8")).toBe(
                        "previous installation\n",
                    );
                    expect(statSync(fixture.destination).mode & 0o777).toBe(
                        0o750,
                    );
                }
                expectNoStaging(fixture, hadPrevious ? ["noulint"] : []);
            });
        });
    }
}

test("a failing installed --version atomically restores the previous executable", () => {
    withFixture((fixture) => {
        publish(
            fixture,
            "noulint-linux-x64",
            TAG.slice(1),
            'case "$0" in */noulint) exit 3 ;; esac\n',
        );
        mkdirSync(fixture.installDir, { recursive: true });
        const previous = "#!/bin/sh\nprintf 'noulint 0.9.0\\n'\n";
        writeFileSync(fixture.destination, previous, { mode: 0o750 });
        const result = install(fixture);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain(
            "Installed noulint-linux-x64 failed --version",
        );
        expect(result.stderr).toContain("previous installation was restored");
        expect(readFileSync(fixture.destination, "utf8")).toBe(previous);
        expect(statSync(fixture.destination).mode & 0o777).toBe(0o750);
        expect(
            readFileSync(fixture.versionLog, "utf8").trim().split("\n"),
        ).toEqual([
            expect.stringContaining("/.noulint-install."),
            fixture.destination,
        ]);
        expectNoStaging(fixture, ["noulint"]);
    });
});

test("a failing installed --version restores an existing symlink", () => {
    withFixture((fixture) => {
        publish(
            fixture,
            "noulint-linux-x64",
            TAG.slice(1),
            'case "$0" in */noulint) exit 3 ;; esac\n',
        );
        mkdirSync(fixture.installDir, { recursive: true });
        const previousTarget = join(fixture.root, "previous executable");
        writeFileSync(previousTarget, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
        symlinkSync(previousTarget, fixture.destination);
        const result = install(fixture);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("previous installation was restored");
        expect(readlinkSync(fixture.destination)).toBe(previousTarget);
        expectNoStaging(fixture, ["noulint"]);
    });
});

test("a mismatched installed --version removes a fresh installation", () => {
    withFixture((fixture) => {
        publish(
            fixture,
            "noulint-linux-x64",
            TAG.slice(1),
            'case "$0" in */noulint) printf "unexpected\\n" ;; esac\n',
        );
        const result = install(fixture);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("new installation was removed");
        expect(
            readFileSync(fixture.versionLog, "utf8").trim().split("\n"),
        ).toEqual([
            expect.stringContaining("/.noulint-install."),
            fixture.destination,
        ]);
        expect(existsSync(fixture.destination)).toBe(false);
        expectNoStaging(fixture, []);
    });
});

for (const signal of [
    { name: "INT", status: 130 },
    { name: "TERM", status: 143 },
]) {
    for (const hadPrevious of [true, false]) {
        test(`SIG${signal.name} after rename ${hadPrevious ? "restores the old executable" : "removes a fresh executable"}`, () => {
            withFixture((fixture) => {
                publish(fixture, "noulint-linux-x64");
                if (hadPrevious) {
                    mkdirSync(fixture.installDir, { recursive: true });
                    writeFileSync(
                        fixture.destination,
                        "previous installation\n",
                        {
                            mode: 0o750,
                        },
                    );
                }
                const result = install(fixture, {
                    tools: {
                        mv: `#!/bin/sh
${systemMv()} "$@" || exit $?
if [ "$1" = -f ] && [ "$3" = ${shellQuote(fixture.destination)} ]; then
    case "$2" in */noulint-linux-x64) kill -${signal.name} "$PPID" ;; esac
fi
`,
                    },
                });
                expect(result.status).toBe(signal.status);
                expect(result.stdout).not.toContain("Installed noulint");
                expect(
                    readFileSync(fixture.versionLog, "utf8").trim().split("\n"),
                ).toEqual([expect.stringContaining("/.noulint-install.")]);
                if (hadPrevious) {
                    expect(readFileSync(fixture.destination, "utf8")).toBe(
                        "previous installation\n",
                    );
                    expect(statSync(fixture.destination).mode & 0o777).toBe(
                        0o750,
                    );
                    expect(result.stderr).toContain(
                        "previous installation was restored",
                    );
                    expectNoStaging(fixture, ["noulint"]);
                } else {
                    expect(existsSync(fixture.destination)).toBe(false);
                    expect(result.stderr).toContain(
                        "new installation was removed",
                    );
                    expectNoStaging(fixture, []);
                }
            });
        });
    }
}

test("SIGTERM during installed --version restores the previous executable", () => {
    withFixture((fixture) => {
        publish(
            fixture,
            "noulint-linux-x64",
            TAG.slice(1),
            `case "$0" in */noulint) IFS= read -r installer_pid < ${shellQuote(fixture.installerPid)}; kill -TERM "$installer_pid" ;; esac\n`,
        );
        mkdirSync(fixture.installDir, { recursive: true });
        writeFileSync(fixture.destination, "previous installation\n");
        const result = install(fixture, {
            tools: {
                mv: `#!/bin/sh
${systemMv()} "$@" || exit $?
if [ "$1" = -f ] && [ "$3" = ${shellQuote(fixture.destination)} ]; then
    case "$2" in */noulint-linux-x64) printf '%s\\n' "$PPID" > ${shellQuote(fixture.installerPid)} ;; esac
fi
`,
            },
        });
        expect(result.status).toBe(143);
        expect(
            readFileSync(fixture.versionLog, "utf8").trim().split("\n"),
        ).toEqual([
            expect.stringContaining("/.noulint-install."),
            fixture.destination,
        ]);
        expect(readFileSync(fixture.destination, "utf8")).toBe(
            "previous installation\n",
        );
        expect(result.stderr).toContain("previous installation was restored");
        expectNoStaging(fixture, ["noulint"]);
    });
});

test("a failed swap leaves the previous binary and cleans the stage", () => {
    withFixture((fixture) => {
        publish(fixture, "noulint-linux-x64");
        mkdirSync(fixture.installDir, { recursive: true });
        writeFileSync(fixture.destination, "previous installation\n");
        const result = install(fixture, {
            tools: { mv: "#!/bin/sh\nexit 7\n" },
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("Could not install");
        expect(readFileSync(fixture.destination, "utf8")).toBe(
            "previous installation\n",
        );
        expectNoStaging(fixture, ["noulint"]);
    });
});

test("rollback failure retains the previous binary in its stage without hiding the version error", () => {
    withFixture((fixture) => {
        publish(
            fixture,
            "noulint-linux-x64",
            TAG.slice(1),
            'case "$0" in */noulint) exit 3 ;; esac\n',
        );
        mkdirSync(fixture.installDir, { recursive: true });
        writeFileSync(fixture.destination, "previous installation\n");
        const result = install(fixture, {
            tools: {
                mv: `#!/bin/sh
case "$2" in */previous-noulint) exit 7 ;; esac
exec ${systemMv()} "$@"
`,
            },
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(
            "Installed noulint-linux-x64 failed --version",
        );
        expect(result.stderr).toContain(
            "rollback failed; previous executable is retained at",
        );
        const stage = readdirSync(fixture.installDir).find((name) =>
            name.startsWith(".noulint-install."),
        );
        expect(stage).toBeDefined();
        expect(
            readFileSync(
                join(fixture.installDir, stage ?? "", "previous-noulint"),
                "utf8",
            ),
        ).toBe("previous installation\n");
    });
});

test("a nonzero version smoke test leaves the old executable in place", () => {
    withFixture((fixture) => {
        publish(fixture, "noulint-linux-x64", TAG.slice(1), "exit 3\n");
        mkdirSync(fixture.installDir, { recursive: true });
        writeFileSync(fixture.destination, "previous installation\n");
        const result = install(fixture);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("failed --version");
        expect(readFileSync(fixture.destination, "utf8")).toBe(
            "previous installation\n",
        );
        expectNoStaging(fixture, ["noulint"]);
    });
});

test("a mismatched version smoke test leaves the old executable in place", () => {
    withFixture((fixture) => {
        publish(fixture, "noulint-linux-x64", "9.9.9");
        mkdirSync(fixture.installDir, { recursive: true });
        writeFileSync(fixture.destination, "previous installation\n");
        const result = install(fixture);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("reported version");
        expect(readFileSync(fixture.destination, "utf8")).toBe(
            "previous installation\n",
        );
        expectNoStaging(fixture, ["noulint"]);
    });
});
