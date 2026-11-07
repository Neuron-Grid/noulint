import {
    closeSync,
    fstatSync,
    mkdtempSync,
    openSync,
    readSync,
    rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    GIT_MAX_BUFFER_BYTES,
    runGit,
    runGitToFile,
} from "@/src/git/command.ts";

type BatchReader = (position: number, length: number) => Buffer;

const blobHeader = (header: Buffer, objectId: string) => {
    const newline = header.indexOf(10);
    const prefix = Buffer.from(`${objectId} blob `);
    const sizeField = header.subarray(prefix.length, newline).toString("utf8");
    if (
        newline < 0 ||
        !header.subarray(0, prefix.length).equals(prefix) ||
        !/^(0|[1-9][0-9]*)$/u.test(sizeField)
    ) {
        throw new Error(
            "Git returned a missing object or malformed blob header.",
        );
    }
    const size = Number(sizeField);
    if (!Number.isSafeInteger(size)) {
        throw new Error("Git returned an invalid blob size.");
    }
    return { headerBytes: newline + 1, size };
};

/** Validates batch framing by byte offsets, without loading blob bodies. */
export const parseGitBlobBatch = (
    objectIds: readonly string[],
    read: BatchReader,
    totalBytes: number,
) => {
    const blobs = new Map<string, { position: number; size: number }>();
    let position = 0;
    for (const objectId of objectIds) {
        const { headerBytes, size } = blobHeader(read(position, 128), objectId);
        const bodyPosition = position + headerBytes;
        const end = bodyPosition + size;
        if (
            !Number.isSafeInteger(end) ||
            end >= totalBytes ||
            read(end, 1)[0] !== 10
        ) {
            throw new Error(
                "Git returned an incomplete or malformed blob body.",
            );
        }
        blobs.set(objectId, { position: bodyPosition, size });
        position = end + 1;
    }
    if (position !== totalBytes) {
        throw new Error("Git returned unexpected trailing blob data.");
    }
    return blobs;
};

const readBytes = (descriptor: number, position: number, length: number) => {
    const output = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
        const count = readSync(
            descriptor,
            output,
            offset,
            length - offset,
            position + offset,
        );
        if (count === 0) break;
        offset += count;
    }
    return output.subarray(0, offset);
};

const consumeGitBlobs = <T>(
    objectIds: readonly string[],
    descriptor: number,
    consume: (readBlob: (objectId: string) => Buffer) => T,
) => {
    const read = (position: number, length: number) =>
        readBytes(descriptor, position, length);
    const blobs = parseGitBlobBatch(
        objectIds,
        read,
        fstatSync(descriptor).size,
    );
    return consume((objectId) => {
        const blob = blobs.get(objectId);
        if (blob === undefined) throw new Error("Staged blob is unavailable.");
        if (blob.size > GIT_MAX_BUFFER_BYTES) {
            throw new Error("Staged blob exceeds the Git output size limit.");
        }
        const content = read(blob.position, blob.size);
        if (content.length !== blob.size) {
            throw new Error("Git returned an incomplete blob body.");
        }
        return content;
    });
};

const withBlobContents = <T>(
    objectIds: readonly string[],
    cwd: string,
    consume: (readBlob: (objectId: string) => Buffer) => T,
) => {
    if (objectIds.length === 0) {
        return consume(() => {
            throw new Error("Staged blob is unavailable.");
        });
    }
    // A private spool preserves the synchronous API and per-blob limit without pipe deadlocks.
    const directory = mkdtempSync(join(tmpdir(), "noulint-blobs-"));
    try {
        const descriptor = openSync(join(directory, "batch"), "wx+", 0o600);
        try {
            runGitToFile(
                ["cat-file", "--batch"],
                cwd,
                Buffer.from(`${objectIds.join("\n")}\n`),
                descriptor,
            );
            return consumeGitBlobs(objectIds, descriptor, consume);
        } finally {
            closeSync(descriptor);
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
};

const gitBlobSizes = (objectIds: readonly string[], cwd: string) => {
    const output = runGit(
        ["cat-file", "--batch-check"],
        cwd,
        Buffer.from(`${objectIds.join("\n")}\n`),
    );
    const sizes = new Map<string, number>();
    let position = 0;
    for (const id of objectIds) {
        const { headerBytes, size } = blobHeader(
            output.subarray(position, position + 128),
            id,
        );
        sizes.set(id, size);
        position += headerBytes;
    }
    if (position !== output.length) {
        throw new Error("Git returned unexpected trailing blob size data.");
    }
    return sizes;
};

/** Checks sizes once and retrieves unique blobs once; the reader is valid only during consume. */
export const withGitBlobs = <T>(
    objectIds: readonly string[],
    cwd: string,
    consume: (readBlob: (objectId: string) => Buffer) => T,
) => {
    const uniqueIds = [...new Set(objectIds)];
    if (uniqueIds.some((id) => !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(id))) {
        throw new Error("Invalid staged blob object ID.");
    }
    const sizes =
        uniqueIds.length === 0
            ? new Map<string, number>()
            : gitBlobSizes(uniqueIds, cwd);
    const readableIds = [...sizes].flatMap(([id, size]) =>
        size <= GIT_MAX_BUFFER_BYTES ? [id] : [],
    );
    return withBlobContents(readableIds, cwd, (readBlob) =>
        consume((id) => {
            const size = sizes.get(id);
            if (size !== undefined && size > GIT_MAX_BUFFER_BYTES) {
                throw new Error(
                    "Staged blob exceeds the Git output size limit.",
                );
            }
            return readBlob(id);
        }),
    );
};
