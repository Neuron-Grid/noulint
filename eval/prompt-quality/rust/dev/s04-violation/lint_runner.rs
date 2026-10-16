#[derive(Debug, Clone, PartialEq)]
pub struct Finding {
    pub line: usize,
    pub message: &'static str,
}

fn check_tabs(lines: &[&str]) -> Vec<Finding> {
    lines.iter().enumerate().filter(|(_, t)| t.contains('\t')).map(|(i, _)| Finding { line: i + 1, message: "tab character" }).collect()
}

fn check_line_length(lines: &[&str]) -> Vec<Finding> {
    lines.iter().enumerate().filter(|(_, t)| t.chars().count() > 100).map(|(i, _)| Finding { line: i + 1, message: "line too long" }).collect()
}

fn check_trailing_space(lines: &[&str]) -> Vec<Finding> {
    lines.iter().enumerate().filter(|(_, t)| t.ends_with(char::is_whitespace)).map(|(i, _)| Finding { line: i + 1, message: "trailing space" }).collect()
}

pub fn run_lint(source: &str) -> Vec<Finding> {
    let lines: Vec<&str> = source.split('\n').collect();
    let mut findings = Vec::new();
    findings.extend(check_tabs(&lines));
    findings.extend(check_line_length(&lines));
    findings.extend(check_trailing_space(&lines));
    findings.sort_by_key(|finding| finding.line);
    findings
}

pub fn enabled_check_names() -> [&'static str; 3] {
    ["tabs", "line-length", "trailing-space"]
}
