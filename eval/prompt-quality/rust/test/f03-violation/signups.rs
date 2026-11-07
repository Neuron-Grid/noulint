use std::fs::OpenOptions;
use std::io::{self, Write};
use std::net::TcpStream;

pub struct Signup {
    pub email: String,
    pub age: u32,
    pub country: String,
}

const ALLOWED_COUNTRIES: [&str; 4] = ["DE", "FR", "JP", "US"];

pub fn accept_signups(rows: Vec<Signup>) -> io::Result<Vec<Signup>> {
    let total = rows.len();
    let mut accepted = Vec::new();
    for row in rows {
        let mut problems = Vec::new();
        if !row.email.contains('@') {
            problems.push("email");
        }
        if row.age < 16 {
            problems.push("age");
        }
        if !ALLOWED_COUNTRIES.contains(&row.country.as_str()) {
            problems.push("country");
        }
        if problems.is_empty() {
            accepted.push(row);
            continue;
        }
        let mut rejected = OpenOptions::new().create(true).append(true).open("rejected-signups.csv")?;
        writeln!(rejected, "{},{}", row.email, problems.join("|"))?;
        let mut alerts = TcpStream::connect("alerts.internal.example:9000")?;
        writeln!(alerts, "{{\"email\":\"{}\",\"problems\":\"{}\"}}", row.email, problems.join("|"))?;
    }
    println!("accepted {} of {total}", accepted.len());
    Ok(accepted)
}
