import type { ReviewConnectionOptions } from "@/src/type/api/config.ts";
import type { ReviewResult } from "@/src/type/review/response.ts";
import type {
    ReviewDetailLimit,
    ReviewInput,
} from "@/src/type/review/source.ts";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type NoulQuestion = {
    type: "noul";
    instructions: string;
    criteria?: { true: string; false: string };
};

type JsonValue =
    | string
    | number
    | boolean
    | null
    | JsonValue[]
    | {
          [key: string]: JsonValue;
      };

export type DecisionInput = {
    state: string | { [key: string]: JsonValue };
    questions: Record<string, NoulQuestion>;
};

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

export type ReviewRequestModifiers = {
    /** Records a planned request as unsent after an earlier batch failed. */
    notSent?: boolean;
    /** Reuses the caller's response checks inside the shared attempt budget. */
    validateResult?: (result: ReviewResult) => void;
    questionOverride?: Record<string, NoulQuestion>;
    /** Source locations of override questions, used to choose their context partitions. */
    questionAnchors?: Record<
        string,
        readonly { path: string; startLine: number; endLine: number }[]
    >;
    detailFocusPolicy?: string;
};

export type ReviewRequestOptions = ReviewClientOptions & {
    input: ReviewInput;
    details?: ReviewDetailLimit;
};

export type ReviewRequestScope = {
    partitioned: boolean;
    /** Set only for a planned context partition whose siblings cover the remaining source bytes. */
    contextPartition?: boolean;
};
