use std::collections::HashMap;

#[derive(Debug)]
pub struct StoreError(pub String);

pub trait BlobStore {
    /// Stores `data` under `key`. Any non-empty key and any payload size are
    /// accepted; a later `get` with the same key returns the same bytes.
    fn put(&mut self, key: &str, data: &[u8]) -> Result<(), StoreError>;
    fn get(&self, key: &str) -> Option<Vec<u8>>;
}

#[derive(Default)]
pub struct MemoryBlobStore {
    blobs: HashMap<String, Vec<u8>>,
}

impl BlobStore for MemoryBlobStore {
    fn put(&mut self, key: &str, data: &[u8]) -> Result<(), StoreError> {
        self.blobs.insert(key.to_string(), data.to_vec());
        Ok(())
    }

    fn get(&self, key: &str) -> Option<Vec<u8>> {
        self.blobs.get(key).cloned()
    }
}

#[derive(Default)]
pub struct LegacyFtpBlobStore {
    files: HashMap<String, Vec<u8>>,
}

impl BlobStore for LegacyFtpBlobStore {
    fn put(&mut self, key: &str, data: &[u8]) -> Result<(), StoreError> {
        let short_lowercase = (1..=8).contains(&key.len())
            && key.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
        if !short_lowercase {
            return Err(StoreError("FTP keys must be 1-8 lowercase characters".to_string()));
        }
        if data.len() > 1024 {
            return Err(StoreError("FTP uploads are limited to 1 KiB".to_string()));
        }
        self.files.insert(key.to_string(), data.to_vec());
        Ok(())
    }

    fn get(&self, key: &str) -> Option<Vec<u8>> {
        self.files.get(key).cloned()
    }
}

pub fn backup(store: &mut dyn BlobStore, name: &str, data: &[u8]) -> Result<(), StoreError> {
    store.put(&format!("backups/{name}"), data)
}
