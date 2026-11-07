export type Clock = { now: () => number };

export type Session = { userId: string; issuedAtMs: number; maxAgeMs: number };

export const isExpired = (session: Session, clock: Clock): boolean =>
    clock.now() - session.issuedAtMs > session.maxAgeMs;

export const activeUserIds = (
    sessions: readonly Session[],
    clock: Clock,
): string[] =>
    sessions
        .filter((session) => !isExpired(session, clock))
        .map((session) => session.userId);
