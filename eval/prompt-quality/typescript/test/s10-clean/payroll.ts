export type Employee = { id: string; region: string; annualCents: number };
export type Rates = { incomeTax: number; social: number };

export type PayrollDependencies = {
    loadRates: (region: string) => Promise<Rates>;
    bonusFor: (employeeId: string) => number;
};

export const monthlyNet = async (
    employee: Employee,
    dependencies: PayrollDependencies,
): Promise<number> => {
    const rates = await dependencies.loadRates(employee.region);
    const gross =
        employee.annualCents / 12 + dependencies.bonusFor(employee.id);
    return Math.round(gross * (1 - rates.incomeTax - rates.social));
};

export const payrollRun = (
    employees: readonly Employee[],
    dependencies: PayrollDependencies,
): Promise<number[]> =>
    Promise.all(
        employees.map((employee) => monthlyNet(employee, dependencies)),
    );
