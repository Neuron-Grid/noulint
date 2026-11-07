class PostgresClient {
    constructor(readonly connectionString: string) {}

    query(sql: string, params: readonly unknown[]): { rows: unknown[] } {
        return { rows: [{ sql, params }] };
    }
}

class SmtpMailer {
    constructor(
        readonly host: string,
        readonly port: number,
    ) {}

    sendMail(to: string, subject: string, text: string): string {
        return `${this.host}:${this.port} -> ${to}: ${subject} (${text.length})`;
    }
}

export class OrderService {
    placeOrder(customerEmail: string, skus: readonly string[]): number {
        if (skus.length === 0) throw new Error("An order needs items.");
        const database = new PostgresClient(
            "postgres://orders@db.internal/orders",
        );
        const inserted = database.query(
            "INSERT INTO orders (email, skus) VALUES ($1, $2) RETURNING id",
            [customerEmail, skus.join(",")],
        );
        const mailer = new SmtpMailer("smtp.internal", 587);
        mailer.sendMail(
            customerEmail,
            "Order received",
            `Items: ${skus.join(", ")}`,
        );
        return inserted.rows.length;
    }
}
