import type { Fetch, NoulQuestion } from "@typesafe-ai/sdk";
import type {
    ReviewDetailLimit,
    ReviewInput,
} from "@/src/type/review/source.ts";

export type ReviewClientOptions = {
    apiKey: string;
    apiUrl?: string;
    fetch?: Fetch;
};

export type ReviewRequestModifiers = {
    questionOverride?: Record<string, NoulQuestion>;
    detailFocusPolicy?: string;
};

export type ReviewRequestOptions = ReviewClientOptions & {
    input: ReviewInput;
    details?: ReviewDetailLimit;
};

export type ReviewRequestScope = { partitioned: boolean };
