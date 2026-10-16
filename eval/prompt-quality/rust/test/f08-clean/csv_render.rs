pub struct Column<T> {
    pub header: &'static str,
    pub value: fn(&T) -> String,
}

fn escape(text: &str) -> String {
    if text.contains([',', '"', '\n']) {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text.to_string()
    }
}

pub fn render_csv<T>(rows: &[T], columns: &[Column<T>]) -> String {
    let mut out = vec![columns.iter().map(|column| escape(column.header)).collect::<Vec<_>>().join(",")];
    for row in rows {
        out.push(columns.iter().map(|column| escape(&(column.value)(row))).collect::<Vec<_>>().join(","));
    }
    out.join("\n")
}
