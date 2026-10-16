export interface Exporter {
    exportRows(rows: readonly string[][]): string;
    setPageSize(size: "A4" | "Letter"): void;
    setFont(family: string, sizePt: number): void;
    addChart(title: string, values: readonly number[]): void;
}

export class PdfExporter implements Exporter {
    private settings: string[] = [];

    exportRows(rows: readonly string[][]): string {
        return [
            `%PDF ${this.settings.join(" ")}`,
            ...rows.map((row) => row.join(" | ")),
        ].join("\n");
    }

    setPageSize(size: "A4" | "Letter"): void {
        this.settings.push(`page=${size}`);
    }

    setFont(family: string, sizePt: number): void {
        this.settings.push(`font=${family}/${sizePt}`);
    }

    addChart(title: string, values: readonly number[]): void {
        this.settings.push(`chart=${title}:${values.length}`);
    }
}

export class CsvExporter implements Exporter {
    exportRows(rows: readonly string[][]): string {
        return rows.map((row) => row.join(",")).join("\n");
    }

    setPageSize(_size: "A4" | "Letter"): void {
        throw new Error("CSV has no pages.");
    }

    setFont(_family: string, _sizePt: number): void {
        throw new Error("CSV has no fonts.");
    }

    addChart(_title: string, _values: readonly number[]): void {
        throw new Error("CSV cannot contain charts.");
    }
}
