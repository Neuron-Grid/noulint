export type PaymentMethod = "card" | "paypal" | "bank_transfer" | "crypto";

export const fee = (method: PaymentMethod, amountCents: number): number => {
    switch (method) {
        case "card":
            return Math.round(amountCents * 0.029) + 30;
        case "paypal":
            return Math.round(amountCents * 0.034) + 35;
        case "bank_transfer":
            return 50;
        case "crypto":
            return Math.round(amountCents * 0.01);
    }
};

export const validate = (
    method: PaymentMethod,
    details: Readonly<Record<string, string | undefined>>,
): boolean => {
    if (method === "card") return /^\d{16}$/.test(details["number"] ?? "");
    if (method === "paypal") return (details["email"] ?? "").includes("@");
    if (method === "bank_transfer") return (details["iban"] ?? "").length >= 15;
    return (details["wallet"] ?? "").startsWith("0x");
};

export const label = (method: PaymentMethod): string => {
    switch (method) {
        case "card":
            return "Credit card";
        case "paypal":
            return "PayPal";
        case "bank_transfer":
            return "Bank transfer";
        case "crypto":
            return "Crypto wallet";
    }
};
