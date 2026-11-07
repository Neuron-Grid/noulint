export let lastParseError = "";

export const parsePort = (text: string): number => {
    lastParseError = "";
    const value = Number(text.trim());
    if (!Number.isInteger(value)) {
        lastParseError = `not a number: ${text}`;
        return -1;
    }
    if (value < 1 || value > 65535) {
        lastParseError = `out of range: ${value}`;
        return 0;
    }
    return value;
};

export const listenAddress = (host: string, portText: string): string => {
    const port = parsePort(portText);
    return port > 0 ? `${host}:${port}` : `${host}:8080`;
};
