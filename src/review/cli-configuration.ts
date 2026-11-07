import {
    assertUserExclusionsUnchanged,
    readUserConfiguration,
} from "@/src/adapters/user-config.ts";
import { resolveUserApiConfig } from "@/src/config/environment.ts";
import type { UserConfiguration } from "@/src/config/user-config.ts";

/** Resolves CLI-only user configuration through the filesystem adapter. */
export const resolveCliConnection = async (
    environment: NodeJS.ProcessEnv,
    loadConfiguration: () => Promise<
        UserConfiguration | undefined
    > = readUserConfiguration,
) => {
    const configuration = await loadConfiguration();
    return {
        ...resolveUserApiConfig(configuration, environment),
        ...(configuration?.exclude === undefined
            ? {}
            : {
                  exclusionOverride: configuration.exclude,
                  exclusionOrigin: "user" as const,
              }),
        assertExclusionOverrideUnchanged: () =>
            assertUserExclusionsUnchanged(configuration?.exclude),
    };
};
