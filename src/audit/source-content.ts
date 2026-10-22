import type { ReviewFileIdentity } from "@/src/audit/source-identity.ts";

export type SourceContextLimits = {
    maxFileBytes: number;
    maxTotalBytes: number;
};

export type ReviewableFile = {
    path: string;
    content: Buffer;
    identity?: ReviewFileIdentity;
};
