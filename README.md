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

`NOULINT_PROVIDER` selects `typesafe` (the default) or `cloudflare`. Empty or unknown values are configuration errors. Credentials do not select a provider, and failures never forward content to another service. **TypeSafe/Jev and Cloudflare Clef/Clef-flash can be selected. Clef requires Noulint's runtime integrity checks; incomplete or unverifiable audits return ERROR. Live tests confirmed input growth, repeatability and overflow on both models, but quota exhaustion prevented the required plateau calibration. Clef is not yet production-verified. Input integrity and model accuracy are separate concerns.**

By default, Noulint sends reviews to `https://api.typesafe.ai` using `TYPESAFE_API_KEY`. The model remains `jev-latest`. Keys are read only from process environment variables, never command-line arguments. The standalone build does not auto-load `.env` or `bunfig.toml`. The source commands use `bun --no-env-file`; putting credentials in `.env` alone does not configure the CLI.

For a safe temporary zsh input that does not place the key in shell history:

```zsh
read -r -s "TYPESAFE_API_KEY?TypeSafe API key: "
printf '\n'
export TYPESAFE_API_KEY
```

For continued use, provide the key through an existing secret manager, CI/CD protected variable, or another environment-injection mechanism appropriate to your system. Do not commit the key or put it in command-line arguments.

With `NOULINT_PROVIDER=typesafe` (or no provider setting), you can choose any trusted endpoint that meets the HTTPS URL requirements and API protocol below. There is no TypeSafe-compatible endpoint allowlist. Explicitly set both of these process environment variables:

| Variable | Meaning |
| --- | --- |
| `NOULINT_API_URL` | HTTPS base URL, optionally including a port and a base path. |
| `NOULINT_API_KEY` | Key for that endpoint. `TYPESAFE_API_KEY` is never used as a fallback when `NOULINT_API_URL` is set. |

A nonempty `NOULINT_API_KEY` without `NOULINT_API_URL` is a configuration error. An explicitly empty or invalid URL is also an error. A missing or blank key is an error only when content needs sending.

The URL must be absolute HTTPS. Credentials in the URL, queries, fragments, whitespace, control characters, backslashes, and invalid ports are rejected. Redirects are not followed, including redirects from the default endpoint. HTTPS IP literals, private-network hosts, valid custom ports, and base paths are allowed; DNS destinations are not restricted. Use only an endpoint you trust to receive both its key and the repository's code. Plain HTTP, including local HTTP development servers, is not supported.

The endpoint must accept the TypeSafe SDK protocol: a Bearer-authenticated `POST` to `<base URL>/v1/systemone`, with `model`, `state`, and `questions`. Responses must contain exactly the requested answer IDs. Each answer must have `type: "noul"` and a finite `noul` value between 0 and 1, inclusive. The response must also include a nonblank `model` and non-negative safe integers for `usage.input_tokens` and `usage.output_tokens`. This applies to normal, partitioned, and detail reviews. Missing or invalid data yields `ERROR` (exit code `2`); Noulint does not fill in answers or metadata.

Trailing slashes on the base URL are removed. Endpoints implementing this protocol need no provider-specific integration. Changing the URL and key does not translate other request or response formats. Programmatic `runReview` callers can still use `apiKey` and `apiUrl` for TypeSafe-compatible connections.

### Cloudflare configuration

Set these process environment variables to review with Clef:

| Variable | Meaning |
| --- | --- |
| `NOULINT_PROVIDER` | Set to `cloudflare` explicitly. |
| `CLOUDFLARE_ACCOUNT_ID` | The account's 32-character hexadecimal ID. |
| `CLOUDFLARE_API_TOKEN` | An API token scoped to that account with Workers AI permissions. |
| `NOULINT_CLOUDFLARE_MODEL` | `clef` (default) or `clef-flash`; no catalog prefix. |

Do not combine Cloudflare with `NOULINT_API_URL` or `NOULINT_API_KEY`, even if either is empty. An unselected `TYPESAFE_API_KEY` is ignored. TypeSafe ignores the Cloudflare settings. Account IDs and tokens are trimmed; missing or blank values are errors only for a nonempty target. Invalid nonblank IDs and invalid models fail configuration validation even when the target is empty. Help and version bypass configuration validation.

Clef supports project, diff, staged and detail reviews. With the account ID and token already provided through the process environment:

```sh
NOULINT_PROVIDER=cloudflare noulint --project
NOULINT_PROVIDER=cloudflare NOULINT_CLOUDFLARE_MODEL=clef-flash noulint --project
```

