import { isDetailLimit } from "@/src/audit/details/limit.ts";
import type { ReviewDetailLimit, ReviewSourceName } from "@/src/audit/input.ts";
import type { CliParseResult } from "@/src/cli/model.ts";

export type { CliOptions, CliParseResult } from "@/src/cli/model.ts";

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

If ~/.config/noulint/config.toml exists, it selects the provider and model.
Otherwise NOULINT_PROVIDER selects typesafe (default) or cloudflare.
Built-in config choices: typesafe / jev, cloudflare / clef or clef-flash.
Custom System One providers are defined under [model_providers.<id>].
Custom provider eligibility defaults to experimental-opt-in and requires --experimental-provider.
Example:
  version = 1
  model_provider = "team-api"
  model = "review-model"
  [model_providers.team-api]
  base_url = "https://system-one.example"
  model = "vendor-model-v1"
Use env_key = "TEAM_API_KEY" to name a credential environment variable.
NOULINT_PROVIDER must agree with a present user config. Credentials do not select a provider.
By default, TypeSafe uses TYPESAFE_API_KEY with https://api.typesafe.ai (jev-latest).
NOULINT_API_URL and NOULINT_API_KEY are TypeSafe-only and planned for removal.
Custom providers use HTTPS and POST to <base_url>/v1/systemone; redirects are not followed.
Cloudflare uses CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, and optional
NOULINT_CLOUDFLARE_MODEL=clef|clef-flash (default clef). Do not combine it with
NOULINT_API_URL or NOULINT_API_KEY. Clef requires --experimental-provider.
All providers use the same snapshot, rule/question, obligation, context, evaluation,
aggregation, and certificate checks.
Built-in rules and their --details questions permit line-aligned partitions.
Each obligation takes its maximum partition result when partition-local evaluation
is used; cross-partition semantic completeness is not proven.
Custom rules default to whole-context unless they opt into source-partitions.
Budget admission or incomplete evaluation failures yield ERROR and no success certificate.
Sources are never truncated. Usage counters never prove input coverage.
Certificates separate model accuracy, audit completeness, and provider readiness.
Only ~/.config/noulint/config.toml defines user providers. Unknown config keys fail.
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

type DetailLimitParse = { ok: true; limit: ReviewDetailLimit } | { ok: false };

