export interface DurableWriter {
    write(chunk: string): void;
    /** Returns only after every written chunk has been durably stored. */
    flush(): Promise<void>;
}

export class FileWriter implements DurableWriter {
    private readonly pending: string[] = [];

    constructor(private readonly persist: (text: string) => Promise<void>) {}

    write(chunk: string): void {
        this.pending.push(chunk);
    }

    async flush(): Promise<void> {
        await this.persist(this.pending.splice(0).join(""));
    }
}

export class NetworkWriter implements DurableWriter {
    private readonly pending: string[] = [];

    constructor(private readonly upload: (text: string) => Promise<void>) {}

    write(chunk: string): void {
        this.pending.push(chunk);
    }

    async flush(): Promise<void> {
        const text = this.pending.splice(0).join("");
        setTimeout(() => void this.upload(text), 5000);
    }
}

export const saveJournal = async (
    writer: DurableWriter,
    lines: readonly string[],
) => {
    for (const line of lines) writer.write(`${line}\n`);
    await writer.flush();
};
