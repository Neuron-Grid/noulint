use std::io;

pub trait LogWriter {
    fn write(&mut self, line: &str) -> io::Result<()>;
    /// Makes every previously written line visible to readers.
    fn flush(&mut self) -> io::Result<()>;
}

pub struct BufferedWriter<F: FnMut(&str) -> io::Result<()>> {
    persist: F,
    pending: Vec<String>,
}

impl<F: FnMut(&str) -> io::Result<()>> LogWriter for BufferedWriter<F> {
    fn write(&mut self, line: &str) -> io::Result<()> {
        self.pending.push(line.to_string());
        Ok(())
    }

    fn flush(&mut self) -> io::Result<()> {
        (self.persist)(&self.pending.join("\n"))?;
        self.pending.clear();
        Ok(())
    }
}

pub struct StderrWriter;

impl LogWriter for StderrWriter {
    fn write(&mut self, line: &str) -> io::Result<()> {
        use std::io::Write;
        writeln!(io::stderr(), "{line}")
    }

    fn flush(&mut self) -> io::Result<()> {
        // Standard error is unbuffered, so every written line is already visible.
        Ok(())
    }
}
