use std::collections::HashMap;

pub type Row = HashMap<String, String>;

pub trait ImportDependencies {
    fn read_text(&self, path: &str) -> Result<String, String>;
    fn store(&mut self, rows: &[Row]) -> usize;
    fn report(&mut self, line: &str);
}

pub fn parse_rows(text: &str) -> Vec<Row> {
    let mut lines = text.lines().filter(|line| !line.is_empty());
    let columns: Vec<&str> = lines.next().map(|header| header.split(',').collect()).unwrap_or_default();
    lines
        .map(|line| columns.iter().map(|c| c.to_string()).zip(line.split(',').map(str::to_string)).collect())
        .collect()
}

pub fn run_import(dependencies: &mut dyn ImportDependencies, path: &str) -> i32 {
    let rows = match dependencies.read_text(path) {
        Ok(text) => parse_rows(&text),
        Err(problem) => {
            dependencies.report(&format!("{path}: {problem}"));
            return 1;
        }
    };
    if rows.is_empty() {
        dependencies.report(&format!("{path}: no rows"));
        return 1;
    }
    let stored = dependencies.store(&rows);
    dependencies.report(&format!("{path}: stored {stored} of {} rows", rows.len()));
    if stored == rows.len() { 0 } else { 1 }
}
