const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
});

export const withoutCarriageReturn = (line: string) =>
    line.endsWith("\r") ? line.slice(0, -1) : line;

const pathEscapes: Readonly<Record<string, number>> = {
    a: 7,
    b: 8,
    t: 9,
    n: 10,
    v: 11,
    f: 12,
    r: 13,
    '"': 34,
    "\\": 92,
};

const readPathEscape = (text: string, index: number) => {
    const escaped = text[index + 1];
    if (escaped === undefined) return null;
    const escapedByte = pathEscapes[escaped];
    if (escapedByte !== undefined)
        return { bytes: [escapedByte], end: index + 2 };

    let octal = "";
    while (octal.length < 3) {
        const digit = text[index + 1 + octal.length];
        if (digit === undefined || digit < "0" || digit > "7") break;
        octal += digit;
    }
    if (octal.length === 0) return null;
    const octalByte = Number.parseInt(octal, 8);
    return octalByte > 255
        ? null
        : { bytes: [octalByte], end: index + 1 + octal.length };
};

const readPathLiteral = (text: string, index: number) => {
    const codePoint = text.codePointAt(index);
    if (
        codePoint === undefined ||
        (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ) {
        return null;
    }
    const literal = String.fromCodePoint(codePoint);
    return { bytes: utf8Encoder.encode(literal), end: index + literal.length };
};

const decodePathBytes = (bytes: readonly number[], end: number) => {
    try {
        const value = utf8Decoder.decode(new Uint8Array(bytes));
        return value.includes("\0") ? null : { value, end };
    } catch {
        return null;
    }
};

const readQuotedPath = (text: string, start: number) => {
    if (text[start] !== '"') return null;
    const bytes: number[] = [];
    let index = start + 1;

    while (index < text.length) {
        if (text[index] === '"') return decodePathBytes(bytes, index + 1);
        const token =
            text[index] === "\\"
                ? readPathEscape(text, index)
                : readPathLiteral(text, index);
        if (token === null) return null;
        bytes.push(...token.bytes);
        index = token.end;
    }

    return null;
};

const decodeWholePath = (text: string) => {
    if (!text.startsWith('"'))
        return text.length > 0 && !text.includes("\0") ? text : null;
    const token = readQuotedPath(text, 0);
    return token !== null && token.end === text.length ? token.value : null;
};

const decodeDiffFilePaths = (
    oldEncodedPath: string,
    newEncodedPath: string,
) => {
    const oldPath = decodeWholePath(oldEncodedPath);
    const newPath = decodeWholePath(newEncodedPath);
    if (
        oldPath === null ||
        newPath === null ||
        !oldPath.startsWith("a/") ||
        oldPath.length === 2 ||
        !newPath.startsWith("b/") ||
        newPath.length === 2
    ) {
        return null;
    }

    return { oldPath: oldPath.slice(2), newPath: newPath.slice(2) };
};

const pathsMatchChangedPaths = (
    paths: { oldPath: string; newPath: string },
    changedPaths: ReadonlySet<string>,
) =>
    paths.oldPath === paths.newPath
        ? changedPaths.has(paths.oldPath)
        : changedPaths.has(paths.oldPath) && changedPaths.has(paths.newPath);

/** Splits a quoted `diff --git` header into its old token and the new path after spaces. */
const parseQuotedHeader = (body: string, changedPaths: ReadonlySet<string>) => {
    const oldToken = readQuotedPath(body, 0);
    if (oldToken === null || body[oldToken.end] !== " ") return null;
    const newEncodedPath = body.slice(oldToken.end + 1).replace(/^ +/u, "");
    const paths = decodeDiffFilePaths(oldToken.value, newEncodedPath);
    return paths !== null && pathsMatchChangedPaths(paths, changedPaths)
        ? paths
        : null;
};

/** An unquoted header is ambiguous unless exactly one space split names changed paths. */
const parseUnquotedHeader = (
    body: string,
    changedPaths: ReadonlySet<string>,
) => {
    const separators = Array.from(body.matchAll(/ /gu), ({ index }) => index);
    const matches = separators.flatMap((separator) => {
        const paths = decodeDiffFilePaths(
            body.slice(0, separator),
            body.slice(separator + 1),
        );
        return paths !== null && pathsMatchChangedPaths(paths, changedPaths)
            ? [paths]
            : [];
    });
    return matches.length === 1 ? (matches[0] ?? null) : null;
};

export const parseDiffFilePaths = (
    line: string,
    changedPaths: ReadonlySet<string>,
) => {
    const body = withoutCarriageReturn(line).slice("diff --git ".length);
    return body.startsWith('"')
        ? parseQuotedHeader(body, changedPaths)
        : parseUnquotedHeader(body, changedPaths);
};

/** The path of a `---`/`+++` marker body: a quoted token or the text before a tab. */
const markerPath = (body: string) => {
    if (!body.startsWith('"')) {
        const tab = body.indexOf("\t");
        return tab < 0 ? body : body.slice(0, tab);
    }
    const token = readQuotedPath(body, 0);
    if (token === null) return null;
    const suffix = body.slice(token.end);
    return suffix === "" || suffix.startsWith("\t") ? token.value : null;
};

export const parsePatchMarker = (line: string, prefix: "a" | "b") => {
    const path = markerPath(withoutCarriageReturn(line).slice(4));
    if (path === null) return null;
    if (path === "/dev/null") return { path: null };
    if (!path.startsWith(`${prefix}/`) || path.length === 2) return null;
    return { path: path.slice(2) };
};
