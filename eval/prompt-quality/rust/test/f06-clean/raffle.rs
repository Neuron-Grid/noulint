pub struct Entry {
    pub name: String,
    pub tickets: usize,
}

pub fn draw_winners(entries: &[Entry], count: usize, next_random: &mut dyn FnMut() -> u64) -> Vec<String> {
    let mut pool: Vec<&str> =
        entries.iter().flat_map(|entry| std::iter::repeat_n(entry.name.as_str(), entry.tickets)).collect();
    let mut winners: Vec<String> = Vec::new();
    while winners.len() < count && !pool.is_empty() {
        let len = u64::try_from(pool.len()).unwrap_or(u64::MAX);
        let index = usize::try_from(next_random() % len).unwrap_or(0);
        let name = pool.swap_remove(index.min(pool.len() - 1));
        if !winners.iter().any(|winner| winner == name) {
            winners.push(name.to_string());
        }
    }
    winners
}

pub fn seeded(seed: u64) -> impl FnMut() -> u64 {
    let mut state = seed;
    move || {
        state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        state >> 33
    }
}
