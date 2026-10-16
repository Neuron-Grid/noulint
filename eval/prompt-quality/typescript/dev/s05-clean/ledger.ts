export interface Ledger {
    /**
     * Debits `amountCents` from the account. The amount must be a positive
     * integer; any other amount is rejected with an error.
     */
    debit(accountId: string, amountCents: number): void;
    balance(accountId: string): number;
}

export class InMemoryLedger implements Ledger {
    private readonly balances = new Map<string, number>();

    debit(accountId: string, amountCents: number): void {
        if (!Number.isInteger(amountCents) || amountCents <= 0) {
            throw new RangeError("Debit amount must be a positive integer.");
        }
        this.balances.set(accountId, this.balance(accountId) - amountCents);
    }

    balance(accountId: string): number {
        return this.balances.get(accountId) ?? 0;
    }
}

export const chargeFee = (ledger: Ledger, accountId: string): void =>
    ledger.debit(accountId, 250);
