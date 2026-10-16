use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;

pub struct Sale {
    pub region: String,
    pub amount: f64,
}

pub fn parse_sales(text: &str) -> Vec<Sale> {
    text.lines()
        .filter_map(|line| line.split_once(','))
        .filter_map(|(region, amount)| {
            amount.trim().parse().ok().map(|amount| Sale { region: region.to_string(), amount })
        })
        .collect()
}

pub fn summarize(sales: &[Sale]) -> Vec<(String, f64)> {
    let mut totals: BTreeMap<&str, f64> = BTreeMap::new();
    for sale in sales {
        *totals.entry(sale.region.as_str()).or_default() += sale.amount;
    }
    let mut ranked: Vec<(String, f64)> =
        totals.into_iter().map(|(region, total)| (region.to_string(), total)).collect();
    ranked.sort_by(|left, right| right.1.total_cmp(&left.1));
    ranked
}

pub fn format_summary(totals: &[(String, f64)]) -> String {
    totals.iter().map(|(region, total)| format!("{region}\t{total:.2}")).collect::<Vec<_>>().join("\n")
}

pub fn run(input: &Path, output: &Path) -> io::Result<()> {
    let sales = parse_sales(&fs::read_to_string(input)?);
    fs::write(output, format_summary(&summarize(&sales)) + "\n")
}
