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
import { fileURLToPath } from "node:url";

const installer = fileURLToPath(
    new URL("../scripts/install.ps1", import.meta.url),
);

/**
 * Host facts this suite reads once. PowerShell inherits the host environment
 * because Windows requires its system variables; each run adds its own values.
 */
const HOST: Readonly<{
    platform: NodeJS.Platform;
    environment: Readonly<NodeJS.ProcessEnv>;
    temporaryDirectory: string;
    systemRoot: string;
}> = Object.freeze({
    platform: process.platform,
    environment: Object.freeze({ ...process.env }),
    temporaryDirectory: tmpdir(),
    systemRoot: process.env["SystemRoot"] ?? "C:\\Windows",
});

// インストーラーとリリースパイプラインが受け付けるタグの条件を一致させます。
test("installer release-tag pattern matches GitLab CI", () => {
    const ci = readFileSync(
        fileURLToPath(new URL("../.gitlab-ci.yml", import.meta.url)),
        "utf8",
    );
    const ciPattern = ci.match(/RELEASE_TAG_PATTERN: '\/\^(.+)\$\/'/u)?.[1];
    expect(ciPattern).toBeDefined();
    const source = readFileSync(installer, "utf8");
    expect(source).toContain(`$versionPattern = '\\A${ciPattern}\\z'`);
    expect(source).toContain("README.md#supported-platforms");
    const rejection = source.indexOf("throw 'Invalid release tag:");
    expect(rejection).toBeGreaterThan(0);
    expect(rejection).toBeLessThan(
        source.indexOf("Set-StrictMode -Version Latest"),
    );
    expect(rejection).toBeLessThan(
        source.indexOf("[IO.Directory]::CreateDirectory"),
    );
});

test("swap rollback is armed before replacement and resolved in finally", () => {
    const source = readFileSync(installer, "utf8");
    const armed = source.indexOf("$swapPending = $true");
    const replaced = source.indexOf(
        "[IO.File]::Replace($stagedPath, $destinationPath, $backupPath)",
    );
    const committed = source.indexOf("$swapPending = $false", armed + 1);
    const finallyBlock = source.indexOf("} finally {", committed);
    expect(armed).toBeGreaterThan(0);
    expect(replaced).toBeGreaterThan(armed);
    expect(committed).toBeGreaterThan(replaced);
    expect(committed).toBeGreaterThan(
        source.indexOf(
            "Add-UserPathEntry -Directory $installDirectory",
            replaced,
        ),
    );
    expect(finallyBlock).toBeGreaterThan(committed);
    expect(source.indexOf("if ($swapPending)", finallyBlock)).toBeGreaterThan(
        finallyBlock,
    );
    expect(source).toContain("[IO.File]::Copy($backupPath, $restorePath)");
    expect(source).toContain("if (-not $swapPending -or $restored)");
});

const powerShell =
    Bun.which("pwsh") ??
    (HOST.platform === "win32" ? Bun.which("powershell.exe") : null);

const powerShellEnvironment = (
    hostEnvironment: Readonly<NodeJS.ProcessEnv>,
    testEnvironment: Readonly<Record<string, string>> = {},
) => {
    const environment: NodeJS.ProcessEnv = {
        ...Object.fromEntries(
            Object.entries(hostEnvironment).filter(
                ([name]) => !name.toUpperCase().startsWith("NOULINT_TEST_"),
            ),
        ),
        NOULINT_INSTALL_SCRIPT: installer,
        ...testEnvironment,
    };
    return environment;
};

