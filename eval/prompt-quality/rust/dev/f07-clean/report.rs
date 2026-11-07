pub struct Row {
    pub name: String,
    pub active: bool,
    pub amount: f64,
}

pub fn parse_rows(csv: &str) -> Vec<Row> {
    csv.lines()
        .filter_map(|line| {
            let mut cells = line.split(',');
            let name = cells.next()?.to_string();
            let active = cells.next()? == "yes";
            let amount = cells.next()?.parse().ok()?;
            Some(Row { name, active, amount })
        })
        .collect()
}

pub fn active_rows(rows: Vec<Row>) -> Vec<Row> {
    rows.into_iter().filter(|row| row.active).collect()
}

pub fn render_report(rows: &[Row]) -> String {
    let total: f64 = rows.iter().map(|row| row.amount).sum();
    format!("{} active, total {total}", rows.len())
}

pub fn run_report(csv: &str) -> String {
    render_report(&active_rows(parse_rows(csv)))
}
