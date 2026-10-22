import { isAbsolute, resolve } from "node:path";
import type { ReviewFileReader } from "@/src/adapters/files/model.ts";
import { captureAbsoluteFileVersion } from "@/src/adapters/snapshot/node-filesystem.ts";
import { hashSnapshotValue } from "@/src/audit/snapshot.ts";
import type {
    ReviewFileIdentity,
    ReviewFileVersionIdentity,
} from "@/src/audit/source-identity.ts";
import { withGitBlobs } from "@/src/git/blobs.ts";
import { runGit } from "@/src/git/repository.ts";

export type ReadDiffOptions = {
    cached?: boolean;
    strictUtf8?: boolean;
    /** Configured file exclusions are exact even across file/directory replacements. */
    exactPaths?: boolean;
};

type GitIndexEntry = {
    mode: string;
    objectId: string;
    stage: number;
    path: string;
};

export type GitIndexSnapshot = {
    entriesByPath: Map<string, GitIndexEntry[]>;
    treeHash: string;
    fileIdentity: ReviewFileVersionIdentity;
};

const parseGitIndexEntry = (record: string): GitIndexEntry => {
    const separator = record.indexOf("\t");
    const [mode, objectId, stageField] = record.slice(0, separator).split(" ");
    const stage = Number(stageField);
    const path = record.slice(separator + 1);
    if (
        separator < 0 ||
        mode === undefined ||
        objectId === undefined ||
        !/^[0-9a-f]+$/.test(objectId) ||
        !Number.isSafeInteger(stage) ||
        stage < 0 ||
        stage > 3 ||
        path.length === 0
    ) {
        throw new Error("Git returned malformed index entries.");
    }
    return { mode, objectId, stage, path };
};

const parseGitIndexEntries = (output: Buffer) => {
    const records = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
        .decode(output)
        .split("\0");
    return (records.at(-1) === "" ? records.slice(0, -1) : records).map(
        parseGitIndexEntry,
    );
};

export const captureGitIndex = (cwd: string) => {
    const output = runGit(["ls-files", "--stage", "-z"], cwd);
    const indexPath = runGit(["rev-parse", "--git-path", "index"], cwd)
        .toString("utf8")
        .trim();
    const absoluteIndexPath = isAbsolute(indexPath)
        ? indexPath
        : resolve(cwd, indexPath);
    return {
        entriesByPath: Map.groupBy(
            parseGitIndexEntries(output),
            (entry) => entry.path,
        ),
        treeHash: hashSnapshotValue(output),
        fileIdentity: captureAbsoluteFileVersion(absoluteIndexPath),
    };
};

export const gitIdentityForPath = (index: GitIndexSnapshot, path: string) => {
    const entries = index.entriesByPath.get(path);
    const entry = entries?.find(({ stage }) => stage === 0) ?? entries?.[0];
    if (entry === undefined) return undefined;
    return {
        kind: "git",
        mode: entry.mode,
        objectId: entry.objectId,
        stage: entries?.length === 1 ? entry.stage : 1,
    } satisfies ReviewFileIdentity;
};

const readIndexBlob = (
    entry: GitIndexEntry,
    readBlob: (objectId: string) => Buffer,
    identity: ReviewFileIdentity,
) => {
    if (entry.mode === "120000") {
        return { kind: "unsupported", reason: "symbolic-link" } as const;
    }
    if (entry.mode !== "100644" && entry.mode !== "100755") {
        return { kind: "unsupported", reason: "not-regular-file" } as const;
    }
    try {
        return {
            kind: "content",
            content: readBlob(entry.objectId),
            identity,
        } as const;
    } catch (error) {
        return {
            kind: "read-error",
            message: error instanceof Error ? error.message : String(error),
        } as const;
    }
};

const readIndexFile = (
    path: string,
    readBlob: (objectId: string) => Buffer,
    index: GitIndexSnapshot,
    expectedIdentity?: ReviewFileIdentity,
) => {
    const entries = index.entriesByPath.get(path) ?? [];
    const entry =
        entries.length === 1 && entries[0]?.stage === 0
            ? entries[0]
            : undefined;
    if (entry === undefined) {
        return {
            kind: "read-error",
            message: "Staged source entry is unavailable.",
        } as const;
    }
    const identity: ReviewFileIdentity = {
        kind: "git",
        mode: entry.mode,
        objectId: entry.objectId,
        stage: entry.stage,
    };
    if (
        expectedIdentity !== undefined &&
        JSON.stringify(expectedIdentity) !== JSON.stringify(identity)
    ) {
        return {
            kind: "read-error",
            message: "Staged source changed while being collected.",
        } as const;
    }
    return readIndexBlob(entry, readBlob, identity);
};

