#[derive(Clone, Debug, PartialEq)]
pub struct Hit {
    pub id: String,
    pub score: f64,
}

pub trait RankedResults {
    /// Returns at most `n` hits, sorted by descending score.
    fn top(&self, n: usize) -> Vec<Hit>;
}

pub struct ScoredResults {
    hits: Vec<Hit>,
}

impl ScoredResults {
    pub fn new(hits: Vec<Hit>) -> Self {
        Self { hits }
    }
}

impl RankedResults for ScoredResults {
    fn top(&self, n: usize) -> Vec<Hit> {
        let mut sorted = self.hits.clone();
        sorted.sort_by(|left, right| right.score.total_cmp(&left.score));
        sorted.truncate(n);
        sorted
    }
}

#[derive(Default)]
pub struct StreamingResults {
    received: Vec<Hit>,
}

impl StreamingResults {
    pub fn accept(&mut self, hit: Hit) {
        self.received.push(hit);
    }
}

impl RankedResults for StreamingResults {
    fn top(&self, n: usize) -> Vec<Hit> {
        self.received.iter().take(n).cloned().collect()
    }
}

pub fn best_hit(results: &dyn RankedResults) -> Option<Hit> {
    results.top(1).into_iter().next()
}
