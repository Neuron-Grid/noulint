import {
    RELEASE_ARTIFACTS,
    RELEASE_TARGETS,
    findReleaseArtifactByHost,
    findReleaseArtifactByTarget,
    type ReleaseArtifact,
    type ReleaseTarget,
} from "./release-artifacts.ts";

export const selectRequestedReleaseArtifacts = (
    rawArguments: readonly string[],
    platform: string,
    arch: string,
): readonly ReleaseArtifact[] => {
    const argumentsWithoutSeparator = rawArguments.filter(
        (argument) => argument !== "--",
    );

    if (argumentsWithoutSeparator.length === 0) {
        const artifact = findReleaseArtifactByHost(platform, arch);

        if (!artifact) {
            throw new Error(`Unsupported build host: ${platform}-${arch}`);
        }

        return [artifact];
    }

    if (
        argumentsWithoutSeparator.length === 1 &&
        argumentsWithoutSeparator[0] === "--all"
    ) {
        return RELEASE_ARTIFACTS;
    }

    const artifacts: ReleaseArtifact[] = [];
    const seenTargets = new Set<ReleaseTarget>();

    for (const argument of argumentsWithoutSeparator) {
        const artifact = findReleaseArtifactByTarget(argument);

        if (!artifact) {
            throw new Error(
                `Unknown target: ${argument}. Expected one of: ${RELEASE_TARGETS.join(", ")}`,
            );
        }

        if (!seenTargets.has(artifact.target)) {
            seenTargets.add(artifact.target);
            artifacts.push(artifact);
        }
    }

    return artifacts;
};
