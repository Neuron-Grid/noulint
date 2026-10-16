export type Account = { id: string; trialStartedAt: string; trialDays: number };

export type TrialStatus = {
    accountId: string;
    daysLeft: number;
    expired: boolean;
};

const DAY_MS = 24 * 60 * 60 * 1000;

export const trialStatus = (account: Account): TrialStatus => {
    const started = Date.parse(account.trialStartedAt);
    const elapsedDays = Math.floor((Date.now() - started) / DAY_MS);
    const daysLeft = Math.max(0, account.trialDays - elapsedDays);
    return { accountId: account.id, daysLeft, expired: daysLeft === 0 };
};

export const accountsToNotify = (accounts: readonly Account[]): string[] =>
    accounts
        .map(trialStatus)
        .filter((status) => status.daysLeft > 0 && status.daysLeft <= 3)
        .map((status) => status.accountId);
