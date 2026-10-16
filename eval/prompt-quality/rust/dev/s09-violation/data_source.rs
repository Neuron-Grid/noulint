use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::PathBuf;

pub type Row = HashMap<String, String>;

pub trait DataSource {
    fn read(&self) -> io::Result<Vec<Row>>;
    fn write(&mut self, row: &Row) -> io::Result<()>;
    fn subscribe(&mut self, on_change: Box<dyn Fn(&Row)>) -> io::Result<u64>;
    fn begin_transaction(&mut self) -> io::Result<u64>;
}

pub struct CsvFileSource {
    pub path: PathBuf,
    pub columns: Vec<String>,
}

impl DataSource for CsvFileSource {
    fn read(&self) -> io::Result<Vec<Row>> {
        Ok(fs::read_to_string(&self.path)?
            .lines()
            .map(|line| self.columns.iter().cloned().zip(line.split(',').map(str::to_string)).collect())
            .collect())
    }

    fn write(&mut self, row: &Row) -> io::Result<()> {
        let cells: Vec<&str> = self.columns.iter().map(|c| row.get(c).map_or("", String::as_str)).collect();
        writeln!(OpenOptions::new().append(true).open(&self.path)?, "{}", cells.join(","))
    }

    fn subscribe(&mut self, _on_change: Box<dyn Fn(&Row)>) -> io::Result<u64> {
        Err(io::Error::new(io::ErrorKind::Unsupported, "CSV files cannot be subscribed to"))
    }

    fn begin_transaction(&mut self) -> io::Result<u64> {
        Err(io::Error::new(io::ErrorKind::Unsupported, "CSV files do not support transactions"))
    }
}
