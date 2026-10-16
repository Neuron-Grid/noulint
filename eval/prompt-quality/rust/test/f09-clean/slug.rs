use std::collections::HashSet;

pub fn slugify(title: &str) -> String {
    title
        .to_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

pub fn unique_slug(title: &str, taken: &HashSet<String>) -> String {
    let base = match slugify(title) {
        slug if slug.is_empty() => "untitled".to_string(),
        slug => slug,
    };
    let mut candidate = base.clone();
    let mut suffix = 2;
    while taken.contains(&candidate) {
        candidate = format!("{base}-{suffix}");
        suffix += 1;
    }
    candidate
}
