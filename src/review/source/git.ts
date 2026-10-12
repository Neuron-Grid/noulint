import { isAbsolute, resolve } from "node:path";

import { runGit } from "@/src/git/repository.ts";
import { captureAbsoluteFileVersion } from "@/src/review/snapshot/filesystem.ts";
import { hashSnapshotValue } from "@/src/review/snapshot.ts";
import type {
    ReviewFileIdentity,
    ReviewFileReader,
    ReviewFileVersionIdentity,
} from "@/src/type/review/files.ts";

export type ReadDiffOptions = {
    cached?: boolean;
    strictUtf8?: boolean;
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

const parseGitIndexEntries = (output: Buffer) => {
    const records = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
        .decode(output)
        .split("\0");
    if (records.at(-1) === "") {
        records.pop();
    }

    const entries: GitIndexEntry[] = [];
    for (const record of records) {
        const separator = record.indexOf("\t");
        const fields = record.slice(0, separator).split(" ");
        const path = record.slice(separator + 1);
        const mode = fields[0];
        const objectId = fields[1];
        const stage = Number(fields[2]);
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
        entries.push({ mode, objectId, stage, path });
    }
    return entries;
};

export const captureGitIndex = (cwd: string) => {
    const output = runGit(["ls-files", "--stage", "-z"], cwd);
    const indexPath = runGit(["rev-parse", "--git-path", "index"], cwd)
        .toString("utf8")
        .trim();
    const absoluteIndexPath = isAbsolute(indexPath)
        ? indexPath
        : resolve(cwd, indexPath);
    const entriesByPath = new Map<string, GitIndexEntry[]>();
    for (const entry of parseGitIndexEntries(output)) {
        const entries = entriesByPath.get(entry.path) ?? [];
        entries.push(entry);
        entriesByPath.set(entry.path, entries);
    }
    return {
        entriesByPath,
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

const readIndexFile = (
    path: string,
    cwd: string,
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
    if (entry.mode === "120000") {
        return { kind: "unsupported", reason: "symbolic-link" } as const;
    }
    if (entry.mode !== "100644" && entry.mode !== "100755") {
        return { kind: "unsupported", reason: "not-regular-file" } as const;
    }
    try {
        return {
            kind: "content",
            content: runGit(["cat-file", "blob", entry.objectId], cwd),
            identity,
        } as const;
    } catch (error) {
        return {
            kind: "read-error",
            message: error instanceof Error ? error.message : String(error),
        } as const;
    }
};

export const indexFileReader = (
    index: GitIndexSnapshot | undefined,
): ReviewFileReader =>
    index === undefined
        ? () => ({
              kind: "read-error",
              message: "Staged source index is unavailable.",
          })
        : (path, cwd, expectedIdentity) =>
              readIndexFile(path, cwd, index, expectedIdentity);

export const readDiff = (
    cwd: string,
    paths: readonly string[],
    ignoredPaths: readonly string[],
    options: ReadDiffOptions = {},
) => {
    if (paths.length === 0) return "";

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
            ...ignoredPaths.map((path) => `:(top,exclude,literal)${path}`),
        ],
        cwd,
    );

    return options.strictUtf8
        ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
              output,
          )
        : output.toString("utf8");
};

export const collectUnanchoredDiffPaths = (
    cwd: string,
    paths: readonly string[],
    externalDiff: string | undefined,
) => {
    if (paths.length === 0) return [];

    if (externalDiff !== undefined) return [...paths];
    try {
        if (runGit(["config", "--get", "diff.external"], cwd).length > 0) {
            return [...paths];
        }
    } catch (error) {
        if (
            !(error instanceof Error && "status" in error && error.status === 1)
        ) {
            throw error;
        }
    }

    const attributes = runGit(
        ["check-attr", "-z", "--stdin", "diff"],
        cwd,
        Buffer.from(`${paths.join("\0")}\0`),
    )
        .toString("utf8")
        .split("\0");
    const unanchored: string[] = [];
    for (let index = 0; index + 2 < attributes.length; index += 3) {
        const path = attributes[index];
        const driver = attributes[index + 2];
        // A named driver may transform lines or replace the diff entirely. Its
        // unified-diff syntax alone cannot prove a mapping back to source lines.
        const namedDriver =
            driver !== "unspecified" && driver !== "set" && driver !== "unset";
        if (path !== undefined && namedDriver) {
            unanchored.push(path);
        }
    }
    return unanchored;
};
