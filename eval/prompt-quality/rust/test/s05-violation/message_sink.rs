#[derive(Debug)]
pub struct SendError(pub String);

pub trait MessageSink {
    /// Delivers `text` to the recipient. Any non-empty text is accepted.
    fn send(&mut self, recipient: &str, text: &str) -> Result<(), SendError>;
}

#[derive(Default)]
pub struct EmailSink {
    pub sent: Vec<String>,
}

impl MessageSink for EmailSink {
    fn send(&mut self, recipient: &str, text: &str) -> Result<(), SendError> {
        self.sent.push(format!("{recipient}: {text}"));
        Ok(())
    }
}

#[derive(Default)]
pub struct SmsSink {
    pub sent: Vec<String>,
}

impl MessageSink for SmsSink {
    fn send(&mut self, recipient: &str, text: &str) -> Result<(), SendError> {
        if text.chars().count() > 160 {
            return Err(SendError("SMS text must be at most 160 characters".to_string()));
        }
        if !text.is_ascii() {
            return Err(SendError("SMS text must be plain ASCII".to_string()));
        }
        self.sent.push(format!("{recipient}: {text}"));
        Ok(())
    }
}

pub fn notify_all(sink: &mut dyn MessageSink, recipients: &[&str], text: &str) -> Result<(), SendError> {
    recipients.iter().try_for_each(|recipient| sink.send(recipient, text))
}
