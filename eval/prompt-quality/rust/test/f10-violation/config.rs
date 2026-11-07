use std::collections::HashMap;
use std::fs;
use std::path::Path;

pub fn load_config(path: &Path) -> HashMap<String, String> {
    let Ok(text) = fs::read_to_string(path) else {
        return HashMap::new();
    };
    text.lines()
        .filter_map(|line| line.split_once('='))
        .map(|(key, value)| (key.trim().to_string(), value.trim().to_string()))
        .collect()
}

pub fn timeout_seconds(config: &HashMap<String, String>) -> u64 {
    config.get("timeout_seconds").and_then(|value| value.parse().ok()).unwrap_or(30)
}

pub fn endpoint(config: &HashMap<String, String>) -> String {
    config.get("endpoint").cloned().unwrap_or_else(|| "https://api.example.com".to_string())
}

pub fn client_settings(path: &Path) -> (u64, String) {
    let config = load_config(path);
    (timeout_seconds(&config), endpoint(&config))
}
