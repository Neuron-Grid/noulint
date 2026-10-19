import { resolveGitRoot } from "@/src/git/repository.ts";
import { canonicalJson } from "@/src/review/audit/value.ts";
import {
    buildSourceContext,
    collectReviewableFiles,
    readWorkingTreeFile,
} from "@/src/review/files.ts";
import { isGeneratedPath, isSensitivePath } from "@/src/review/path-policy.ts";
import {
    createReviewSourceSnapshot,
    freezeReviewInput,
    hashSnapshotValue,
} from "@/src/review/snapshot.ts";
import {
    assertIndexUnchanged,
    assertSourcesUnchanged,
    type CollectionPass,
    closeCollectionPass,
    openCollectionPass,
    type SourceStrategy,
    withoutIgnored,
} from "@/src/review/source/collection-pass.ts";
import { snapshotExclusions } from "@/src/review/source/exclusions.ts";
import {
    captureGitIndex,
    collectUnanchoredDiffPaths,
    withIndexFileReader,
} from "@/src/review/source/git.ts";
import {
    directoriesFor,
    identityCaptureFor,
} from "@/src/review/source/path-states.ts";
import { sourceStrategies } from "@/src/review/source/strategies.ts";
import type { SourcePaths } from "@/src/type/git.ts";
import type { ReviewFileReader } from "@/src/type/review/files.ts";
import type {
    ReviewInput,
    ReviewInputCollectionOptions,
    ReviewSourceName,
} from "@/src/type/review/source.ts";

export { resolveGitRoot } from "@/src/git/repository.ts";
export { assertReviewSnapshotUnchanged } from "@/src/review/snapshot.ts";
export type {
    ReviewFileContext,
    ReviewInput,
    ReviewLabels,
    ReviewSnapshotExclusion,
    ReviewSourceName,
    ReviewSourceSnapshot,
    SkippedReviewFile,
} from "@/src/type/review/source.ts";

type ReviewableFiles = ReturnType<typeof collectReviewableFiles>;

type SourceCollectionRequest = Readonly<{
    root: string;
    source: ReviewSourceName;
    options: ReviewInputCollectionOptions;
}>;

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

/** Reuses policy bytes only within a collection that will recheck the index or filesystem. */
const withConfigurationFile = (
    readFile: ReviewFileReader,
    cached: CollectionPass["configuration"],
) => {
    const read: ReviewFileReader = (path, cwd, expectedIdentity) => {
        if (cached === undefined || path !== cached.configuration.path)
            return readFile(path, cwd, expectedIdentity);
        if (
            expectedIdentity !== undefined &&
            canonicalJson(expectedIdentity) !==
                canonicalJson(cached.file.identity)
        ) {
            return {
                kind: "read-error",
                message: "Source changed while being collected.",
            };
        }
        return cached.file;
    };
    return read;
};

/** Reads context files from the index or working tree, binding identities when required. */
const readReviewableFiles = (
    request: SourceCollectionRequest,
    contextPaths: readonly string[],
    pass: CollectionPass,
) => {
    const { root, source, options } = request;
    const captureIdentity =
        options.completeContext === true || source === "staged"
            ? identityCaptureFor(source, pass.index, pass.pathStates)
            : undefined;
    const cached =
        options.completeContext === true || source === "staged"
            ? pass.configuration
            : undefined;
    const collect = (readFile: ReviewFileReader) =>
        collectReviewableFiles(contextPaths, root, {
            readFile: withConfigurationFile(readFile, cached),
            isGeneratedPath,
            isSensitivePath,
            ...(captureIdentity === undefined ? {} : { captureIdentity }),
        });
    return source === "staged"
        ? withIndexFileReader(
              pass.index,
              contextPaths.filter(
                  (path) =>
                      !isSensitivePath(path) &&
                      !isGeneratedPath(path) &&
                      path !== cached?.configuration.path,
              ),
              root,
              collect,
          )
        : collect(readWorkingTreeFile);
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
        files: reviewable.files.map((file) => ({
            path: file.path,
            contentHash: hashSnapshotValue(file.content),
            ...(file.identity === undefined ? {} : { identity: file.identity }),
        })),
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
) => {
    const { root, source, options } = request;
    const completeContext = options.completeContext === true;
    const { changedPaths, contextPaths } = reviewTargetPaths(
        source,
        pass.inventory.paths,
    );
    const reviewable = readReviewableFiles(request, contextPaths, pass);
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
    completeContext: boolean,
): ReviewInput => ({
    source,
    labels: strategy.labels,
    changedPaths: observed.changedPaths,
    reviewablePaths: observed.reviewable.files.map((file) => file.path),
    diff: observed.diff,
    ...observed.locationMetadata,
    sourceContext: buildSourceContext(
        observed.reviewable.files,
        completeContext ? null : strategy.sourceContextLimits,
        { strictUtf8: completeContext },
    ),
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
    const before = openCollectionPass(root, source, strategy, completeContext);
    const observed = observeReviewTarget(
        { root, source, options },
        strategy,
        before,
    );
    const input = reviewInputFrom(source, strategy, observed, completeContext);
    if (!completeContext) {
        if (before.index !== undefined)
            assertIndexUnchanged(before.index, captureGitIndex(root));
        return input;
    }
    assertSourcesUnchanged(
        { pass: before, diff: input.diff },
        closeCollectionPass(
            root,
            source,
            strategy,
            before.inventory.exclusionConfig,
        ),
    );
    return freezeReviewInput({
        ...input,
        snapshot: snapshotFor(input, before, observed.reviewable),
    });
};

export const collectGitDiffReviewInput = (cwd: string): ReviewInput =>
    collectReviewInput(cwd, "diff");

export const collectProjectReviewInput = (cwd: string): ReviewInput =>
    collectReviewInput(cwd, "project");
