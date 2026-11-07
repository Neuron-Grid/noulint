import { readFileSync } from "node:fs";

export type Config = { timeoutSeconds?: number; endpoint?: string };

export const loadConfig = (path: string): Config => {
    try {
        return JSON.parse(readFileSync(path, "utf8")) as Config;
    } catch {
        return {};
    }
};

export const timeoutSeconds = (config: Config): number =>
    config.timeoutSeconds ?? 30;

export const endpoint = (config: Config): string =>
    config.endpoint ?? "https://api.example.com";

export const clientSettings = (path: string) => {
    const config = loadConfig(path);
    return { timeout: timeoutSeconds(config), endpoint: endpoint(config) };
};