Each nonempty Clef review fixes an immutable input snapshot and rule manifest before evaluation. Noulint tracks scope/rule obligations through evaluation and aggregation, rejects incomplete responses, and checks input usage with repeated differential probes. Missing, duplicate, unknown, saturated or unverifiable obligations yield ERROR; normal verdicts are withheld until all checks finish. Empty targets still succeed without credentials or HTTP.

Integrity checks make additional billable requests. Including the original actual request, each logical evaluation uses up to 29 requests for a cold question-set calibration and 12 for a cached set. The cache is local to one evaluator and is not retained across CLI runs. Detail question batches add evaluations. Each request can take up to 120 seconds; the 13 MiB per-body cap bounds traffic, not tokens or total cost. Existing successful actual-response usage remains unchanged. Additional reporting separates evaluation from integrity/conformance requests, including rejected and retried attempts, and shows known versus unknown usage. These counters are not an invoice. The current live conformance status and quota limits are in the [integrity model and limits](docs/decision-providers.md#runtime-audit-integrity).

### Programmatic use

`runReview` takes explicit options and does not read provider settings or credentials from the environment. From a source checkout, select TypeSafe like this:

```ts
import { runReview } from "./src/index.ts";

const apiKey = process.env["TYPESAFE_API_KEY"];
if (!apiKey) throw new Error("Set TYPESAFE_API_KEY in the process environment.");

const outcome = await runReview({
    cwd: process.cwd(),
    source: "diff",
    provider: { name: "typesafe", apiKey },
});
process.exitCode = outcome.exitCode;
```

The TypeSafe provider also accepts `apiUrl`. The Cloudflare shape is `{ name: "cloudflare", accountId, apiToken, model: "clef" }`, with the same fail-closed integrity checks and body-size cap as the CLI. `ReviewProvider` and `ClefModel` are named type exports. Legacy top-level `apiKey`, `apiUrl`, and `apiKeyEnvironmentVariable` remain TypeSafe options; combining any of them with `provider` is an error.

## Usage

The following commands use the selected provider. TypeSafe is the default; select Cloudflare as described above.

Review the current unstaged tracked changes, excluding paths matched by Git ignore rules before Git reads their contents. The transmitted diff is the UTF-8 text emitted by Git for the remaining paths:

```zsh
noulint
```

Review the whole project source:

```zsh
noulint --project
```

The project review starts with tracked files and non-ignored untracked files from `git ls-files --cached --others --exclude-standard`. Git ignore rules also exclude tracked files, including files added with `git add -f`. Sensitive paths, generated or dependency content, symlinks, and binary files are excluded from the project source payload.

For TypeSafe, `--project` sends all reviewable files together first. Only an HTTP `400` response with `detail.error_type` set to `max_tokens_exceeded` triggers automatic partitioning. Each directory stays intact if it fits; only oversized groups split into subdirectories. Files directly in a directory stay together, and flat file groups are bisected when needed. A single oversized file is reported as incomplete, never truncated. Diff reviews do not use this fallback.

Clef evaluates the complete project with integrity probes. Actual or actual-plus-suffix usage reaching the observed ceiling is an input limit. HTTP 413/code 5021 on an actual request is an input-context limit; other 413 responses are body-limit errors. When the whole project cannot fit, Clef returns ERROR before sending file partitions: built-in rules may require relationships across files. Detail question batches can still split while retaining the full source context. Unknown or unstable usage disables the evaluator for that run. Oversized single files and diffs also return ERROR, rather than dropping bytes.

TypeSafe retains its existing partition results and warnings. These require extra API requests and are not equivalent to a whole-project review because cross-partition relationships are not evaluated together. Clef does not issue a successful whole-project certificate or verdict for a file-partitioned audit.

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

### Inspect non-PASS review details

To inspect the question and related location candidates for a normal review judgment, add `--details`:

```zsh
noulint --details 3
noulint --details=all
noulint --project --details all
noulint --staged --details 2
```

| Option | Behavior |
| --- | --- |
| Omitted | Run only the normal review. |
| `--details N` / `--details=N` | Select up to N normal UNCERTAIN, WARN, or BLOCK judgments. |
| `--details all` / `--details=all` | Select every non-PASS normal judgment. PASS is excluded. |
| `--details 0` | Make no extra evaluations and keep the normal output, without details. |

N counts normal judgments identified by their partition and rule. Two WARN judgments and one BLOCK judgment are all selected by `--details 3` or `--details all`. Multiple related locations for one judgment still count as one. An unlocated judgment or a failed detail evaluation keeps its selected slot; another judgment does not replace it. N above the non-PASS total selects them all.

Selection uses the original violation probabilities, highest first. Ties keep partition order, then existing rule order. For partitioned reviews, successful normal results are collected before selection. The same rule in two partitions counts twice, but N applies once across all partitions. Results for failed partitions are not inferred.

N must contain only ASCII digits and represent a non-negative safe integer (up to `9007199254740991`). Only the exact lowercase `all` is accepted. A missing value, a repeated `--details` option, or an invalid value yields exit code `2`. Negative numbers, fractions, exponent notation, empty values, and unsafe integers are invalid.

Example detail output follows. The full question is the one actually used in the normal evaluation, with the correct change or project wording. No reason text is generated.

```text
DETAIL 1/1
Original: WARN F01_SHARED_MUTABLE_STATE; p=0.800
Scope: project
Question: Does the supplied project source introduce mutable state that is shared across multiple functions, objects, components, threads, tasks, or execution contexts when that sharing is not reasonably necessary?
Related candidate: "src/state.ts":1-64 (project source)
  Local result: UNCERTAIN; p=0.560
Details: 1 selected / 3 eligible; 2 omitted by count.
```

`Original` is the normal judgment. `Local result` is an additional evaluation of a location candidate, with a separate probability and status. It does not overwrite the normal judgment. The summary shows selected judgments, the non-PASS total from successful normal reviews (`eligible`), and judgments excluded by the count (`omitted by count`).

Locations come from additional Noul evaluations of candidates built from the saved input snapshot. Noulint does not reread files or Git to locate findings.

- Project candidates contain 64 lines with a 16-line overlap. They are line ranges, not exact function boundaries or confirmed cause lines.
- Standard unified diffs use change blocks. Normal diffs distinguish the old index from the new working tree; staged diffs distinguish old HEAD from the new index. Deletion-only changes do not get invented new-side locations.
- Unlocated results are reported explicitly. Custom diff drivers, textconv, binary or combined diffs, and other inputs without a reliable source mapping are reported as unsupported. Partial coverage is also marked.
- Partitioned evaluations use only that partition's context. Relationships across partitions are not checked together. `all` does not guarantee that every location is found or that model judgments are correct.

N does not cap API requests, extra questions, files, locations, or cost. A single judgment can require multiple questions and requests. `all` and larger limits can increase cost and runtime.

Detail batches initially contain at most 16 questions from one scope for either provider. For TypeSafe, only an exact `max_tokens_exceeded` error bisects a question batch; a single-question overflow is an API failure. Noulint does not further truncate context to obtain a location. Clef details use the same integrity gate as normal reviews and track a separate fixed plan for all selected candidate questions. Confirmed input/body limits permit question-batch bisection; a failed single-question request, unsupported coverage, missing evidence or incomplete aggregation yields ERROR.

## Results and exit codes

| Noul P(violation) | Result |
| ---: | --- |
| `<= 0.30` | PASS |
| `0.30 .. < 0.70` | UNCERTAIN |
| `0.70 .. < 0.90` | WARN |
| `>= 0.90` | BLOCK |

| Exit code | Meaning |
| ---: | --- |
| `0` | The command completed without a normal `BLOCK` judgment. |
| `1` | At least one normal judgment was `BLOCK`. |
| `2` | Configuration, Git, CLI input, or an API request failed, including an incomplete partitioned review or a failed or invalid detail API response. |

Only `BLOCK` exits with status `1`. The thresholds are Noulint policy rather than TypeSafe defaults and should be calibrated before use as a hard merge gate.

Partition scores are not averaged. Any incomplete partition takes precedence over BLOCK and yields exit code `2`. If all partitions complete, any BLOCK yields `1`; otherwise the command exits with `0`.

A `--details` local BLOCK alone does not produce exit code `1`, and a local PASS does not clear a normal BLOCK. Failed or invalid detail API responses yield `2`. TypeSafe preserves completed normal results and details; Clef withholds normal reports until the entire planned audit succeeds. An incomplete normal review takes precedence over detail errors. Unlocated findings and judgments omitted by count keep the normal exit code. Unsupported detail coverage is ERROR for Clef; TypeSafe retains its existing unsupported reporting.

## Privacy and data sent to the API

Reviews send the review target and related code to the selected provider: TypeSafe AI (or the configured TypeSafe-compatible endpoint), or Cloudflare at `api.cloudflare.com` for Clef. The payload includes:

- reviewable file paths;
- in diff modes, Git's UTF-8 diff output after excluding ignored paths (unstaged by default, cached with `--staged`);
- in project mode, all reviewable, non-ignored source files without the per-file or total source-context truncation used by diff reviews;
- for TypeSafe diff reviews, related source context up to 128 KiB per file and 512 KiB in total; Clef retains the complete collected context and rejects invalid UTF-8 or unreadable/unsupported source;
- the evaluation policy and Functional/SOLID questions.

The diff and source code leave the local machine and are processed by the configured API. Setting `NOULINT_API_URL` changes where the code and its configured API key are sent. Project reviews can produce substantially larger requests. Confirm that this is permitted for the repository before running Noulint.

Paths matched by Git ignore rules are excluded before source contents or diff text are collected. Paths named like `.env`, credentials, private keys, keystores, and secret files are also excluded from source-context and project-source collection. Common lockfiles, generated directories, minified files, and binary files are skipped there. Working-tree symlinks are not followed; Clef treats unsupported or unreadable selected source as ERROR, including a project containing only unsupported files. TypeSafe retains its skip behavior. Staged context reads index entries, which can include a symlink's link text without following it. Clef disables external diff and textconv transformations and strictly decodes the collected bytes as UTF-8.

The filename-based sensitive/generated exclusions apply to supplementary source and project source, not to diff text. A non-ignored tracked file's diff can still contain sensitive or generated content. Ignore filtering is not a substitute for secret scanning: inspect `git diff` or `git diff --cached` before sending it, and do not place credentials in otherwise reviewable source files.

`--details` uses the same endpoint, model, and API key for additional evaluations. Each request resends the full original review scope as context and includes candidate paths, line ranges, and code in the questions. For a partitioned review, that context is the full selected partition. Existing exclusions still apply, but sensitive paths are not filtered from diffs. Confirm permission for these extra transmissions and their cost before running details.

Detail output excludes source code, API keys, and request `state`. It does print file paths and line ranges, so check who can read your CI logs. Special characters in paths are escaped.

The TypeSafe SDK is configured with logging disabled. Noulint does not print the API key. The adapter omits raw API and transport error details from normal, partitioned, and detail failures; an HTTP failure reports only its status. Request errors are also redacted against the configured key.

## Provider integration status

| Path | Status |
| --- | --- |
| TypeSafe / TypeSafe-compatible HTTPS endpoints | SDK-backed reviews with strict response validation; existing partitioning and details are retained. |
| Cloudflare Clef / Clef-flash | REST-backed project, diff and detail reviews with snapshot, rule, runtime usage and aggregation checks. Unverified audits fail closed. |
| Clef live verification | Differential calibration has not established the required three-sample plateau. Normal acceptance, cache recheck and saturation rejection are not verified against Hosted REST. Daily quota responses stopped calibration. The whole-repository self-audit separately returned HTTP 413 on both models and stopped without a certificate; quota recovery alone does not resolve that input limit. See the [2026-10-09 record](docs/decision-provider-research.md#2026-10-09-hosted-calibration-and-current-verification-status). |

Clef's published schema allows automatic truncation of long state. A single response or token count cannot establish input integrity. Noulint observes a growing-to-saturated usage curve with the same questions, rechecks cached ceilings, and requires stable baseline, actual and actual-plus-probe counts below that ceiling. Only unpadded actual answers are adopted. No advertised window, character/token estimate or public tokenizer equivalence determines acceptance.

These checks rely on the empirical model that usage counts effective input tokens up to a stable truncation ceiling. Arbitrary content-dependent preprocessing or misleading service accounting can evade them. Cloudflare's formal guarantee is not required; Noulint's checks are. PASS is still a model judgment, not proof of semantic correctness. Calibration observed a 256,000-token saturation candidate for Flash, but did not confirm the required plateau. Live acceptance, cache recheck and saturation rejection remain unverified, so Clef is not production-verified.

Changing to Flash or reducing the file size does not establish a guaranteed Hosted REST input budget. HTTP 413 with Cloudflare code 5021 was observed on calibration inputs far below the 13 MiB body cap, so it is a context-limit signal, not evidence that the body cap was reached. The [maintainer record](docs/decision-providers.md#runtime-audit-integrity) describes the current integrity contract, evidence and residual risks.

Both normal Clef reviews and internal probes use the fixed `api.cloudflare.com` host, reject redirects and do not retry POSTs. The internal probe retains its separate 16 KiB cap and is not exposed through `runReview` or the CLI. Normal Clef reviews send source content to Cloudflare and never fall back to TypeSafe. The [maintainer record](docs/decision-providers.md) separates the current implementation from unresolved work.

The published Workers AI Free limit is 10,000 Neurons per day. Free accounts reject excess use; Paid accounts charge for it. An API token, a small request count, or the UTC day rollover does not prove that testing is free. The current calibration hit quota errors for both models, including again at 00:05 UTC after rollover and in the 06:00 and 19:00 UTC hours (the final check was on 2026-10-10 JST). Account plan, remaining quota, actual charges, model quality, and threshold equivalence remain unverified. The calibration used synthetic input. See the [2026-10-09 verification record](docs/decision-provider-implementation-plan.md#2026-10-09-hosted-calibration-and-validation-status).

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
