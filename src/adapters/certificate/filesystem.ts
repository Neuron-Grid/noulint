/** The filesystem operations that certificate output needs, supplied by the caller. */
export type CertificateFilesystem = {
    /** Current working directory used to resolve relative output paths. */
    cwd?: () => string;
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
