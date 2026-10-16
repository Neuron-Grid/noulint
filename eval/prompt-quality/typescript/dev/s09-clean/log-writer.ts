export interface LogWriter {
    write(line: string): void;
    /** Makes every previously written line visible to readers. */
    flush(): void;
}

export class BufferedFileWriter implements LogWriter {
    private readonly pending: string[] = [];

    constructor(private readonly persist: (text: string) => void) {}

    write(line: string): void {
        this.pending.push(line);
    }

    flush(): void {
        this.persist(this.pending.splice(0).join("\n"));
    }
}

export class ConsoleWriter implements LogWriter {
    write(line: string): void {
        console.log(line);
    }

    flush(): void {
        // Console output is unbuffered, so every written line is already visible.
    }
}