const parseDetailLimit = (value: string): DetailLimitParse => {
    if (value === "all") return { ok: true, limit: value };
    const limit = Number(value);
    return /^[0-9]+$/.test(value) && isDetailLimit(limit)
        ? { ok: true, limit }
        : { ok: false };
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

/** One argument's effect: not this parser's, continue at `next`, or finish parsing. */
type ArgumentStep =
    | { kind: "unmatched" }
    | { kind: "continue"; state: ParseState; next: number }
    | { kind: "finish"; result: CliParseResult };

type ArgumentContext = {
    args: readonly string[];
    index: number;
    argument: string;
    state: ParseState;
    defaultCwd: string;
};

type ArgumentParser = (context: ArgumentContext) => ArgumentStep;

type ResolvedStep = Exclude<ArgumentStep, { kind: "unmatched" }>;

const UNMATCHED: ArgumentStep = { kind: "unmatched" };

const failed = (message: string): ResolvedStep => ({
    kind: "finish",
    result: failure(message),
});

const continueAt = (state: ParseState, next: number): ResolvedStep => ({
    kind: "continue",
    state,
    next,
});

const fromUpdate = (update: StateUpdate, next: number): ResolvedStep =>
    update.ok ? continueAt(update.state, next) : failed(update.message);

/** `--name value` or `--name=value`; a separate value is the next argument. */
const valueOption = (
    { args, index, argument }: ArgumentContext,
    name: string,
) => {
    const inline = optionValue(argument, name);
    if (argument !== name && inline === undefined)
        return { matched: false as const };
    const separate = argument === name;
    return {
        matched: true as const,
        separate,
        value: separate ? args[index + 1] : inline,
        next: index + (separate ? 2 : 1),
    };
};

const actionOption =
    (action: "help" | "version", names: readonly string[]): ArgumentParser =>
    ({ argument, state, defaultCwd }) =>
        names.includes(argument)
            ? {
                  kind: "finish",
                  result: {
                      ok: true,
                      options: {
                          action,
                          cwd: defaultCwd,
                          source: state.source,
                      },
                  },
              }
            : UNMATCHED;

const sourceOption: ArgumentParser = ({ argument, index, state }) => {
    const source = sourceForOption(argument);
    return source === undefined
        ? UNMATCHED
        : fromUpdate(selectSource(state, source), index + 1);
};

const experimentalOption: ArgumentParser = ({ argument, index, state }) => {
    if (argument !== "--experimental-provider") return UNMATCHED;
    return state.experimentalOptIn === undefined
        ? continueAt({ ...state, experimentalOptIn: true }, index + 1)
        : failed("Specify --experimental-provider only once.");
};

const certificateOption: ArgumentParser = (context) => {
    const option = valueOption(context, "--certificate");
    if (!option.matched) return UNMATCHED;
    if (context.state.certificatePath !== undefined)
        return failed("Specify --certificate only once.");
    if (!option.value || (option.separate && option.value.startsWith("-")))
        return failed("--certificate requires a path.");
    return continueAt(
        { ...context.state, certificatePath: option.value },
        option.next,
    );
};

const detailsOption: ArgumentParser = (context) => {
    const option = valueOption(context, "--details");
    if (!option.matched) return UNMATCHED;
    if (context.state.details !== undefined)
        return failed("Specify --details only once.");
    if (
        option.value === undefined ||
        (option.separate && option.value.startsWith("-"))
    )
        return failed("--details requires a value.");
    const details = parseDetailLimit(option.value);
    return details.ok
        ? continueAt({ ...context.state, details: details.limit }, option.next)
        : failed("--details requires a non-negative safe integer or all.");
};

const separateCwdOption: ArgumentParser = ({
    args,
    index,
    argument,
    state,
}) => {
    if (argument !== "-C" && argument !== "--cwd") return UNMATCHED;
    const cwd = args[index + 1];
    if (!cwd || cwd.startsWith("-"))
        return failed(`${argument} requires a path.`);
    return fromUpdate(selectTarget(state, cwd), index + 2);
};

const inlineCwdOption: ArgumentParser = ({ argument, index, state }) => {
    const cwd = optionValue(argument, "--cwd") ?? optionValue(argument, "-C");
    if (cwd === undefined) return UNMATCHED;
    if (cwd.length === 0) return failed("--cwd requires a path.");
    return fromUpdate(selectTarget(state, cwd), index + 1);
};

const unknownOption: ArgumentParser = ({ argument }) =>
    argument.startsWith("-")
        ? failed(`Unknown option: ${argument}`)
        : UNMATCHED;

const positionalTarget = ({
    argument,
    index,
    state,
}: ArgumentContext): ResolvedStep =>
    fromUpdate(selectTarget(state, argument), index + 1);

/** Argument parsers in precedence order; an unmatched argument is the target path. */
const ARGUMENT_PARSERS: readonly ArgumentParser[] = [
    actionOption("help", ["-h", "--help"]),
    actionOption("version", ["--version"]),
    sourceOption,
    experimentalOption,
    certificateOption,
    detailsOption,
    separateCwdOption,
    inlineCwdOption,
    unknownOption,
];

const stepFor = (context: ArgumentContext): ResolvedStep => {
    for (const parse of ARGUMENT_PARSERS) {
        const step = parse(context);
        if (step.kind !== "unmatched") return step;
    }
    return positionalTarget(context);
};

const parseFrom = (
    args: readonly string[],
    index: number,
    state: ParseState,
    defaultCwd: string,
): CliParseResult => {
    const argument = args[index];
    if (argument === undefined) return completedOptions(state, defaultCwd);
    const step = stepFor({ args, index, argument, state, defaultCwd });
    return step.kind === "continue"
        ? parseFrom(args, step.next, step.state, defaultCwd)
        : step.result;
};

export const parseCliOptions = (
    args: readonly string[],
    defaultCwd: string,
): CliParseResult =>
    parseFrom(args, 0, { source: "diff", sourceSelected: false }, defaultCwd);