test("PowerShell child environment keeps host settings and isolates test controls", () => {
    const environment = powerShellEnvironment(
        {
            SystemRoot: "synthetic-system-root",
            PATH: "synthetic-host-path",
            LOCALAPPDATA: "synthetic-host-local-app-data",
            NOULINT_TEST_STALE: "synthetic-stale-control",
            nOuLiNt_TeSt_CHECKSUM: "synthetic-stale-checksum",
        },
        {
            LOCALAPPDATA: "synthetic-case-local-app-data",
            NOULINT_TEST_CHECKSUM: "synthetic-case-checksum",
        },
    );

    expect(environment).toEqual({
        SystemRoot: "synthetic-system-root",
        PATH: "synthetic-host-path",
        LOCALAPPDATA: "synthetic-case-local-app-data",
        NOULINT_INSTALL_SCRIPT: installer,
        NOULINT_TEST_CHECKSUM: "synthetic-case-checksum",
    });

    const childEnvironment = {
        ...environment,
        SystemRoot: HOST.systemRoot,
        PATH: HOST.environment["PATH"] ?? HOST.environment["Path"] ?? "",
    };
    const child = Bun.spawnSync({
        cmd: [
            process.execPath,
            "--no-env-file",
            "-e",
            "console.log(JSON.stringify({ localAppData: process.env['LOCALAPPDATA'], checksum: process.env['NOULINT_TEST_CHECKSUM'], testControls: Object.keys(process.env).filter((name) => name.toUpperCase().startsWith('NOULINT_TEST_')).sort() }))",
        ],
        env: childEnvironment,
        stdout: "pipe",
        stderr: "pipe",
    });
    expect(child.exitCode).toBe(0);
    expect(new TextDecoder().decode(child.stdout)).toBe(
        `${JSON.stringify({
            localAppData: "synthetic-case-local-app-data",
            checksum: "synthetic-case-checksum",
            testControls: ["NOULINT_TEST_CHECKSUM"],
        })}\n`,
    );
});

function runPowerShell(
    code: string,
    env: Readonly<Record<string, string>> = {},
) {
    if (!powerShell) throw new Error("PowerShell is unavailable");

    const result = Bun.spawnSync({
        cmd: [
            powerShell,
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            Buffer.from(code, "utf16le").toString("base64"),
        ],
        env: powerShellEnvironment(HOST.environment, env),
        stdout: "pipe",
        stderr: "pipe",
        timeout: 15_000,
    });

    return {
        exitCode: result.exitCode,
        output:
            new TextDecoder().decode(result.stdout) +
            new TextDecoder().decode(result.stderr),
    };
}

const windowsX64 =
    powerShell !== null &&
    HOST.platform === "win32" &&
    runPowerShell(
        "[System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()",
    ).output.trim() === "X64";

if (powerShell) {
    for (const tag of [
        "",
        "0.1.0",
        "v01.2.3",
        "v1.2.3-",
        "v1.2.3+",
        "v1.2.3+build\n",
        "v1.2.3/bad",
    ]) {
        test(`rejects invalid release tag ${JSON.stringify(tag)} without side effects`, () => {
            const localAppData = mkdtempSync(
                join(HOST.temporaryDirectory, "noulint-invalid-tag-"),
            );
            try {
                const result = runPowerShell(
                    "function Invoke-WebRequest { throw 'unexpected download' }; & $env:NOULINT_INSTALL_SCRIPT -Version $env:NOULINT_TEST_TAG",
                    { NOULINT_TEST_TAG: tag, LOCALAPPDATA: localAppData },
                );
                expect(result.exitCode).not.toBe(0);
                expect(result.output).toContain("Invalid release tag");
                expect(result.output).not.toContain("unexpected download");
                expect(existsSync(join(localAppData, "Noulint"))).toBe(false);
            } finally {
                rmSync(localAppData, { recursive: true, force: true });
            }
        });
    }

    for (const tag of ["v1.2.3-01", "v1.2.3-..+..", "v1.2.3+build.7"]) {
        test(`accepts CI release tag ${tag} before platform or network checks`, () => {
            const localAppData = mkdtempSync(
                join(HOST.temporaryDirectory, "noulint-valid-tag-"),
            );
            try {
                const result = runPowerShell(
                    `function Invoke-WebRequest {
                        [CmdletBinding()]
                        param([string]$Uri, [string]$OutFile, [switch]$UseBasicParsing, [switch]$PassThru)
                        throw 'download reached'
                    }
                    & $env:NOULINT_INSTALL_SCRIPT -Version $env:NOULINT_TEST_TAG`,
                    { NOULINT_TEST_TAG: tag, LOCALAPPDATA: localAppData },
                );
                expect(result.exitCode).not.toBe(0);
                expect(result.output).toContain(
                    windowsX64 ? "download reached" : "Unsupported platform",
                );
                expect(result.output).not.toContain("Invalid release tag");
            } finally {
                rmSync(localAppData, { recursive: true, force: true });
            }
        });
    }
} else {
    // biome-ignore lint/suspicious/noSkippedTests: Tag validation requires a PowerShell runtime.
    test.skip("tag validation requires PowerShell", () => {});
}

