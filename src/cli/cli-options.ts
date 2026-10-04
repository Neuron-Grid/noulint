import type { ReviewSourceName } from "@/src/review/review.ts";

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
  -h, --help        Show this help
  --version         Show the Noulint version

By default, use TYPESAFE_API_KEY with https://api.typesafe.ai (jev-latest).
To change the endpoint, set NOULINT_API_URL (HTTPS base URL) and NOULINT_API_KEY.
Custom endpoints must support the TypeSafe API; redirects are not followed.
Review targets resolve to a Git root containing a .git directory or file.
Git ignore rules apply to all diff and source content, including tracked files.
Sensitive paths, generated files, dependency metadata, and binaries are also
excluded from source context, but can still appear in non-ignored diffs.
`;

type CliAction = "help" | "review" | "version";

export type CliOptions = {
    action: CliAction;
    cwd: string;
    source: ReviewSourceName;
};

export type CliParseResult =
    | { ok: true; options: CliOptions }
    | { ok: false; message: string };

type ParseState = {
    targetCwd?: string;
    source: ReviewSourceName;
    sourceSelected: boolean;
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
