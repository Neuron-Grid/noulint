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
