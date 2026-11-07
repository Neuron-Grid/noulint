use std::fs;
use std::io::{self, Read, Write};
use std::net::TcpStream;

pub struct Employee {
    pub id: String,
    pub region: String,
    pub annual_cents: u64,
}

pub struct PayrollCalculator;

impl PayrollCalculator {
    pub fn monthly_net(&self, employee: &Employee) -> io::Result<u64> {
        let mut tax_service = TcpStream::connect("tax-tables.example.gov:80")?;
        write!(tax_service, "GET /v2/rates?region={} HTTP/1.0\r\n\r\n", employee.region)?;
        let mut response = String::new();
        tax_service.read_to_string(&mut response)?;
        let rate_percent: u64 = response.lines().last().and_then(|line| line.trim().parse().ok()).unwrap_or(40);
        let bonuses = fs::read_to_string("/etc/payroll/bonuses.csv")?;
        let bonus: u64 = bonuses
            .lines()
            .filter_map(|line| line.split_once(','))
            .find(|(id, _)| *id == employee.id)
            .and_then(|(_, cents)| cents.parse().ok())
            .unwrap_or(0);
        let gross = employee.annual_cents / 12 + bonus;
        Ok(gross.saturating_mul(100 - rate_percent.min(100)) / 100)
    }
}
