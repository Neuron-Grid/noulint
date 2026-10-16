#[derive(Clone, Debug, PartialEq)]
pub struct AuditEvent {
    pub at: u64,
    pub actor: String,
    pub action: String,
}

pub trait Clock {
    fn now(&self) -> u64;
}

pub trait EventSink {
    fn append(&mut self, event: AuditEvent);
}

pub struct AuditTrail<C: Clock, S: EventSink> {
    clock: C,
    sink: S,
}

impl<C: Clock, S: EventSink> AuditTrail<C, S> {
    pub fn new(clock: C, sink: S) -> Self {
        Self { clock, sink }
    }

    pub fn record(&mut self, actor: &str, action: &str) -> AuditEvent {
        let event = AuditEvent { at: self.clock.now(), actor: actor.to_string(), action: action.to_string() };
        self.sink.append(event.clone());
        event
    }
}
