# plumbline

Jev-based semantic design checker for staged code changes.

It asks one shared set of 20 language/framework-independent questions:

- Functional programming principles: 10
- SOLID principles: 10

All questions use the same polarity: a Noul value near `1.0` means stronger evidence of a violation; near `0.0` means stronger evidence of no violation; near `0.5` means uncertainty.

## Requirements

- Bun
- Git repository
- TypeSafe API key in `TYPESAFE_API_KEY`

The TypeSafe JavaScript SDK requires a server-side runtime. The CLI looks for the key in this order:

1. `.env` in this project's root directory;
2. `TYPESAFE_API_KEY` already present in the environment.

This makes the Plumbline project's `.env` the default even when the target repository has its own `.env`. Use an environment variable as a fallback when the tool `.env` is unavailable.

## Setup

Install dependencies in this project once:

```bash
cd /Users/neurongrid/Filen/Git/Individual_Projects/plumbline
bun install
```

For a new checkout, copy `.env.example` to `.env` and put the key in the new `.env` file. Never commit `.env`.

```bash
cp .env.example .env
```

The repository's `.gitignore` excludes `.env`, and review input filtering excludes sensitive paths before building the request.

## Use from this project

Stage the exact code to be reviewed and run:

```bash
git add <files>
bun run review
```

The default command reviews the Git index, not unstaged working-tree changes. Run the formatter, compiler, and ordinary deterministic checks for the target repository before staging the change.

To audit the current repository without changing Git state, use the read-only working-tree mode:

```bash
bun run review -- --working-tree
```

This mode reads tracked changes relative to `HEAD` and non-ignored untracked files. It never runs `git add`, `git reset`, commit, checkout, or another Git state-changing operation.

## Use from another project

The CLI uses the current directory as the target repository, so it can be called by its path:

```bash
cd /path/to/another-project
git add <files>

bun --no-env-file \
  /Users/neurongrid/Filen/Git/Individual_Projects/plumbline/src/cli.ts
```

A repository can also be selected explicitly:

```bash
bun --no-env-file \
  /Users/neurongrid/Filen/Git/Individual_Projects/plumbline/src/cli.ts \
  --cwd /path/to/another-project
```

The positional form is equivalent:

```bash
bun --no-env-file \
  /Users/neurongrid/Filen/Git/Individual_Projects/plumbline/src/cli.ts \
  /path/to/another-project
```

To audit another repository without changing its Git state:

```bash
bun --no-env-file \
  /Users/neurongrid/Filen/Git/Individual_Projects/plumbline/src/cli.ts \
  --working-tree \
  --cwd /path/to/another-project
```

`--no-env-file` prevents Bun from automatically loading an unrelated `.env` from the target repository. Plumbline explicitly reads `.env` from its own project root, so the key source remains stable.

## Install the `plumbline` command locally

To avoid the absolute path, link this local package once:

```bash
cd /Users/neurongrid/Filen/Git/Individual_Projects/plumbline
bun install
bun link
```

Then link it into each target project:

```bash
cd /path/to/another-project
bun link plumbline
```

After that, use the same short command in the target project:

```bash
git add <files>
plumbline
```

Or select a target repository explicitly:

```bash
plumbline --cwd /path/to/another-project
```

The package remains private; `bun link` is a local development link and does not publish the API key or the repository.

## CLI options

```text
Usage:
  plumbline [path]
  plumbline --cwd <path>
  plumbline --working-tree [path]

Options:
  -C, --cwd <path>  Review the repository at <path>
  --working-tree    Review staged, unstaged, and untracked changes read-only
  -h, --help        Show this help
```

## Result policy

The initial policy is intentionally conservative around Noul uncertainty:

| Noul P(violation) | Result |
| ---: | --- |
| `<= 0.30` | PASS |
| `0.30 .. < 0.70` | UNCERTAIN |
| `0.70 .. < 0.90` | WARN |
| `>= 0.90` | BLOCK |

Only `BLOCK` exits with status `1`. Missing configuration or an invalid CLI/target exits with status `2`. The numeric thresholds are application policy, not TypeSafe defaults; calibrate them with labeled examples from your repositories before relying on them as a hard merge gate.

## Input sent to Jev

For staged reviewable files, the checker sends:

- staged file paths;
- the staged diff with 80 lines of unified context;
- full staged file content when a file is at most 128 KiB and the total source-context budget permits it;
- evaluation policy describing how to interpret the change.

Large files are not represented by a misleading head-only truncation; the diff remains available as the change-local context.

Sensitive-path names such as `.env`, private-key files, keystores, and credential/secrets files are excluded before the diff is built, so their diff content is not sent to Jev. Common lockfiles, generated output directories, minified files, and binary files are also skipped.

This is not a substitute for a secret scanner. Do not stage secrets or credentials in source files that are otherwise reviewable.

## Scripts

```bash
bun run review
bun run typecheck
```
