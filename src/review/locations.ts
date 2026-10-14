import { physicalLines } from "@/src/review/lines.ts";
import {
    parseDiffSection,
    splitDiffSections,
} from "@/src/review/locations/diff.ts";
import type { ReviewLocationCandidate } from "@/src/type/review/details.ts";
import type {
    ReviewFileContext,
    ReviewInput,
} from "@/src/type/review/source.ts";

type LocationCandidate = Omit<ReviewLocationCandidate, "id">;

const WINDOW_LINES = 64;
const WINDOW_STEP = 48;

/** Start lines of overlapping windows; the last window reaches the end of the file. */
const windowStarts = (lineCount: number) =>
    lineCount === 0
        ? []
        : Array.from(
              {
                  length:
                      Math.max(
                          0,
                          Math.ceil((lineCount - WINDOW_LINES) / WINDOW_STEP),
                      ) + 1,
              },
              (_, window) => window * WINDOW_STEP,
          );

const fileWindows = (file: ReviewFileContext): LocationCandidate[] => {
    const lines = physicalLines(file.content);
    return windowStarts(lines.length).map((start) => {
        const end = Math.min(start + WINDOW_LINES, lines.length);
        return {
            locations: [
                {
                    path: file.path,
                    side: "project",
                    startLine: start + 1,
                    endLine: end,
                },
            ],
            content: lines.slice(start, end).join(""),
        };
    });
};

/** Project candidates are overlapping line windows; a truncated file is unsupported. */
const projectCandidates = (input: ReviewInput) => ({
    candidates: input.sourceContext
        .filter(({ truncated }) => !truncated)
        .flatMap(fileWindows),
    unsupported: input.sourceContext.some(({ truncated }) => truncated),
});

/** Diff candidates are the validated change blocks of each diff section. */
const diffCandidates = (input: ReviewInput) => {
    const parsed = splitDiffSections(input.diff);
    const changedPaths = new Set(input.changedPaths);
    const unanchoredPaths = new Set(input.unanchoredDiffPaths ?? []);
    const sections = parsed.sections.map((section) =>
        parseDiffSection(section, changedPaths, unanchoredPaths),
    );
    return {
        candidates: sections.flatMap(({ candidates }) => candidates),
        unsupported:
            parsed.unsupported ||
            sections.some(({ unsupported }) => unsupported),
    };
};

/**
 * Builds deterministic location candidates from the collected review snapshot.
 * Project inputs are split into overlapping line ranges; diff inputs use only
 * validated unified-diff change blocks. This function does not read files or run Git.
 */
export const buildLocationCandidates = (input: ReviewInput) => {
    const located =
        input.source === "project"
            ? projectCandidates(input)
            : diffCandidates(input);
    return {
        candidates: located.candidates.map(
            (candidate, index): ReviewLocationCandidate => ({
                id: `c${index + 1}`,
                ...candidate,
            }),
        ),
        unsupported: located.unsupported,
    };
};
