export type Entry = {
    accountId: string;
    amountCents: number;
    date: string;
    paid: boolean;
};

export const closeMonth = (
    entries: readonly Entry[],
    month: string,
    annualRate: number,
): {
    kept: Entry[];
    archived: Entry[];
    statements: string[];
    taxReport: string;
} => {
    const balances = new Map<string, number>();
    for (const entry of entries) {
        balances.set(
            entry.accountId,
            (balances.get(entry.accountId) ?? 0) + entry.amountCents,
        );
    }
    const statements: string[] = [];
    let interestTotal = 0;
    for (const [accountId, balance] of balances) {
        const interest =
            balance > 0 ? Math.round((balance * annualRate) / 12) : 0;
        const lateFee = entries.some(
            (entry) => entry.accountId === accountId && !entry.paid,
        )
            ? 1500
            : 0;
        interestTotal += interest;
        statements.push(
            `Statement ${month} for ${accountId}\nBalance: ${(balance / 100).toFixed(2)}\nInterest: ${(interest / 100).toFixed(2)}\nLate fee: ${(lateFee / 100).toFixed(2)}`,
        );
    }
    const archived = entries.filter(
        (entry) => entry.paid && entry.date < `${month}-01`,
    );
    const kept = entries.filter((entry) => !archived.includes(entry));
    const taxReport = `month=${month};interest_paid=${interestTotal};withholding=${Math.round(interestTotal * 0.25)}`;
    return { kept, archived, statements, taxReport };
};
