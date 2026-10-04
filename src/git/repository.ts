import { statSync } from "node:fs";

import { runGit } from "@/src/git/command.ts";
import {
    collectDiffPaths as collectDiffPathsWith,
    collectIgnoredPaths as collectIgnoredPathsWith,
    collectProjectPaths as collectProjectPathsWith,
} from "@/src/git/paths.ts";
import { resolveGitRoot as resolveGitRootWith } from "@/src/git/root.ts";
import type { SourcePaths } from "@/src/type/git.ts";

export { runGit } from "@/src/git/command.ts";
export type { SourcePaths } from "@/src/type/git.ts";

export const resolveGitRoot = (cwd: string): string =>
    resolveGitRootWith(cwd, { runGit, stat: statSync });

export const collectDiffPaths = (
    cwd: string,
    cached: boolean = false,
): SourcePaths => collectDiffPathsWith(cwd, cached, runGit);

export const collectProjectPaths = (cwd: string): SourcePaths =>
    collectProjectPathsWith(cwd, runGit);

export const collectIgnoredPaths = (paths: readonly string[], cwd: string) =>
    collectIgnoredPathsWith(paths, cwd, runGit);
