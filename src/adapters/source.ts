import {
    assertIndexUnchanged,
    assertSourcesUnchanged,
    type CollectionPass,
    closeCollectionPass,
    openCollectionPass,
    type SourceStrategy,
    withoutIgnored,
} from "@/src/adapters/source/collection-pass.ts";
import { snapshotExclusions } from "@/src/adapters/source/exclusions.ts";
import {
    type PreparedReviewableFiles,
    prepareReviewableFiles,
    readReviewableFiles,
    type SourceCollectionRequest,
} from "@/src/adapters/source/files.ts";
import {
    captureGitIndex,
    collectUnanchoredDiffPaths,
} from "@/src/adapters/source/git.ts";
import type { ReviewInputCollectionOptions } from "@/src/adapters/source/options.ts";
import { readReviewableFilesParallel } from "@/src/adapters/source/parallel.ts";
import { directoriesFor } from "@/src/adapters/source/path-states.ts";
import { sourceStrategies } from "@/src/adapters/source/strategies.ts";
import type { ReviewInput, ReviewSourceName } from "@/src/audit/input.ts";
import { isSensitivePath } from "@/src/audit/path-policy.ts";
import {
    createReviewSourceSnapshot,
    freezeReviewInput,
} from "@/src/audit/snapshot.ts";
import type { SourcePaths } from "@/src/git/model.ts";
import { resolveGitRoot } from "@/src/git/repository.ts";

export type {
    ReviewFileContext,
    ReviewInput,
    ReviewLabels,
    ReviewSnapshotExclusion,
    ReviewSourceName,
    ReviewSourceSnapshot,
    SkippedReviewFile,
} from "@/src/audit/input.ts";
export { assertReviewSnapshotUnchanged } from "@/src/audit/snapshot.ts";
export { resolveGitRoot } from "@/src/git/repository.ts";

type ReviewableFiles = PreparedReviewableFiles;

/** Selects review paths and rejects sensitive diff paths before any content is read. */
const reviewTargetPaths = (source: ReviewSourceName, paths: SourcePaths) => {
    const changedPaths = withoutIgnored(paths.changedPaths, paths.ignoredPaths);
    if (source !== "project" && changedPaths.some(isSensitivePath)) {
        throw new Error(
            "Sensitive paths are present in the review diff; no source was sent. Remove them from the diff or explicitly exclude them with Git ignore rules.",
        );
    }
    return {
        changedPaths,
        contextPaths: withoutIgnored(paths.contextPaths, paths.ignoredPaths),
    };
};

/** Records which diff paths cannot be mapped to source lines; complete context uses Git's built-in diff. */
const locationMetadataFor = (
    root: string,
    source: ReviewSourceName,
    changedPaths: readonly string[],
    options: ReviewInputCollectionOptions,
) => {
    const captureDiffLocations =
        source !== "project" &&
        options.details !== undefined &&
        options.details !== 0;
    if (!captureDiffLocations) return {};
    return {
        unanchoredDiffPaths:
            options.completeContext === true
                ? []
                : collectUnanchoredDiffPaths(
                      root,
                      changedPaths,
                      options.gitExternalDiff,
                  ),
    };
};

/** Builds immutable source evidence from the opening pass and the files it read. */
const snapshotFor = (
    input: ReviewInput,
    pass: CollectionPass,
    reviewable: ReviewableFiles,
) =>
    createReviewSourceSnapshot(input, {
        expectedSources: pass.inventory.expectedSources,
        exclusions: snapshotExclusions(
            input.source,
            pass.inventory,
            reviewable,
            pass.pathStates,
        ),
        files: reviewable.files.map((file) => {
            if (file.contentHash === undefined)
                throw new Error(
                    "Source snapshot is missing a file content hash.",
                );
            return { ...file, contentHash: file.contentHash };
        }),
        directories: directoriesFor(
            input.source,
            pass.pathStates,
            pass.rootIdentity,
        ),
        ...(pass.inventory.exclusionConfig === undefined
            ? {}
            : { exclusionConfig: pass.inventory.exclusionConfig }),
        ...(pass.index === undefined
            ? {}
            : {
                  indexTreeHash: pass.index.treeHash,
                  indexFileIdentity: pass.index.fileIdentity,
              }),
    });

