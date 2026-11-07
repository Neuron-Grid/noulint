import { appendFileSync, readFileSync } from "node:fs";

export type Row = Readonly<Record<string, string>>;

export interface DataSource {
    read(): Row[];
    write(row: Row): void;
    subscribe(onChange: (row: Row) => void): () => void;
    beginTransaction(): { commit(): void; rollback(): void };
}

export class CsvFileSource implements DataSource {
    constructor(
        private readonly path: string,
        private readonly columns: readonly string[],
    ) {}

    read(): Row[] {
        return readFileSync(this.path, "utf8")
            .split("\n")
            .filter((line) => line.length > 0)
            .map((line) => {
                const cells = line.split(",");
                return Object.fromEntries(
                    this.columns.map((column, index) => [
                        column,
                        cells[index] ?? "",
                    ]),
                );
            });
    }

    write(row: Row): void {
        appendFileSync(
            this.path,
            `${this.columns.map((column) => row[column] ?? "").join(",")}\n`,
        );
    }

    subscribe(_onChange: (row: Row) => void): () => void {
        throw new Error("CSV files cannot be subscribed to.");
    }

    beginTransaction(): { commit(): void; rollback(): void } {
        throw new Error("CSV files do not support transactions.");
    }
}
