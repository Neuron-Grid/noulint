use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};

pub struct Email {
    pub to: String,
    pub subject: String,
    pub body: String,
}

pub fn register_user(
    email: &str,
    password: &str,
    database: &mut HashMap<String, u64>,
    outbox: &mut Vec<Email>,
    stats: &mut HashMap<String, u64>,
) -> String {
    let email = email.trim().to_lowercase();
    let Some((local, domain)) = email.split_once('@') else {
        return "<p class='error'>Invalid email.</p>".to_string();
    };
    if password.len() < 10 || database.contains_key(&email) {
        return "<p class='error'>Invalid password or already registered.</p>".to_string();
    }
    let mut hasher = DefaultHasher::new();
    (email.as_str(), password).hash(&mut hasher);
    database.insert(email.clone(), hasher.finish());
    outbox.push(Email {
        to: email.clone(),
        subject: "Welcome aboard".to_string(),
        body: format!("Hello {local}, thanks for joining. Confirm within 7 days."),
    });
    *stats.entry("total".to_string()).or_default() += 1;
    *stats.entry(format!("domain:{domain}")).or_default() += 1;
    format!("<h1>Welcome!</h1><p>We sent a confirmation to {email}.</p>")
}
