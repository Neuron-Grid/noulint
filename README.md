# Noulint

Noulint is a read-only Git diff and project-source reviewer that uses the TypeSafe AI API and Jev by default to evaluate Functional Programming and SOLID design questions.

A Noul value near `1.0` means stronger evidence of a violation, a value near `0.0` means stronger evidence of no violation, and a value near `0.5` means uncertainty.

## Supported Platforms

The standalone release supports exactly these OS, architecture, and libc combinations:

| OS | Architecture | libc | Support | Release artifact |
| --- | --- | --- | --- | --- |
| macOS | arm64 / Apple Silicon | - | Supported | `noulint-darwin-arm64` |
| Windows | x64 | - | Supported | `noulint-windows-x64.exe` |
| Linux | x64 | glibc | Supported | `noulint-linux-x64` |
| Linux | arm64 / AArch64 | glibc | Supported | `noulint-linux-arm64` |
| macOS | x64 / Intel | - | Unsupported | - |
| Linux | x64 | musl | Unsupported | - |
| Linux | arm64 | musl | Unsupported | - |

Other OSes and CPU architectures, including Windows ARM64, are unsupported. macOS support is **Apple Silicon only**; Intel Macs are not supported, including via Rosetta 2. Linux support is **glibc only**; Alpine Linux/musl is not supported. No minimum OS or glibc version is specified or verified by this repository; a matching artifact is not a guarantee of compatibility with every OS release.

## Requirements

To perform a review with the standalone executable, you need Git on `PATH` and access to the target Git repository (a local checkout or a reachable `--cwd` directory). Git is not bundled; Noulint does not enforce a minimum Git version. A review that sends content also needs outbound network access to the configured API endpoint and its API key. The defaults are `https://api.typesafe.ai` and the `TYPESAFE_API_KEY` process environment variable. `--version` and `--help` need neither Git nor an API key. Bun and Node.js are **not** needed for the standalone executable or the installers.

The installers additionally need access to this project's GitLab Release assets over HTTPS (and `curl` plus `shasum` on macOS, or `curl` plus `sha256sum` on Linux). Anonymous downloads require a publicly accessible Release and package assets; a private/restricted GitLab project may require a separate authenticated manual download. The installers do not request credentials.

## Install a standalone executable

Use the installer from a trusted checkout of this repository and specify an **existing, published** protected release tag. For example, substitute the desired tag for `v0.1.0` (the example does not imply that this tag is already published):

```sh
sh scripts/install.sh v0.1.0
```

On Windows PowerShell:

```powershell
.\scripts\install.ps1 -Version v0.1.0
```

The shell installer accepts only Apple Silicon macOS or glibc Linux x64/AArch64 and installs to `$HOME/.local/bin/noulint` without sudo. If `$HOME/.local/bin` is not already on `PATH`, it prints an instruction; for example, add `export PATH="$HOME/.local/bin:$PATH"` to your own shell configuration. It does not edit shell configuration. The PowerShell installer accepts Windows x64 only, installs to `$env:LOCALAPPDATA\Noulint\bin\noulint.exe`, and adds that directory to **User PATH** only if not already registered; open a new terminal for the updated PATH. It leaves Machine PATH unchanged.

Both installers download the version-specific GitLab Release executable and its matching `.sha256` file, validate the SHA-256 checksum and version, then replace the installed executable. Failed downloads, unsupported platforms, malformed/mismatched checksums, or invalid tags do not replace an existing executable. They run the installed binary with `--version` and attempt to restore the previous installation if this check fails. They require no Bun, Node.js, or npm.

Verify that the installation is on your PATH (no API key needed):

```sh
noulint --version
noulint --help
```

### Manual installation and checksum verification

For a manual install, choose **only** the artifact matching the Supported Platforms table, download both that artifact and its `.sha256` sidecar from the same version's [GitLab Release](https://gitlab.com/neuron-grid/noulint/-/releases), and verify them **before** copying the executable into your PATH. For example, on Apple Silicon macOS with the two downloaded files in the current directory:

