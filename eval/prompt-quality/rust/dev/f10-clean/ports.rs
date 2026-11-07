use std::fmt;

#[derive(Debug, PartialEq)]
pub enum PortError {
    NotANumber(String),
    OutOfRange(u32),
}

impl fmt::Display for PortError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PortError::NotANumber(text) => write!(formatter, "not a number: {text}"),
            PortError::OutOfRange(value) => write!(formatter, "out of range: {value}"),
        }
    }
}

pub fn parse_port(text: &str) -> Result<u16, PortError> {
    let value: u32 = text.trim().parse().map_err(|_| PortError::NotANumber(text.to_string()))?;
    match u16::try_from(value) {
        Ok(port) if port > 0 => Ok(port),
        _ => Err(PortError::OutOfRange(value)),
    }
}

pub fn listen_address(host: &str, port_text: &str) -> Result<String, PortError> {
    parse_port(port_text).map(|port| format!("{host}:{port}"))
}
