use std::fs;
use std::io;
use std::path::Path;

#[derive(Debug, PartialEq)]
pub struct Profile {
    pub name: String,
    pub email: String,
}

#[derive(Debug, PartialEq)]
pub enum ProfileLoad {
    Loaded(Profile),
    Invalid(String),
    Unavailable(String),
}

pub fn read_profile_file(path: &Path) -> io::Result<String> {
    fs::read_to_string(path)
}

pub fn parse_profile(text: &str) -> ProfileLoad {
    let mut name = None;
    let mut email = None;
    for (key, value) in text.lines().filter_map(|line| line.split_once(':')) {
        match key.trim() {
            "name" => name = Some(value.trim().to_string()),
            "email" => email = Some(value.trim().to_string()),
            _ => {}
        }
    }
    match (name, email) {
        (Some(name), Some(email)) => ProfileLoad::Loaded(Profile { name, email }),
        _ => ProfileLoad::Invalid("name and email are required".to_string()),
    }
}

pub fn load_profile(path: &Path) -> ProfileLoad {
    match read_profile_file(path) {
        Ok(text) => parse_profile(&text),
        Err(error) => ProfileLoad::Unavailable(error.to_string()),
    }
}
