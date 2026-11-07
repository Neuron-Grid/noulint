import { createMecePlan } from "@/src/audit/mece.ts";
import { cloneAndFreezeSystemOneValue } from "@/src/audit/system-one/foundation.ts";
import type { SystemOneProviderModelBinding } from "@/src/audit/system-one/model.ts";
import {
    MeceExecutionError,
    MeceFinalizationError,
} from "@/src/engine/errors.ts";
import { executePlan } from "@/src/engine/execute.ts";
import { completeAuditResult } from "@/src/engine/finalize.ts";
import type {
    ReviewRequest,
    ReviewRequestModifiers,
} from "@/src/engine/ports/review-request.ts";
import type { SystemOneProvider } from "@/src/engine/ports/system-one.ts";

const planOptionsFor = (
    experimentalOptIn: boolean | undefined,
    modifiers: ReviewRequestModifiers | undefined,
) => ({
    ...(modifiers?.questionOverride === undefined
        ? {}
        : { questions: modifiers.questionOverride }),
    ...(modifiers?.questionAnchors === undefined
        ? {}
        : { questionAnchors: modifiers.questionAnchors }),
    ...(modifiers?.detailFocusPolicy === undefined
        ? {}
        : { detailFocusPolicy: modifiers.detailFocusPolicy }),
    ...(experimentalOptIn === undefined ? {} : { experimentalOptIn }),
});

/** Creates an audit request from an explicit canonical provider and immutable binding. */
export const createAuditRequest = (selection: {
    binding: SystemOneProviderModelBinding;
    provider: Pick<SystemOneProvider, "evaluate"> & Partial<SystemOneProvider>;
    experimentalOptIn?: boolean;
}) => {
    const binding = cloneAndFreezeSystemOneValue(selection.binding);
    const { provider, experimentalOptIn } = selection;
    const request: ReviewRequest = async (input, scope, modifiers) => {
        if (scope.partitioned) {
            throw new Error(
                "Audit scope cannot be narrowed by implicit project partitioning.",
            );
        }
        const plan = createMecePlan(
            input,
            binding,
            planOptionsFor(experimentalOptIn, modifiers),
        );
        const execution = await executePlan(plan, provider, modifiers);
        try {
            return completeAuditResult(plan, execution);
        } catch (error) {
            if (error instanceof MeceExecutionError) throw error;
            throw new MeceFinalizationError(execution.attempts);
        }
    };
    return request;
};
