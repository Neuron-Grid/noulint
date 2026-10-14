import type {
    ReviewableFile,
    SourceContextLimits,
} from "@/src/type/review/files.ts";
import type { ReviewFileContext } from "@/src/type/review/source.ts";

export type {
    ReviewableFile,
    SourceContextLimits,
} from "@/src/type/review/files.ts";

/**
 * Decodes collected files into review context. With limits, a file that exceeds
 * the per-file limit or the remaining total budget is kept as an explicit
 * truncation marker; no file is omitted. `null` limits retain every byte.
 */
export const buildSourceContext = (
    files: readonly ReviewableFile[],
    limits: SourceContextLimits | null,
    options: { strictUtf8?: boolean } = {},
) => {
    const decoder = options.strictUtf8
        ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
        : null;
    const decode = (content: Buffer) =>
        decoder?.decode(content) ?? content.toString("utf8");
    return files.reduce<{ context: ReviewFileContext[]; totalBytes: number }>(
        ({ context, totalBytes }, file) => {
            const size = file.content.length;
            const fits =
                limits === null ||
                (size <= limits.maxFileBytes &&
                    size <= limits.maxTotalBytes - totalBytes);
            return fits
                ? {
                      context: [
                          ...context,
                          {
                              path: file.path,
                              content: decode(file.content),
                              truncated: false,
                          },
                      ],
                      totalBytes: totalBytes + size,
                  }
                : {
                      context: [
                          ...context,
                          { path: file.path, content: "", truncated: true },
                      ],
                      totalBytes,
                  };
        },
        { context: [], totalBytes: 0 },
    ).context;
};
