import {
    publishCertificates,
    resolveCertificatePath,
} from "@/src/adapters/certificate.ts";
import type { MeceCertificate } from "@/src/audit/mece.ts";

/** Resolves a requested certificate destination, or nothing when publication was not requested. */
export const resolveCertificateOutput = (
    repositoryRoot: string,
    path: string | undefined,
) =>
    path === undefined
        ? undefined
        : resolveCertificatePath(repositoryRoot, path);

/** Publishes certificates through the adapter and reports staging cleanup failures. */
export const createCertificatePublisher =
    (
        path: string,
        assertUnchanged: () => void,
        warn: (message: string) => void,
    ) =>
    (certificates: readonly MeceCertificate[]) => {
        const publication = publishCertificates(
            path,
            certificates,
            assertUnchanged,
        );
        if (publication === "published-with-cleanup-failure") {
            warn(
                "Certificate was published, but temporary staging cleanup failed.",
            );
        }
    };
