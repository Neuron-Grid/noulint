import { capturePathIdentity } from "@/src/review/snapshot/node-filesystem.ts";
import { UnsupportedPathAncestorError } from "@/src/review/snapshot/policy.ts";
import {
    type GitIndexSnapshot,
    gitIdentityForPath,
} from "@/src/review/source/git.ts";
import type {
    ReviewDirectoryIdentity,
    ReviewFileIdentity,
    ReviewFileIdentityCapture,
} from "@/src/type/review/files.ts";
import type { ReviewSourceName } from "@/src/type/review/source.ts";

export type PathState = {
    path: string;
    identity?: ReviewFileIdentity;
    problem?: "missing" | "unsafe" | "unavailable";
};

/** Classifies why a working-tree path identity could not be captured. */
const pathProblemFor = (error: unknown): NonNullable<PathState["problem"]> => {
    const code =
        error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "ENOENT" || code === "ENOTDIR") return "missing";
    if (error instanceof UnsupportedPathAncestorError) return "unsafe";
    return "unavailable";
};

const pathStateFor = (
    root: string,
    path: string,
    source: ReviewSourceName,
    index: GitIndexSnapshot | undefined,
): PathState => {
    if (source === "staged") {
        const identity =
            index === undefined ? undefined : gitIdentityForPath(index, path);
        return identity === undefined
            ? { path, problem: "missing" }
            : { path, identity };
    }
    try {
        return { path, identity: capturePathIdentity(root, path) };
    } catch (error) {
        return { path, problem: pathProblemFor(error) };
    }
};

export const pathStatesFor = (
    root: string,
    paths: readonly string[],
    source: ReviewSourceName,
    index: GitIndexSnapshot | undefined,
) => paths.toSorted().map((path) => pathStateFor(root, path, source, index));

export const stateIdentity = (states: readonly PathState[], path: string) =>
    states.find((state) => state.path === path)?.identity;

/** Captures each path's pre-read identity from the index or the recorded path states. */
export const identityCaptureFor = (
    source: ReviewSourceName,
    index: GitIndexSnapshot | undefined,
    states: readonly PathState[],
) => {
    const statesByPath = new Map<string, PathState>();
    for (const state of states) {
        if (!statesByPath.has(state.path)) {
            statesByPath.set(state.path, state);
        }
    }
    return (path: string): ReviewFileIdentityCapture => {
        if (source === "staged") {
            return {
                kind: "captured",
                identity:
                    index === undefined
                        ? undefined
                        : gitIdentityForPath(index, path),
            };
        }
        const state = statesByPath.get(path);
        if (state?.problem === "unsafe" || state?.problem === "unavailable") {
            return {
                kind: "failed",
                message: "Source path identity could not be captured.",
            };
        }
        return { kind: "captured", identity: state?.identity };
    };
};

/** The root and every captured ancestor directory, keyed by path in first-seen order. */
export const directoriesFor = (
    source: ReviewSourceName,
    states: readonly PathState[],
    rootIdentity: ReviewDirectoryIdentity | undefined,
): ReviewDirectoryIdentity[] => {
    if (source === "staged" || rootIdentity === undefined) return [];
    const ancestors = states.flatMap((state) =>
        state.identity?.kind === "filesystem" ? state.identity.ancestors : [],
    );
    return [
        ...new Map(
            [rootIdentity, ...ancestors].map((directory) => [
                directory.path,
                directory,
            ]),
        ).values(),
    ];
};
