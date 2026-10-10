import type { MeceCertificate } from "@/src/review/mece.ts";

type ReviewAnswer = {
    noul: number;
};

export type ReviewUsageKind = "evaluation" | "integrity";

type ReviewUsageObservationBase = {
    stage: string;
    kind?: ReviewUsageKind;
};

export type ReviewUsageObservation =
    | (ReviewUsageObservationBase & {
          inputTokens: number;
          outputTokens: number;
      })
    | (ReviewUsageObservationBase & {
          /** HTTP status for unknown token usage; 0 means transport failure with no response. */
          status: number;
          inputTokens?: never;
          outputTokens?: never;
      });

export type ReviewUsageTotals = {
    /** Requests with provider-reported token usage. */
    requests: number;
    /** Attempts whose token usage is unknown and excluded from token totals. */
    unknownUsageRequests?: number;
    input_tokens: number;
    output_tokens: number;
};

export type ReviewUsageBreakdown = {
    evaluation: ReviewUsageTotals;
    integrity: ReviewUsageTotals;
};

/** Provider-neutral evidence; hashes identify the exact serialized evaluation input. */
export type DecisionEvidence = {
    requestHash: string;
    sourceHash: string;
    questionSetHash: string;
    integrityStatus: "verified";
    method: string;
    usage: readonly ReviewUsageObservation[];
};

export type ReviewResult = {
    /** Constructed only after the provider-independent audit chain is complete. */
    certificate?: MeceCertificate;
    evidence?: DecisionEvidence;
    requestEvidence?: readonly {
        questionIds: readonly string[];
        evidence: DecisionEvidence;
    }[];
    /** Additive totals; `usage` remains the adopted evaluation response usage. */
    usageBreakdown?: ReviewUsageBreakdown;
    answers: Record<string, ReviewAnswer>;
    model: string;
    usage: {
        input_tokens: number;
        output_tokens: number;
    };
};