/** Reads one pass's review target: context files, diff provenance, and the diff text. */
const observeReviewTarget = (
    request: SourceCollectionRequest,
    strategy: SourceStrategy,
    pass: CollectionPass,
    reviewable: PreparedReviewableFiles,
) => {
    const { root, source, options } = request;
    const completeContext = options.completeContext === true;
    const { changedPaths } = reviewTargetPaths(source, pass.inventory.paths);
    const locationMetadata = locationMetadataFor(
        root,
        source,
        changedPaths,
        options,
    );
    const diff = strategy.readDiff(
        root,
        changedPaths,
        pass.inventory.paths.ignoredPaths,
        {
            strictUtf8: completeContext,
            ...((pass.inventory.configuredExclusions?.length ?? 0) > 0
                ? { exactPaths: true }
                : {}),
        },
    );
    return {
        changedPaths,
        reviewable,
        locationMetadata,
        diff,
        ...(pass.inventory.configuredExclusions === undefined
            ? {}
            : { configuredExclusions: pass.inventory.configuredExclusions }),
    };
};

/** Assembles provider-neutral review input from an observed target without further I/O. */
const reviewInputFrom = (
    source: ReviewSourceName,
    strategy: SourceStrategy,
    observed: ReturnType<typeof observeReviewTarget>,
): ReviewInput => ({
    source,
    labels: { ...strategy.labels },
    changedPaths: observed.changedPaths,
    reviewablePaths: observed.reviewable.files.map((file) => file.path),
    diff: observed.diff,
    ...observed.locationMetadata,
    sourceContext: observed.reviewable.sourceContext,
    skippedSensitive: observed.reviewable.skippedSensitive,
    skippedGenerated: observed.reviewable.skippedGenerated,
    skippedUnsupported: observed.reviewable.skippedUnsupported,
    ...(observed.configuredExclusions === undefined
        ? {}
        : { configuredExclusions: observed.configuredExclusions }),
});

/**
 * Collects one input snapshot. Complete context brackets every read with a second
 * pass and attaches immutable source metadata; any observed change is rejected.
 */
export const collectReviewInput = (
    cwd: string,
    source: ReviewSourceName,
    options: ReviewInputCollectionOptions = {},
) => {
    const root = resolveGitRoot(cwd);
    const strategy = sourceStrategies[source];
    const completeContext = options.completeContext === true;
    const before = openCollectionPass({
        root,
        source,
        strategy,
        completeContext,
        options,
    });
    const request = { root, source, options };
    const { contextPaths } = reviewTargetPaths(source, before.inventory.paths);
    const reviewable = prepareReviewableFiles(
        readReviewableFiles(request, contextPaths, before),
        request,
    );
    const observed = observeReviewTarget(request, strategy, before, reviewable);
    return finishCollection(
        { root, source, options },
        strategy,
        before,
        observed,
    );
};

const finishCollection = (
    { root, source, options }: SourceCollectionRequest,
    strategy: SourceStrategy,
    before: CollectionPass,
    observed: ReturnType<typeof observeReviewTarget>,
) => {
    const completeContext = options.completeContext === true;
    const input = reviewInputFrom(source, strategy, observed);
    if (!completeContext) {
        if (before.index !== undefined)
            assertIndexUnchanged(before.index, captureGitIndex(root));
        return input;
    }
    assertSourcesUnchanged(
        { pass: before, diff: input.diff },
        closeCollectionPass({
            root,
            source,
            strategy,
            previousConfiguration: before.inventory.exclusionConfig,
            options,
        }),
    );
    options.assertExclusionOverrideUnchanged?.();
    return freezeReviewInput({
        ...input,
        snapshot: snapshotFor(input, before, observed.reviewable),
    });
};

/** Internal collection receives a fixed CPU budget; synchronous public APIs remain available. */
export const collectReviewInputAsync = async (
    cwd: string,
    source: ReviewSourceName,
    options: ReviewInputCollectionOptions,
    sourceCpuBudget: number,
) => {
    if (options.completeContext !== true || source === "staged")
        return collectReviewInput(cwd, source, options);
    const root = resolveGitRoot(cwd);
    const strategy = sourceStrategies[source];
    const before = openCollectionPass({
        root,
        source,
        strategy,
        completeContext: true,
        options,
    });
    const request = { root, source, options };
    const { contextPaths } = reviewTargetPaths(source, before.inventory.paths);
    const reviewable = await readReviewableFilesParallel(
        request,
        contextPaths,
        before,
        sourceCpuBudget,
    );
    return finishCollection(
        request,
        strategy,
        before,
        observeReviewTarget(request, strategy, before, reviewable),
    );
};

export const collectGitDiffReviewInput = (cwd: string): ReviewInput =>
    collectReviewInput(cwd, "diff");

export const collectProjectReviewInput = (cwd: string): ReviewInput =>
    collectReviewInput(cwd, "project");
