#[derive(Clone, Copy, Debug)]
pub enum BackoffPolicy {
    Constant { delay_ms: u64 },
    Linear { step_ms: u64, max_ms: u64 },
    Exponential { base_ms: u64, factor: u64, max_ms: u64 },
}

pub fn delay_for(policy: BackoffPolicy, attempt: u32) -> u64 {
    match policy {
        BackoffPolicy::Constant { delay_ms } => delay_ms,
        BackoffPolicy::Linear { step_ms, max_ms } => step_ms.saturating_mul(u64::from(attempt)).min(max_ms),
        BackoffPolicy::Exponential { base_ms, factor, max_ms } => {
            base_ms.saturating_mul(factor.saturating_pow(attempt.saturating_sub(1))).min(max_ms)
        }
    }
}

pub fn schedule(policy: BackoffPolicy, attempts: u32) -> Vec<u64> {
    (1..=attempts).map(|attempt| delay_for(policy, attempt)).collect()
}

pub fn total_wait_ms(policy: BackoffPolicy, attempts: u32) -> u64 {
    schedule(policy, attempts).into_iter().fold(0, u64::saturating_add)
}
