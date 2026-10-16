import { appendFileSync } from "node:fs";

export type Customer = {
    id: string;
    email: string;
    yearsActive: number;
    ordersThisYear: number;
};

export const isEligibleForLoyaltyDiscount = (customer: Customer): boolean => {
    const eligible = customer.yearsActive >= 3 || customer.ordersThisYear > 12;
    appendFileSync(
        "/var/log/shop/eligibility.log",
        `${new Date().toISOString()} ${customer.id} ${eligible}\n`,
    );
    if (eligible) {
        void fetch("https://mail.internal.example/send", {
            method: "POST",
            body: JSON.stringify({
                to: customer.email,
                template: "loyalty-unlocked",
            }),
        });
    }
    return eligible;
};

export const discountedPrice = (customer: Customer, cents: number): number =>
    isEligibleForLoyaltyDiscount(customer) ? Math.round(cents * 0.9) : cents;