if (powerShell && !windowsX64) {
    test("reports detected OS and architecture on unsupported platforms", () => {
        const result = runPowerShell(
            "& $env:NOULINT_INSTALL_SCRIPT -Version v0.1.0",
        );
        expect(result.exitCode).not.toBe(0);
        expect(result.output).toContain("Unsupported platform: detected OS");
        expect(result.output).toMatch(/architecture '[^']+'/);
        expect(result.output).toContain(
            "https://gitlab.com/neuron-grid/noulint/-/blob/main/README.md#supported-platforms",
        );
    });
} else {
    // biome-ignore lint/suspicious/noSkippedTests: This check requires PowerShell on an unsupported host.
    test.skip("unsupported-platform check requires PowerShell on a non-Windows-x64 host", () => {});
}

const fakeBinary = Buffer.from("fake release binary");
const fakeHash = new Bun.CryptoHasher("sha256")
    .update(fakeBinary)
    .digest("hex");

const mockDownloads = `
$oldUserPath = [Environment]::GetEnvironmentVariable('Path', [EnvironmentVariableTarget]::User)
$oldMachinePath = [Environment]::GetEnvironmentVariable('Path', [EnvironmentVariableTarget]::Machine)
$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
$oldRawUserPath = $null
$oldPathKind = $null
if ($null -ne $key) {
    $oldRawUserPath = $key.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $oldPathKind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { $null }
    $key.Dispose()
}
$tag = if ($env:NOULINT_TEST_TAG) { $env:NOULINT_TEST_TAG } else { 'v0.1.0' }
function Invoke-WebRequest {
    [CmdletBinding()]
    param([string]$Uri, [string]$OutFile, [switch]$UseBasicParsing, [switch]$PassThru)
    if (-not $PassThru) { throw 'Expected Invoke-WebRequest -PassThru' }
    $base = if ($env:NOULINT_TEST_EXPECTED_BASE) {
        $env:NOULINT_TEST_EXPECTED_BASE
    } else {
        'https://gitlab.com/neuron-grid/noulint/-/releases/v0.1.0/downloads/'
    }
    if ($Uri -ceq ($base + 'noulint-windows-x64.exe')) {
        if ($env:NOULINT_TEST_BINARY) {
            [IO.File]::Copy($env:NOULINT_TEST_BINARY, $OutFile)
        } elseif ($env:NOULINT_TEST_EMPTY_BINARY) {
            [IO.File]::WriteAllBytes($OutFile, [byte[]]@())
        } else {
            [IO.File]::WriteAllBytes($OutFile, [Text.Encoding]::UTF8.GetBytes('fake release binary'))
        }
    } elseif ($Uri -ceq ($base + 'noulint-windows-x64.exe.sha256')) {
        if ($env:NOULINT_TEST_FAIL_CHECKSUM_DOWNLOAD) { throw 'simulated checksum download failure' }
        [IO.File]::WriteAllText($OutFile, $env:NOULINT_TEST_CHECKSUM)
    } else {
        throw "Unexpected release URL: $Uri"
    }
    $finalUri = if ($env:NOULINT_TEST_INSECURE_FINAL_URL) { [uri]'http://example.invalid/asset' } else { [uri]$Uri }
    return [pscustomobject]@{ BaseResponse = [pscustomobject]@{ ResponseUri = $finalUri } }
}
$breakpoint = $null
if ($env:NOULINT_TEST_STOP_LINE) {
    $breakpoint = Set-PSBreakpoint -Script $env:NOULINT_INSTALL_SCRIPT -Line ([int]$env:NOULINT_TEST_STOP_LINE) -Action {
        [IO.File]::WriteAllText($env:NOULINT_TEST_STOP_MARKER, 'interrupted after swap')
        throw [System.Management.Automation.PipelineStoppedException]::new('simulated pipeline stop')
    }
}
try {
    & $env:NOULINT_INSTALL_SCRIPT -Version $tag
} finally {
    if ($null -ne $breakpoint) {
        try { Remove-PSBreakpoint -Breakpoint $breakpoint } catch {}
    }
    if ([Environment]::GetEnvironmentVariable('Path', [EnvironmentVariableTarget]::User) -cne $oldUserPath) {
        throw 'User PATH changed on failed installation'
    }
    if ([Environment]::GetEnvironmentVariable('Path', [EnvironmentVariableTarget]::Machine) -cne $oldMachinePath) {
        throw 'Machine PATH changed on failed installation'
    }
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
    try {
        $rawPath = $null
        $kind = $null
        if ($null -ne $key) {
            $rawPath = $key.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            $kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { $null }
        }
        if ($rawPath -cne $oldRawUserPath -or $kind -ne $oldPathKind) {
            throw 'User PATH registry value changed on failed installation'
        }
    } finally { if ($null -ne $key) { $key.Dispose() } }
}
`;

