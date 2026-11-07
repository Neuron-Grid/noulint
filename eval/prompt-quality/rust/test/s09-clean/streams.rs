pub trait Readable {
    fn read_chunk(&mut self, max_bytes: usize) -> Vec<u8>;
}

pub trait Seekable {
    fn seek(&mut self, offset: usize);
    fn position(&self) -> usize;
}

pub struct MemoryFile {
    bytes: Vec<u8>,
    offset: usize,
}

impl Readable for MemoryFile {
    fn read_chunk(&mut self, max_bytes: usize) -> Vec<u8> {
        let end = self.offset.saturating_add(max_bytes).min(self.bytes.len());
        let chunk = self.bytes.get(self.offset..end).map(<[u8]>::to_vec).unwrap_or_default();
        self.offset = end;
        chunk
    }
}

impl Seekable for MemoryFile {
    fn seek(&mut self, offset: usize) {
        self.offset = offset.min(self.bytes.len());
    }

    fn position(&self) -> usize {
        self.offset
    }
}

pub struct SocketStream<F: FnMut(usize) -> Vec<u8>> {
    receive: F,
}

impl<F: FnMut(usize) -> Vec<u8>> Readable for SocketStream<F> {
    fn read_chunk(&mut self, max_bytes: usize) -> Vec<u8> {
        (self.receive)(max_bytes)
    }
}
