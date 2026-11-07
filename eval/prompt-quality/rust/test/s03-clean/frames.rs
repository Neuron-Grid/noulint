/// Frame layout of protocol version 1: one type byte followed by the payload.
#[derive(Debug, PartialEq)]
pub enum Frame<'a> {
    Hello { version: u8 },
    Data { payload: &'a [u8] },
    Close { code: u8 },
}

#[derive(Debug, PartialEq)]
pub struct InvalidFrame;

pub fn decode_frame(bytes: &[u8]) -> Result<Frame<'_>, InvalidFrame> {
    let (&kind, rest) = bytes.split_first().ok_or(InvalidFrame)?;
    let first = rest.first().copied().unwrap_or(0);
    match kind {
        0x01 => Ok(Frame::Hello { version: first }),
        0x02 => Ok(Frame::Data { payload: rest }),
        0x03 => Ok(Frame::Close { code: first }),
        _ => Err(InvalidFrame),
    }
}

pub fn encode_close(code: u8) -> [u8; 2] {
    [0x03, code]
}