function withInstallDirectory(
    existing: boolean,
    check: (directory: string, target: string) => void,
) {
    const localAppData = mkdtempSync(
        join(HOST.temporaryDirectory, "noulint-install-"),
    );
    const directory = join(localAppData, "Noulint", "bin");
    const target = join(directory, "noulint.exe");
    try {
        if (existing) {
            mkdirSync(directory, { recursive: true });
            writeFileSync(target, "previous installation");
        }
        check(localAppData, target);
        expect(readdirSync(directory)).toEqual(existing ? ["noulint.exe"] : []);
        expect(existsSync(target)).toBe(existing);
        if (existing)
            expect(readFileSync(target, "utf8")).toBe("previous installation");
    } finally {
        rmSync(localAppData, { recursive: true, force: true });
    }
}

if (powerShell && windowsX64) {
    test("uses supplied machine PATH for duplicate detection and disposes the opened key", () => {
        withInstallDirectory(false, (localAppData) => {
            const result = runPowerShell(
                `
function Invoke-WebRequest {
    [CmdletBinding()]
    param([string]$Uri, [string]$OutFile, [switch]$UseBasicParsing, [switch]$PassThru)
    throw 'mock download stopped'
}
try { . $env:NOULINT_INSTALL_SCRIPT -Version v0.1.0 }
catch { if ($_.Exception.Message -ne 'mock download stopped') { throw } }
$state = [pscustomobject]@{ OpenCalls = 0; Disposed = $false }
$key = [pscustomobject]@{}
$getValue = { param($name, $default, $options) '' }.GetNewClosure()
$key | Add-Member -MemberType ScriptMethod -Name GetValue -Value $getValue
$getValueNames = { @('Path') }.GetNewClosure()
$key | Add-Member -MemberType ScriptMethod -Name GetValueNames -Value $getValueNames
$getValueKind = { throw 'supplied machine PATH was ignored' }.GetNewClosure()
$key | Add-Member -MemberType ScriptMethod -Name GetValueKind -Value $getValueKind
$dispose = { $state.Disposed = $true }.GetNewClosure()
$key | Add-Member -MemberType ScriptMethod -Name Dispose -Value $dispose
$openUserPathKey = { $state.OpenCalls++; $key }.GetNewClosure()
$expandPathEntry = { param([string]$PathEntry) $PathEntry }
$directory = Join-Path (Join-Path $env:LOCALAPPDATA 'Noulint') 'bin'
Add-UserPathEntry -Directory $directory -MachinePath $directory -ExpandPathEntry $expandPathEntry -OpenUserPathKey $openUserPathKey
if ($state.OpenCalls -ne 1) { throw 'user PATH key opener was not called exactly once' }
if (-not $state.Disposed) { throw 'user PATH key was not disposed' }
'Injected PATH check passed'
`,
                { LOCALAPPDATA: localAppData },
            );
            expect(result.exitCode).toBe(0);
            expect(result.output).toContain("Injected PATH check passed");
        });
    });
} else {
    // biome-ignore lint/suspicious/noSkippedTests: Windows registry PATH behavior requires Windows x64 and PowerShell.
    test.skip("injected PATH boundary test requires PowerShell on Windows x64", () => {});
}

