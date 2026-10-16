export interface Readable {
    read(maxBytes: number): Uint8Array;
}

export interface Seekable {
    seek(offset: number): void;
    position(): number;
}

export class MemoryFile implements Readable, Seekable {
    private offset = 0;

    constructor(private readonly bytes: Uint8Array) {}

    read(maxBytes: number): Uint8Array {
        const chunk = this.bytes.subarray(this.offset, this.offset + maxBytes);
        this.offset += chunk.byteLength;
        return chunk;
    }

    seek(offset: number): void {
        this.offset = Math.max(0, Math.min(offset, this.bytes.byteLength));
    }

    position(): number {
        return this.offset;
    }
}

export class SocketStream implements Readable {
    constructor(private readonly receive: (maxBytes: number) => Uint8Array) {}

    read(maxBytes: number): Uint8Array {
        return this.receive(maxBytes);
    }
}
