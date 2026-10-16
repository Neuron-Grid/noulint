export interface BlobStore {
    /**
     * Stores `data` under `key`. Any non-empty key and any payload size are
     * accepted; a later `get` with the same key returns the same bytes.
     */
    put(key: string, data: Uint8Array): void;
    get(key: string): Uint8Array | undefined;
}

export class MemoryBlobStore implements BlobStore {
    private readonly blobs = new Map<string, Uint8Array>();

    put(key: string, data: Uint8Array): void {
        this.blobs.set(key, data.slice());
    }

    get(key: string): Uint8Array | undefined {
        return this.blobs.get(key)?.slice();
    }
}

export class LegacyFtpBlobStore implements BlobStore {
    private readonly files = new Map<string, Uint8Array>();

    put(key: string, data: Uint8Array): void {
        if (!/^[a-z0-9_]{1,8}$/.test(key)) {
            throw new Error("FTP keys must be 1-8 lowercase characters.");
        }
        if (data.byteLength > 1024) {
            throw new Error("FTP uploads are limited to 1 KiB.");
        }
        this.files.set(key, data.slice());
    }

    get(key: string): Uint8Array | undefined {
        return this.files.get(key)?.slice();
    }
}

export const backup = (store: BlobStore, name: string, data: Uint8Array) =>
    store.put(`backups/${name}`, data);
