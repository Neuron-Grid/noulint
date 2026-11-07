import { closeSync, fstatSync, openSync, readSync, writeSync } from "node:fs";

const CHUNK_BYTES = 64 * 1024;

export const copyFile = (source: string, destination: string): number => {
    if (source === destination) {
        throw new Error("Source and destination must differ.");
    }
    const input = openSync(source, "r");
    try {
        if (!fstatSync(input).isFile()) {
            throw new Error(`${source} is not a regular file.`);
        }
        const output = openSync(destination, "wx", 0o644);
        try {
            const buffer = Buffer.alloc(CHUNK_BYTES);
            let copied = 0;
            let read = readSync(input, buffer, 0, CHUNK_BYTES, null);
            while (read > 0) {
                writeSync(output, buffer, 0, read);
                copied += read;
                read = readSync(input, buffer, 0, CHUNK_BYTES, null);
            }
            return copied;
        } finally {
            closeSync(output);
        }
    } finally {
        closeSync(input);
    }
};
