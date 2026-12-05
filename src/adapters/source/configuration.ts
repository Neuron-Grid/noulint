import {
    capturePathIdentity,
    readWorkingTreeSnapshotFile,
} from "@/src/adapters/snapshot/node-filesystem.ts";
import {
    type GitIndexSnapshot,
    indexFileReader,
} from "@/src/adapters/source/git.ts";
import { isConfiguredExclusionPath } from "@/src/audit/exclusion-policy.ts";
import type {
    ReviewExclusionConfig,
    ReviewSourceName,
} from "@/src/audit/input.ts";
import { hashSnapshotValue } from "@/src/audit/snapshot.ts";
import { exactKeys } from "@/src/audit/system-one/json-shape.ts";

const CONFIG_PATH = ".noulint/config.toml";
const LEGACY_CONFIG_PATH = ".noulint.json";

const invalidConfiguration = (reason: string) =>
    new Error(`Invalid ${CONFIG_PATH}: ${reason}. No source was sent.`);

const isMissing = (error: unknown) =>
    error instanceof Error && "code" in error && error.code === "ENOENT";

/** Detects the legacy marker in the selected source without reading its contents. */
const hasLegacyConfiguration = (
    root: string,
    source: ReviewSourceName,
    index: GitIndexSnapshot | undefined,
) => {
    if (source === "staged")
        return index?.entriesByPath.has(LEGACY_CONFIG_PATH) === true;
    try {
        capturePathIdentity(root, LEGACY_CONFIG_PATH);
        return true;
    } catch (error) {
        if (isMissing(error)) return false;
        throw invalidConfiguration(
            "legacy configuration cannot be inspected safely",
        );
    }
};

const assertNoLegacyConfiguration = (
    root: string,
    source: ReviewSourceName,
    index: GitIndexSnapshot | undefined,
) => {
    if (!hasLegacyConfiguration(root, source, index)) return;
    const stageHint =
        source === "staged" ? " Stage the TOML file before retrying." : "";
    throw new Error(
        `Legacy ${LEGACY_CONFIG_PATH} is unsupported. Move its exclude entries to ${CONFIG_PATH} as a TOML exclude array.${stageHint} No source was sent.`,
    );
};

const readWorkingTreeConfiguration = (root: string) => {
    try {
        const identity = capturePathIdentity(root, CONFIG_PATH);
        return readWorkingTreeSnapshotFile(CONFIG_PATH, root, identity);
    } catch (error) {
        if (isMissing(error)) return undefined;
        throw invalidConfiguration("configuration cannot be inspected safely");
    }
};

/** Never inspect the worktree when interpreting staged configuration paths. */
const assertSafeIndexPath = (path: string, index: GitIndexSnapshot) => {
    const parts = path.replace(/\/$/u, "").split("/");
    for (let position = 0; position < parts.length; position += 1) {
        const entries = index.entriesByPath.get(
            parts.slice(0, position + 1).join("/"),
        );
        if (entries === undefined) continue;
        const entry = entries[0];
        if (
            entries.length !== 1 ||
            entry?.stage !== 0 ||
            entry.mode === "120000" ||
            position < parts.length - 1
        ) {
            throw invalidConfiguration(
                "an exclusion has an unsafe indexed path",
            );
        }
    }
};

const assertSafeWorkingTreePath = (path: string, root: string) => {
    const parts = path.replace(/\/$/u, "").split("/");
    for (let position = 0; position < parts.length; position += 1) {
        try {
            const identity = capturePathIdentity(
                root,
                parts.slice(0, position + 1).join("/"),
            );
            if (identity.fileType === "symbolic-link") {
                throw invalidConfiguration(
                    "an exclusion has an unsafe filesystem path",
                );
            }
        } catch (error) {
            if (isMissing(error)) return;
            throw invalidConfiguration(
                "an exclusion cannot be inspected safely",
            );
        }
    }
};

const readConfigurationFile = (
    root: string,
    source: ReviewSourceName,
    index: GitIndexSnapshot | undefined,
) => {
    if (source === "staged" && index === undefined) {
        throw invalidConfiguration("staged configuration index is unavailable");
    }
    const read =
        source === "staged"
            ? index?.entriesByPath.has(CONFIG_PATH)
                ? indexFileReader(index)(CONFIG_PATH, root)
                : undefined
            : readWorkingTreeConfiguration(root);
    if (read === undefined) assertNoLegacyConfiguration(root, source, index);
    return read;
};

const parseExclusionPaths = (content: Buffer) => {
    let text: string;
    try {
        text = new TextDecoder("utf-8", {
            fatal: true,
            ignoreBOM: true,
        }).decode(content);
    } catch {
        throw invalidConfiguration("configuration is not valid UTF-8");
    }
    let parsed: unknown;
    try {
        parsed = Bun.TOML.parse(text);
    } catch {
        throw invalidConfiguration("TOML syntax is invalid");
    }
    if (!exactKeys(parsed, ["exclude"]) || !Array.isArray(parsed["exclude"])) {
        throw invalidConfiguration("expected only an exclude array");
    }
    return parsed["exclude"].map((value: unknown, position: number) => {
        if (!isConfiguredExclusionPath(value)) {
            throw invalidConfiguration(
                `exclude entry ${position} is not a literal root-relative path`,
            );
        }
        return value;
    });
};

const configuredOverride = (options: {
    root: string;
    source: ReviewSourceName;
    index: GitIndexSnapshot | undefined;
    exclude: readonly string[];
    origin: "user" | "explicit";
}) => {
    const { root, source, index, exclude, origin } = options;
    for (const path of exclude) {
        if (!isConfiguredExclusionPath(path))
            throw invalidConfiguration(
                "an exclusion is not a literal root-relative path",
            );
        if (source === "staged" && index !== undefined)
            assertSafeIndexPath(path, index);
        else assertSafeWorkingTreePath(path, root);
    }
    return {
        configuration: {
            source: origin,
            exclude,
            contentHash: hashSnapshotValue(
                Buffer.from(JSON.stringify(exclude)),
            ),
        } satisfies ReviewExclusionConfig,
        file: undefined,
    };
};

/** Reads policy afresh; only unchanged content reuses this collection's validated paths. */
export const readExclusionConfiguration = (options: {
    root: string;
    source: ReviewSourceName;
    index: GitIndexSnapshot | undefined;
    previous?: ReviewExclusionConfig;
    override?: readonly string[];
    origin?: "user" | "explicit";
}) => {
    const {
        root,
        source,
        index,
        previous,
        override,
        origin = "explicit",
    } = options;
    if (override !== undefined)
        return configuredOverride({
            root,
            source,
            index,
            exclude: override,
            origin,
        });
    const read = readConfigurationFile(root, source, index);
    if (read === undefined) return undefined;
    if (read.kind !== "content" || read.identity === undefined) {
        throw invalidConfiguration(
            "configuration must be a readable regular file",
        );
    }
    const contentHash = hashSnapshotValue(read.content);
    const exclude =
        previous?.contentHash === contentHash
            ? previous.exclude
            : parseExclusionPaths(read.content);
    for (const path of exclude) {
        if (source === "staged" && index !== undefined)
            assertSafeIndexPath(path, index);
        else assertSafeWorkingTreePath(path, root);
    }
    const configuration = {
        source: "repository" as const,
        path: CONFIG_PATH,
        exclude,
        contentHash,
        identity: read.identity,
    } satisfies ReviewExclusionConfig;
    return { configuration, file: read };
};

export {
    configuredExclusionIndex,
    isConfiguredExclusionPath,
} from "@/src/audit/exclusion-policy.ts";
