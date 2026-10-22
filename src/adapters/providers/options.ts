import type { ReviewResult } from "@/src/audit/evaluation-result.ts";
import type { DecisionInput } from "@/src/audit/questions.ts";
import type { ReviewConnectionOptions } from "@/src/config/model.ts";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type EvaluateDecision = (input: DecisionInput) => Promise<ReviewResult>;

export type ReviewClientOptions = ReviewConnectionOptions & {
    fetch?: Fetch;
    experimentalOptIn?: boolean;
};

export type TypeSafeClientOptions = {
    apiKey: string;
    apiUrl?: string;
    fetch?: Fetch;
};
