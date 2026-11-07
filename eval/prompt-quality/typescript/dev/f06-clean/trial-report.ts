export type Account = { id: string; trialStartedAt: string; trialDays: number };

const DAY_MS = 24 * 60 * 60 * 1000;

export const daysLeft = (account: Account, nowMs: number): number => {
    const elapsed = Math.floor(
        (nowMs - Date.parse(account.trialStartedAt)) / DAY_MS,
    );
    return Math.max(0, account.trialDays - elapsed);
};

export const expiringSoon = (
    accounts: readonly Account[],
    nowMs: number,
): string[] =>
    accounts
        .filter((account) => {
            const left = daysLeft(account, nowMs);
            return left > 0 && left <= 3;
        })
        .map((account) => account.id);

export const main = (accounts: readonly Account[]): void => {
    const now = Date.now();
    for (const id of expiringSoon(accounts, now)) console.log(id);
};
