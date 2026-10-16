#[derive(Debug, Clone, PartialEq)]
pub struct Finding {
    pub line: usize,
    pub message: &'static str,
}

pub struct Check {
    pub name: &'static str,
    pub message: &'static str,
    pub matches: fn(&str) -> bool,
}

impl Check {
    fn run(&self, lines: &[&str]) -> Vec<Finding> {
        lines
            .iter()
            .enumerate()
            .filter(|(_, text)| (self.matches)(text))
            .map(|(index, _)| Finding { line: index + 1, message: self.message })
            .collect()
    }
}

pub const DEFAULT_CHECKS: [Check; 3] = [
    Check { name: "tabs", message: "tab character", matches: |t| t.contains('\t') },
    Check { name: "line-length", message: "line too long", matches: |t| t.chars().count() > 100 },
    Check { name: "trailing-space", message: "trailing space", matches: |t| t.ends_with(char::is_whitespace) },
];

pub fn run_lint(source: &str, checks: &[Check]) -> Vec<Finding> {
    let lines: Vec<&str> = source.split('\n').collect();
    let mut findings: Vec<Finding> = checks.iter().flat_map(|check| check.run(&lines)).collect();
    findings.sort_by_key(|finding| finding.line);
    findings
}