```sh
shasum -a 256 -c noulint-darwin-arm64.sha256
mkdir -p "$HOME/.local/bin"
install -m 0755 noulint-darwin-arm64 "$HOME/.local/bin/noulint"
"$HOME/.local/bin/noulint" --version
```

On glibc Linux, use `sha256sum -c noulint-linux-x64.sha256` for x64 or `sha256sum -c noulint-linux-arm64.sha256` for AArch64, then `install -m 0755` the verified file as `$HOME/.local/bin/noulint`. Add that directory to PATH yourself if needed. On Windows x64 PowerShell, with both files downloaded to the current directory:

```powershell
$artifact = 'noulint-windows-x64.exe'
$line = (Get-Content -LiteralPath "$artifact.sha256" -Raw) -replace '\r?\n\z', ''
$actual = (Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash.ToLowerInvariant()
if ($line -cne "$actual  $artifact") { throw 'SHA-256 checksum mismatch or malformed checksum file' }
$bin = Join-Path $env:LOCALAPPDATA 'Noulint\bin'
New-Item -ItemType Directory -Force -Path $bin | Out-Null
Copy-Item -LiteralPath $artifact -Destination (Join-Path $bin 'noulint.exe')
& (Join-Path $bin 'noulint.exe') --version
```

For manual Windows installation, add `$env:LOCALAPPDATA\Noulint\bin` to your User PATH if it is not already present. `SHA256SUMS` is also available for the complete release set. Only trust checksums obtained from the corresponding Release over a trusted connection. For replacement/rollback safety, prefer the installers to manual copying.

The pipeline does not sign, notarize, or staple macOS binaries. macOS Gatekeeper may require separate release-owner signing/notarization and target-device testing before public production distribution; those steps are outside this release pipeline.

## Configure the API endpoint and key

By default, Noulint sends reviews to `https://api.typesafe.ai` using `TYPESAFE_API_KEY`. The model remains `jev-latest`. Keys are read only from process environment variables, never command-line arguments. The standalone build does not auto-load `.env` or `bunfig.toml`.

For a safe temporary zsh input that does not place the key in shell history:

```zsh
read -r -s "TYPESAFE_API_KEY?TypeSafe API key: "
printf '\n'
export TYPESAFE_API_KEY
```

For continued use, provide the key through an existing secret manager, CI/CD protected variable, or another environment-injection mechanism appropriate to your system. Do not commit the key or put it in command-line arguments.

You can choose any trusted endpoint that meets the HTTPS URL requirements and API protocol below. There is no provider allowlist. Explicitly set both of these process environment variables:

| Variable | Meaning |
| --- | --- |
| `NOULINT_API_URL` | HTTPS base URL, optionally including a port and a base path. |
| `NOULINT_API_KEY` | Key for that endpoint. `TYPESAFE_API_KEY` is never used as a fallback when `NOULINT_API_URL` is set. |

A nonempty `NOULINT_API_KEY` without `NOULINT_API_URL` is a configuration error. An explicitly empty or invalid URL is also an error. A missing or blank key is an error only when content needs sending.

The URL must be absolute HTTPS. Credentials in the URL, queries, fragments, whitespace, control characters, backslashes, and invalid ports are rejected. Redirects are not followed, including redirects from the default endpoint. HTTPS IP literals, private-network hosts, valid custom ports, and base paths are allowed; DNS destinations are not restricted. Use only an endpoint you trust to receive both its key and the repository's code. Plain HTTP, including local HTTP development servers, is not supported.

The endpoint must accept the TypeSafe SDK protocol: a Bearer-authenticated `POST` to `<base URL>/v1/systemone`, with `model`, `state`, and `questions`, returning TypeSafe-compatible answers with Noul values, model, and usage. Trailing slashes on the base URL are removed. Endpoints implementing this protocol need no provider-specific integration. Changing the URL and key does not translate other request or response formats.

## Usage

Review the current unstaged tracked changes, excluding paths matched by Git ignore rules before Git reads their contents. The transmitted diff is the UTF-8 text emitted by Git for the remaining paths:

```zsh
noulint
```

Review the whole project source:

