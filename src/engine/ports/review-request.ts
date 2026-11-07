import type { ReviewResult } from "@/src/audit/evaluation-result.ts";
import type { ReviewInput } from "@/src/audit/input.ts";
import type { NoulQuestion } from "@/src/audit/questions.ts";
import type { ReviewRequestScope } from "@/src/audit/request-scope.ts";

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

/** An audit request independent of provider selection, transport and presentation. */
export type ReviewRequest = (
    input: ReviewInput,
    scope: ReviewRequestScope,
    modifiers?: ReviewRequestModifiers,
) => Promise<ReviewResult>;
