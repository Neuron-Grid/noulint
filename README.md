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

The shell installer rejects special files such as FIFOs at the destination without replacing them.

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

If `~/.config/noulint/config.toml` exists, its `model_provider` and `model` select the provider and model. If it is absent, `NOULINT_PROVIDER` selects `typesafe` (the default) or `cloudflare`, preserving the existing environment-based behavior. Empty or unknown values are configuration errors. Credentials do not select a provider, and failures never forward content to another service. The default binding is TypeSafe with the Jev `jev-latest` alias. Its `self-audited` binding readiness (certificate readiness `ready`) records the historical full-repository run against `jev-1.13.0`; that run used partition-local evaluation and does not establish the current source snapshot or model accuracy. `jev-latest` may now resolve to a different version. Noulint core production approval and model accuracy are separate. Cloudflare Clef and Clef-flash are experimental and require `--experimental-provider`. All selected providers use the same fail-closed audit checks. A complete audit certificate records audit integrity separately from provider readiness and model accuracy.

By default, Noulint sends reviews to `https://api.typesafe.ai` using `TYPESAFE_API_KEY` and the `jev-latest` model alias. Any reported `jev-*` model is accepted, but every response in one audit must report the same model. Keys are read only from process environment variables, never command-line arguments. The standalone build does not auto-load `.env` or `bunfig.toml`. The source commands use `bun --no-env-file`; putting credentials in `.env` alone does not configure the CLI.

For a safe temporary zsh input that does not place the key in shell history:

```zsh
read -r -s "TYPESAFE_API_KEY?TypeSafe API key: "
printf '\n'
export TYPESAFE_API_KEY
```

For continued use, provide the key through an existing secret manager, CI/CD protected variable, or another environment-injection mechanism appropriate to your system. Do not commit the key or put it in command-line arguments.

### Select a provider with a user configuration file

Put the provider selection in `~/.config/noulint/config.toml`. The file is strictly validated against configuration schema version 1; unknown keys and invalid values fail before a request is sent. The root `model` is a logical model ID. A custom provider's `model` is the model name sent to its API.

```toml
version = 1
model_provider = "team-api"
model = "review-model"

[model_providers.team-api]
base_url = "https://system-one.example"
model = "vendor-model-v1"
env_key = "TEAM_SYSTEM_ONE_API_KEY"
response_model = { match = "prefix", prefix = "vendor-model-" }

[model_providers.team-api.http_headers]
"X-Client" = "noulint"

[model_providers.team-api.env_http_headers]
"X-Tenant" = "TEAM_SYSTEM_ONE_TENANT"

[model_providers.team-api.readiness]
eligibility = "experimental-opt-in"
```

The example's API key and tenant value come from process environment variables. Replace `system-one.example` and `vendor-model-v1` with values for your provider. The config file stores only the environment variable names, not the credential values. `env_key` is optional; when omitted, Noulint sends no `Authorization` header. The endpoint must implement the standard System One request and response format at `<base_url>/v1/systemone`, over HTTPS. HTTP, URL credentials, query strings, and fragments are rejected. A trailing slash is removed.

For this example, provide both environment values, then run the installed executable from the Git repository you want to review. In zsh, enter the API key without putting it in shell history:

```zsh
unset NOULINT_PROVIDER NOULINT_API_URL NOULINT_API_KEY
read -r -s "TEAM_SYSTEM_ONE_API_KEY?Custom System One API key: "
printf '\n'
read -r "TEAM_SYSTEM_ONE_TENANT?Tenant ID: "
export TEAM_SYSTEM_ONE_API_KEY TEAM_SYSTEM_ONE_TENANT
noulint --project --experimental-provider
```

The `unset` line clears environment settings that can conflict with the user config. The API key becomes `Authorization: Bearer <key>`, and the tenant value becomes the `X-Tenant` header. The static `X-Client: noulint` header comes from the TOML file. Remove `env_http_headers` from the config if your API does not need a tenant header.

