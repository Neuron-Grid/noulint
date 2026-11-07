import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
    parseUserConfiguration,
    type UserConfiguration,
} from "@/src/config/user-config.ts";

const isMissing = (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT";

/** Reads only the current user's Noulint configuration file. */
export const readUserConfiguration = async (options?: {
    homeDirectory?: string;
}) => {
    const path = join(
        options?.homeDirectory ?? homedir(),
        ".config",
        "noulint",
        "config.toml",
    );
    let bytes: Buffer;
    try {
        bytes = await readFile(path);
    } catch (error) {
        if (isMissing(error)) return undefined;
        throw new Error("Unable to read user configuration.");
    }
    let text: string;
    try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        throw new Error(
            "Invalid user configuration: file must be valid UTF-8.",
        );
    }
    let parsed: unknown;
    try {
        parsed = Bun.TOML.parse(text);
    } catch {
        throw new Error("Invalid user configuration: TOML syntax is invalid.");
    }
    return parseUserConfiguration(parsed) satisfies UserConfiguration;
};

/** Rechecks that the user exclusion policy still matches the one used to plan this audit. */
export const assertUserExclusionsUnchanged = (
    expected: readonly string[] | undefined,
    homeDirectory = homedir(),
) => {
    let bytes: Buffer;
    try {
        bytes = readFileSync(
            join(homeDirectory, ".config", "noulint", "config.toml"),
        );
    } catch (error) {
        if (isMissing(error) && expected === undefined) return;
        throw new Error("User configuration changed during the audit.");
    }
    let parsed: UserConfiguration;
    try {
        parsed = parseUserConfiguration(
            Bun.TOML.parse(
                new TextDecoder("utf-8", { fatal: true }).decode(bytes),
            ),
        );
    } catch {
        throw new Error("User configuration changed during the audit.");
    }
    if (JSON.stringify(parsed.exclude) !== JSON.stringify(expected)) {
        throw new Error(
            "User exclusion configuration changed during the audit.",
        );
    }
};
