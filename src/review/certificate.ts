import * as fs from "node:fs";
import {
    basename,
    dirname,
    isAbsolute,
    join,
    relative,
    resolve,
    sep,
} from "node:path";
import { hashJson } from "@/src/review/audit.ts";
import type { MeceCertificate } from "@/src/review/mece.ts";

/** The filesystem operations that certificate output needs, supplied by the caller. */
export type CertificateFilesystem = {
    realpath: (path: string) => string;
    /** Creates a fresh private directory whose name starts with `prefix`. */
    makeTemporaryDirectory: (prefix: string) => string;
    /** Creates a new private file, fails if it exists, and syncs the bytes. */
    writeNewSyncedFile: (path: string, bytes: string) => void;
    /** Device and inode of a path, without following a final symbolic link. */
    identity: (path: string) => { dev: bigint; ino: bigint };
    link: (existingPath: string, newPath: string) => void;
    unlink: (path: string) => void;
    removeDirectory: (path: string) => void;
};

/** The process filesystem through `node:fs`. */
export const nodeCertificateFilesystem: CertificateFilesystem = {
    realpath: (path) => fs.realpathSync(path),
    makeTemporaryDirectory: (prefix) => fs.mkdtempSync(prefix),
    writeNewSyncedFile: (path, bytes) => {
        const descriptor = fs.openSync(path, "wx", 0o600);
        try {
            fs.writeFileSync(descriptor, bytes, "utf8");
            fs.fsyncSync(descriptor);
        } finally {
            fs.closeSync(descriptor);
        }
    },
    identity: (path) => {
        const { dev, ino } = fs.lstatSync(path, { bigint: true });
        return { dev, ino };
    },
    link: (existingPath, newPath) => fs.linkSync(existingPath, newPath),
    unlink: (path) => fs.unlinkSync(path),
    removeDirectory: (path) =>
        fs.rmSync(path, { recursive: true, force: true }),
};

type Attempt<T> = { ok: true; value: T } | { ok: false; error: unknown };

const attempt = <T>(operation: () => T): Attempt<T> => {
    try {
        return { ok: true, value: operation() };
    } catch (error) {
        return { ok: false, error };
    }
};

/** Resolves a new output path outside the audited tree, avoiding self-induced mutations. */
export const resolveCertificatePath = (
    root: string,
    path: string,
    filesystem: CertificateFilesystem = nodeCertificateFilesystem,
) => {
    const repository = filesystem.realpath(root);
    const target = resolve(path);
    const parent = filesystem.realpath(dirname(target));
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

/** Serializes a bundle of verified certificates; a changed or unverified certificate throws. */
const certificateBundleBytes = (certificates: readonly MeceCertificate[]) => {
    if (certificates.length === 0)
        throw new Error("No completed audit certificates to publish.");
    for (const certificate of certificates) {
        const { certificateHash, ...body } = certificate;
        if (
            certificateHash !== hashJson(body) ||
            certificate.integrity.status !== "verified"
        ) {
            throw new Error("Certificate bundle changed before publication.");
        }
    }
    const body = {
        version: 1,
        kind: "noulint-mece-certificates",
        certificates,
    };
    return `${JSON.stringify({ ...body, bundleHash: hashJson(body) }, null, 2)}\n`;
};

/**
 * Removes a linked destination only while it is still the staged file and
 * returns the failure to report: the original cause after a rollback, or why
 * the destination could not be rolled back.
 */
const rollbackLinkedCertificate = (
    filesystem: CertificateFilesystem,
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

/**
 * Stages the bytes, checks the snapshot, links the staged file to the new
 * destination, and checks the snapshot again. A failure after linking rolls
 * the link back.
 */
const linkStagedCertificate = (
    filesystem: CertificateFilesystem,
    destination: string,
    stagingDirectory: string,
    bytes: string,
    beforePublish: () => void,
): Publication => {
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
    filesystem: CertificateFilesystem = nodeCertificateFilesystem,
) => {
    const bytes = certificateBundleBytes(certificates);
    const stagingDirectory = filesystem.makeTemporaryDirectory(
        join(dirname(path), ".noulint-certificate-"),
    );
    const publication = linkStagedCertificate(
        filesystem,
        path,
        stagingDirectory,
        bytes,
        beforePublish,
    );
    const cleanup = attempt(() => filesystem.removeDirectory(stagingDirectory));
    if (!publication.published) throw publication.error;
    return cleanup.ok ? "published" : "published-with-cleanup-failure";
};
