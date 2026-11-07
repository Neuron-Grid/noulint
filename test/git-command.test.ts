import { expect, test } from "bun:test";
import { createGitRunner } from "@/src/git/command.ts";

test("rejects repository-local Git overrides from the supplied environment", () => {
    const run = createGitRunner({ GIT_DIR: "/tmp/other-repository/.git" });

    expect(() => run(["--version"], "/tmp")).toThrow(
        "Git repository-local environment overrides are not supported; unset them before running Noulint.",
    );
});
