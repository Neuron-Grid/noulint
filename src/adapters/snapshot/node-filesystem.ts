import {
    closeSync,
    constants,
    fstatSync,
    lstatSync,
    openSync,
    readFileSync,
} from "node:fs";
import { resolve } from "node:path";
import type { SnapshotFileSystem } from "@/src/adapters/files/model.ts";
import {
    createSnapshotIdentityCapture,
    createWorkingTreeSnapshotFileReader,
} from "@/src/adapters/snapshot/policy.ts";

/** Node filesystem gateway; policy and identity projection stay in filesystem.ts. */
export const nodeSnapshotFileSystem: SnapshotFileSystem = Object.freeze({
    resolveRoot: (root) => resolve(root),
    lstat: (path) => lstatSync(path, { bigint: true }),
    openNoFollow: (path) =>
        openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW),
    fstat: (descriptor) => fstatSync(descriptor, { bigint: true }),
    read: (descriptor) => readFileSync(descriptor),
    close: closeSync,
});

const nodeSnapshotIdentityCapture = createSnapshotIdentityCapture(
    nodeSnapshotFileSystem,
);

export const {
    captureAbsoluteFileVersion,
    captureRootDirectoryIdentity,
    capturePathIdentity,
} = nodeSnapshotIdentityCapture;

export const readWorkingTreeSnapshotFile = createWorkingTreeSnapshotFileReader(
    nodeSnapshotFileSystem,
);