```zsh
noulint --project
```

The project review starts with tracked files and non-ignored untracked files from `git ls-files --cached --others --exclude-standard`. Git ignore rules also exclude tracked files, including files added with `git add -f`. Sensitive paths, generated or dependency content, symlinks, and binary files are excluded from the project source payload.

`--project` sends all reviewable files together first. Only an HTTP `400` response with `detail.error_type` set to `max_tokens_exceeded` triggers automatic partitioning. Each directory stays intact if it fits; only oversized groups split into subdirectories. Files directly in a directory stay together, and flat file groups are bisected when needed. A single oversized file is reported as incomplete, never truncated. Diff reviews do not use this fallback.

Partitioned reviews require extra API requests and are not equivalent to a whole-project review: relationships across partitions are not evaluated together. Each partition prints its file paths, per-question scores, and result. The final summary counts completed, incomplete, and BLOCK partitions.

Review staged changes using `git diff --cached`, with ignored paths excluded:

```zsh
noulint --staged
```

`--working-tree` is retained as an alias for the default `git diff` review.

All review modes use the current working tree's Git ignore rules, even when reviewing staged contents. Nested `.gitignore` files, negation rules, `.git/info/exclude`, and configured global excludes follow Git's own semantics. Ignored paths are excluded from both diff text and supplementary source context. When ignored paths must be excluded from a diff, rename/copy detection is disabled to avoid reading them as similarity sources; an allowed rename can appear as a deletion and an addition. Non-UTF-8 file paths cause an error rather than an unreliable ignore match.

Select another repository:

```zsh
noulint --cwd "/path/to/project"
noulint --project --cwd "/path/to/project"
```

A review target must resolve to a Git working-tree root containing a `.git` directory or file. Subdirectory targets resolve to the enclosing repository root and review that whole repository, not only the subdirectory. Git worktrees with a `.git` file are accepted; non-repositories, bare repositories, and roots without `.git` fail with exit code `2` in every review mode.

Display metadata without Git or an API key:

```zsh
noulint --help
noulint --version
```

All review modes are read-only with respect to the target repository: Noulint does not stage, reset, commit, checkout, or modify target files. The default diff excludes staged and untracked files, matching `git diff`; use `--staged` for staged changes and `--project` when the complete current project source is required.

For included paths, diff reviews honor configured Git diff and text-conversion drivers. Run Noulint only with trusted repository and user Git configuration, because those helpers may execute programs. Git command output is buffered up to 32 MiB; larger diffs fail instead of being partially sent.

An API key is required only when reviewable content must be sent to the configured endpoint. A diff review with no remaining Git diff after ignore filtering, or a project with no reviewable source files, exits successfully without making an API request.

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
| `2` | Configuration, Git, CLI input, or an API request failed, including an incomplete partitioned review. |

Only `BLOCK` exits with status `1`. The thresholds are Noulint policy rather than TypeSafe defaults and should be calibrated before use as a hard merge gate.

Partition scores are not averaged. Any incomplete partition takes precedence over BLOCK and yields exit code `2`. If all partitions complete, any BLOCK yields `1`; otherwise the command exits with `0`.

## Privacy and data sent to the API

A review sends the configured endpoint (TypeSafe AI by default) the review target and related code content, including:

- reviewable file paths;
- in diff modes, Git's UTF-8 diff output after excluding ignored paths (unstaged by default, cached with `--staged`);
- in project mode, all reviewable, non-ignored source files without the per-file or total source-context truncation used by diff reviews;
- for diff reviews, related source context up to 128 KiB per file and 512 KiB in total;
- the evaluation policy and Functional/SOLID questions.

The diff and source code leave the local machine and are processed by the configured API. Setting `NOULINT_API_URL` changes where the code and its configured API key are sent. Project reviews can produce substantially larger requests. Confirm that this is permitted for the repository before running Noulint.

Paths matched by Git ignore rules are excluded before source contents or diff text are collected. Paths named like `.env`, credentials, private keys, keystores, and secret files are also excluded from source-context and project-source collection. Common lockfiles, generated directories, minified files, and binary files are skipped there. Working-tree symlinks are skipped; staged context reads index entries, which can include a symlink's link text without following it.

