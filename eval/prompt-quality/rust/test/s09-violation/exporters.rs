#[derive(Debug, PartialEq)]
pub enum ExportError {
    Unsupported(&'static str),
}

#[derive(Clone, Copy, Debug)]
pub enum PageSize {
    A4,
    Letter,
}

pub trait Exporter {
    fn export_rows(&self, rows: &[Vec<String>]) -> String;
    fn set_page_size(&mut self, size: PageSize) -> Result<(), ExportError>;
    fn set_font(&mut self, family: &str, size_pt: u32) -> Result<(), ExportError>;
    fn add_chart(&mut self, title: &str, values: &[f64]) -> Result<(), ExportError>;
}

#[derive(Default)]
pub struct PdfExporter {
    settings: Vec<String>,
}

impl Exporter for PdfExporter {
    fn export_rows(&self, rows: &[Vec<String>]) -> String {
        let body: Vec<String> = rows.iter().map(|row| row.join(" | ")).collect();
        format!("%PDF {}\n{}", self.settings.join(" "), body.join("\n"))
    }

    fn set_page_size(&mut self, size: PageSize) -> Result<(), ExportError> {
        self.settings.push(format!("page={size:?}"));
        Ok(())
    }

    fn set_font(&mut self, family: &str, size_pt: u32) -> Result<(), ExportError> {
        self.settings.push(format!("font={family}/{size_pt}"));
        Ok(())
    }

    fn add_chart(&mut self, title: &str, values: &[f64]) -> Result<(), ExportError> {
        self.settings.push(format!("chart={title}:{}", values.len()));
        Ok(())
    }
}

pub struct CsvExporter;

impl Exporter for CsvExporter {
    fn export_rows(&self, rows: &[Vec<String>]) -> String {
        rows.iter().map(|row| row.join(",")).collect::<Vec<_>>().join("\n")
    }

    fn set_page_size(&mut self, _size: PageSize) -> Result<(), ExportError> {
        Err(ExportError::Unsupported("CSV has no pages"))
    }

    fn set_font(&mut self, _family: &str, _size_pt: u32) -> Result<(), ExportError> {
        Err(ExportError::Unsupported("CSV has no fonts"))
    }

    fn add_chart(&mut self, _title: &str, _values: &[f64]) -> Result<(), ExportError> {
        Err(ExportError::Unsupported("CSV cannot contain charts"))
    }
}
