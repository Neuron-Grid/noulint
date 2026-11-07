import type { ReviewInputCollectionOptions } from "@/src/adapters/source/options.ts";
import {
    collectReviewInput,
    collectReviewInputAsync,
} from "@/src/adapters/source.ts";
import type { ReviewInput, ReviewSourceName } from "@/src/audit/input.ts";
import { assertReviewSnapshotUnchanged } from "@/src/audit/snapshot.ts";

/** Collects the complete audit snapshot and its sync/async integrity gates. */
export const collectAuditSnapshot = async (
    repositoryRoot: string,
    source: ReviewSourceName,
    options: ReviewInputCollectionOptions,
    sourceCpuBudget: number,
) => {
    const input = await collectReviewInputAsync(
        repositoryRoot,
        source,
        options,
        sourceCpuBudget,
    );
    if (input.skippedUnsupported.length > 0) {
        throw new Error(
            "Audit snapshot failed: unsupported or unreadable source files were skipped.",
        );
    }
    return {
        input,
        assertUnchangedSync: () =>
            assertReviewSnapshotUnchanged(
                input,
                collectReviewInput(repositoryRoot, source, options),
            ),
        assertUnchanged: async () =>
            assertReviewSnapshotUnchanged(
                input,
                await collectReviewInputAsync(
                    repositoryRoot,
                    source,
                    options,
                    sourceCpuBudget,
                ),
            ),
    } satisfies {
        input: ReviewInput;
        assertUnchangedSync: () => void;
        assertUnchanged: () => Promise<void>;
    };
};
