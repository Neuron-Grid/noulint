use std::collections::HashMap;

#[derive(Clone, Debug, PartialEq)]
pub struct User {
    pub id: String,
    pub name: String,
}

pub trait UserDirectory {
    /// Returns the user with `id`, or `None` when no such user exists.
    fn find(&self, id: &str) -> Option<&User>;
}

pub struct MapDirectory {
    users: HashMap<String, User>,
}

impl MapDirectory {
    pub fn new(users: Vec<User>) -> Self {
        Self { users: users.into_iter().map(|user| (user.id.clone(), user)).collect() }
    }
}

impl UserDirectory for MapDirectory {
    fn find(&self, id: &str) -> Option<&User> {
        self.users.get(id)
    }
}

pub fn display_name(directory: &dyn UserDirectory, id: &str) -> String {
    directory.find(id).map_or_else(|| format!("unknown user {id}"), |user| user.name.clone())
}