if (windowsX64) {
    test("PATH lookup recognizes quoted, expanded, and case-insensitive entries", () => {
        withInstallDirectory(false, (localAppData) => {
            const result = runPowerShell(
                `
function Invoke-WebRequest {
    [CmdletBinding()]
    param([string]$Uri, [string]$OutFile, [switch]$UseBasicParsing, [switch]$PassThru)
    throw 'mock download stopped'
}
try { . $env:NOULINT_INSTALL_SCRIPT -Version v0.1.0 }
catch { if ($_.Exception.Message -ne 'mock download stopped') { throw } }
$expandedEntries = [System.Collections.Generic.List[string]]::new()
$expandPathEntry = {
    param([string]$PathEntry)
    $expandedEntries.Add($PathEntry)
    [Environment]::ExpandEnvironmentVariables($PathEntry)
}
$expected = Join-Path (Join-Path $env:LOCALAPPDATA 'Noulint') 'bin'
$quoted = '"' + $expected.ToUpperInvariant().Replace('\\', '/') + '/"'
if (-not (Test-PathEntry -PathValue ("C:\\Tools;" + $quoted) -Directory $expected -ExpandPathEntry $expandPathEntry)) { throw 'Quoted PATH entry missed' }
if (-not (Test-PathEntry -PathValue '%LOCALAPPDATA%\\Noulint\\bin;' -Directory $expected -ExpandPathEntry $expandPathEntry)) { throw 'Expanded PATH entry missed' }
$expandedEntries.Clear()
$pathValue = ' C:\\Tools ;  "%LOCALAPPDATA%\\Noulint\\bin/"  '
if (-not (Test-PathEntry -PathValue $pathValue -Directory $expected.ToUpperInvariant() -ExpandPathEntry $expandPathEntry)) { throw 'Trimmed PATH entry missed' }
if ($expandedEntries.Count -ne 2 -or $expandedEntries[0] -cne 'C:\\Tools' -or $expandedEntries[1] -cne '%LOCALAPPDATA%\\Noulint\\bin/') { throw 'PATH entries were not split and trimmed before expansion' }
if (Test-PathEntry -PathValue 'C:\\Other' -Directory $expected -ExpandPathEntry $expandPathEntry) { throw 'Unrelated PATH entry matched' }
'PATH check passed'
`,
                { LOCALAPPDATA: localAppData },
            );
            expect(result.exitCode).toBe(0);
            expect(result.output).toContain("PATH check passed");
        });
    });

    test("preserves an existing executable when the checksum download fails", () => {
        withInstallDirectory(true, (localAppData) => {
            const result = runPowerShell(mockDownloads, {
                LOCALAPPDATA: localAppData,
                NOULINT_TEST_FAIL_CHECKSUM_DOWNLOAD: "1",
            });
            expect(result.exitCode).not.toBe(0);
            expect(result.output).toContain(
                "simulated checksum download failure",
            );
        });
    });

    test("escapes the CI tag and requests both direct GitLab release assets", () => {
        withInstallDirectory(true, (localAppData) => {
            const result = runPowerShell(mockDownloads, {
                LOCALAPPDATA: localAppData,
                NOULINT_TEST_TAG: "v1.2.3-01+build.7",
                NOULINT_TEST_EXPECTED_BASE:
                    "https://gitlab.com/neuron-grid/noulint/-/releases/v1.2.3-01%2Bbuild.7/downloads/",
                NOULINT_TEST_FAIL_CHECKSUM_DOWNLOAD: "1",
            });
            expect(result.exitCode).not.toBe(0);
            expect(result.output).toContain(
                "simulated checksum download failure",
            );
            expect(result.output).not.toContain("Unexpected release URL");
        });
    });

    test("rejects a download redirected to an insecure final URL", () => {
        withInstallDirectory(true, (localAppData) => {
            const result = runPowerShell(mockDownloads, {
                LOCALAPPDATA: localAppData,
                NOULINT_TEST_INSECURE_FINAL_URL: "1",
            });
            expect(result.exitCode).not.toBe(0);
            expect(result.output).toContain("did not finish over HTTPS");
        });
    });

    test("rejects an empty executable even with a matching hash", () => {
        withInstallDirectory(true, (localAppData) => {
            const result = runPowerShell(mockDownloads, {
                LOCALAPPDATA: localAppData,
                NOULINT_TEST_EMPTY_BINARY: "1",
                NOULINT_TEST_CHECKSUM: `${new Bun.CryptoHasher("sha256").update("").digest("hex")}  noulint-windows-x64.exe\n`,
            });
            expect(result.exitCode).not.toBe(0);
            expect(result.output).toContain("Empty release asset");
        });
    });

    for (const [label, checksum, error] of [
        ["malformed checksum", "not a checksum\n", "Invalid SHA-256"],
        ["wrong filename", `${fakeHash}  another.exe\n`, "Invalid SHA-256"],
        [
            "uppercase checksum",
            `${fakeHash.toUpperCase()}  noulint-windows-x64.exe\n`,
            "Invalid SHA-256",
        ],
        [
            "extra checksum line",
            `${fakeHash}  noulint-windows-x64.exe\n${fakeHash}  another.exe\n`,
            "Invalid SHA-256",
        ],
        [
            "wrong spacing",
            `${fakeHash} *noulint-windows-x64.exe\n`,
            "Invalid SHA-256",
        ],
        [
            "hash mismatch",
            `${"0".repeat(64)}  noulint-windows-x64.exe\n`,
            "SHA-256 checksum mismatch",
        ],
    ] as const) {
        test(`preserves an existing executable on ${label}`, () => {
            withInstallDirectory(true, (localAppData) => {
                const result = runPowerShell(mockDownloads, {
                    LOCALAPPDATA: localAppData,
                    NOULINT_TEST_CHECKSUM: checksum,
                });
                expect(result.exitCode).not.toBe(0);
                expect(result.output).toContain(error);
            });
        });
    }
} else {
    // biome-ignore lint/suspicious/noSkippedTests: Installer failure checks require Windows x64 and PowerShell.
    test.skip("download and checksum failure tests require Windows x64 and PowerShell", () => {});
}

