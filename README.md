# Plumbline

Plumbline is a read-only Git change reviewer that uses the TypeSafe AI API and Jev to evaluate Functional Programming and SOLID design questions.

A Noul value near `1.0` means stronger evidence of a violation, a value near `0.0` means stronger evidence of no violation, and a value near `0.5` means uncertainty.

## Requirements

For the recommended standalone executable:

- Git available on `PATH`;
- a TypeSafe API key;
- network access to the TypeSafe API at `https://api.typesafe.ai`;
- a binary matching the operating system and architecture.

Bun and Node.js are **not** required to run the standalone executable. Git remains an external dependency and is not embedded in the binary.

## Install a standalone executable

Download the executable and its matching `.sha256` file from the project's GitLab Release. For Apple Silicon macOS with zsh:

```zsh
mkdir -p "$HOME/.local/bin"

install -m 0755 \
    "./plumbline-darwin-arm64" \
    "$HOME/.local/bin/plumbline"

export PATH="$HOME/.local/bin:$PATH"
```

Add the `export PATH=...` line to `~/.zshrc` if `$HOME/.local/bin` is not already on your persistent `PATH`.

Verify the installation without an API key:

```zsh
plumbline --version
plumbline --help
```

Release artifact names are:

- `plumbline-darwin-arm64`
- `plumbline-darwin-x64`
- `plumbline-linux-x64`
- `plumbline-windows-x64.exe`

### Verify the download

Keep the executable and its matching checksum file in the same directory, then run on macOS or Linux:

```zsh
shasum -a 256 -c plumbline-darwin-arm64.sha256
```

For Windows PowerShell:

```powershell
$expected = (Get-Content .\plumbline-windows-x64.exe.sha256).Split()[0]
$actual = (Get-FileHash .\plumbline-windows-x64.exe -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actual -ne $expected) { throw "SHA-256 checksum mismatch" }
```

`SHA256SUMS` is also provided for users who download the complete release artifact set. Only trust checksums obtained from the corresponding GitLab Release over a trusted connection.

Public macOS binaries should be signed with an Apple Developer ID and notarized before release. This repository can build the binary, but signing and notarization are intentionally not performed by the build script and require release-owner credentials.

## Configure the API key

Plumbline reads the key only from the `TYPESAFE_API_KEY` process environment variable. It does not accept an API key argument and the standalone build does not auto-load `.env` or `bunfig.toml`. The API endpoint is pinned to `https://api.typesafe.ai` and the model alias to `jev-latest`; environment variables cannot redirect the key or review payload to another endpoint.

For a safe temporary zsh input that does not place the key in shell history:

```zsh
read -r -s "TYPESAFE_API_KEY?TypeSafe API key: "
printf '\n'
export TYPESAFE_API_KEY
```

For continued use, provide `TYPESAFE_API_KEY` through an existing secret manager, CI/CD protected variable, or another environment-injection mechanism appropriate to your system. Do not commit the key or put it in command-line arguments.

## Usage

Review staged changes in the current Git repository:

```zsh
plumbline
```

Review tracked changes relative to `HEAD` plus non-ignored untracked files:

```zsh
plumbline --working-tree
```

Select another repository:

```zsh
plumbline --cwd "/path/to/project"
plumbline --working-tree --cwd "/path/to/project"
```

Display metadata without Git or an API key:

```zsh
plumbline --help
plumbline --version
```

The default command reviews the Git index. `--working-tree` remains a change review, not a whole-repository audit. Both modes are read-only: Plumbline does not stage, reset, commit, checkout, or modify target files. The working-tree mode assumes that `HEAD` exists.

An API key is required only when reviewable content must be sent to TypeSafe AI. A repository with no applicable changes exits successfully without making an API request.

## Results and exit codes

| Noul P(violation) | Result |
| ---: | --- |
| `<= 0.30` | PASS |
| `0.30 .. < 0.70` | UNCERTAIN |
| `0.70 .. < 0.90` | WARN |
| `>= 0.90` | BLOCK |

| Exit code | Meaning |
| ---: | --- |
| `0` | The command completed without a blocking result. |
| `1` | At least one question produced a `BLOCK` result. |
| `2` | Configuration, Git, CLI input, or the TypeSafe API request failed. |

