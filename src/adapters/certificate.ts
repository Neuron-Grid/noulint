import {
    basename,
    dirname,
    isAbsolute,
    join,
    relative,
    resolve,
    sep,
} from "node:path";
import type { CertificateFilesystem } from "@/src/adapters/certificate/filesystem.ts";
import { nodeCertificateFilesystem } from "@/src/adapters/certificate/node-filesystem.ts";
import { certificateBundleBytes } from "@/src/audit/mece/certificate.ts";
import type { MeceCertificate } from "@/src/audit/mece.ts";

export { nodeCertificateFilesystem };

type Attempt<T> = { ok: true; value: T } | { ok: false; error: unknown };

const attempt = <T>(operation: () => T): Attempt<T> => {
    try {
        return { ok: true, value: operation() };
    } catch (error) {
        return { ok: false, error };
    }
};

const absoluteFilesystemPath = (path: string) => {
    if (!isAbsolute(path))
        throw new Error("Certificate filesystem must return absolute paths.");
    return path;
};

/** Resolves a new output path outside the audited tree, avoiding self-induced mutations. */
export const resolveCertificatePath = (
    root: string,
    path: string,
    filesystem: Pick<CertificateFilesystem, "cwd" | "realpath"> &
        Partial<CertificateFilesystem> = nodeCertificateFilesystem,
) => {
    const repository = absoluteFilesystemPath(filesystem.realpath(root));
    const target = isAbsolute(path)
        ? resolve(path)
        : resolve(
              absoluteFilesystemPath(
                  (filesystem.cwd ?? nodeCertificateFilesystem.cwd)(),
              ),
              path,
          );
    const parent = absoluteFilesystemPath(filesystem.realpath(dirname(target)));
    const resolvedTarget = resolve(parent, basename(target));
    const fromRoot = relative(repository, resolvedTarget);
    if (
        fromRoot === "" ||
        (!isAbsolute(fromRoot) &&
            fromRoot !== ".." &&
            !fromRoot.startsWith(`..${sep}`))
    ) {
        throw new Error(
            "Certificate output must be outside the audited repository.",
        );
    }
    return resolvedTarget;
};

/**
 * Removes a linked destination only while it is still the staged file and
 * returns the failure to report: the original cause after a rollback, or why
 * the destination could not be rolled back.
 */
const rollbackLinkedCertificate = (
    filesystem: Pick<CertificateFilesystem, "identity" | "unlink">,
    staged: string,
    destination: string,
    cause: unknown,
) => {
    const identities = attempt(
        () =>
            [
                filesystem.identity(staged),
                filesystem.identity(destination),
            ] as const,
    );
    if (!identities.ok)
        return new Error(
            `Certificate publication rollback failed: unable to verify destination identity (${String(identities.error)}).`,
        );
    const [stagedIdentity, linkedIdentity] = identities.value;
    if (
        stagedIdentity.dev !== linkedIdentity.dev ||
        stagedIdentity.ino !== linkedIdentity.ino
    )
        return new Error(
            "Certificate publication rollback refused: destination identity changed after linking.",
        );
    const removed = attempt(() => filesystem.unlink(destination));
    return removed.ok
        ? cause
        : new Error(
              `Certificate publication rollback failed: ${String(removed.error)}`,
          );
};

type Publication = { published: true } | { published: false; error: unknown };
type StagedCertificatePublication = Readonly<{
    filesystem: Pick<
        CertificateFilesystem,
        "writeNewSyncedFile" | "identity" | "link" | "unlink"
    >;
    destination: string;
    stagingDirectory: string;
    bytes: string;
    beforePublish: () => void;
}>;

/**
 * Stages the bytes, checks the snapshot, links the staged file to the new
 * destination, and checks the snapshot again. A failure after linking rolls
 * the link back.
 */
const linkStagedCertificate = (
    publication: StagedCertificatePublication,
): Publication => {
    const { filesystem, destination, stagingDirectory, bytes, beforePublish } =
        publication;
    const staged = join(stagingDirectory, "certificate.json");
    const linked = attempt(() => {
        filesystem.writeNewSyncedFile(staged, bytes);
        beforePublish();
        filesystem.link(staged, destination);
    });
    if (!linked.ok) return { published: false, error: linked.error };
    const confirmed = attempt(beforePublish);
    return confirmed.ok
        ? { published: true }
        : {
              published: false,
              error: rollbackLinkedCertificate(
                  filesystem,
                  staged,
                  destination,
                  confirmed.error,
              ),
          };
};

/**
 * Publishes a validated certificate bundle as a new file, never overwriting an
 * existing destination. The final snapshot check runs after staging the bytes.
 * A publication failure takes precedence over a staging cleanup failure; after a
 * successful publication, a cleanup failure is reported but keeps the artifact.
 * Path and parent replacement races are not an atomic filesystem audit transaction.
 */
export const publishCertificates = (
    path: string,
    certificates: readonly MeceCertificate[],
    beforePublish: () => void,
    filesystem: Omit<CertificateFilesystem, "cwd" | "realpath"> &
        Partial<CertificateFilesystem> = nodeCertificateFilesystem,
) => {
    const bytes = certificateBundleBytes(certificates);
    const stagingDirectory = filesystem.makeTemporaryDirectory(
        join(dirname(path), ".noulint-certificate-"),
    );
    const publication = linkStagedCertificate({
        filesystem,
        destination: path,
        stagingDirectory,
        bytes,
        beforePublish,
    });
    const cleanup = attempt(() => filesystem.removeDirectory(stagingDirectory));
    if (!publication.published) throw publication.error;
    return cleanup.ok ? "published" : "published-with-cleanup-failure";
};

export type { CertificateFilesystem } from "@/src/adapters/certificate/filesystem.ts";
