import { readWorkingTreeSnapshotFile } from "@/src/review/snapshot/node-filesystem.ts";
import type { ReviewFileReader } from "@/src/type/review/files.ts";

export type {
    ReviewFileIdentity,
    ReviewFileReader,
    ReviewFileReadResult,
} from "@/src/type/review/files.ts";

export const readWorkingTreeFile: ReviewFileReader = (
    path,
    cwd,
    expectedIdentity,
) => readWorkingTreeSnapshotFile(path, cwd, expectedIdentity);