const hostname = join(HOST.systemRoot, "System32", "hostname.exe");
if (windowsX64 && existsSync(hostname)) {
    const versionLine =
        readFileSync(installer, "utf8")
            .split(/\r?\n/)
            .findIndex((line) =>
                line.includes(
                    "$reportedVersion = (& $destinationPath --version)",
                ),
            ) + 1;

    for (const existing of [false, true]) {
        test(`restores the prior state on a simulated pipeline stop after swap (${existing ? "replacement" : "fresh install"})`, () => {
            expect(versionLine).toBeGreaterThan(0);
            withInstallDirectory(existing, (localAppData) => {
                const marker = join(localAppData, "interrupted");
                const hash = new Bun.CryptoHasher("sha256")
                    .update(readFileSync(hostname))
                    .digest("hex");
                const result = runPowerShell(mockDownloads, {
                    LOCALAPPDATA: localAppData,
                    NOULINT_TEST_BINARY: hostname,
                    NOULINT_TEST_CHECKSUM: `${hash}  noulint-windows-x64.exe\n`,
                    NOULINT_TEST_STOP_LINE: String(versionLine),
                    NOULINT_TEST_STOP_MARKER: marker,
                });
                expect(existsSync(marker)).toBe(true);
                expect(result.exitCode).not.toBe(0);
            });
        });
    }

    for (const existing of [false, true]) {
        test(`rolls back a failed --version check (${existing ? "replacement" : "fresh install"})`, () => {
            withInstallDirectory(existing, (localAppData) => {
                const hash = new Bun.CryptoHasher("sha256")
                    .update(readFileSync(hostname))
                    .digest("hex");
                const result = runPowerShell(mockDownloads, {
                    LOCALAPPDATA: localAppData,
                    NOULINT_TEST_BINARY: hostname,
                    NOULINT_TEST_CHECKSUM: `${hash}  noulint-windows-x64.exe\n`,
                });
                expect(result.exitCode).not.toBe(0);
                expect(result.output).toContain(
                    "failed --version verification",
                );
            });
        });
    }
} else {
    // biome-ignore lint/suspicious/noSkippedTests: Rollback checks require the Windows hostname executable and PowerShell.
    test.skip("rollback tests require hostname.exe on Windows x64 and PowerShell", () => {});
}
