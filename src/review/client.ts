import type { ReviewClientOptions } from "@/src/adapters/providers/options.ts";
import { resolveSystemOneSelection } from "@/src/adapters/providers/registry.ts";
import { createAuditRequest } from "@/src/engine/request.ts";

export type { ReviewClientOptions } from "@/src/adapters/providers/options.ts";
export {
    MeceExecutionError,
    MeceFinalizationError,
} from "@/src/engine/errors.ts";

/** Fixes provider selection and opt-in, then creates the provider-independent audit request. */
export const createReviewRequest = (options: ReviewClientOptions) =>
    createAuditRequest({
        ...resolveSystemOneSelection(options),
        ...(options.experimentalOptIn === undefined
            ? {}
            : { experimentalOptIn: options.experimentalOptIn }),
    });
