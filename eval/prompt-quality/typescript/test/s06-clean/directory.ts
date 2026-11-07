export type User = { id: string; name: string };

export interface UserDirectory {
    /** Returns the user with `id`, or undefined when no such user exists. */
    find(id: string): User | undefined;
}

export class MapDirectory implements UserDirectory {
    private readonly users: ReadonlyMap<string, User>;

    constructor(users: readonly User[]) {
        this.users = new Map(users.map((user) => [user.id, user]));
    }

    find(id: string): User | undefined {
        return this.users.get(id);
    }
}

export const displayName = (directory: UserDirectory, id: string): string =>
    directory.find(id)?.name ?? `unknown user ${id}`;
