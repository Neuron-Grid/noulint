import { createHash, randomBytes } from "node:crypto";

export class UserAccount {
    constructor(
        readonly id: number,
        readonly email: string,
        private passwordHash = "",
        private salt = "",
    ) {}

    setPassword(password: string): void {
        this.salt = randomBytes(16).toString("hex");
        this.passwordHash = createHash("sha256")
            .update(this.salt + password)
            .digest("hex");
    }

    checkPassword(password: string): boolean {
        return (
            createHash("sha256")
                .update(this.salt + password)
                .digest("hex") === this.passwordHash
        );
    }

    welcomeEmailHtml(productName: string): string {
        return `<h1>Welcome to ${productName}</h1><p>Your login is ${this.email}.</p>`;
    }

    toCsvRow(): string {
        return [this.id, JSON.stringify(this.email)].join(",");
    }

    insertStatement(): string {
        return `INSERT INTO users (id, email, password_hash, salt) VALUES (${this.id}, '${this.email}', '${this.passwordHash}', '${this.salt}')`;
    }
}
