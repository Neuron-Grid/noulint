import { readUserConfiguration } from "@/src/adapters/user-config.ts";
import { resolveUserApiConfig } from "@/src/config/environment.ts";

/** Resolves CLI-only user configuration through the filesystem adapter. */
export const resolveCliConnection = async (
    environment: NodeJS.ProcessEnv,
    loadConfiguration: typeof readUserConfiguration = readUserConfiguration,
) => resolveUserApiConfig(await loadConfiguration(), environment);
