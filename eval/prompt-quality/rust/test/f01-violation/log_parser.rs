use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};

#[derive(Debug, PartialEq)]
pub enum Severity {
    Info,
    Warn,
    Error,
}

pub static LINES: AtomicU64 = AtomicU64::new(0);
pub static ERRORS: AtomicU64 = AtomicU64::new(0);
pub static WARNINGS: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub fn parse_line(line: &str) -> Severity {
    LINES.fetch_add(1, Ordering::Relaxed);
    if line.starts_with("ERROR") {
        ERRORS.fetch_add(1, Ordering::Relaxed);
        return Severity::Error;
    }
    if let Some(rest) = line.strip_prefix("WARN ") {
        WARNINGS.lock().unwrap_or_else(PoisonError::into_inner).push(rest.to_string());
        return Severity::Warn;
    }
    Severity::Info
}

pub fn parse_log(text: &str) -> Vec<Severity> {
    text.lines().filter(|line| !line.is_empty()).map(parse_line).collect()
}

pub fn report() -> String {
    let mut warnings = WARNINGS.lock().unwrap_or_else(PoisonError::into_inner);
    let summary = format!(
        "{} lines, {} errors, {} warnings",
        LINES.swap(0, Ordering::Relaxed),
        ERRORS.swap(0, Ordering::Relaxed),
        warnings.len()
    );
    warnings.clear();
    summary
}
