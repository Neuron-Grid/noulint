import { createHash } from "node:crypto";

export type Database = Map<string, { email: string; passwordHash: string }>;
export type Outbox = { to: string; subject: string; body: string }[];
export type SignupStats = Map<string, number>;

export const registerUser = (
    form: { email: string; password: string },
    database: Database,
    outbox: Outbox,
    stats: SignupStats,
): string => {
    const email = form.email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+$/.test(email) || form.password.length < 10) {
        return "<p class='error'>Invalid email or password.</p>";
    }
    if (database.has(email)) return "<p class='error'>Already registered.</p>";
    const passwordHash = createHash("sha256")
        .update(`${email}:${form.password}`)
        .digest("hex");
    database.set(email, { email, passwordHash });
    outbox.push({
        to: email,
        subject: "Welcome aboard",
        body: `Hello ${email.split("@")[0]}, thanks for joining. Confirm within 7 days.`,
    });
    const domain = email.split("@")[1] ?? "unknown";
    stats.set("total", (stats.get("total") ?? 0) + 1);
    stats.set(`domain:${domain}`, (stats.get(`domain:${domain}`) ?? 0) + 1);
    return `<h1>Welcome!</h1><p>We sent a confirmation to ${email}.</p>`;
};
