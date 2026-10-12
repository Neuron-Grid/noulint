import type {
    ReviewableFile,
    SourceContextLimits,
} from "@/src/type/review/files.ts";
import type { ReviewFileContext } from "@/src/type/review/source.ts";

export type {
    ReviewableFile,
    SourceContextLimits,
} from "@/src/type/review/files.ts";

export const buildSourceContext = (
    files: readonly ReviewableFile[],
    limits: SourceContextLimits | null,
    options: { strictUtf8?: boolean } = {},
) => {
    const context: ReviewFileContext[] = [];
    const decoder = options.strictUtf8
        ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
        : null;
    let totalBytes = 0;

    for (const file of files) {
        if (limits !== null) {
            const remaining = limits.maxTotalBytes - totalBytes;

            if (remaining <= 0) {
                break;
            }

            if (
                file.content.length > limits.maxFileBytes ||
                file.content.length > remaining
            ) {
                context.push({
                    path: file.path,
                    content: "",
                    truncated: true,
                });
                continue;
            }
        }

        context.push({
            path: file.path,
            content:
                decoder?.decode(file.content) ?? file.content.toString("utf8"),
            truncated: false,
        });
        totalBytes += file.content.length;
    }

    return context;
};
