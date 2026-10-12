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

/** Resolves a new output path outside the audited tree, avoiding self-induced mutations. */
export const resolveCertificatePath = (root: string, path: string) => {
    const repository = fs.realpathSync(root);
    const target = resolve(path);
    const parent = fs.realpathSync(dirname(target));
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

/** Creates a new private file and syncs the bytes before it becomes visible. */
const writeNewSyncedFile = (path: string, bytes: string) => {
    const descriptor = fs.openSync(path, "wx", 0o600);
    try {
        fs.writeFileSync(descriptor, bytes, "utf8");
        fs.fsyncSync(descriptor);
    } finally {
        fs.closeSync(descriptor);
    }
};

/**
 * Removes a linked destination only while it is still the staged file and
 * returns the failure to report: the original cause after a rollback, or why
 * the destination could not be rolled back.
 */
const rollbackLinkedCertificate = (
    staged: string,
    destination: string,
    cause: unknown,
) => {
    try {
        const stagedIdentity = fs.lstatSync(staged, { bigint: true });
        const linkedIdentity = fs.lstatSync(destination, { bigint: true });
        if (
            stagedIdentity.dev !== linkedIdentity.dev ||
            stagedIdentity.ino !== linkedIdentity.ino
        ) {
            return new Error(
                "Certificate publication rollback refused: destination identity changed after linking.",
            );
        }
    } catch (rollbackError) {
        return new Error(
            `Certificate publication rollback failed: unable to verify destination identity (${String(rollbackError)}).`,
        );
    }
    try {
        fs.unlinkSync(destination);
        return cause;
    } catch (rollbackError) {
        return new Error(
            `Certificate publication rollback failed: ${String(rollbackError)}`,
        );
    }
};

/**
 * Stages the bytes, checks the snapshot, links the staged file to the new
 * destination, and checks the snapshot again. Any failure after linking rolls
 * the link back.
 */
const linkStagedCertificate = (
    destination: string,
    stagingDirectory: string,
    bytes: string,
    beforePublish: () => void,
): { published: true } | { published: false; error: unknown } => {
    const staged = join(stagingDirectory, "certificate.json");
    let linked = false;
    try {
        writeNewSyncedFile(staged, bytes);
        beforePublish();
        fs.linkSync(staged, destination);
        linked = true;
        beforePublish();
        return { published: true };
    } catch (error) {
        return {
            published: false,
            error: linked
                ? rollbackLinkedCertificate(staged, destination, error)
                : error,
        };
    }
};

/** Removes the staging directory and returns any cleanup failure. */
const removeStagingDirectory = (directory: string) => {
    try {
        fs.rmSync(directory, { recursive: true, force: true });
        return undefined;
    } catch (error) {
        return error;
    }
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
) => {
    const bytes = certificateBundleBytes(certificates);
    const stagingDirectory = fs.mkdtempSync(
        join(dirname(path), ".noulint-certificate-"),
    );
    const publication = linkStagedCertificate(
        path,
        stagingDirectory,
        bytes,
        beforePublish,
    );
    const cleanupError = removeStagingDirectory(stagingDirectory);
    if (!publication.published) throw publication.error;
    return cleanupError === undefined
        ? "published"
        : "published-with-cleanup-failure";
};
