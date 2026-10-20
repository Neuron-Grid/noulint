import { canonicalJson } from "@/src/review/audit/value.ts";
import {
    buildSourceContext,
    collectReviewableFiles,
    readWorkingTreeFile,
} from "@/src/review/files.ts";
import { isGeneratedPath, isSensitivePath } from "@/src/review/path-policy.ts";
import { hashSnapshotValue } from "@/src/review/snapshot.ts";
import type { CollectionPass } from "@/src/review/source/collection-pass.ts";
import { withIndexFileReader } from "@/src/review/source/git.ts";
import { identityCaptureFor } from "@/src/review/source/path-states.ts";
import { sourceStrategies } from "@/src/review/source/strategies.ts";
import type { ReviewFileReader } from "@/src/type/review/files.ts";
import type {
    ReviewInputCollectionOptions,
    ReviewSourceName,
} from "@/src/type/review/source.ts";

export type SourceCollectionRequest = Readonly<{
    root: string;
    source: ReviewSourceName;
    options: ReviewInputCollectionOptions;
}>;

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
export const readReviewableFiles = (
    request: SourceCollectionRequest,
    contextPaths: readonly string[],
    pass: Pick<CollectionPass, "index" | "pathStates" | "configuration">,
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

/** Keeps raw bytes inside the batch; only snapshot metadata and decoded text leave it. */
export const prepareReviewableFiles = (
    reviewable: ReturnType<typeof collectReviewableFiles>,
    request: SourceCollectionRequest,
) => ({
    ...reviewable,
    files: reviewable.files.map(({ path, content, ...identity }) => ({
        path,
        ...(request.options.completeContext === true
            ? { contentHash: hashSnapshotValue(content) }
            : {}),
        ...identity,
    })),
    sourceContext: buildSourceContext(
        reviewable.files,
        request.options.completeContext === true
            ? null
            : sourceStrategies[request.source].sourceContextLimits,
        { strictUtf8: request.options.completeContext === true },
    ),
});

export type PreparedReviewableFiles = ReturnType<typeof prepareReviewableFiles>;
