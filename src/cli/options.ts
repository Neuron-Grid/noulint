import { validateDetailLimit } from "@/src/review/details.ts";
import type { CliParseResult } from "@/src/type/cli/options.ts";
import type {
    ReviewDetailLimit,
    ReviewSourceName,
} from "@/src/type/review/source.ts";

export type { CliOptions, CliParseResult } from "@/src/type/cli/options.ts";

export const HELP = `Usage:
  noulint [path]
  noulint --cwd <path>
  noulint --project [path]
  noulint --staged [path]

Review git diff by default, excluding Git-ignored paths. Use --project to review
all non-ignored project source files without modifying Git state.

Options:
  -C, --cwd <path>  Review the repository at <path>
  --project         Review the whole project source
  --staged          Review git diff --cached, excluding ignored paths
  --working-tree    Alias for the default git diff review
  --details <N|all>  Show up to N non-PASS judgments, or all non-PASS
                     judgments (all excludes PASS). 0 disables extra
                     evaluation. N is a judgment count, not an API request cap.
  --certificate <path>  Publish a new JSON certificate bundle outside the repository
  --experimental-provider  Explicitly allow an experimental provider (not production-ready)
  -h, --help        Show this help
  --version         Show the Noulint version

By default, use TYPESAFE_API_KEY with https://api.typesafe.ai (pinned jev-1.13.0).
To change the endpoint, set NOULINT_API_URL (HTTPS base URL) and NOULINT_API_KEY.
Custom endpoints must support the TypeSafe API; redirects are not followed.
NOULINT_PROVIDER selects typesafe (default) or cloudflare; credentials never select it.
Cloudflare uses CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, and optional
NOULINT_CLOUDFLARE_MODEL=clef|clef-flash (default clef). Do not combine it with
NOULINT_API_URL or NOULINT_API_KEY. Clef requires --experimental-provider.
All providers use the same snapshot, rule/question, obligation, context, evaluation,
aggregation, and certificate checks. When a built-in rule's full context exceeds the
selected model's budget, it is split before HTTP into deterministic line-aligned
partitions that cover every source byte exactly once; the rule takes its highest
partition result. Files linked by imports are grouped when they fit, and split
dependencies are listed in the certificate. --details questions use the partitions
holding their candidate lines. Contexts that still cannot fit return ERROR before
HTTP. Sources are never truncated. Usage counters never prove input coverage.
Certificates separate model accuracy, audit completeness, and provider readiness.
Environment files are not loaded automatically. No automatic provider fallback.
Review targets resolve to a Git root containing a .git directory or file.
Git ignore rules apply to all diff and source content, including tracked files.
Sensitive paths, generated files, dependency metadata, and binaries are also
excluded from source context, but can still appear in non-ignored diffs.
`;

type ParseState = {
    targetCwd?: string;
    source: ReviewSourceName;
    sourceSelected: boolean;
    details?: ReviewDetailLimit;
    certificatePath?: string;
    experimentalOptIn?: boolean;
};

type StateUpdate =
    | { ok: true; state: ParseState }
    | { ok: false; message: string };

const SOURCE_OPTIONS = {
    "--project": "project",
    "--staged": "staged",
    "--working-tree": "diff",
} as const satisfies Record<string, ReviewSourceName>;

const failure = (message: string) => ({ ok: false as const, message });

const optionValue = (argument: string, option: string): string | undefined => {
    const prefix = `${option}=`;
    return argument.startsWith(prefix)
        ? argument.slice(prefix.length)
        : undefined;
};

const parseDetailLimit = (value: string) => {
    if (value === "all") {
        return value;
    }

    const digits = /^[0-9]+$/.exec(value);

    if (digits?.[0] !== value) {
        return undefined;
    }

    const limit = Number(value);

    try {
        validateDetailLimit(limit);
        return limit;
    } catch {
        return undefined;
    }
};

const sourceForOption = (argument: string): ReviewSourceName | undefined =>
    SOURCE_OPTIONS[argument as keyof typeof SOURCE_OPTIONS];

const selectSource = (
    state: ParseState,
    source: ReviewSourceName,
): StateUpdate =>
    state.sourceSelected
        ? failure("Specify only one review mode.")
        : {
              ok: true,
              state: { ...state, source, sourceSelected: true },
          };

