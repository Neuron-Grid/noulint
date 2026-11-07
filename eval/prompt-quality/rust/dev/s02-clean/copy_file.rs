use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::Path;

const CHUNK_BYTES: usize = 64 * 1024;

pub fn copy_file(source: &Path, destination: &Path) -> io::Result<u64> {
    if source == destination {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "source and destination must differ"));
    }
    let mut reader = File::open(source)?;
    if !reader.metadata()?.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "source is not a regular file"));
    }
    let mut writer = OpenOptions::new().write(true).create_new(true).open(destination)?;
    let mut buffer = vec![0u8; CHUNK_BYTES];
    let mut copied: u64 = 0;
    loop {
        let read = reader.read(&mut buffer)?;
        let Some(chunk) = buffer.get(..read).filter(|chunk| !chunk.is_empty()) else {
            break;
        };
        writer.write_all(chunk)?;
        copied = copied.saturating_add(u64::try_from(read).unwrap_or(u64::MAX));
    }
    writer.sync_all()?;
    Ok(copied)
}
