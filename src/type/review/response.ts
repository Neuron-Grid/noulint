type ReviewAnswer = {
    noul: number;
};

/** Provider-neutral evidence; hashes identify the exact serialized evaluation input. */
export type DecisionEvidence = {
    requestHash: string;
    sourceHash: string;
    questionSetHash: string;
    integrityStatus: "verified";
    method: string;
    usage: readonly {
        stage: string;
        inputTokens: number;
        outputTokens: number;
    }[];
};

export type ReviewResult = {
    evidence?: DecisionEvidence;
    requestEvidence?: readonly {
        questionIds: readonly string[];
        evidence: DecisionEvidence;
    }[];
    answers: Record<string, ReviewAnswer>;
    model: string;
    usage: {
        input_tokens: number;
        output_tokens: number;
    };
};
