pub trait Clock {
    fn now(&self) -> u64;
}

pub struct Session {
    pub user_id: String,
    pub issued_at: u64,
    pub max_age: u64,
}

pub fn is_expired(session: &Session, clock: &dyn Clock) -> bool {
    clock.now().saturating_sub(session.issued_at) > session.max_age
}

pub fn active_user_ids<'a>(sessions: &'a [Session], clock: &dyn Clock) -> Vec<&'a str> {
    sessions
        .iter()
        .filter(|session| !is_expired(session, clock))
        .map(|session| session.user_id.as_str())
        .collect()
}
