# Noulint

Noulint is a read-only Git diff and project-source reviewer that uses the TypeSafe AI API and Jev to evaluate Functional Programming and SOLID design questions.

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
    "./noulint-darwin-arm64" \
    "$HOME/.local/bin/noulint"

export PATH="$HOME/.local/bin:$PATH"
```

Add the `export PATH=...` line to `~/.zshrc` if `$HOME/.local/bin` is not already on your persistent `PATH`.

Verify the installation without an API key:

```zsh
noulint --version
noulint --help
```

Release artifact names are:

- `noulint-darwin-arm64`
- `noulint-darwin-x64`
- `noulint-linux-x64`
- `noulint-windows-x64.exe`

### Verify the download

Keep the executable and its matching checksum file in the same directory, then run on macOS or Linux:

```zsh
shasum -a 256 -c noulint-darwin-arm64.sha256
```

For Windows PowerShell:

```powershell
$expected = (Get-Content .\noulint-windows-x64.exe.sha256).Split()[0]
$actual = (Get-FileHash .\noulint-windows-x64.exe -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actual -ne $expected) { throw "SHA-256 checksum mismatch" }
```

`SHA256SUMS` is also provided for users who download the complete release artifact set. Only trust checksums obtained from the corresponding GitLab Release over a trusted connection.

Public macOS binaries should be signed with an Apple Developer ID and notarized before release. This repository can build the binary, but signing and notarization are intentionally not performed by the build script and require release-owner credentials.

## Configure the API key

Noulint reads the key only from the `TYPESAFE_API_KEY` process environment variable. It does not accept an API key argument and the standalone build does not auto-load `.env` or `bunfig.toml`. The API endpoint is pinned to `https://api.typesafe.ai` and the model alias to `jev-latest`; environment variables cannot redirect the key or review payload to another endpoint.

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
noulint
```

Review the whole project source:

```zsh
noulint --project
```

The project review includes tracked files and non-ignored untracked files from `git ls-files --cached --others --exclude-standard`. Sensitive paths, generated or dependency content, symlinks, and binary files are excluded from the project source payload.

Review staged changes using the exact output of `git diff --cached`:

```zsh
noulint --staged
```

`--working-tree` is retained as an alias for the default `git diff` review.

Select another repository:

```zsh
noulint --cwd "/path/to/project"
noulint --project --cwd "/path/to/project"
```

Display metadata without Git or an API key:

```zsh
noulint --help
noulint --version
```

All review modes are read-only with respect to the target repository: Noulint does not stage, reset, commit, checkout, or modify target files. The default diff excludes staged and untracked files, matching `git diff`; use `--staged` for staged changes and `--project` when the complete current project source is required.

To preserve Git's output, diff reviews honor configured Git diff and text-conversion drivers. Run Noulint only with trusted repository and user Git configuration, because those helpers may execute programs. Git command output is buffered up to 32 MiB; larger diffs fail instead of being partially sent.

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

Only `BLOCK` exits with status `1`. The thresholds are Noulint policy rather than TypeSafe defaults and should be calibrated before use as a hard merge gate.

## Privacy and data sent to TypeSafe AI

A review sends external service TypeSafe AI the review target and related code content, including:

- reviewable file paths;
- in the default mode, the unmodified UTF-8 output of `git diff`;
- in staged mode, the unmodified UTF-8 output of `git diff --cached`;
- in project mode, all reviewable tracked and non-ignored source files without the per-file or total source-context truncation used by diff reviews;
- for diff reviews, related source context up to 128 KiB per file and 512 KiB in total;
- the evaluation policy and Functional/SOLID questions.

In other words, the diff and source code or other review target content leave the local machine and are processed by the TypeSafe API. Project reviews can produce substantially larger requests. Confirm that this is permitted for the repository before running Noulint.

Paths named like `.env`, credentials, private keys, keystores, and secret files are excluded from source-context and project-source collection. Common lockfiles, generated directories, minified files, symlinks, and binary files are also skipped there. The exact Git diff is deliberately not filtered or rewritten, so it can still contain sensitive or generated content changed in a tracked file. This filtering is not a substitute for secret scanning: inspect `git diff` or `git diff --cached` before sending it, and do not place credentials in otherwise reviewable source files.

The TypeSafe SDK is configured with logging disabled. Noulint does not print the API key, and API failure messages are redacted against the configured key.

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
    --outfile "./dist/noulint-darwin-arm64"
```

