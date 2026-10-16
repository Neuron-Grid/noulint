import { readFileSync } from "node:fs";

export type Employee = { id: string; region: string; annualCents: number };

export class PayrollCalculator {
    async monthlyNet(employee: Employee): Promise<number> {
        const response = await fetch(
            `https://tax-tables.example.gov/v2/rates?region=${employee.region}`,
        );
        const rates = (await response.json()) as {
            incomeTax: number;
            social: number;
        };
        const overrides = JSON.parse(
            readFileSync("/etc/payroll/overrides.json", "utf8"),
        ) as Record<string, number>;
        const gross = employee.annualCents / 12;
        const bonus = overrides[employee.id] ?? 0;
        return Math.round(
            (gross + bonus) * (1 - rates.incomeTax - rates.social),
        );
    }
}
