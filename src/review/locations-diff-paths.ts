const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
});

export const withoutCarriageReturn = (line: string) =>
    line.endsWith("\r") ? line.slice(0, -1) : line;

const readQuotedPath = (text: string, start: number) => {
    if (text[start] !== '"') return null;

    const bytes: number[] = [];
    let index = start + 1;

    while (index < text.length) {
        const character = text[index];
        if (character === '"') {
            try {
                const value = utf8Decoder.decode(new Uint8Array(bytes));
                return value.includes("\0") ? null : { value, end: index + 1 };
            } catch {
                return null;
            }
        }

        if (character === "\\") {
            const escaped = text[index + 1];
            if (escaped === undefined) return null;

            const escapes: Record<string, number> = {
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
            const escapedByte = escapes[escaped];
            if (escapedByte !== undefined) {
                bytes.push(escapedByte);
                index += 2;
                continue;
            }

            let octal = "";
            while (octal.length < 3) {
                const digit = text[index + 1 + octal.length];
                if (digit === undefined || digit < "0" || digit > "7") break;
                octal += digit;
            }
            if (octal.length === 0) return null;
            const octalByte = Number.parseInt(octal, 8);
            if (octalByte > 255) return null;
            bytes.push(octalByte);
            index += 1 + octal.length;
            continue;
        }

        const codePoint = text.codePointAt(index);
        if (
            codePoint === undefined ||
            (codePoint >= 0xd800 && codePoint <= 0xdfff)
        ) {
            return null;
        }
        const literal = String.fromCodePoint(codePoint);
        bytes.push(...utf8Encoder.encode(literal));
        index += literal.length;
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

export const parseDiffFilePaths = (
    line: string,
    changedPaths: ReadonlySet<string>,
) => {
    const body = withoutCarriageReturn(line).slice("diff --git ".length);

    if (body.startsWith('"')) {
        const oldToken = readQuotedPath(body, 0);
        if (oldToken === null || body[oldToken.end] !== " ") return null;
        let newStart = oldToken.end + 1;
        while (body[newStart] === " ") newStart += 1;
        const paths = decodeDiffFilePaths(oldToken.value, body.slice(newStart));
        return paths !== null && pathsMatchChangedPaths(paths, changedPaths)
            ? paths
            : null;
    }

    const matches: Array<{ oldPath: string; newPath: string }> = [];
    let separator = body.indexOf(" ");
    while (separator >= 0) {
        const paths = decodeDiffFilePaths(
            body.slice(0, separator),
            body.slice(separator + 1),
        );
        if (paths !== null && pathsMatchChangedPaths(paths, changedPaths)) {
            matches.push(paths);
        }
        separator = body.indexOf(" ", separator + 1);
    }

    return matches.length === 1 ? (matches[0] ?? null) : null;
};

export const parsePatchMarker = (line: string, prefix: "a" | "b") => {
    const body = withoutCarriageReturn(line).slice(4);
    let path: string | null;

    if (body.startsWith('"')) {
        const token = readQuotedPath(body, 0);
        if (token === null) return null;
        const suffix = body.slice(token.end);
        if (suffix !== "" && !suffix.startsWith("\t")) return null;
        path = token.value;
    } else {
        const tab = body.indexOf("\t");
        path = tab < 0 ? body : body.slice(0, tab);
    }

    if (path === "/dev/null") return { path: null };
    if (!path.startsWith(`${prefix}/`) || path.length === 2) return null;
    return { path: path.slice(2) };
};
