export const orderReport = (csv: string, eurPerUsd: number): string => {
    const totals = new Map<string, number>();
    const rejected: string[] = [];
    for (const raw of csv.split("\n")) {
        const [customer = "", amountText = "", currency = ""] = raw
            .trim()
            .split(",");
        const amount = Number(amountText);
        if (customer === "" || !Number.isFinite(amount) || amount < 0) {
            rejected.push(raw);
            continue;
        }
        const eur = currency === "USD" ? amount * eurPerUsd : amount;
        totals.set(customer, (totals.get(customer) ?? 0) + eur);
    }
    const ranked = [...totals].sort((left, right) => right[1] - left[1]);
    const lines = ["customer,total_eur"];
    for (const [customer, total] of ranked) {
        lines.push(`${customer},${total.toFixed(2)}`);
    }
    lines.push(`rejected,${rejected.length}`);
    return lines.join("\n");
};
