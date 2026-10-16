import { appendFileSync } from "node:fs";

export type Signup = { email: string; age: number; country: string };

const ALLOWED_COUNTRIES = new Set(["DE", "FR", "JP", "US"]);

export const acceptSignups = async (
    rows: readonly Signup[],
): Promise<Signup[]> => {
    const accepted: Signup[] = [];
    for (const row of rows) {
        const problems = [
            row.email.includes("@") ? "" : "email",
            row.age >= 16 ? "" : "age",
            ALLOWED_COUNTRIES.has(row.country) ? "" : "country",
        ].filter(Boolean);
        if (problems.length === 0) {
            accepted.push(row);
            continue;
        }
        appendFileSync(
            "rejected-signups.csv",
            `${row.email},${problems.join("|")}\n`,
        );
        await fetch("https://alerts.internal.example/hooks/signups", {
            method: "POST",
            body: JSON.stringify({ email: row.email, problems }),
        });
    }
    console.log(`accepted ${accepted.length} of ${rows.length}`);
    return accepted;
};
