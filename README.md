# Plumbline

Plumbline is a read-only Git diff and project-source reviewer that uses the TypeSafe AI API and Jev to evaluate Functional Programming and SOLID design questions.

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

Review the current unstaged tracked changes. The transmitted diff is the UTF-8 text emitted by `git diff`, without filtering or rewriting:

```zsh
plumbline
```

Review the whole project source:

```zsh
plumbline --project
```

The project review includes tracked files and non-ignored untracked files from `git ls-files --cached --others --exclude-standard`. Sensitive paths, generated or dependency content, symlinks, and binary files are excluded from the project source payload.

Review staged changes using the exact output of `git diff --cached`:

```zsh
plumbline --staged
```

`--working-tree` is retained as an alias for the default `git diff` review.

Select another repository:

```zsh
plumbline --cwd "/path/to/project"
plumbline --project --cwd "/path/to/project"
```

Display metadata without Git or an API key:

```zsh
plumbline --help
plumbline --version
```

All review modes are read-only with respect to the target repository: Plumbline does not stage, reset, commit, checkout, or modify target files. The default diff excludes staged and untracked files, matching `git diff`; use `--staged` for staged changes and `--project` when the complete current project source is required.

To preserve Git's output, diff reviews honor configured Git diff and text-conversion drivers. Run Plumbline only with trusted repository and user Git configuration, because those helpers may execute programs. Git command output is buffered up to 32 MiB; larger diffs fail instead of being partially sent.

An API key is required only when reviewable content must be sent to TypeSafe AI. A diff review with no corresponding Git diff, or a project with no reviewable source files, exits successfully without making an API request.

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
- in the default mode, the unmodified UTF-8 output of `git diff`;
- in staged mode, the unmodified UTF-8 output of `git diff --cached`;
- in project mode, all reviewable tracked and non-ignored source files without the per-file or total source-context truncation used by diff reviews;
- for diff reviews, related source context up to 128 KiB per file and 512 KiB in total;
- the evaluation policy and Functional/SOLID questions.

In other words, the diff and source code or other review target content leave the local machine and are processed by the TypeSafe API. Project reviews can produce substantially larger requests. Confirm that this is permitted for the repository before running Plumbline.

Paths named like `.env`, credentials, private keys, keystores, and secret files are excluded from source-context and project-source collection. Common lockfiles, generated directories, minified files, symlinks, and binary files are also skipped there. The exact Git diff is deliberately not filtered or rewritten, so it can still contain sensitive or generated content changed in a tracked file. This filtering is not a substitute for secret scanning: inspect `git diff` or `git diff --cached` before sending it, and do not place credentials in otherwise reviewable source files.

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