From a Noulint source checkout with dependencies installed, use this command after exporting the same variables:

```sh
bun --no-env-file "./src/cli/cli.ts" --project --experimental-provider
```

[`.env.example`](.env.example) contains matching placeholders. Noulint does not load `.env` automatically; supply the selected provider's values through the process environment or a secret manager. Provider selection stays in `~/.config/noulint/config.toml`. `--experimental-provider` is required for the example's experimental binding.

With this configuration, Noulint sends JSON to `https://system-one.example/v1/systemone`. The following request and response illustrate the API contract; Noulint generates the actual review state and questions:

```json
{
  "model": "vendor-model-v1",
  "state": "The operation failed.",
  "questions": {
    "failed": {
      "type": "noul",
      "instructions": "Did the operation fail?"
    }
  }
}
```

The API must return HTTP 200 with a JSON response such as:

```json
{
  "model": "vendor-model-v1",
  "answers": {
    "failed": { "type": "noul", "noul": 0.99 }
  },
  "usage": { "input_tokens": 12, "output_tokens": 1 }
}
```

The returned question IDs must match the request exactly. The shared validator supports `noul`, `choice`, and `score`; malformed or incomplete answers fail the request. APIs with different paths or request/response formats require an adapter. See [the custom provider configuration reference](docs/decision-providers.md#ユーザー設定のカスタムprovider) for budgets and response-model matching.

The root `model_provider` may select `typesafe`, `cloudflare`, or a custom ID. Select built-in bindings with these pairs:

| `model_provider` | `model` |
| --- | --- |
| `typesafe` | `jev` |
| `cloudflare` | `clef` or `clef-flash` |

Custom provider and model IDs must start with a lowercase letter and contain only lowercase letters, digits, `_`, or `-`, up to 64 characters. The reserved IDs `typesafe` and `cloudflare` cannot be defined in `model_providers`. A user config is read only from the path above; repository-local config files do not select providers.

When the user config exists, environment variables follow these rules:

| Variable | Handling |
| --- | --- |
| `NOULINT_PROVIDER` | Errors when it conflicts with the configured provider. |
| `NOULINT_CLOUDFLARE_MODEL` | Must match the configured model when Cloudflare is selected. |
| `NOULINT_API_URL`, `NOULINT_API_KEY` | Either variable causes an error for Cloudflare or a custom provider, even when empty. |

TypeSafe keeps its existing credential variables. Cloudflare uses `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. Credentials for unselected providers are ignored.

Custom providers use the shared System One request, admission, response validation, and retry contract.

- Model response: the reported model must match the request model, unless `response_model` declares an exact or prefix rule. Every response in one audit must report the same model.
- Success: only HTTP 200 with a valid response succeeds.
- Retry: other HTTP statuses, invalid responses, and timeouts retry up to four attempts. The delay is the larger of exponential backoff and valid `Retry-After` hints, capped at one second.
- Connection failure: DNS lookup failures, unreachable networks, and refused connections stop without retry.

Custom budgets are local safety limits, not claims about the API's actual capacity. A custom binding remains `pending-evidence` even when `eligibility = "baseline"`; baseline only removes the CLI opt-in requirement. Experimental bindings require `--experimental-provider`.

`NOULINT_API_URL` and `NOULINT_API_KEY` remain TypeSafe-only settings and are planned for removal in a future release. They do not select a provider.

When TypeSafe is selected, including through the user config, you can choose any trusted endpoint that meets the HTTPS URL requirements and API protocol below. There is no TypeSafe-compatible endpoint allowlist. Explicitly set both of these process environment variables:

| Variable | Meaning |
| --- | --- |
| `NOULINT_API_URL` | TypeSafe HTTPS base URL, optionally including a port and a base path. |
| `NOULINT_API_KEY` | TypeSafe key for that endpoint. `TYPESAFE_API_KEY` is never used as a fallback when `NOULINT_API_URL` is set. |

A nonempty `NOULINT_API_KEY` without `NOULINT_API_URL` is a configuration error. An explicitly empty or invalid URL is also an error. A missing or blank key is an error only when content needs sending.

The URL must be absolute HTTPS. Credentials in the URL, queries, fragments, whitespace, control characters, backslashes, and invalid ports are rejected. Redirects are not followed, including redirects from the default endpoint. HTTPS IP literals, private-network hosts, valid custom ports, and base paths are allowed; DNS destinations are not restricted. Use only an endpoint you trust to receive both its key and the repository's code. Plain HTTP, including local HTTP development servers, is not supported.

The endpoint must accept a Bearer-authenticated `POST` to `<base URL>/v1/systemone`, with `model`, `state`, and `questions`. Responses must contain exactly the requested answer IDs. Each answer must have `type: "noul"` and a finite `noul` value between 0 and 1, inclusive. The response must also include a model name starting with `jev-` and non-negative safe integers for `usage.input_tokens` and `usage.output_tokens`. Missing or invalid data yields `ERROR` (exit code `2`); Noulint does not fill in answers or metadata.

Trailing slashes on the base URL are removed. Endpoints implementing this protocol need no provider-specific integration. Changing the URL and key does not translate other request or response formats. Programmatic `runReview` callers can still use `apiKey` and `apiUrl` for TypeSafe-compatible connections.

### Cloudflare configuration

When the user config is absent, set these process environment variables to select Clef:

| Variable | Meaning |
| --- | --- |
| `NOULINT_PROVIDER` | Set to `cloudflare` explicitly. |
| `CLOUDFLARE_ACCOUNT_ID` | The account's 32-character hexadecimal ID. |
| `CLOUDFLARE_API_TOKEN` | An API token scoped to that account with Workers AI permissions. |
| `NOULINT_CLOUDFLARE_MODEL` | `clef` (default) or `clef-flash`; no catalog prefix. |

Do not combine Cloudflare with `NOULINT_API_URL` or `NOULINT_API_KEY`, even if either is empty. An unselected `TYPESAFE_API_KEY` is ignored. TypeSafe ignores the Cloudflare settings. Account IDs and tokens are trimmed; missing or blank values are errors only for a nonempty target. Invalid nonblank IDs and invalid models fail configuration validation even when the target is empty. Help and version bypass configuration validation.

Clef is experimental. Pass `--experimental-provider` to opt in. With the account ID and token already provided through the process environment:

```sh
NOULINT_PROVIDER=cloudflare noulint --project --experimental-provider
NOULINT_PROVIDER=cloudflare NOULINT_CLOUDFLARE_MODEL=clef-flash noulint --project --experimental-provider
```

For every provider, Noulint fixes a source snapshot, rule and question manifests, obligations, and context plans before evaluation. It checks request and response identities, full local byte coverage, evaluation results, aggregation, and certificate integrity. Missing, duplicate, unknown, unsupported, or over-budget states return `ERROR`; Noulint withholds normal verdicts for an incomplete audit. Empty targets still succeed without credentials or HTTP.

Normal reviews send only the planned provider evaluations. They do not send separate calibration probes. Bounded retries are tracked as individual attempts. `--details` adds evaluations and can increase cost and runtime. Registered request and context budgets are local safety limits, not promises about a provider's service limits. TypeSafe/Jev has no local request-size admission cap; provider-side input failures still return `ERROR` without a complete certificate. Response size, timeout, retries, and strict answer validation remain bounded. Provider usage counters do not prove input coverage or invoice cost. See [provider boundaries and readiness](docs/decision-providers.md).

The implementation separates audit rules and integrity (`src/audit/`), provider-independent execution (`src/engine/`), external I/O (`src/adapters/` and `src/git/`), and output formatting (`src/reporting/`). `src/review/` composes these boundaries behind the public API.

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

Report lines go to the matching console method unless you pass `output`, which receives each `{ channel, message }` line. Provider HTTP requests use the global `fetch` unless you pass `fetch`. Neither option changes the audit, integrity, or certificate checks.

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

Noulint never truncates or silently drops source content. Built-in rule version 3 uses `source-partitions` by default. Larger inputs are split at source, block, or line boundaries around a 24,000-byte serialized request target. Smaller inputs stay whole. Partition sizing checks individual questions so combining questions does not force an otherwise fitting file to split. Questions sharing context are then bundled when they fit that target. Preserving larger context can increase the number and total size of these requests. The target guides delivery planning; it is not a local admission cap. An indivisible line or question can exceed it and is still sent if the binding admits it.

Every required source byte is accounted for across partitions. Each rule takes the maximum violation probability over its assigned partitions. The output and certificate identify `partition-local` evaluation: separately evaluated parts do not prove semantic relationships across parts, even when no static module dependency was detected between them. Custom rules may explicitly require `whole-context`; relation rules retain that requirement.

Built-in-derived `--details` requests inherit the partition policy and use candidate anchors to select the relevant source partitions. Candidate locations and content remain in the questions. Change audits keep the complete diff in every request and partition the surrounding source context. Finite binding limits, missing source, malformed answers, and incomplete evaluations still fail closed. Normal evaluations retry the same request up to four attempts for HTTP failures, timeouts, invalid HTTP 200 responses, and other retryable exceptions. DNS resolution failures, unreachable networks, and refused connections stop immediately. After a request finally fails, Noulint sends no later request or detail batch and records the remaining work as generated but not sent. Every attempt and its usage are retained, including attempts with invalid responses.

Review staged changes using `git diff --cached`, with ignored paths excluded:

```zsh
noulint --staged
```

`--working-tree` is retained as an alias for the default `git diff` review.

All review modes use the current working tree's Git ignore rules, even when reviewing staged contents. Nested `.gitignore` files, negation rules, `.git/info/exclude`, and configured global excludes follow Git's own semantics. Ignored paths are excluded from both diff text and supplementary source context. When ignored paths must be excluded from a diff, rename/copy detection is disabled to avoid reading them as similarity sources; an allowed rename can appear as a deletion and an addition. Non-UTF-8 file paths cause an error rather than an unreliable ignore match.

You can exclude repository paths with `.noulint/config.toml` at the Git root:

```toml
exclude = ["eval/prompt-quality/", "generated/example.ts"]
```

Paths are normalized, repository-relative literals using `/`. A file path matches that file; a path ending in `/` matches every path below that directory. `*`, `?`, a leading `!`, and backslashes are rejected; `[]` are literal characters. Git ignore exclusions take precedence. Configured paths are removed from diff text and source context before their contents are collected, then recorded in the report and local certificate evidence. The separate exclusion list is not sent to the provider. A user's `~/.config/noulint/config.toml` may also contain a root `exclude` array; when present, it takes precedence over the repository list, including when empty. This user policy is loaded by the CLI only.

The repository TOML file must contain only the `exclude` array. Invalid TOML, unknown fields, invalid path types, empty paths, absolute paths, `.` or `..` path segments, control characters, `*`, `?`, a leading `!`, backslashes, and symlinks in an exclusion path cause an error before any request. The configuration file itself cannot be a symlink. In staged mode, path safety is checked using index entries only.

`diff`, `working-tree`, and `project` read the repository file from the working tree. `--staged` reads it from the Git index only; the working-tree copy does not apply. In the selected tree or index, if only the legacy `.noulint.json` exists and no explicit exclusion policy overrides the repository, the review exits with code 2 before sending source. Move the legacy entries into the TOML `exclude` array shown above and, for `--staged`, stage the TOML file. With neither repository file nor an override, no configured exclusions apply. Git ignore rules still come from the working tree in every mode.

Select another repository:

```zsh
noulint --cwd "/path/to/project"
noulint --project --cwd "/path/to/project"
```

A review target must resolve to a Git working-tree root containing a `.git` directory or file. Subdirectory targets resolve to the enclosing repository root and review that whole repository, not only the subdirectory. Git worktrees with a `.git` file are accepted; non-repositories, bare repositories, and roots without `.git` fail with exit code `2` in every review mode.

Publish a certificate bundle for a complete audit to a new path outside the real Git repository root. Noulint resolves the existing parent directory before checking the destination. The destination must not already exist:

```zsh
noulint --project --certificate "/tmp/noulint-project-audit.json"
```

A published bundle can be checked later without an API key:

```zsh
bun --no-env-file scripts/verify-certificate.ts "/tmp/noulint-project-audit.json" --repo . --replan
```

The check recomputes the bundle and certificate hashes and re-reads every source file. It verifies chunk hashes, byte coverage, request and partition bindings, evaluation pairs, and the aggregation, without calling the audit core. `--replan` also rebuilds the plan from the current tree and requires the same plan hash. A certificate matches exactly one source tree. Any later change, including a documentation change that records the audit, is reported by path. Record audit results in a separate change after the audited commit.

Replanning uses the current CLI user exclusion settings as well as the repository configuration. It skips certificates that used the legacy `.noulint.json` or an explicit library exclusion override; their integrity can still be verified without replanning.

An incomplete audit does not publish a certificate. A certificate records source and plan hashes, obligations, the original context plans, partition plans, evaluations, aggregation, usage, and provider readiness. Partition plans list each chunk's byte range, line range, and content hash, and prove per-source coverage. They also list detected import dependencies and, for detail questions, the partitions that hold each candidate. Each request records its partition, state hash, and a hash of its validated answers. Each aggregated result names the partitions that produced its maximum. A certificate does not contain source file contents. Noulint links the staged file without overwriting an existing destination, then revalidates the source snapshot. If that check fails, it rolls back only when the destination still has the staged file's device and inode. It leaves a competing replacement untouched and reports rollback errors. The certificate can be briefly visible before revalidation; the identity-check-to-unlink interval can race, and rollback can fail and leave the artifact. If publication succeeds but temporary-file cleanup fails, Noulint keeps the certificate and reports a warning. This is not an atomic publication guarantee.

Display metadata without Git or an API key:

```zsh
noulint --help
noulint --version
```

All review modes are read-only with respect to the target repository: Noulint does not stage, reset, commit, checkout, or modify target files. The default diff excludes staged and untracked files, matching `git diff`; use `--staged` for staged changes and `--project` to review the complete collected project source.

Complete-context reviews use Git's built-in diff output and disable external diff and text-conversion drivers. When ignored paths must be excluded, rename detection is disabled so Git does not read those paths for similarity checks. Git command output is buffered up to 32 MiB; larger diffs fail instead of being partially sent.

An API key is required only when reviewable content must be sent to the configured endpoint. A diff review with no remaining Git diff after ignore filtering, or a project with no reviewable source files, exits successfully without making an API request.

### Inspect non-PASS review details

To inspect the question and related location candidates for a normal review judgment, add `--details`. Detail evaluations resend source context, so check the additional data transfer and cost first:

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

N counts non-PASS rule judgments. Two WARN judgments and one BLOCK judgment are all selected by `--details 3` or `--details all`. Multiple related locations for one judgment still count as one. An unlocated judgment or a failed detail evaluation keeps its selected slot; another judgment does not replace it. N above the non-PASS total selects them all.

Selection uses the original violation probabilities, highest first. Ties keep the existing rule order. N counts each non-PASS rule judgment once. N applies once to the review and does not limit API requests or candidate locations.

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
- Unlocated results are reported explicitly. Binary, combined diffs, and other inputs without a reliable source mapping are reported as unsupported. Partial coverage is also marked.
- Each selected candidate is evaluated with its planned context. `all` does not guarantee that every location is found or that model judgments are correct.

N does not cap API requests, extra questions, files, locations, or cost. A single judgment can require multiple questions and requests. `all` and larger limits can increase cost and runtime.

Detail questions are planned in batches of at most 16. Each batch retains the full source context required by its obligations and has its own audit evidence. Noulint does not truncate the context to obtain a location. If a batch is unsupported, over budget, or incomplete, the detail audit returns `ERROR`.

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
| `2` | Configuration, Git, CLI input, API evaluation, audit completeness, or certificate validation failed. |

Only `BLOCK` exits with status `1`. The thresholds are Noulint policy rather than TypeSafe defaults and should be calibrated before use as a hard merge gate.

An incomplete audit takes precedence over a model judgment and yields exit code `2`. If the audit completes, any normal BLOCK yields `1`; otherwise the command exits with `0`.

A `--details` local BLOCK alone does not produce exit code `1`, and a local PASS does not clear a normal BLOCK. Failed or invalid detail API responses yield `2`. The `ERROR` output may include a validated detail failure report with question IDs, lifecycle states, and failure codes; raw provider error text and credentials remain hidden. Noulint buffers normal and detail output until the requested audit completes. An incomplete normal review takes precedence over detail errors. Unlocated findings and judgments omitted by count keep the normal exit code. Unsupported detail coverage yields `ERROR`.

## Privacy and data sent to the API

Reviews send the review target and related code to the selected provider: TypeSafe AI (or the configured TypeSafe-compatible endpoint), or Cloudflare at `api.cloudflare.com` for Clef. The payload includes:

- reviewable file paths;
- in diff modes, Git's UTF-8 diff output after excluding ignored paths (unstaged by default, cached with `--staged`);
- for project mode and diff context, the complete contents of collected source files; Noulint does not truncate source context for any provider. When a context is partitioned, each request carries a line-aligned part, and the partitions together carry every byte;
- source paths selected for the planned evaluations; the audit snapshot records exclusions locally, but Noulint does not send a separate exclusion list to the provider;
- the evaluation policy and Functional/SOLID questions.

The diff and source code leave the local machine and are processed by the configured API. Setting `NOULINT_API_URL` changes where the code and its configured API key are sent. Project reviews can produce substantially larger requests. Confirm that this is permitted for the repository before running Noulint.

Paths matched by Git ignore rules or configured TOML exclusions are applied before source contents or diff text are collected. Paths named like `.env`, credentials, private keys, keystores, and secret files are excluded from project and supplementary source context. A sensitive path in a diff or staged change causes an error before diff contents are collected or sent if Git ignore and configured exclusions do not match; Noulint does not silently remove the path. Common lockfiles, generated directories, minified files, and binary files are recorded as exclusions in the local audit snapshot. Exclusions are not sent as a separate provider payload. A required source that is unavailable prevents that obligation from completing. Working-tree symlinks are not followed. Staged context reads index entries, which can include a symlink's link text without following it. Complete-context reviews disable external diff and textconv transformations and strictly decode collected bytes as UTF-8.

Complete working-tree snapshot collection chooses its Worker count from the selected regular-file count and total captured size, capped by the available CPU count. Inputs below 1,024 files stay sequential. Larger file sets use more Workers; an average file size of at least 64 KiB limits the pool to four Workers. Only Workers with a batch to process are started. Each batch holds at most 64 files and targets 4 MiB of captured input; larger individual files run alone. Workers use the same no-follow reader and identity checks, decode UTF-8, and hash content. Results retain source order, and the closing snapshot pass runs after every worker has exited. Smaller inputs and staged blob collection use the sequential path. The synchronous collection APIs remain synchronous. Certificate publication keeps its synchronous checks before and after linking.

Filename-based sensitive/generated exclusions apply to collected source context. For diff and staged reviews, a changed path classified as sensitive fails before diff content is collected unless Git ignore or TOML exclusions exclude it. Git-ignored paths are excluded from diff and source collection, including when tracked. These checks use path rules; they do not scan arbitrary file contents for secrets. Credentials in otherwise reviewable files or diff text can still be sent, so inspect `git diff` or `git diff --cached` before running Noulint.

`--details` uses the same endpoint, model, and API key for additional evaluations. Each request uses the complete planned review context. Questions include candidate paths, line ranges, and code. A sensitive changed path not excluded by Git ignore or TOML exclusions still fails before diff content is collected. Confirm permission for these extra transmissions and their cost before running details.

Detail output excludes source code, API keys, and request `state`. It does print file paths and line ranges, so check who can read your CI logs. Special characters in paths are escaped.

Noulint does not print API keys or raw provider response bodies. Provider errors are sanitized before they are reported. Request attempts and usage are recorded separately from model judgments.

## Provider integration status

| Provider and model | Current readiness |
| --- | --- |
| TypeSafe / Jev `jev-latest` | Default baseline binding. The `self-audited` (certificate readiness `ready`) status records the 2026-10-11 run against `jev-1.13.0`; that run used partition-local evaluation and does not establish the current source snapshot or model accuracy. `jev-latest` may now resolve to a different version. Noulint core production approval is separate. |
| Cloudflare / Clef | Experimental. Use `--experimental-provider` to opt in. Hosted input coverage is not proven. |
| Cloudflare / Clef-flash | Experimental. Use `--experimental-provider` to opt in. Hosted input coverage is not proven. |

The provider registry keeps provider, model, and provider/model binding identities separate. Each binding declares its question, request, input, timeout, retry, usage, and readiness capabilities. Finite byte budgets may include a conservative margin; `null` request caps disable local admission limits and do not mean unlimited provider capacity. Cloudflare and user-defined provider budgets remain finite. Normal reviews do not send calibration probes, and provider-reported usage does not prove that the service saw every input byte.

A limited production-adapter API conformance run is recorded in the [verification evidence](docs/decision-provider-research.md#2026-10-10-production-adapter-api-verification): 7 POSTs with retries disabled, 1,391 known input tokens and 71 known output tokens; usage is unknown for two requests and unrecorded for one diagnostic request. That run established `verified-adapter`; the historical full self-audit below later recorded Jev as `self-audited` under the partition-local contract then in force.

The 2026-10-10 production CLI self-audit failed closed with exit code `2`: all 20 obligations returned `ERROR`, their questions were generated but not sent, no HTTP request was made, and no aggregation or certificate was issued. The run exceeded Jev's local byte budgets; it was not a provider response failure. See the [2026-10-10 record](docs/decision-provider-research.md#2026-10-10-production-cli-self-audit).

The 2026-10-11 production CLI self-audit with TypeSafe/Jev completed with exit code `0` under the then-current partition-local contract:

- The run covered 167 source files (1,422,846 bytes) in 103 partitions.
- It sent 103 HTTP requests: all HTTP 200, with no retries and no unknown usage.
- Every one of the 2,060 partition evaluations (20 obligations × 103 partitions) was answered.
- It published a verified version 2 certificate outside the repository. The model results were 9 PASS, 11 UNCERTAIN, and 0 BLOCK.

A separate script re-verified that certificate's coverage, chunk hashes, request bindings, and aggregation against the source files. This historical certificate proves only the partition-local contract in force at that time; it does not prove the current source snapshot or model accuracy. The recorded Jev readiness promotion and all figures above describe that historical run. Noulint core production approval remains a separate decision, and both Cloudflare models remain experimental. See the [2026-10-11 record](docs/decision-provider-research.md#2026-10-11-production-cli-self-audit).

The regression test suite passed: 469 passed, 5 platform-dependent tests skipped, 0 failed (474 tests across 42 files). Typecheck and the darwin-arm64 build passed; the binary reported `noulint 0.1.0`. Biome lint of `src`, `scripts`, and `test` reported 0 errors; its warnings and infos are in files this change did not touch. Historical Clef measurements are separate from the current API run. The [maintainer guide](docs/decision-providers.md) describes the current contract.

## Build standalone executables

Maintainers need Bun 1.4 or newer. From a source checkout:

```zsh
bun install --frozen-lockfile
bun --no-env-file run typecheck
bun --no-env-file test --parallel --concurrent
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
