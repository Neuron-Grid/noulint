import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

export const processInvoice = (inputPath: string, outputPath: string) => {
    const text = readFileSync(inputPath, "utf8");
    let subtotal = 0;
    let taxed = 0;
    for (const line of text.split("\n")) {
        if (line.trim() === "") continue;
        const [name = "", price = "0", quantity = "0", category = ""] =
            line.split(",");
        const amount = Number(price) * Number(quantity);
        subtotal += amount;
        if (category !== "food") taxed += amount;
        console.log(`added ${name}: ${amount.toFixed(2)}`);
        appendFileSync("invoice-audit.log", `${name},${amount}\n`);
    }
    const tax = Math.round(taxed * 0.19 * 100) / 100;
    const total = subtotal + tax;
    writeFileSync(
        outputPath,
        `subtotal=${subtotal.toFixed(2)}\ntax=${tax.toFixed(2)}\ntotal=${total.toFixed(2)}\n`,
    );
    console.log(`invoice written to ${outputPath}`);
    return total;
};
