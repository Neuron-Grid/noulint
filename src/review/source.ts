import { resolveGitRoot } from "@/src/git/repository.ts";
import {
    buildSourceContext,
    collectReviewableFiles,
    readWorkingTreeFile,
} from "@/src/review/files.ts";
import { isGeneratedPath, isSensitivePath } from "@/src/review/path-policy.ts";
import { captureRootDirectoryIdentity } from "@/src/review/snapshot/filesystem.ts";
import {
    createReviewSourceSnapshot,
    freezeReviewInput,
    hashSnapshotValue,
} from "@/src/review/snapshot.ts";
import {
    captureGitIndex,
    collectUnanchoredDiffPaths,
    indexFileReader,
} from "@/src/review/source/git.ts";
import {
    assertCollectionStable,
    collectionState,
    directoriesFor,
    identityCaptureFor,
    inventoryFor,
    pathStatesFor,
    snapshotExclusions,
    sourceStrategies,
} from "@/src/review/source/inventory.ts";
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

/** Collects one input snapshot; complete context also records immutable source metadata. */
export const collectReviewInput = (
    cwd: string,
    source: ReviewSourceName,
    options: ReviewInputCollectionOptions = {},
) => {
    const root = resolveGitRoot(cwd);
    const strategy = sourceStrategies[source];
    const completeContext = options.completeContext === true;
    const rootIdentityBefore =
        completeContext && source !== "staged"
            ? captureRootDirectoryIdentity(root)
            : undefined;
    const indexBefore =
        source === "project" ? undefined : captureGitIndex(root);
    const inventoryBefore = inventoryFor(root, strategy, completeContext);
    const expectedSources = inventoryBefore.expectedSources;
    const pathStatesBefore = pathStatesFor(
        root,
        expectedSources,
        source,
        indexBefore,
    );
    const paths = inventoryBefore.paths;
    const ignoredPaths = new Set(paths.ignoredPaths);
    const changedPaths = paths.changedPaths.filter(
        (path) => !ignoredPaths.has(path),
    );
    if (source !== "project" && changedPaths.some(isSensitivePath)) {
        throw new Error(
            "Sensitive paths are present in the review diff; no source was sent. Remove them from the diff or explicitly exclude them with Git ignore rules.",
        );
    }
    const contextPaths = paths.contextPaths.filter(
        (path) => !ignoredPaths.has(path),
    );
    const readFile =
        source === "staged"
            ? indexFileReader(indexBefore)
            : readWorkingTreeFile;
    const captureIdentity =
        completeContext || source === "staged"
            ? identityCaptureFor(source, indexBefore, pathStatesBefore)
            : undefined;
    const reviewable = collectReviewableFiles(contextPaths, root, {
        readFile,
        isGeneratedPath,
        isSensitivePath,
        ...(captureIdentity === undefined ? {} : { captureIdentity }),
    });

    const strictUtf8 = completeContext;
    const captureDiffLocations =
        source !== "project" &&
        options.details !== undefined &&
        options.details !== 0;
    const locationMetadata = captureDiffLocations
        ? {
              unanchoredDiffPaths: strictUtf8
                  ? []
                  : collectUnanchoredDiffPaths(
                        root,
                        changedPaths,
                        process.env["GIT_EXTERNAL_DIFF"],
                    ),
          }
        : {};

    const input: ReviewInput = {
        source,
        labels: strategy.labels,
        changedPaths,
        reviewablePaths: reviewable.files.map((file) => file.path),
        diff: strategy.readDiff(root, changedPaths, paths.ignoredPaths, {
            strictUtf8,
        }),
        ...locationMetadata,
        sourceContext: buildSourceContext(
            reviewable.files,
            completeContext ? null : strategy.sourceContextLimits,
            { strictUtf8 },
        ),
        skippedSensitive: reviewable.skippedSensitive,
        skippedGenerated: reviewable.skippedGenerated,
        skippedUnsupported: reviewable.skippedUnsupported,
    };

    if (!completeContext) {
        if (indexBefore !== undefined) {
            const indexAfter = captureGitIndex(root);
            assertCollectionStable(
                {
                    treeHash: indexBefore.treeHash,
                    fileIdentity: indexBefore.fileIdentity,
                },
                {
                    treeHash: indexAfter.treeHash,
                    fileIdentity: indexAfter.fileIdentity,
                },
            );
        }
        return input;
    }

    const inventoryAfter = inventoryFor(root, strategy, true);
    const indexAfter = source === "project" ? undefined : captureGitIndex(root);
    const pathStatesAfter = pathStatesFor(
        root,
        inventoryAfter.expectedSources,
        source,
        indexAfter,
    );
    const rootIdentityAfter =
        source === "staged" ? undefined : captureRootDirectoryIdentity(root);
    const ignoredAfter = new Set(inventoryAfter.paths.ignoredPaths);
    const changedPathsAfter = inventoryAfter.paths.changedPaths.filter(
        (path) => !ignoredAfter.has(path),
    );
    const diffAfter = strategy.readDiff(
        root,
        changedPathsAfter,
        inventoryAfter.paths.ignoredPaths,
        { strictUtf8: true },
    );
    assertCollectionStable(
        collectionState(
            inventoryBefore,
            pathStatesBefore,
            indexBefore,
            rootIdentityBefore,
        ),
        collectionState(
            inventoryAfter,
            pathStatesAfter,
            indexAfter,
            rootIdentityAfter,
        ),
    );
    if (input.diff !== diffAfter) {
        throw new Error(
            "Source diff changed while the review snapshot was being collected.",
        );
    }

    const exclusions = snapshotExclusions(
        source,
        inventoryBefore,
        reviewable,
        pathStatesBefore,
    );
    const files = reviewable.files.map((file) => ({
        path: file.path,
        contentHash: hashSnapshotValue(file.content),
        ...(file.identity === undefined ? {} : { identity: file.identity }),
    }));
    const snapshot = createReviewSourceSnapshot(input, {
        expectedSources,
        files,
        exclusions,
        directories: directoriesFor(
            source,
            pathStatesBefore,
            rootIdentityBefore,
        ),
        ...(indexBefore === undefined
            ? {}
            : {
                  indexTreeHash: indexBefore.treeHash,
                  indexFileIdentity: indexBefore.fileIdentity,
              }),
    });
    return freezeReviewInput({ ...input, snapshot });
};

export const collectGitDiffReviewInput = (cwd: string): ReviewInput =>
    collectReviewInput(cwd, "diff");

export const collectProjectReviewInput = (cwd: string): ReviewInput =>
    collectReviewInput(cwd, "project");
