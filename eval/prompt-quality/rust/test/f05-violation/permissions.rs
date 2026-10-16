use std::cell::RefCell;

pub struct User {
    pub id: String,
    pub roles: Vec<String>,
}

pub struct Document {
    pub id: String,
    pub owner_id: String,
    pub locked: bool,
}

thread_local! {
    pub static CURRENT_USER: RefCell<Option<User>> = const { RefCell::new(None) };
}

pub fn can_edit(document: &Document) -> bool {
    CURRENT_USER.with(|current| match current.borrow().as_ref() {
        Some(user) if !document.locked => {
            user.id == document.owner_id || user.roles.iter().any(|role| role == "editor")
        }
        _ => false,
    })
}

pub fn editable_ids(documents: &[Document]) -> Vec<&str> {
    documents.iter().filter(|document| can_edit(document)).map(|document| document.id.as_str()).collect()
}
