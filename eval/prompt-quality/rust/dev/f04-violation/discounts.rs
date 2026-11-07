use std::fs::OpenOptions;
use std::io::Write;
use std::net::TcpStream;
use std::time::{SystemTime, UNIX_EPOCH};

pub struct Customer {
    pub id: String,
    pub email: String,
    pub years_active: u32,
    pub orders_this_year: u32,
}

pub fn is_eligible_for_loyalty_discount(customer: &Customer) -> bool {
    let eligible = customer.years_active >= 3 || customer.orders_this_year > 12;
    let seconds = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    if let Ok(mut log) = OpenOptions::new().create(true).append(true).open("/var/log/shop/eligibility.log") {
        let _ = writeln!(log, "{seconds} {} {eligible}", customer.id);
    }
    if eligible {
        if let Ok(mut mail) = TcpStream::connect("mail.internal.example:2525") {
            let _ = writeln!(mail, "TO {}\nTEMPLATE loyalty-unlocked", customer.email);
        }
    }
    eligible
}

pub fn discounted_price(customer: &Customer, cents: u64) -> u64 {
    if is_eligible_for_loyalty_discount(customer) {
        cents.saturating_mul(9) / 10
    } else {
        cents
    }
}
