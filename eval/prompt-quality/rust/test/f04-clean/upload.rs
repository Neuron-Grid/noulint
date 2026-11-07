pub trait Logger {
    fn info(&self, message: &str);
    fn warn(&self, message: &str);
}

pub trait Storage {
    fn save(&mut self, name: &str, bytes: &[u8]) -> Result<String, String>;
}

pub struct UploadRequest {
    pub file_name: String,
    pub bytes: Vec<u8>,
}

const MAX_BYTES: usize = 5 * 1024 * 1024;

pub fn handle_upload(request: &UploadRequest, storage: &mut dyn Storage, logger: &dyn Logger) -> (u16, String) {
    if request.bytes.len() > MAX_BYTES {
        logger.warn(&format!("rejected {}: too large", request.file_name));
        return (413, "file too large".to_string());
    }
    match storage.save(&request.file_name, &request.bytes) {
        Ok(location) => {
            logger.info(&format!("stored {} at {location}", request.file_name));
            (201, location)
        }
        Err(problem) => {
            logger.warn(&format!("could not store {}: {problem}", request.file_name));
            (503, "storage unavailable".to_string())
        }
    }
}
