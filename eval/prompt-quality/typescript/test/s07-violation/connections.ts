export interface Connection {
    query(sql: string): string[];
    /** Releases the connection. Calling close more than once has no effect. */
    close(): void;
}

export class DirectConnection implements Connection {
    private state: "open" | "closed" = "open";

    query(sql: string): string[] {
        return this.state === "open" ? [sql] : [];
    }

    close(): void {
        this.state = "closed";
    }
}

export class PooledConnection implements Connection {
    private state: "leased" | "released" = "leased";

    constructor(private readonly pool: Connection[]) {}

    query(sql: string): string[] {
        return [sql];
    }

    close(): void {
        if (this.state === "released")
            throw new Error("Connection already returned to the pool.");
        this.state = "released";
        this.pool.push(this);
    }
}

export const withConnection = <T>(
    connection: Connection,
    run: (c: Connection) => T,
): T => {
    try {
        return run(connection);
    } finally {
        connection.close();
    }
};
