use std::collections::HashSet;

pub trait IdSource {
    /// Returns a non-empty identifier that has not been returned before.
    fn next_id(&mut self) -> String;
}

#[derive(Default)]
pub struct SequentialIds {
    counter: u64,
}

impl IdSource for SequentialIds {
    fn next_id(&mut self) -> String {
        self.counter = self.counter.saturating_add(1);
        format!("id-{}", self.counter)
    }
}

pub struct HexIds<F: FnMut() -> u128> {
    entropy: F,
    issued: HashSet<String>,
}

impl<F: FnMut() -> u128> HexIds<F> {
    pub fn new(entropy: F) -> Self {
        Self { entropy, issued: HashSet::new() }
    }
}

impl<F: FnMut() -> u128> IdSource for HexIds<F> {
    /// Always 32 lowercase hexadecimal characters, unique within this source.
    fn next_id(&mut self) -> String {
        loop {
            let candidate = format!("{:032x}", (self.entropy)());
            if self.issued.insert(candidate.clone()) {
                return candidate;
            }
        }
    }
}

pub fn label(ids: &mut dyn IdSource, prefix: &str) -> String {
    format!("{prefix}/{}", ids.next_id())
}
