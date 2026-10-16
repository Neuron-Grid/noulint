export type Row = { name: string; active: boolean; amount: number };

export class ReportJob {
    private rows: Row[] = [];
    private active: Row[] = [];
    private sum = 0;
    private output = "";

    load(csv: string): void {
        this.rows = csv
            .split("\n")
            .filter((line) => line.length > 0)
            .map((line) => {
                const [name = "", active = "", amount = "0"] = line.split(",");
                return {
                    name,
                    active: active === "yes",
                    amount: Number(amount),
                };
            });
    }

    filterActive(): void {
        this.active = this.rows.filter((row) => row.active);
    }

    computeTotals(): void {
        this.sum = this.active.reduce((total, row) => total + row.amount, 0);
    }

    render(): void {
        this.output = `${this.active.length} active, total ${this.sum}`;
    }

    result(): string {
        return this.output;
    }
}

export const runReport = (csv: string): string => {
    const job = new ReportJob();
    job.load(csv);
    job.filterActive();
    job.computeTotals();
    job.render();
    return job.result();
};
