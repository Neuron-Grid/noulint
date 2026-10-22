import type { MeceCertificate } from "@/src/audit/mece.ts";
import type {
    DecisionEvidence,
    ReviewUsageBreakdown,
} from "@/src/audit/usage-model.ts";

type ReviewAnswer = {
    noul: number;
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
