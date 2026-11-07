use std::env;

pub struct Job {
    pub id: String,
    pub weight: u64,
}

pub fn plan_batches(jobs: &[Job]) -> Vec<Vec<&Job>> {
    let workers = env::var("WORKER_COUNT")
        .ok()
        .and_then(|value| value.parse::<usize>().ok())
        .filter(|count| *count > 0)
        .unwrap_or(4);
    let mut heaviest_first: Vec<&Job> = jobs.iter().collect();
    heaviest_first.sort_by(|left, right| right.weight.cmp(&left.weight));
    let mut slots: Vec<(u64, Vec<&Job>)> = (0..workers).map(|_| (0, Vec::new())).collect();
    for job in heaviest_first {
        if let Some((load, batch)) = slots.iter_mut().min_by_key(|slot| slot.0) {
            *load = load.saturating_add(job.weight);
            batch.push(job);
        }
    }
    slots.into_iter().map(|(_, batch)| batch).filter(|batch| !batch.is_empty()).collect()
}

pub fn heaviest_batch_weight(jobs: &[Job]) -> u64 {
    plan_batches(jobs)
        .iter()
        .map(|batch| batch.iter().map(|job| job.weight).sum::<u64>())
        .max()
        .unwrap_or(0)
}
