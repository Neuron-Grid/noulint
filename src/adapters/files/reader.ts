import type { ReviewFileReader } from "@/src/adapters/files/model.ts";
import { readWorkingTreeSnapshotFile } from "@/src/adapters/snapshot/node-filesystem.ts";

export type {
    ReviewFileReader,
    ReviewFileReadResult,
} from "@/src/adapters/files/model.ts";
export type { ReviewFileIdentity } from "@/src/audit/source-identity.ts";

export const readWorkingTreeFile: ReviewFileReader = (
    path,
    cwd,
    expectedIdentity,
) => readWorkingTreeSnapshotFile(path, cwd, expectedIdentity);
