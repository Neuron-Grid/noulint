import {
    parseDiffSection,
    splitDiffSections,
} from "@/src/review/locations/diff.ts";
import type { ReviewLocationCandidate } from "@/src/type/review/details.ts";
import type { ReviewInput } from "@/src/type/review/source.ts";

const physicalLines = (content: string) => {
    const lines: string[] = [];
    let start = 0;

    for (let index = 0; index < content.length; index += 1) {
        const character = content[index];
        if (character !== "\n" && character !== "\r") continue;

        const lineEnd =
            character === "\r" && content[index + 1] === "\n"
                ? index + 2
                : index + 1;
        lines.push(content.slice(start, lineEnd));
        index = lineEnd - 1;
        start = lineEnd;
    }

    if (start < content.length) lines.push(content.slice(start));
    return lines;
};

/**
 * Builds deterministic location candidates from the collected review snapshot.
 * Project inputs are split into overlapping line ranges; diff inputs use only
 * validated unified-diff change blocks. This function does not read files or run Git.
 */
export const buildLocationCandidates = (input: ReviewInput) => {
    const candidates: ReviewLocationCandidate[] = [];
    let unsupported = false;

    if (input.source === "project") {
        for (const file of input.sourceContext) {
            if (file.truncated) {
                unsupported = true;
                continue;
            }

            const lines = physicalLines(file.content);
            for (let start = 0; start < lines.length; start += 48) {
                const end = Math.min(start + 64, lines.length);
                candidates.push({
                    id: `c${candidates.length + 1}`,
                    locations: [
                        {
                            path: file.path,
                            side: "project",
                            startLine: start + 1,
                            endLine: end,
                        },
                    ],
                    content: lines.slice(start, end).join(""),
                });
                if (end === lines.length) break;
            }
        }

        return { candidates, unsupported };
    }

    const parsed = splitDiffSections(input.diff);
    unsupported = parsed.unsupported;
    const changedPaths = new Set(input.changedPaths);
    const unanchoredPaths = new Set(input.unanchoredDiffPaths ?? []);

    for (const section of parsed.sections) {
        const result = parseDiffSection(section, changedPaths, unanchoredPaths);
        unsupported ||= result.unsupported;
        for (const candidate of result.candidates) {
            candidates.push({ id: `c${candidates.length + 1}`, ...candidate });
        }
    }

    return { candidates, unsupported };
};
