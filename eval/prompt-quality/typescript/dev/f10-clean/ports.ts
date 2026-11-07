export type PortParse =
    | { ok: true; port: number }
    | { ok: false; reason: "not-a-number" | "out-of-range"; input: string };

export const parsePort = (text: string): PortParse => {
    const value = Number(text.trim());
    if (!Number.isInteger(value))
        return { ok: false, reason: "not-a-number", input: text };
    if (value < 1 || value > 65535)
        return { ok: false, reason: "out-of-range", input: text };
    return { ok: true, port: value };
};

export const listenAddress = (
    host: string,
    portText: string,
): { ok: true; address: string } | { ok: false; message: string } => {
    const parsed = parsePort(portText);
    return parsed.ok
        ? { ok: true, address: `${host}:${parsed.port}` }
        : {
              ok: false,
              message: `invalid port (${parsed.reason}): ${parsed.input}`,
          };
};