export const indexFileReader = (
    index: GitIndexSnapshot | undefined,
    readBlob?: (objectId: string) => Buffer,
): ReviewFileReader =>
    index === undefined
        ? () => ({
              kind: "read-error",
              message: "Staged source index is unavailable.",
          })
        : (path, cwd, expectedIdentity) =>
              readIndexFile(
                  path,
                  readBlob ?? ((id) => runGit(["cat-file", "blob", id], cwd)),
                  index,
                  expectedIdentity,
              );

/** Reads only selected regular stage-zero entries using the already captured index. */
export const withIndexFileReader = <T>(
    index: GitIndexSnapshot | undefined,
    paths: readonly string[],
    cwd: string,
    consume: (reader: ReviewFileReader) => T,
) => {
    if (index === undefined) return consume(indexFileReader(index));
    const objectIds = paths.flatMap((path) => {
        const entries = index.entriesByPath.get(path);
        const entry = entries?.length === 1 ? entries[0] : undefined;
        return entry?.stage === 0 &&
            (entry.mode === "100644" || entry.mode === "100755")
            ? [entry.objectId]
            : [];
    });
    return withGitBlobs(objectIds, cwd, (readBlob) =>
        consume(indexFileReader(index, readBlob)),
    );
};

export const readDiff = (
    cwd: string,
    paths: readonly string[],
    ignoredPaths: readonly string[],
    options: ReadDiffOptions = {},
) => {
    if (paths.length === 0) return "";

    // Git's literal exclusions also match descendants; bound the diff to allowed
    // targets before omitting an exclusion that would shadow an allowed child.
    const excluded = options.exactPaths
        ? ignoredPaths.filter(
              (ignored) =>
                  !paths.some((path) => path.startsWith(`${ignored}/`)),
          )
        : ignoredPaths;
    const output = runGit(
        [
            // Gitが無関係なファイルの内容を読んでインデックスを更新するのを防ぎます。
            "-c",
            "diff.autoRefreshIndex=false",
            "diff",
            ...(options.strictUtf8 ? ["--no-ext-diff", "--no-textconv"] : []),
            ...(options.cached ? ["--cached"] : []),
            // 名前変更やコピーの類似度を判定する際も、除外したファイルは読みません。
            ...(ignoredPaths.length > 0 ? ["--no-renames"] : []),
            "--",
            ...(options.exactPaths
                ? paths.map((path) => `:(top,literal)${path}`)
                : []),
            ...excluded.map((path) => `:(top,exclude,literal)${path}`),
        ],
        cwd,
    );

    return options.strictUtf8
        ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
              output,
          )
        : output.toString("utf8");
};

/** Whether Git configures an external diff command; an unset key exits with status 1. */
const hasConfiguredExternalDiff = (cwd: string) => {
    try {
        return runGit(["config", "--get", "diff.external"], cwd).length > 0;
    } catch (error) {
        if (error instanceof Error && "status" in error && error.status === 1)
            return false;
        throw error;
    }
};

/** Paths whose `diff` attribute names a driver, read from `check-attr -z` triples. */
const pathsWithNamedDiffDriver = (output: Buffer) => {
    const fields = output.toString("utf8").split("\0");
    return Array.from(
        { length: Math.floor(fields.length / 3) },
        (_, record) => ({
            path: fields[record * 3],
            driver: fields[record * 3 + 2],
        }),
    ).flatMap(({ path, driver }) =>
        // A named driver may transform lines or replace the diff entirely. Its
        // unified-diff syntax alone cannot prove a mapping back to source lines.
        path !== undefined &&
        driver !== "unspecified" &&
        driver !== "set" &&
        driver !== "unset"
            ? [path]
            : [],
    );
};

export const collectUnanchoredDiffPaths = (
    cwd: string,
    paths: readonly string[],
    externalDiff: string | undefined,
) => {
    if (paths.length === 0) return [];
    if (externalDiff !== undefined || hasConfiguredExternalDiff(cwd))
        return [...paths];
    return pathsWithNamedDiffDriver(
        runGit(
            ["check-attr", "-z", "--stdin", "diff"],
            cwd,
            Buffer.from(`${paths.join("\0")}\0`),
        ),
    );
};
