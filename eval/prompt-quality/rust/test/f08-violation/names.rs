pub fn unique_names(names: &mut Vec<String>) -> Vec<String> {
    let mut changed = true;
    while changed {
        changed = false;
        let mut index = 0;
        while index < names.len() {
            let trimmed = names.get(index).map(|n| n.trim().to_lowercase()).unwrap_or_default();
            if names.get(index) != Some(&trimmed) {
                if let Some(slot) = names.get_mut(index) {
                    *slot = trimmed.clone();
                }
                changed = true;
            }
            if names.iter().position(|n| *n == trimmed) != Some(index) {
                names.remove(index);
                changed = true;
                continue;
            }
            index += 1;
        }
    }
    names.sort();
    names.clone()
}
