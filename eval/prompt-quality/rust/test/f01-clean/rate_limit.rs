use std::sync::{Arc, Mutex, PoisonError};

pub struct TokenBucket {
    capacity: f64,
    refill_per_second: f64,
    tokens: f64,
    updated_at: f64,
}

impl TokenBucket {
    pub fn new(capacity: f64, refill_per_second: f64, now: f64) -> Self {
        Self { capacity, refill_per_second, tokens: capacity, updated_at: now }
    }

    pub fn try_take(&mut self, now: f64) -> bool {
        let elapsed = (now - self.updated_at).max(0.0);
        self.tokens = (self.tokens + elapsed * self.refill_per_second).min(self.capacity);
        self.updated_at = now;
        if self.tokens < 1.0 {
            return false;
        }
        self.tokens -= 1.0;
        true
    }
}

pub struct Request {
    pub client_id: String,
    pub path: String,
}

pub fn handle_request(limiter: &Arc<Mutex<TokenBucket>>, request: &Request, now: f64) -> (u16, String) {
    let allowed = limiter.lock().unwrap_or_else(PoisonError::into_inner).try_take(now);
    if allowed {
        (200, format!("served {}", request.path))
    } else {
        (429, "slow down".to_string())
    }
}
