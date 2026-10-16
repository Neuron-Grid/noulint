import { randomBytes } from "node:crypto";

export interface IdSource {
    /** Returns a non-empty identifier that has not been returned before. */
    next(): string;
}

export class SequentialIds implements IdSource {
    private counter = 0;

    next(): string {
        this.counter += 1;
        return `id-${this.counter}`;
    }
}

export class RandomHexIds implements IdSource {
    private readonly issued = new Set<string>();

    /** Always 32 lowercase hexadecimal characters, unique within this source. */
    next(): string {
        let id = randomBytes(16).toString("hex");
        while (this.issued.has(id)) id = randomBytes(16).toString("hex");
        this.issued.add(id);
        return id;
    }
}

export const label = (ids: IdSource, prefix: string): string =>
    `${prefix}/${ids.next()}`;
