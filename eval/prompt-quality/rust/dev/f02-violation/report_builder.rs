#[derive(Default)]
pub struct ReportBuilder {
    current: Vec<String>,
    lines: Vec<String>,
}

impl ReportBuilder {
    pub fn add_cell(&mut self, value: &str) -> &mut Self {
        self.current.push(value.replace(',', " "));
        self
    }

    pub fn end_row(&mut self) -> &mut Self {
        self.lines.push(self.current.join(","));
        self.current.clear();
        self
    }

    pub fn rows_mut(&mut self) -> &mut Vec<String> {
        &mut self.lines
    }

    pub fn build(&self) -> String {
        self.lines.join("\n")
    }
}

pub fn append_footer(builder: &mut ReportBuilder, total: u64) {
    builder.rows_mut().push(format!("total,{total}"));
}

pub fn sales_report(sales: &[(&str, u64)]) -> String {
    let mut builder = ReportBuilder::default();
    for (region, amount) in sales {
        builder.add_cell(region).add_cell(&amount.to_string()).end_row();
    }
    append_footer(&mut builder, sales.iter().map(|(_, amount)| amount).sum());
    builder.build()
}
