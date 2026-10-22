import { statSync } from "node:fs";

import { runGit } from "@/src/git/command.ts";
import type { SourcePaths } from "@/src/git/model.ts";
import {
    collectDiffPaths as collectDiffPathsWith,
    collectIgnoredPathPolicies as collectIgnoredPathPoliciesWith,
    collectIgnoredPaths as collectIgnoredPathsWith,
    collectProjectPaths as collectProjectPathsWith,
} from "@/src/git/paths.ts";
import { resolveGitRoot as resolveGitRootWith } from "@/src/git/root.ts";

export { runGit } from "@/src/git/command.ts";
export type { SourcePaths } from "@/src/git/model.ts";

export const resolveGitRoot = (cwd: string): string =>
    resolveGitRootWith(cwd, { runGit, stat: statSync });

export const collectDiffPaths = (
    cwd: string,
    cached: boolean = false,
): SourcePaths => collectDiffPathsWith(cwd, cached, runGit);

export const collectProjectPaths = (cwd: string, includeIgnored = false) =>
    collectProjectPathsWith(cwd, runGit, includeIgnored);

export const collectIgnoredPaths = (paths: readonly string[], cwd: string) =>
    collectIgnoredPathsWith(paths, cwd, runGit);

export const collectIgnoredPathPolicies = (
    paths: readonly string[],
    cwd: string,
) => collectIgnoredPathPoliciesWith(paths, cwd, runGit);
