export class ReportBuilder {
    private current: string[] = [];
    private readonly lines: string[] = [];

    addCell(value: string): this {
        this.current.push(value.replaceAll(",", " "));
        return this;
    }

    endRow(): this {
        this.lines.push(this.current.join(","));
        this.current = [];
        return this;
    }

    rows(): string[] {
        return this.lines;
    }

    build(): string {
        return this.lines.join("\n");
    }
}

export const appendFooter = (builder: ReportBuilder, total: number): void => {
    builder.rows().push(`total,${total}`);
};

export const salesReport = (sales: readonly [string, number][]): string => {
    const builder = new ReportBuilder();
    for (const [region, amount] of sales) {
        builder.addCell(region).addCell(String(amount)).endRow();
    }
    appendFooter(
        builder,
        sales.reduce((sum, [, amount]) => sum + amount, 0),
    );
    return builder.build();
};
