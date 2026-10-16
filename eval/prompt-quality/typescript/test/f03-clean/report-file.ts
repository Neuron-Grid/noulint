import { renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const saveReport = (
    directory: string,
    name: string,
    text: string,
): string => {
    if (name.includes("/") || name.startsWith(".")) {
        throw new Error(`Unsafe report name: ${name}`);
    }
    const target = join(directory, name);
    const temporary = join(directory, `.${name}.tmp`);
    try {
        writeFileSync(temporary, text, { flag: "wx", mode: 0o644 });
        renameSync(temporary, target);
    } catch (error) {
        rmSync(temporary, { force: true });
        throw error;
    }
    return target;
};