The filename-based sensitive/generated exclusions apply to supplementary source and project source, not to diff text. A non-ignored tracked file's diff can still contain sensitive or generated content. Ignore filtering is not a substitute for secret scanning: inspect `git diff` or `git diff --cached` before sending it, and do not place credentials in otherwise reviewable source files.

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
bun --no-env-file run build -- bun-linux-x64
bun --no-env-file run build -- bun-linux-arm64
bun --no-env-file run build -- bun-windows-x64
```

Build every release target with:

```zsh
bun --no-env-file run build:release
```

After any optional signing and final runtime tests, generate per-artifact checksum files and `dist/SHA256SUMS` from the final bytes:

```zsh
bun --no-env-file run checksums
```

Do not modify an artifact after generating its checksum. CI cross-builds Linux AArch64 (glibc target `bun-linux-arm64`) on an x64 Linux runner, using Bun's standalone `--compile --target` support. Bun may need to download the target runtime during cross-compilation. A successful build or cross-build is not a successful test of installer behavior or execution on the destination OS/architecture; validate on each target before claiming native runtime support.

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
    "./src/cli/cli.ts" \
    --outfile "./dist/noulint-darwin-arm64"
```

`--env=disable` prevents build-time environment values from being inlined. The autoload flags prevent the resulting executable from loading project-local `.env`, `bunfig.toml`, `tsconfig.json`, or `package.json` at runtime. The package version is imported and bundled from this repository's `package.json`; the executable does not need a source checkout or `node_modules` at runtime.

## GitLab CI/CD distribution

The repository-level `.gitlab-ci.yml` uses container-based GitLab runners and provides two pipeline paths:

- branch and merge request pipelines install from `bun.lock`, run the typecheck and test suite, build the Linux x64 executable, and smoke-test `--version` and `--help`;
- protected version tags such as `v0.1.0` additionally build all four supported release targets in parallel, generate and verify a SHA-256 sidecar for each plus `SHA256SUMS`, upload the complete set to the GitLab Generic Package Registry, and create a GitLab Release whose version-specific assets link to those package files. macOS x64 is not built.

Publishing authenticates with the automatically provided `CI_JOB_TOKEN`; no personal access token or custom CI/CD secret is required. The project must have the Package Registry enabled and a Linux x86-64 Docker or Kubernetes runner capable of using the configured container images.

Before the first release, protect the `v*` tag pattern in **Settings > Repository > Protected tags** and restrict tag creation to release maintainers. Release jobs reject unprotected SemVer tags. The tag must exactly match `v` followed by the version in `package.json`.

For example, after updating and merging `package.json` to version `0.1.0`:

```zsh
git tag -a v0.1.0 -m "Noulint v0.1.0"
git push origin v0.1.0
```

The package version in the Generic Package Registry is the complete tag, including the leading `v`. Build-job artifacts expire after one week; the uploaded package files and GitLab Release links are the durable distribution channel.

The release jobs cross-compile macOS arm64, Windows x64, and Linux AArch64 on Linux x64; CI smoke-tests only the Linux x64 executable. The pipeline verifies builds/checksums, **not** native execution of the other three platforms. It does not sign, notarize, or staple macOS binaries. Destination runtime testing (and signing where applicable) must be performed separately before claiming an executable is verified on that platform; generate checksums from the final bytes.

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
3. If macOS signing/notarization is required for your distribution, complete it separately with release-owner credentials before hashing; CI does not do this.
4. Test each final executable on its actual destination OS/architecture; do not label cross-compilation alone as runtime verification.
5. Generate and verify each per-artifact `.sha256` file plus `dist/SHA256SUMS`; do not alter artifacts afterward.
6. Upload binaries and checksums to the GitLab Release or Generic Package Registry.
7. If publishing to npm, complete the package naming and licensing work described above.

The build scripts themselves do not publish, upload, sign, or notarize anything. The GitLab pipeline performs publication only for matching protected release tags.
