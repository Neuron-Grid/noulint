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

/**
 * Publishes a validated certificate bundle as a new file, never overwriting an
 * existing destination. The final snapshot check runs after staging the bytes.
 * Path and parent replacement races are not an atomic filesystem audit transaction.
 */
export const publishCertificates = (
    path: string,
    certificates: readonly MeceCertificate[],
    beforePublish: () => void,
) => {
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
    const bytes = `${JSON.stringify({ ...body, bundleHash: hashJson(body) }, null, 2)}\n`;
    const temporaryDirectory = fs.mkdtempSync(
        join(dirname(path), ".noulint-certificate-"),
    );
    const temporaryFile = join(temporaryDirectory, "certificate.json");
    let published = false;
    let failed = false;
    let publicationError: unknown;
    try {
        const descriptor = fs.openSync(temporaryFile, "wx", 0o600);
        try {
            fs.writeFileSync(descriptor, bytes, "utf8");
            fs.fsyncSync(descriptor);
        } finally {
            fs.closeSync(descriptor);
        }
        beforePublish();
        fs.linkSync(temporaryFile, path);
        published = true;
        beforePublish();
    } catch (error) {
        failed = true;
        publicationError = error;
        if (published) {
            try {
                const staged = fs.lstatSync(temporaryFile, { bigint: true });
                const linked = fs.lstatSync(path, { bigint: true });
                if (staged.dev !== linked.dev || staged.ino !== linked.ino) {
                    publicationError = new Error(
                        "Certificate publication rollback refused: destination identity changed after linking.",
                    );
                } else {
                    try {
                        fs.unlinkSync(path);
                        published = false;
                    } catch (rollbackError) {
                        publicationError = new Error(
                            `Certificate publication rollback failed: ${String(rollbackError)}`,
                        );
                    }
                }
            } catch (rollbackError) {
                publicationError = new Error(
                    `Certificate publication rollback failed: unable to verify destination identity (${String(rollbackError)}).`,
                );
            }
        }
    }

    let cleanupFailed = false;
    try {
        fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    } catch (error) {
        if (published) {
            cleanupFailed = true;
        } else if (!failed) {
            failed = true;
            publicationError = error;
        }
    }
    if (failed) throw publicationError;
    return cleanupFailed ? "published-with-cleanup-failure" : "published";
};
