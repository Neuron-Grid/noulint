use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

pub fn process_invoice(input: &Path, output: &Path) -> io::Result<f64> {
    let text = fs::read_to_string(input)?;
    let mut audit = OpenOptions::new().create(true).append(true).open("invoice-audit.log")?;
    let mut subtotal = 0.0;
    let mut taxed = 0.0;
    for line in text.lines().filter(|line| !line.trim().is_empty()) {
        let fields: Vec<&str> = line.split(',').collect();
        let [name, price, quantity, category] = fields[..] else {
            continue;
        };
        let amount = price.parse::<f64>().unwrap_or(0.0) * quantity.parse::<f64>().unwrap_or(0.0);
        subtotal += amount;
        if category != "food" {
            taxed += amount;
        }
        println!("added {name}: {amount:.2}");
        writeln!(audit, "{name},{amount}")?;
    }
    let tax = (taxed * 0.19 * 100.0).round() / 100.0;
    let total = subtotal + tax;
    fs::write(output, format!("subtotal={subtotal:.2}\ntax={tax:.2}\ntotal={total:.2}\n"))?;
    println!("invoice written to {}", output.display());
    Ok(total)
}
