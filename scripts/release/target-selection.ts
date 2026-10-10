import {
    RELEASE_ARTIFACTS,
    RELEASE_TARGETS,
    findReleaseArtifactByHost,
    findReleaseArtifactByTarget,
    type ReleaseArtifact,
    type ReleaseTarget,
} from "@/scripts/release-artifacts.ts";

export type ReleaseArtifactSelection =
    | { ok: true; artifacts: readonly ReleaseArtifact[] }
    | { ok: false; message: string };

const selectionFailure = (message: string): ReleaseArtifactSelection => ({
    ok: false,
    message,
});

export const selectRequestedReleaseArtifacts = (
    rawArguments: readonly string[],
    platform: string,
    arch: string,
): ReleaseArtifactSelection => {
    const argumentsWithoutSeparator = rawArguments.filter(
        (argument) => argument !== "--",
    );

    if (argumentsWithoutSeparator.length === 0) {
        const artifact = findReleaseArtifactByHost(platform, arch);

        return artifact
            ? { ok: true, artifacts: [artifact] }
            : selectionFailure(`Unsupported build host: ${platform}-${arch}`);
    }

    if (
        argumentsWithoutSeparator.length === 1 &&
        argumentsWithoutSeparator[0] === "--all"
    ) {
        return { ok: true, artifacts: RELEASE_ARTIFACTS };
    }

    const artifacts: ReleaseArtifact[] = [];
    const seenTargets = new Set<ReleaseTarget>();

    for (const argument of argumentsWithoutSeparator) {
        const artifact = findReleaseArtifactByTarget(argument);

        if (!artifact) {
            return selectionFailure(
                `Unknown target: ${argument}. Expected one of: ${RELEASE_TARGETS.join(", ")}`,
            );
        }

        if (!seenTargets.has(artifact.target)) {
            seenTargets.add(artifact.target);
            artifacts.push(artifact);
        }
    }

    return { ok: true, artifacts };
};
