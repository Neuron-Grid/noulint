export type ReviewStatus = "PASS" | "UNCERTAIN" | "WARN" | "BLOCK";

export type ReviewOutcome =
    | { status: "PASS"; exitCode: 0 }
    | { status: "BLOCK"; exitCode: 1 }
    | { status: "ERROR"; exitCode: 2; message: string };

type ReviewAnswer = {
    noul: number;
};

export type ReviewResult = {
    answers: Record<string, ReviewAnswer>;
    model: string;
    usage: {
        input_tokens: number;
        output_tokens: number;
    };
};

const PASS_MAX = 0.30;
const WARN_THRESHOLD = 0.70;
const BLOCK_THRESHOLD = 0.90;

export const classify = (probability: number): ReviewStatus => {
    if (probability >= BLOCK_THRESHOLD) {
        return "BLOCK";
    }

    if (probability >= WARN_THRESHOLD) {
        return "WARN";
    }

    if (probability <= PASS_MAX) {
        return "PASS";
    }

    return "UNCERTAIN";
};

export const printReviewResult = (result: ReviewResult): ReviewOutcome => {
    const rows = Object.entries(result.answers)
        .map(([rule, answer]) => ({
            rule,
            probability: answer.noul,
            status: classify(answer.noul),
        }))
        .sort((left, right) => right.probability - left.probability);

    let blocked = false;

    for (const row of rows) {
        const probability = row.probability.toFixed(3);

        switch (row.status) {
            case "BLOCK":
                blocked = true;
                console.error(`BLOCK     ${row.rule}: ${probability}`);
                break;
            case "WARN":
                console.warn(`WARN      ${row.rule}: ${probability}`);
                break;
            case "UNCERTAIN":
                console.warn(`UNCERTAIN ${row.rule}: ${probability}`);
                break;
            case "PASS":
                console.log(`PASS      ${row.rule}: ${probability}`);
                break;
        }
    }

    console.log(`Model: ${result.model}`);
    console.log(
        `Tokens: input=${result.usage.input_tokens}, output=${result.usage.output_tokens}`,
    );

    return blocked
        ? { status: "BLOCK", exitCode: 1 }
        : { status: "PASS", exitCode: 0 };
};
