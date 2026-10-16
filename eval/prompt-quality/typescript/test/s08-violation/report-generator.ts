export interface DatabaseAdmin {
    query(sql: string): Record<string, unknown>[];
    migrate(version: number): void;
    dropTable(name: string): void;
    backup(destination: string): void;
    grant(role: string, table: string): void;
    vacuum(): void;
}

export class ReportGenerator {
    constructor(private readonly database: DatabaseAdmin) {}

    monthlyRevenue(month: string): string {
        const rows = this.database.query(
            `SELECT region, SUM(amount) AS total FROM sales WHERE month = '${month}' GROUP BY region`,
        );
        return rows
            .map((row) => `${String(row["region"])}: ${String(row["total"])}`)
            .join("\n");
    }
}
