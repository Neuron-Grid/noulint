/** Frame layout of protocol version 1: one type byte followed by the payload. */
export type Frame =
    | { type: "hello"; version: number }
    | { type: "data"; payload: Uint8Array }
    | { type: "close"; code: number };

export const decodeFrame = (bytes: Uint8Array): Frame | { type: "invalid" } => {
    const [kind, first = 0] = bytes;
    switch (kind) {
        case 0x01:
            return { type: "hello", version: first };
        case 0x02:
            return { type: "data", payload: bytes.subarray(1) };
        case 0x03:
            return { type: "close", code: first };
        default:
            return { type: "invalid" };
    }
};

export const encodeClose = (code: number): Uint8Array =>
    Uint8Array.of(0x03, code & 0xff);
