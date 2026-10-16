pub struct SaleRow {
    pub date: String,
    pub region: String,
    pub cents: u64,
}

fn escape(text: &str) -> String {
    if text.contains([',', '"', '\n']) {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text.to_string()
    }
}

pub fn write_sales_csv(rows: &[SaleRow]) -> String {
    std::iter::once("date,region,amount".to_string())
        .chain(rows.iter().map(|row| {
            format!("{},{},{}.{:02}", row.date, escape(&row.region), row.cents / 100, row.cents % 100)
        }))
        .collect::<Vec<_>>()
        .join("\n")
}
