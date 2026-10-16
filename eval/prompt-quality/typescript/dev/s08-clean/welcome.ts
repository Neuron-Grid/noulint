export type Recipient = {
    displayName: string;
    locale: "en" | "de" | "ja";
    plan: "free" | "pro";
};

const GREETING = { en: "Welcome", de: "Willkommen", ja: "ようこそ" } as const;

export const welcomeMessage = (recipient: Recipient): string => {
    const greeting = GREETING[recipient.locale];
    const planNote =
        recipient.plan === "pro" ? " Your Pro features are active." : "";
    return `${greeting}, ${recipient.displayName}!${planNote}`;
};
