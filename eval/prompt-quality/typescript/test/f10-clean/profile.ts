import { readFileSync } from "node:fs";

export type Profile = { name: string; email: string };

export type ProfileLoad =
    | { kind: "loaded"; profile: Profile }
    | { kind: "invalid"; problem: string }
    | { kind: "unavailable"; problem: string };

export const readProfileFile = (path: string): string =>
    readFileSync(path, "utf8");

export const parseProfile = (text: string): ProfileLoad => {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null) {
        return { kind: "invalid", problem: "not an object" };
    }
    const { name, email } = value as Record<string, unknown>;
    return typeof name === "string" && typeof email === "string"
        ? { kind: "loaded", profile: { name, email } }
        : { kind: "invalid", problem: "name and email must be strings" };
};

export const loadProfile = (path: string): ProfileLoad => {
    try {
        return parseProfile(readProfileFile(path));
    } catch (error) {
        return {
            kind: error instanceof SyntaxError ? "invalid" : "unavailable",
            problem: error instanceof Error ? error.message : String(error),
        };
    }
};
