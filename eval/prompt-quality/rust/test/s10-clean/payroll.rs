pub struct Employee {
    pub id: String,
    pub region: String,
    pub annual_cents: u64,
}

pub struct Rates {
    pub withholding_percent: u64,
}

pub struct PayrollDependencies<'a> {
    pub load_rates: &'a dyn Fn(&str) -> Result<Rates, String>,
    pub bonus_for: &'a dyn Fn(&str) -> u64,
}

pub fn monthly_net(employee: &Employee, dependencies: &PayrollDependencies<'_>) -> Result<u64, String> {
    let rates = (dependencies.load_rates)(&employee.region)?;
    let gross = (employee.annual_cents / 12).saturating_add((dependencies.bonus_for)(&employee.id));
    Ok(gross.saturating_mul(100 - rates.withholding_percent.min(100)) / 100)
}

pub fn payroll_run(employees: &[Employee], dependencies: &PayrollDependencies<'_>) -> Result<Vec<u64>, String> {
    employees.iter().map(|employee| monthly_net(employee, dependencies)).collect()
}