const selectTarget = (state: ParseState, cwd: string): StateUpdate =>
    state.targetCwd === undefined
        ? { ok: true, state: { ...state, targetCwd: cwd } }
        : failure("Specify the target repository only once.");

const completedOptions = (
    state: ParseState,
    defaultCwd: string,
): CliParseResult => ({
    ok: true,
    options: {
        action: "review",
        cwd: state.targetCwd ?? defaultCwd,
        source: state.source,
        ...(state.details === undefined ? {} : { details: state.details }),
        ...(state.certificatePath === undefined
            ? {}
            : { certificatePath: state.certificatePath }),
        ...(state.experimentalOptIn === undefined
            ? {}
            : { experimentalOptIn: state.experimentalOptIn }),
    },
});

const parseRemaining = (
    args: readonly string[],
    index: number,
    state: ParseState,
    defaultCwd: string,
): CliParseResult => {
    const argument = args[index];

    if (argument === undefined) {
        return completedOptions(state, defaultCwd);
    }

    if (argument === "-h" || argument === "--help") {
        return {
            ok: true,
            options: { action: "help", cwd: defaultCwd, source: state.source },
        };
    }

    if (argument === "--version") {
        return {
            ok: true,
            options: {
                action: "version",
                cwd: defaultCwd,
                source: state.source,
            },
        };
    }

    const source = sourceForOption(argument);

    if (source !== undefined) {
        const update = selectSource(state, source);
        return update.ok
            ? parseRemaining(args, index + 1, update.state, defaultCwd)
            : update;
    }

    if (argument === "--experimental-provider") {
        if (state.experimentalOptIn !== undefined)
            return failure("Specify --experimental-provider only once.");
        return parseRemaining(
            args,
            index + 1,
            { ...state, experimentalOptIn: true },
            defaultCwd,
        );
    }

    const inlineCertificate = optionValue(argument, "--certificate");
    if (argument === "--certificate" || inlineCertificate !== undefined) {
        if (state.certificatePath !== undefined)
            return failure("Specify --certificate only once.");
        const separate = argument === "--certificate";
        const path = separate ? args[index + 1] : inlineCertificate;
        if (!path || (separate && path.startsWith("-")))
            return failure("--certificate requires a path.");
        return parseRemaining(
            args,
            index + (separate ? 2 : 1),
            { ...state, certificatePath: path },
            defaultCwd,
        );
    }

    const inlineDetails = optionValue(argument, "--details");

    if (argument === "--details" || inlineDetails !== undefined) {
        if (state.details !== undefined) {
            return failure("Specify --details only once.");
        }

        const separateValue = argument === "--details";
        const value = separateValue ? args[index + 1] : inlineDetails;

        if (value === undefined || (separateValue && value.startsWith("-"))) {
            return failure("--details requires a value.");
        }

        const details = parseDetailLimit(value);

        if (details === undefined) {
            return failure(
                "--details requires a non-negative safe integer or all.",
            );
        }

        return parseRemaining(
            args,
            index + (separateValue ? 2 : 1),
            { ...state, details },
            defaultCwd,
        );
    }

    if (argument === "-C" || argument === "--cwd") {
        const cwd = args[index + 1];

        if (!cwd || cwd.startsWith("-")) {
            return failure(`${argument} requires a path.`);
        }

        const update = selectTarget(state, cwd);
        return update.ok
            ? parseRemaining(args, index + 2, update.state, defaultCwd)
            : update;
    }

    const inlineCwd =
        optionValue(argument, "--cwd") ?? optionValue(argument, "-C");

    if (inlineCwd !== undefined) {
        if (inlineCwd.length === 0) {
            return failure("--cwd requires a path.");
        }

        const update = selectTarget(state, inlineCwd);
        return update.ok
            ? parseRemaining(args, index + 1, update.state, defaultCwd)
            : update;
    }

    if (argument.startsWith("-")) {
        return failure(`Unknown option: ${argument}`);
    }

    const update = selectTarget(state, argument);
    return update.ok
        ? parseRemaining(args, index + 1, update.state, defaultCwd)
        : update;
};

export const parseCliOptions = (
    args: readonly string[],
    defaultCwd: string,
): CliParseResult =>
    parseRemaining(
        args,
        0,
        { source: "diff", sourceSelected: false },
        defaultCwd,
    );
