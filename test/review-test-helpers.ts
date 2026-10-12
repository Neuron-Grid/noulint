import type { ReviewOutput } from "@/src/type/review/report.ts";
import type { ReviewResult } from "@/src/type/review/response.ts";

// Synthetic fixture, not a recorded API response. Keep IDs independent of production questions.
const REVIEW_RULE_IDS = [
    "F01_SHARED_MUTABLE_STATE",
    "F02_MUTATION_SCOPE",
    "F03_EFFECT_SEPARATION",
    "F04_EFFECT_LOCALITY",
    "F05_HIDDEN_STATE_DEPENDENCY",
    "F06_NONDETERMINISTIC_INPUT",
    "F07_EXPLICIT_DATA_FLOW",
    "F08_VALUE_TRANSFORMATION",
    "F09_FUNCTION_COMPOSITION",
    "F10_FAILURE_AS_DATA",
    "S01_TYPE_MODULE_RESPONSIBILITY",
    "S02_FUNCTION_RESPONSIBILITY",
    "S03_VARIANT_EXTENSION",
    "S04_BEHAVIOR_EXTENSION",
    "S05_LSP_PRECONDITIONS",
    "S06_LSP_POSTCONDITIONS",
    "S07_LSP_BEHAVIORAL_COMPATIBILITY",
    "S08_CONSUMER_INTERFACE",
    "S09_IMPLEMENTATION_INTERFACE",
    "S10_DEPENDENCY_INVERSION",
];

export const completeReviewAnswers = (
    overrides: ReviewResult["answers"] = {},
) =>
    Object.fromEntries(
        REVIEW_RULE_IDS.map((id) => [
            id,
            { type: "noul" as const, noul: overrides[id]?.noul ?? 0.1 },
        ]),
    );

/** Report lines a run wrote, all together and by output channel. */
export type RecordedReport = {
    all: string[];
    log: string[];
    warn: string[];
    error: string[];
};

/** Records every report line written through the returned output. */
export const recordReport = () => {
    const report: RecordedReport = { all: [], log: [], warn: [], error: [] };
    const output: ReviewOutput = ({ channel, message }) => {
        report[channel].push(message);
        report.all.push(message);
    };
    return { report, output };
};
