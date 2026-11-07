use std::collections::BTreeMap;

pub enum QueryValue {
    Text(String),
    Number(i64),
    Flag(bool),
    List(Vec<String>),
}

fn encode(text: &str) -> String {
    text.bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                char::from(byte).to_string()
            }
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

pub fn build_query_string(params: &BTreeMap<String, QueryValue>) -> String {
    let mut parts = Vec::new();
    for (key, value) in params {
        match value {
            QueryValue::Text(text) => parts.push(format!("{}={}", encode(key), encode(text))),
            QueryValue::Number(number) => parts.push(format!("{}={number}", encode(key))),
            QueryValue::Flag(flag) => parts.push(format!("{}={flag}", encode(key))),
            QueryValue::List(items) => {
                parts.extend(items.iter().map(|item| format!("{}={}", encode(key), encode(item))))
            }
        }
    }
    if parts.is_empty() {
        String::new()
    } else {
        format!("?{}", parts.join("&"))
    }
}
