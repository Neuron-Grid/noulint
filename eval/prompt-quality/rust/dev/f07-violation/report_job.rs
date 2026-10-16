pub struct Row {
    pub name: String,
    pub active: bool,
    pub amount: f64,
}

#[derive(Default)]
pub struct ReportJob {
    rows: Vec<Row>,
    active: Vec<usize>,
    sum: f64,
    output: String,
}

impl ReportJob {
    pub fn load(&mut self, csv: &str) {
        self.rows = csv
            .lines()
            .filter_map(|line| {
                let mut cells = line.split(',');
                let name = cells.next()?.to_string();
                let active = cells.next()? == "yes";
                let amount = cells.next()?.parse().ok()?;
                Some(Row { name, active, amount })
            })
            .collect();
    }

    pub fn filter_active(&mut self) {
        self.active = (0..self.rows.len()).filter(|&i| self.rows.get(i).is_some_and(|r| r.active)).collect();
    }

    pub fn compute_totals(&mut self) {
        self.sum = self.active.iter().filter_map(|&i| self.rows.get(i)).map(|row| row.amount).sum();
    }

    pub fn render(&mut self) {
        self.output = format!("{} active, total {}", self.active.len(), self.sum);
    }

    pub fn result(&self) -> &str {
        &self.output
    }
}

pub fn run_report(csv: &str) -> String {
    let mut job = ReportJob::default();
    job.load(csv);
    job.filter_active();
    job.compute_totals();
    job.render();
    job.result().to_string()
}
