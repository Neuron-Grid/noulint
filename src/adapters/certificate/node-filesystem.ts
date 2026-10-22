import * as fs from "node:fs";
import type { CertificateFilesystem } from "@/src/adapters/certificate/filesystem.ts";

/** The process filesystem through `node:fs`. */
export const nodeCertificateFilesystem = Object.freeze({
    cwd: () => process.cwd(),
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
} satisfies CertificateFilesystem);
