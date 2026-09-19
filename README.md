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

The TypeSafe JavaScript SDK requires a server-side runtime and reads `TYPESAFE_API_KEY` from the environment.

## Install

```bash
bun install
```

## Recommended order

Run the formatter and ordinary deterministic checks for the target repository first, then stage the exact code to be reviewed:

```bash
# formatter / compiler / linter for the project
# ...

git add <files>
bun run review
```

`plumbline` reviews the Git index, not unstaged working-tree changes. This keeps the reviewed version aligned with the version being committed.

## Scripts

```bash
bun run review
bun run typecheck
```

## Result policy

The initial policy is intentionally conservative around Noul uncertainty:

| Noul P(violation) | Result |
| ---: | --- |
| `<= 0.30` | PASS |
| `0.30 .. < 0.70` | UNCERTAIN |
| `0.70 .. < 0.90` | WARN |
| `>= 0.90` | BLOCK |

Only `BLOCK` exits with status `1`. The numeric thresholds are application policy, not TypeSafe defaults; calibrate them with labeled examples from your repositories before relying on them as a hard merge gate.

## Input sent to Jev

For staged reviewable files, the checker sends:

- staged file paths;
- the staged diff with 80 lines of unified context;
- full staged file content when a file is at most 128 KiB and the total source-context budget permits it;
- evaluation policy describing how to interpret the change.

Large files are not represented by a misleading head-only truncation; the diff remains available as the change-local context.

Sensitive-path names such as `.env`, private-key files, keystores, and credential/secrets files are excluded before the diff is built, so their diff content is not sent to Jev. Common lockfiles, generated output directories, minified files, and binary files are also skipped.

This is not a substitute for a secret scanner. Do not stage secrets or credentials in source files that are otherwise reviewable.
