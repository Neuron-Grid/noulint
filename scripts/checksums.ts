import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DIST_DIR = "dist";
const ARTIFACT_NAME =
    /^plumbline-(?:darwin-arm64|darwin-x64|linux-x64|windows-x64\.exe)$/;
const artifacts = readdirSync(DIST_DIR)
    .filter((name) => ARTIFACT_NAME.test(name))
    .sort();

if (artifacts.length === 0) {
    throw new Error("No Plumbline release artifacts found in dist.");
}

const lines = artifacts.map((name) => {
    const path = join(DIST_DIR, name);
    const checksum = createHash("sha256")
        .update(readFileSync(path))
        .digest("hex");
    const line = `${checksum}  ${name}`;
    writeFileSync(`${path}.sha256`, `${line}\n`);
    return line;
});

writeFileSync(join(DIST_DIR, "SHA256SUMS"), `${lines.join("\n")}\n`);