`--env=disable` prevents build-time environment values from being inlined. The autoload flags prevent the resulting executable from loading project-local `.env`, `bunfig.toml`, `tsconfig.json`, or `package.json` at runtime. The package version is imported and bundled from this repository's `package.json`; the executable does not need a source checkout or `node_modules` at runtime.

## GitLab CI/CD distribution

The repository-level `.gitlab-ci.yml` uses container-based GitLab runners and provides two pipeline paths:

- branch and merge request pipelines install from `bun.lock`, run the typecheck and test suite, build the Linux x64 executable, and smoke-test `--version` and `--help`;
- protected SemVer tags such as `v0.1.0` additionally build all four release targets in parallel, generate and verify SHA-256 files, upload the complete set to the GitLab Generic Package Registry, and create a GitLab Release whose assets link to those package files.

Publishing authenticates with the automatically provided `CI_JOB_TOKEN`; no personal access token or custom CI/CD secret is required. The project must have the Package Registry enabled and a Linux x86-64 Docker or Kubernetes runner capable of using the configured container images.

Before the first release, protect the `v*` tag pattern in **Settings > Repository > Protected tags** and restrict tag creation to release maintainers. Release jobs reject unprotected SemVer tags. The tag must exactly match `v` followed by the version in `package.json`.

For example, after updating and merging `package.json` to version `0.1.0`:

```zsh
git tag -a v0.1.0 -m "Noulint v0.1.0"
git push origin v0.1.0
```

The package version in the Generic Package Registry is the complete tag, including the leading `v`. Build-job artifacts expire after one week; the uploaded package files and GitLab Release links are the durable distribution channel.

The default release jobs cross-compile macOS and Windows targets on Linux and runtime-test only the Linux x64 executable. They do not sign, notarize, or staple macOS binaries and do not prove the macOS or Windows executables on their destination systems. Before a public production release, add native signing and destination-runtime test jobs between `release:build` and `release:checksums`; checksums and publication must operate on the final signed bytes.

## Bun package distribution

The package already defines a Bun-compatible `bin`, a restricted `files` list, a version, and a Bun engine requirement. A published package can therefore be installed by Bun users with the final registry name, for example after an organization-owned scope is selected:

```zsh
bun add --global "@scope/noulint"
```

No npm publication is performed by this repository's build commands. The current `noulint` package remains `private`; before publishing, the maintainer must verify that the registry name is available or choose an owned scope, remove `private`, choose and add the intended distribution license (the current metadata is `UNLICENSED`), run a package dry-run, and then publish explicitly.

The Bun package route requires Bun on the user's machine. The standalone executable remains the primary distribution method.

## Release checklist

Before pushing a release tag, creating a GitLab Release manually, or uploading to a Generic Package Registry:

1. Run the frozen install, tests, typecheck, and formatter/linter checks.
2. Build all intended targets.
3. Sign, notarize, and staple public macOS binaries with release-owner credentials.
4. Test each final executable on its actual destination OS/architecture; do not label cross-compilation alone as runtime verification.
5. Generate and verify each per-artifact `.sha256` file plus `dist/SHA256SUMS`; do not alter artifacts afterward.
6. Upload binaries and checksums to the GitLab Release or Generic Package Registry.
7. If publishing to npm, complete the package naming and licensing work described above.

The build scripts themselves do not publish, upload, sign, or notarize anything. The GitLab pipeline performs publication only for matching protected release tags.
