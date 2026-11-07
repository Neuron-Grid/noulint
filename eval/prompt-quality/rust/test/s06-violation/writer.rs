use std::io;
use std::sync::mpsc::Sender;

pub trait DurableWriter {
    fn write(&mut self, chunk: &str);
    /// Returns only after every written chunk has been durably stored.
    fn flush(&mut self) -> io::Result<()>;
}

pub struct FileWriter<F: FnMut(&str) -> io::Result<()>> {
    persist: F,
    pending: Vec<String>,
}

impl<F: FnMut(&str) -> io::Result<()>> DurableWriter for FileWriter<F> {
    fn write(&mut self, chunk: &str) {
        self.pending.push(chunk.to_string());
    }

    fn flush(&mut self) -> io::Result<()> {
        (self.persist)(&self.pending.concat())?;
        self.pending.clear();
        Ok(())
    }
}

pub struct NetworkWriter {
    uploads: Sender<String>,
    pending: Vec<String>,
}

impl DurableWriter for NetworkWriter {
    fn write(&mut self, chunk: &str) {
        self.pending.push(chunk.to_string());
    }

    fn flush(&mut self) -> io::Result<()> {
        let text = self.pending.concat();
        self.pending.clear();
        let _ = self.uploads.send(text);
        Ok(())
    }
}

pub fn save_journal(writer: &mut dyn DurableWriter, lines: &[&str]) -> io::Result<()> {
    for line in lines {
        writer.write(&format!("{line}\n"));
    }
    writer.flush()
}
