use std::collections::HashMap;

pub type Record = HashMap<String, String>;

pub trait DatabaseAdmin {
    fn query(&self, sql: &str, params: &[&str]) -> Vec<Record>;
    fn migrate(&mut self, version: u32);
    fn drop_table(&mut self, name: &str);
    fn backup(&self, destination: &str);
    fn grant(&mut self, role: &str, table: &str);
    fn vacuum(&mut self);
}

pub struct ReportGenerator<'a> {
    database: &'a dyn DatabaseAdmin,
}

impl<'a> ReportGenerator<'a> {
    pub fn new(database: &'a dyn DatabaseAdmin) -> Self {
        Self { database }
    }

    pub fn monthly_revenue(&self, month: &str) -> String {
        self.database
            .query("SELECT region, SUM(amount) AS total FROM sales WHERE month = ? GROUP BY region", &[month])
            .iter()
            .map(|row| {
                let field = |name: &str| row.get(name).map_or("", String::as_str).to_string();
                format!("{}: {}", field("region"), field("total"))
            })
            .collect::<Vec<_>>()
            .join("\n")
    }
}
