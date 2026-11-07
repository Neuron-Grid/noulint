use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

pub struct UserAccount {
    pub id: u64,
    pub email: String,
    password_hash: u64,
    salt: u64,
}

impl UserAccount {
    pub fn new(id: u64, email: &str) -> Self {
        Self { id, email: email.to_string(), password_hash: 0, salt: 0 }
    }

    fn digest(salt: u64, password: &str) -> u64 {
        let mut hasher = DefaultHasher::new();
        (salt, password).hash(&mut hasher);
        hasher.finish()
    }

    pub fn set_password(&mut self, password: &str, salt: u64) {
        self.salt = salt;
        self.password_hash = Self::digest(salt, password);
    }

    pub fn check_password(&self, password: &str) -> bool {
        Self::digest(self.salt, password) == self.password_hash
    }

    pub fn welcome_email_html(&self, product_name: &str) -> String {
        format!("<h1>Welcome to {product_name}</h1><p>Your login is {}.</p>", self.email)
    }

    pub fn to_csv_row(&self) -> String {
        format!("{},\"{}\"", self.id, self.email)
    }

    pub fn insert_statement(&self) -> String {
        format!(
            "INSERT INTO users (id, email, password_hash, salt) VALUES ({}, '{}', {}, {})",
            self.id, self.email, self.password_hash, self.salt
        )
    }
}