Only `BLOCK` exits with status `1`. The thresholds are Plumbline policy rather than TypeSafe defaults and should be calibrated before use as a hard merge gate.

## Privacy and data sent to TypeSafe AI

A review sends external service TypeSafe AI the review target and related code content, including:

- reviewable file paths;
- the staged or working-tree diff with 80 lines of unified context;
- source code for reviewable files up to 128 KiB each and a 512 KiB total source-context budget;
- the evaluation policy and Functional/SOLID questions.

In other words, the diff and source code or other review target content leave the local machine and are processed by the TypeSafe API. Confirm that this is permitted for the repository before running Plumbline.

Paths named like `.env`, credentials, private keys, keystores, and secret files are excluded. Common lockfiles, generated directories, minified files, and binary files are also skipped. This filtering is not a substitute for secret scanning: do not place credentials in otherwise reviewable source files.

The TypeSafe SDK is configured with logging disabled. Plumbline does not print the API key, and API failure messages are redacted against the configured key.

## Build standalone executables

Maintainers need Bun 1.4 or newer. From a source checkout:

```zsh
bun install --frozen-lockfile
bun --no-env-file run typecheck
bun --no-env-file test
bun --no-env-file run build
```

`bun --no-env-file run build` builds only the current host executable. Build one explicit target with:

```zsh
bun --no-env-file run build -- bun-darwin-arm64
bun --no-env-file run build -- bun-darwin-x64
bun --no-env-file run build -- bun-linux-x64
bun --no-env-file run build -- bun-windows-x64
```

Build every release target with:

```zsh
bun --no-env-file run build:release
```

After any signing, notarization, stapling, and final runtime tests, generate per-artifact checksum files and `dist/SHA256SUMS` from the final bytes:

```zsh
bun --no-env-file run checksums
```

Do not modify an artifact after generating its checksum. Cross-compilation can require Bun to download the matching runtime. A successful cross-compile does not prove that the executable works on the destination operating system; each artifact must be tested on that target before publication.

The shared build script invokes the equivalent of:

```zsh
bun --no-env-file build \
    --compile \
    --target=bun-darwin-arm64 \
    --env=disable \
    --no-compile-autoload-dotenv \
    --no-compile-autoload-bunfig \
    --no-compile-autoload-tsconfig \
    --no-compile-autoload-package-json \
    "./src/cli.ts" \
    --outfile "./dist/plumbline-darwin-arm64"
```

`--env=disable` prevents build-time environment values from being inlined. The autoload flags prevent the resulting executable from loading project-local `.env`, `bunfig.toml`, `tsconfig.json`, or `package.json` at runtime. The package version is imported and bundled from this repository's `package.json`; the executable does not need a source checkout or `node_modules` at runtime.

## Bun package distribution

The package already defines a Bun-compatible `bin`, a restricted `files` list, a version, and a Bun engine requirement. A published package can therefore be installed by Bun users with the final registry name, for example after an organization-owned scope is selected:

```zsh
bun add --global "@scope/plumbline"
```

No npm publication is performed by this repository's build commands. The current package remains `private` because the unscoped npm name `plumbline` is already owned by an unrelated package. Before publishing, the maintainer must choose a registry name or owned scope, update `name`, remove `private`, choose and add the intended distribution license (the current metadata is `UNLICENSED`), run a package dry-run, and then publish explicitly.

The Bun package route requires Bun on the user's machine. The standalone executable remains the primary distribution method.

## Release checklist

Before creating a GitLab Release or uploading to a Generic Package Registry:

1. Run the frozen install, tests, typecheck, and formatter/linter checks.
2. Build all intended targets.
3. Sign, notarize, and staple public macOS binaries with release-owner credentials.
4. Test each final executable on its actual destination OS/architecture; do not label cross-compilation alone as runtime verification.
5. Generate and verify each per-artifact `.sha256` file plus `dist/SHA256SUMS`; do not alter artifacts afterward.
6. Upload binaries and checksums to the GitLab Release or Generic Package Registry.
7. If publishing to npm, complete the package naming and licensing work described above.

The build scripts do not publish, upload, sign, or notarize anything.
